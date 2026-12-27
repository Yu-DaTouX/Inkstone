import './lib/test-isolate.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yan-translate-dedup-'))
  const compiled = await mkdtemp(resolve('node_modules/.inkstone-translate-dedup-'))
  process.env.YAN_DATA_DIR = dataDir
  try {
    const outfile = join(compiled, 'translate.mjs')
    await build({
      stdin: { contents: "export * from './src/main/translate.ts'", resolveDir: process.cwd() },
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      logLevel: 'silent',
      plugins: [
        {
          name: 'protocol-stub',
          setup(b) {
            b.onResolve({ filter: /^\.\/protocol$/ }, () => ({ path: 'protocol', namespace: 'fake-protocol' }))
            b.onLoad({ filter: /.*/, namespace: 'fake-protocol' }, () => ({
              contents: `
                import { EventEmitter } from 'node:events'
                export class PiRpc extends EventEmitter {
                  spawn() { globalThis.__piSpawnCount = (globalThis.__piSpawnCount || 0) + 1 }
                  async close() {}
                  async command(name, payload) {
                    if (name === 'prompt') {
                      const reply = globalThis.__piPromptHandler ? globalThis.__piPromptHandler(payload.message) : 'ok'
                      setTimeout(() => {
                        this.emit('event', { type: 'message_start', message: { role: 'assistant' } })
                        this.emit('event', { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: reply } })
                        this.emit('event', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } })
                        this.emit('event', { type: 'agent_settled' })
                      }, 5)
                    }
                    return { success: true }
                  }
                }
              `
            }))
          }
        },
        {
          name: 'electron-stub',
          setup(b) {
            b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fake-electron' }))
            b.onLoad({ filter: /.*/, namespace: 'fake-electron' }, () => ({ contents: 'export const app = { getPath: () => "" }' }))
          }
        }
      ]
    })

    const m = await import(pathToFileURL(outfile).href)

    // 1. 并发去重：同一段文本同时发起两次翻译，只调用一次后端
    let bingCalls = 0
    const slowBing = async (texts) => {
      bingCalls += 1
      await new Promise((r) => setTimeout(r, 40))
      return texts.map((t) => `[zh] ${t}`)
    }
    const [a, b] = await Promise.all([
      m.translateText('Hello concurrent dedup world', { service: 'bing', target: 'zh-Hans' }, { bing: slowBing, google: slowBing }),
      m.translateText('Hello concurrent dedup world', { service: 'bing', target: 'zh-Hans' }, { bing: slowBing, google: slowBing })
    ])
    ok(bingCalls === 1, `并发同文本翻译只触发 1 次后端调用（实际 ${bingCalls}）`)
    ok(a.ok && b.ok && a.text === b.text, '并发共享同一个翻译结果')

    // 2. 多段模型翻译：仅 spawn 1 个 PiRpc 进程完成全部段落
    globalThis.__piSpawnCount = 0
    globalThis.__piPromptHandler = (prompt) => {
      const m0 = /<(YAN_T_[a-f0-9]+)_0>/.exec(prompt)
      if (!m0) return '回退译文'
      const tag = m0[1]
      return `<${tag}_0>\n第一段译文\n</${tag}_0>\n<${tag}_1>\n第二段译文\n</${tag}_1>`
    }
    const sample = 'First paragraph.\n\n```ts\nconst x = 1\n```\n\nSecond paragraph.'
    const res = await m.translateText(sample, { service: 'model', target: 'zh-Hans', model: 'test/m' })
    ok(globalThis.__piSpawnCount === 1, `多段模型翻译只拉起 1 次 PiRpc（实际 ${globalThis.__piSpawnCount}）`)
    ok(res.ok && res.text.includes('```ts\nconst x = 1\n```') && res.text.includes('第一段译文') && res.text.includes('第二段译文'), '代码块原样保留且两段正文均已批量翻译')

    // 3. 批量标签解析正确性与异常回退（同进程逐段回退，仍然只起 1 个 PiRpc）
    globalThis.__piSpawnCount = 0
    let promptCalls = 0
    globalThis.__piPromptHandler = () => {
      promptCalls += 1
      return promptCalls === 1 ? '没有带标签的乱答' : `逐段译文${promptCalls}`
    }
    const fallbackRes = await m.translateText('Alpha.\n\n```js\n1\n```\n\nBeta.', { service: 'model', target: 'zh-Hans', model: 'test/m2' })
    ok(globalThis.__piSpawnCount === 1 && promptCalls === 3, '标签缺失时在同一已启动 PiRpc 内逐段回退，不重复冷启动')
    ok(fallbackRes.ok && fallbackRes.text.includes('逐段译文2') && fallbackRes.text.includes('逐段译文3'), '逐段回退译文拼装完整')

    ok(m.parseBatchModelOutput('<M_0>\n第一段\n</M_0>\n\n<M_1>\n第二段\n</M_1>', 2, 'M')?.join('|') === '第一段|第二段', '批量标签解析正确')
    ok(m.parseBatchModelOutput('模型漏掉了标签', 2, 'M') === null, '标签缺失返回 null')
    ok(m.parseBatchModelOutput('<M_0>\n第一段\n</M_0>\n<M_1>\n\n</M_1>', 2, 'M') === null, '有一段译文为空就整批作废，改走逐段翻译')

    for (const invalid of [
      '<M_0>甲<M_1>乙</M_1></M_0>',
      '<M_0>甲</M_0><M_0>重复</M_0><M_1>乙</M_1>',
      '<M_1>乙</M_1><M_0>甲</M_0>'
    ]) ok(m.parseBatchModelOutput(invalid, 2, 'M') === null, '标签嵌套、重复或乱序不能被当作可靠译文：' + invalid)

    globalThis.__piPromptHandler = (prompt) => {
      const tag = /<(YAN_T_[a-f0-9]+)_0>/.exec(prompt)?.[1]
      if (!tag) return prompt.includes('First paragraph.') ? '第一段补译' : '第二段补译'
      return `<${tag}_0>第一段</${tag}_0><${tag}_1> \n </${tag}_1>`
    }
    const options = { service: 'model', target: 'zh-Hans', model: 'test/blank' }
    const recovered = await m.translateText(sample, options)
    const cached = await m.translateText(sample, options)
    ok(recovered.ok && recovered.text.includes('第二段补译') && cached.ok && cached.cached && cached.text === recovered.text,
      '标签齐全但有空白译文时逐段回退，缓存只保留完整结果')
  } finally {
    await rm(compiled, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  }
})
