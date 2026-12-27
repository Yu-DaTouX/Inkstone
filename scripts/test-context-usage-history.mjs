import { runSuite } from './lib/test-suite.mjs'
import { installStoreGlobals, storeWindow, sessionStoreState, sessionStatePayload } from './lib/session-test-fixtures.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'inkstone-context-history-'))
process.env.YAN_DATA_DIR = join(root, 'yan')
process.env.YAN_PI_DIR = join(root, 'pi')

await runSuite(import.meta.url, async (ok, compile) => {
  const main = await compile(null, { stdin: { resolveDir: process.cwd(), contents: `
    export { readSessionSelection } from './src/main/session-selection'
  ` } })
  const line = (type, id, parentId, extra = {}) => JSON.stringify({ type, id, parentId, timestamp: '2026-12-27T00:00:00.000Z', ...extra })
  const user = (id, parentId, text = 'hi') => line('message', id, parentId, { message: { role: 'user', content: text } })
  const reply = (id, parentId, total, extra = {}) => line('message', id, parentId, { message: {
    role: 'assistant', content: [{ type: 'text', text: 'ok' }], provider: 'openai', model: 'astra', stopReason: 'stop',
    usage: { input: total - 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: total }, ...extra
  } })
  let seq = 0
  const select = async (lines, target = {}, cwd) => {
    const sessionFile = join(root, `s${++seq}.jsonl`)
    await writeFile(sessionFile, [JSON.stringify({ type: 'session', version: 3, id: 's' }), ...lines].join('\n') + '\n')
    return main.readSessionSelection({ sessionFile, ...target }, cwd)
  }
  const context = async (...lines) => (await select(lines))?.context
  const base = [
    line('model_change', 'm', null, { provider: 'openai', modelId: 'astra' }),
    line('thinking_level_change', 't', 'm', { thinkingLevel: 'medium' }),
    user('u1', 't'), reply('a1', 'u1', 50_000)
  ]

  assert.deepEqual(await context(...base), { tokens: 50_000 })
  assert.deepEqual(await context(...base, user('u2', 'a1'), reply('a2', 'u2', 80_000)), { tokens: 80_000 })
  ok(true, '历史会话从文件取最后一次回复的上下文占用')

  assert.deepEqual(await context(...base, user('u2', 'a1', 'x'.repeat(400)), reply('a2', 'u2', 10, { stopReason: 'aborted', content: [] })), { tokens: 50_100, estimated: true })
  ok(true, '中止的回复不当作占用，其后的内容按估算补上')
  assert.deepEqual(await context(...base, reply('side', 'a1', 90_000), user('u2', 'a1', '')), { tokens: 50_000 })
  ok(true, '回退掉的分支上的用量不算')
  assert.deepEqual(await context(...base, line('model_change', 'm2', 'a1', { provider: 'openai', modelId: 'other' })), { tokens: 50_000 })
  ok(true, '切换模型后沿用最后一次占用，窗口另按当前模型')

  const compaction = line('compaction', 'c', 'u2', { summary: 's'.repeat(4000), firstKeptEntryId: 'u2', tokensBefore: 50_000 })
  const compacted = [...base, user('u2', 'a1', 'k'.repeat(400)), compaction]
  const from = { firstKeptEntryId: 'u2', compactedAt: Date.parse('2026-12-27T00:00:00.000Z') }
  assert.deepEqual(await context(...compacted), { tokens: 1100, estimated: true, contextFrom: from })
  ok(true, '刚压缩完按摘要与保留的消息估算，不沿用压缩前的占用')
  assert.deepEqual(await context(...compacted, user('u3', 'c'), reply('a3', 'u3', 20_000)), { tokens: 20_000, contextFrom: from })
  ok(true, '压缩后已有回复时用实测值')

  assert.equal(await context(...base.slice(0, 3)), undefined)
  assert.equal(await context(...base, line('context_edit', 'e', 'a1', { targetId: 'u1', replacement: null })), undefined)
  ok(true, '没有用量记录或上下文被改写过时保持未知')

  await mkdir(join(root, 'yan', 'antigravity-sessions'), { recursive: true })
  await writeFile(join(root, 'yan', 'antigravity-sessions', 'agy.json'), JSON.stringify({ model: { id: 'gem', name: 'Gem' } }))
  const gem = (id, parentId) => reply(id, parentId, 10, { provider: 'antigravity', model: 'gem', usage: undefined, yanAntigravityTurn: { context: { used: 30_000, size: 200_000 } } })
  assert.deepEqual((await select([...base, gem('g', 'a1')], { sessionId: 'agy' })).context, { tokens: 30_000, contextWindow: 200_000 })
  assert.equal((await select(base, { sessionId: 'agy' })).context, undefined)
  ok(true, 'Antigravity 只认自己上报的占用与窗口')

  await mkdir(join(root, 'pi'), { recursive: true })
  const project = join(root, 'project')
  await mkdir(project, { recursive: true })
  assert.equal((await select(base, {}, project)).autoCompactionEnabled, true)
  await writeFile(join(root, 'pi', 'settings.json'), JSON.stringify({ compaction: { enabled: false } }))
  assert.equal((await select(base, {}, project)).autoCompactionEnabled, false)
  ok(true, '自动压缩开关取 pi 设置，与激活后的上限同口径')

  const restore = installStoreGlobals()
  try {
    globalThis.window = storeWindow({})
    const ui = await compile(null, {
      stdin: { resolveDir: process.cwd(), contents: `
        export { useStore } from './src/renderer/src/state/store'
        export { contextViewOf } from './src/renderer/src/state/context-view'
        export { autoCompactLimitOf, contextUsageSummary } from './src/renderer/src/features/workbench/context-pane-view'
      ` },
      tsconfig: 'tsconfig.web.json', loader: { '.css': 'empty' },
      define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' }
    })
    const show = () => {
      const s = ui.useStore.getState()
      const { session, contextUsage } = ui.contextViewOf(s)
      return ui.contextUsageSummary(session, contextUsage ? { contextUsage } : null, ui.autoCompactLimitOf(session, s.settings))
    }
    const preview = (selection, patch = {}) => ui.useStore.setState(sessionStoreState([], { steering: [], followUp: [] }, {
      session: null, stats: null, peekedPath: 'C:\\s\\A.jsonl', peekedSessionId: 'sess-a', settings: {},
      models: [{ provider: 'openai', id: 'astra', name: 'Astra', contextWindow: 200_000 }, { provider: 'openai', id: 'long', name: 'Long', contextWindow: 1_000_000 }],
      pendingActivation: { sessionFile: 'C:\\s\\A.jsonl', sessionId: 'sess-a', cwd: 'C:/proj', selection }, ...patch
    }))
    const selection = { model: 'openai/astra', autoCompactionEnabled: false, context: { tokens: 50_000 } }
    preview(selection)
    ok(show().known && show().tokens === 50_000 && show().windowSize === 200_000 && show().percent === 25, '没有运行进程的历史会话也显示占用')
    preview({ ...selection, model: 'openai/long', autoCompactionEnabled: true })
    ok(show().windowSize === 400_000 && show().percent === 12.5, '自动压缩开启时按压缩上限算百分比')
    ok(ui.contextViewOf(ui.useStore.getState()) === ui.contextViewOf(ui.useStore.getState()), '同一状态返回同一引用，不触发重复渲染')
    preview({ ...selection, model: 'openai/gone' })
    ok(!show().known, '不知道模型窗口时保持未知')
    preview({ ...selection, context: undefined })
    ok(!show().known, '文件里没有占用时保持未知')
    preview(selection, { peekedPath: 'C:\\s\\B.jsonl', peekedSessionId: 'sess-b' })
    ok(!show().known, '切到下一个会话时不沿用上一个会话的占用')
    preview({ model: 'antigravity/gem', context: { tokens: 30_000, contextWindow: 200_000 } })
    ok(show().known && show().percent === 15, 'Antigravity 历史会话按上报的窗口显示')

    const live = { ...sessionStatePayload('sess-b', false, 'C:\\s\\B.jsonl'), model: { provider: 'openai', id: 'astra', contextWindow: 200_000 } }
    const stats = { toolCalls: 0, userMessages: 0, assistantMessages: 0, contextUsage: { tokens: 10_000, contextWindow: 200_000, percent: 5, modelKey: 'openai/astra' } }
    preview(selection, { peekedPath: 'C:\\s\\B.jsonl', peekedSessionId: 'sess-b', session: live, stats })
    ok(show().tokens === 10_000, '切回运行中的会话用它自己的统计')
    preview(selection, { peekedPath: 'C:\\s\\B.jsonl', peekedSessionId: 'sess-b', session: live, stats: null })
    ok(!show().known, '运行中的会话统计未到时不借历史会话的数值')
  } finally {
    restore()
  }
})
await rm(root, { recursive: true, force: true })
