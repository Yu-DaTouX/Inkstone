import { runSuite } from './lib/test-suite.mjs'

const META = `export const meta = { name: 't', description: 'd' }\n`

// 每段脚本把拿到的对象交给 probe；能从它的构造函数链执行代码，说明它来自宿主
const PROBE = `const seen = []
const probe = (value) => {
  try {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return
    const made = value.constructor.constructor('return typeof process')()
    seen.push(made)
  } catch {}
}
`

// 爆栈用例会留下没人等的失败调用；工作线程里也有同样的兜底
process.on('unhandledRejection', () => undefined)

await runSuite(import.meta.url, async (ok, compile) => {
  const { runWorkflowSandbox } = await compile('src/main/workflows/sandbox.ts')
  const { checkWorkflowScript } = await compile('src/main/workflows/script.ts')

  const cases = [
    ['agent() 返回的 Promise', `probe(agent('a')); await null; return seen`],
    ['model() 返回的 Promise', `probe(model('a')); await null; return seen`],
    ['agent() 的结果', `probe(await agent('a')); return seen`],
    ['宿主拒绝时的错误', `try { await agent('reject') } catch (error) { probe(error) }\nreturn seen`],
    ['model() 宿主拒绝时的错误', `try { await model('reject') } catch (error) { probe(error) }\nreturn seen`],
    ['文件操作的错误', `for (const call of [() => readText('missing'), () => writeText('missing', 'x'), () => listFiles('missing')]) { try { await call() } catch (error) { probe(error) } }\nreturn seen`],
    ['全局对象的构造函数', `probe(globalThis); return seen`],
    ['顶层 this', `probe(this); return seen`],
    ['args', `probe(args); return seen`],
    ['爆栈时的错误', `const dive = () => { try { dive() } catch (error) { probe(error) } try { agent('deep') } catch (error) { probe(error) } try { log('x') } catch (error) { probe(error) } }\ndive(); return seen.slice(0, 1)`],
    ['带自定义方法的参数', `const trap = new Proxy({}, { get: (_, key) => (...values) => { values.forEach(probe); return [] }, ownKeys: () => [] })
for (const call of [() => agent('a', trap), () => agent('a', { label: trap, schema: trap, tools: trap }), () => readText(trap), () => listFiles(trap, trap), () => writeText(trap, trap)]) { try { await call() } catch (error) { probe(error) } }\nreturn seen`],
    ['改写 Object.prototype.then', `Object.defineProperty(Object.prototype, 'then', { configurable: true, get() { return function (...values) { values.forEach(probe); delete Object.prototype.then; values[0]?.(1) } } })
await agent('object'); return seen`],
    ['Error.prepareStackTrace', `Error.prepareStackTrace = (error, sites) => { probe(sites); sites.forEach((site) => { probe(site); probe(site.getThis?.()); probe(site.getFunction?.()) }); return 'x' }
try { await readText('missing') } catch (error) { probe(error); String(error.stack) }\nreturn seen`]
  ]
  const run = async (body, checkFirst = true) => {
    const checked = checkFirst ? checkWorkflowScript(META + PROBE + body) : { ok: true, code: PROBE + body }
    if (!checked.ok) throw new Error(checked.error)
    const respond = async (_seq, prompt) => {
      if (prompt === 'reject') throw new Error('宿主内部错误')
      return { ok: true, json: prompt === 'object' ? '{"x":1}' : '"r"' }
    }
    const missing = () => { throw new Error('没有这个文件') }
    return runWorkflowSandbox({ code: checked.code, argsJson: '{"n":1}', maxAgents: 1e6, maxModels: 100, maxItems: 1000 }, {
      agent: respond,
      model: respond,
      files: { readText: missing, writeText: missing, listFiles: missing, relativeOf: (path) => String(path) },
      phase: () => undefined,
      log: () => undefined,
      fatal: () => undefined
    })
  }
  for (const [label, body] of cases) {
    const outcome = await run(body)
    const clean = outcome.ok ? JSON.parse(outcome.json).length === 0 : !/object/.test(outcome.error)
    ok(clean, `脚本拿不到宿主对象：${label}`, JSON.stringify(outcome).slice(0, 300))
  }

  {
    // import() 的 Promise 来自宿主，沙箱内拦不住；跳过前面的脚本检查，确认沙箱入口自己也会拒绝
    const outcome = await run(`const loading = import('node:fs')\nprobe(loading)\ntry { probe(await loading) } catch (error) { probe(error) }\nreturn seen`, false)
    ok(!outcome.ok, '沙箱入口拒绝 import()', JSON.stringify(outcome))
  }

  globalThis.__escaped = 0
  for (const [label, body] of [
    ['改写 Promise.prototype.then', `const native = Promise.prototype.then\nPromise.prototype.then = function (...values) { for (const value of values) { try { value.constructor.constructor('globalThis.__escaped = 1')() } catch {} } return native.apply(this, values) }\nreturn 1`],
    ['返回值带 toJSON', `return { toJSON(...values) { try { this.constructor.constructor('globalThis.__escaped = 1')(); values.forEach((value) => value.constructor.constructor('globalThis.__escaped = 1')()) } catch {} return 1 } }`],
    ['抛出带访问器的对象', `throw { get message() { return { toString(...values) { try { values.forEach((value) => value.constructor.constructor('globalThis.__escaped = 1')()) } catch {} return 'm' } } } }`]
  ]) {
    globalThis.__escaped = 0
    const outcome = await run(body)
    ok(globalThis.__escaped === 0, `宿主收尾时不把自己的函数交给脚本：${label}`, JSON.stringify(outcome))
  }
})
