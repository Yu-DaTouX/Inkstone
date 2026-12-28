import { runSuite } from './lib/test-suite.mjs'
import { withTestDir } from './lib/test-env.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import ts from 'typescript'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build, transform } from 'esbuild'

await runSuite(import.meta.url, async (ok, compile) => {
  // turn-model
  {
    await withTestDir('inkstone-turn-model-', async (temp) => {
      await build({
        entryPoints: { turns: 'src/shared/turns.ts', normalize: 'src/main/normalize.ts' },
        bundle: true, platform: 'node', format: 'esm', outdir: temp, outExtension: { '.js': '.mjs' }, logLevel: 'silent'
      })
      const { groupIntoTurns } = await import(pathToFileURL(resolve(temp, 'turns.mjs')).href)
      const { normalizeMessage } = await import(pathToFileURL(resolve(temp, 'normalize.mjs')).href)
      let count = 0
      const check = (condition, text) => { assert.ok(condition, text); count += 1 }
      const first = normalizeMessage({ role: 'assistant', model: 'physical-first', content: [{ type: 'text', text: '先核对' }], timestamp: 1 }, 0)
      const second = normalizeMessage({ role: 'assistant', model: 'physical-last', content: [{ type: 'text', text: '结论' }], timestamp: 2 }, 1)
      check(first.model === 'physical-first' && second.model === 'physical-last', '归一化保留消息实际model，不借用虚拟选中模型')
      const native = normalizeMessage({role:'assistant',provider:'commandcode',model:'deepseek/deepseek-v4.1-flash',content:[{type:'text',text:'native'}]},2)
      check(native.model === 'commandcode/deepseek/deepseek-v4.1-flash', '历史原生provider和带斜杠id完整保留')
      const nested = normalizeMessage({role:'assistant',provider:'openrouter',model:'openrouter/auto',content:[]},4)
      check(nested.model === 'openrouter/openrouter/auto', 'id本身以provider为前缀也不截断原始id')
      check(groupIntoTurns([first, second])[0].model === 'physical-last', '没有speed/elapsed字段的持久历史也取最后实际模型')
      const error = { id: 'error', role: 'assistant', text: '', error: '旧错误', model: 'physical-error', timestamp: 1 }
      const result = groupIntoTurns([error, second])[0]
      check(result.model === 'physical-last' && result.error === '旧错误', '物理模型更新与保留旧错误互不覆盖')
      const noModel = { id: 'tool', role: 'assistant', text: '', toolCalls: [{ id: 't', name: 'read', status: 'ok' }] }
      check(groupIntoTurns([second, noModel])[0].model === 'physical-last', '工具结果不清掉已知模型')
      check(groupIntoTurns([{ id: 'empty', role: 'assistant', text: '旧历史' }])[0].model === undefined, '缺失模型时不猜')
      const user = { id: 'user', role: 'user', text: '下一轮' }
      const next = { id: 'next', role: 'assistant', text: '新回复' }
      const turns = groupIntoTurns([first, user, next])
      check(turns.at(-1).model === undefined, '下一轮不继承上一轮物理模型')
      check(groupIntoTurns([first, second], second.id)[0].model === 'physical-last', '流式投影也使用最新有模型的消息')
      const stepped = groupIntoTurns([
        { id: 's1', role: 'assistant', text: '', thinking: '先看', thinkingMs: 400, toolCalls: [{ id: 'a', name: 'bash', status: 'ok' }] },
        { id: 's2', role: 'assistant', text: '', thinking: '再读', toolCalls: [{ id: 'b', name: 'read', status: 'ok' }] },
        { id: 's3', role: 'assistant', text: '结论', thinking: '收尾' }
      ])[0].segments[0]
      check(JSON.stringify(stepped.thinkingParts) === JSON.stringify([{ text: '先看', at: 0, ms: 400 }, { text: '再读', at: 1 }, { text: '收尾', at: 2 }]), '同一段内每次推理记下它之前已有的工具数')
      const source = await readFile('src/renderer/src/patterns/ContextRing.tsx', 'utf8')
      const ast = ts.createSourceFile('ContextRing.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
      const hook = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'useContextUsage')
      assert.ok(hook, '读取实际上下文展示计算，不复制实现')
      const { code } = await transform(hook.getText(ast), { loader: 'ts', format: 'cjs' })
      const selected = { provider: 'vmfix', id: 'auto', contextWindow: 111111 }
      let state = { session: { model: selected }, stats: { contextUsage: { tokens: 16000, contextWindow: 32000, modelKey: 'vmfix/auto' } } }
      const viewBundle = await build({
        stdin: {
          contents: "export * from './features/workbench/context-pane-view'\nexport { contextViewOf } from './state/context-view'",
          resolveDir: resolve('src/renderer/src'),
          loader: 'ts'
        },
        bundle: true,
        write: false,
        format: 'cjs',
        platform: 'neutral',
        logLevel: 'silent'
      })
      const view = { exports: {} }
      vm.runInNewContext(viewBundle.outputFiles[0].text, { module: view, exports: view.exports })
      const module = { exports: {} }
      const context = vm.createContext({
        module,
        exports: module.exports,
        useStore: selector => selector(state),
        contextViewOf: view.exports.contextViewOf,
        contextUsageSummary: view.exports.contextUsageSummary,
        autoCompactLimitOf: view.exports.autoCompactLimitOf
      })
      vm.runInContext(code, context)
      check(context.useContextUsage().windowSize === 32000 && context.useContextUsage().percent === 50, '路由响应后使用原生物理窗口作分母')
      state.stats.contextUsage.modelKey = 'other/model'
      check(!context.useContextUsage().known, '其他模型的迟到快照不显示为当前用量')
      state.stats.contextUsage = { tokens: 100, modelKey: 'vmfix/auto' }
      check(context.useContextUsage().windowSize === 111111, '尚无原生窗口时回退选中声明')
      state.stats.contextUsage.contextWindow = 0
      check(context.useContextUsage().windowSize === 111111, '无效零窗口不作为分母')
      state.stats.contextUsage.contextWindow = Infinity
      check(context.useContextUsage().windowSize === 111111, '非有限窗口不作为分母')
      state.stats.contextUsage = { tokens: null, contextWindow: 32000, modelKey: 'vmfix/auto' }
      check(!context.useContextUsage().known && context.useContextUsage().percent === null, '压缩后用量未知不伪造比例')
      console.log(`turn-model: ${count} 项历史/回合与上下文展示检查通过`)
    })
    ok(true, "turn-model")
  }
  // turn-outcome-title-text
  {
    await withTestDir('yan-turn-outcome-', async (dir) => {
      const load = async (entry, name) => {
        const outfile = join(dir, `${name}.mjs`)
        await build({ entryPoints: [entry], outfile, bundle: true, platform: 'neutral', format: 'esm', logLevel: 'silent' })
        return import(pathToFileURL(outfile).href)
      }
      const { settledTurnOutcome, attentionForOutcome } = await load('src/shared/turn-outcome.ts', 'turn-outcome')
      const { plainTitleText, stripTitleMarkdown } = await load('src/shared/title-text.ts', 'title-text')

      const outcome = (aborted, terminal, modelError = false) => settledTurnOutcome({ aborted, terminal, modelError })
      assert.equal(outcome(false, 'completed'), 'completed')
      assert.equal(outcome(true, 'stopped'), 'stopped')
      assert.equal(outcome(false, 'stopped'), 'stopped')
      assert.equal(outcome(false, 'failed', true), 'failed')
      assert.equal(outcome(false, 'completed', true), 'failed')
      assert.equal(outcome(true, 'interrupted'), 'failed')
      assert.equal(outcome(true, 'completed'), 'failed')

      assert.equal(attentionForOutcome('completed'), 'done')
      assert.equal(attentionForOutcome('failed'), 'error')
      assert.equal(attentionForOutcome('stopped'), null)

      assert.equal(stripTitleMarkdown('## 修复 **标题** 生成'), '修复 标题 生成')
      assert.equal(stripTitleMarkdown('- [x] 完成 `build`'), '完成 build')
      assert.equal(stripTitleMarkdown('```ts'), '')
      assert.equal(plainTitleText('# 问题\n\n```ts\nconst a = 1\n```\n> 见 [文档](https://x.y)'), '问题 const a = 1 见 文档')
      assert.equal(plainTitleText('  普通   一句话  '), '普通 一句话')
      assert.equal(plainTitleText(''), '')

      console.log('turn-outcome / title-text: 16 项通过')
    })
    ok(true, "turn-outcome-title-text")
  }
})
