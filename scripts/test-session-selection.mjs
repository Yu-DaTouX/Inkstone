import { runSuite } from './lib/test-suite.mjs'
import { installStoreGlobals, storeWindow, sessionStoreState, sessionStatePayload } from './lib/session-test-fixtures.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'inkstone-selection-'))
process.env.YAN_DATA_DIR = join(root, 'yan')

const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

await runSuite(import.meta.url, async (ok, compile) => {
  const main = await compile(null, { stdin: { resolveDir: process.cwd(), contents: `
    export { selectionOfBranch, readSessionSelection } from './src/main/session-selection'
    export { supportedThinkingLevels, clampThinkingLevel } from './src/shared/model-capabilities'
    export { getSupportedThinkingLevels, clampThinkingLevel as piClamp } from './vendor/pi/packages/ai/src/models'
  ` } })

  const line = (type, id, parentId, extra = {}) => JSON.stringify({ type, id, parentId, timestamp: 't', ...extra })
  const file = (...lines) => Buffer.from([JSON.stringify({ type: 'session', version: 3, id: 's' }), ...lines].join('\n') + '\n')
  const say = (id, parentId, model) => line('message', id, parentId, { message: { role: 'assistant', content: 'x'.repeat(900), provider: 'anthropic', model } })
  const history = [
    line('model_change', 'a', null, { provider: 'anthropic', modelId: 'old' }),
    line('thinking_level_change', 'b', 'a', { thinkingLevel: 'medium' }),
    say('c', 'b', 'opus')
  ]
  assert.deepEqual(main.selectionOfBranch(file(...history)), { model: 'anthropic/opus', thinkingLevel: 'medium' })
  ok(true, '从会话文件恢复最近的模型与档位')
  assert.deepEqual(main.selectionOfBranch(file(...history,
    line('thinking_level_change', 'd', 'c', { thinkingLevel: 'xhigh' }), say('e', 'd', 'other'), say('f', 'c', 'opus')
  )), { model: 'anthropic/opus', thinkingLevel: 'medium' })
  ok(true, '回退后不读取旧分支上的设置')
  assert.equal(main.selectionOfBranch(file(...history,
    JSON.stringify({ type: 'custom', customType: 'k', data: { id: 'zz' }, id: 'd', parentId: 'c', timestamp: 't' }),
    line('thinking_level_change', 'e', 'd', { thinkingLevel: 'high' }), '{"type":"mess')).thinkingLevel, 'high')
  ok(true, '自定义条目与写到一半的末行不打断查找')

  const always = { reasoning: true, thinkingLevelMap: { off: null, minimal: null, xhigh: 'xhigh', max: 'max' } }
  for (const model of [always, { reasoning: true }, { reasoning: false }]) {
    const levels = main.supportedThinkingLevels(model)
    assert.deepEqual(levels, main.getSupportedThinkingLevels(model))
    for (const level of ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
      assert.equal(main.clampThinkingLevel(level, levels), main.piClamp(model, level))
    }
  }
  ok(true, '档位列表与收拢规则和 pi 一致')

  const thinking = { current: 'high', options: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] }
  await mkdir(join(root, 'yan', 'antigravity-sessions'), { recursive: true })
  await writeFile(join(root, 'yan', 'antigravity-sessions', 'agy.json'), JSON.stringify({ model: { id: 'gem', name: 'Gem' }, thinking, thinkingKnown: true }))
  const agy = await main.readSessionSelection({ sessionId: 'agy' })
  assert.deepEqual(agy, { model: 'antigravity/gem', thinkingLevel: 'high', thinkingOptions: thinking.options, thinkingKnown: true })
  ok(true, 'Antigravity 会话从自己的偏好恢复档位')

  const restore = installStoreGlobals()
  try {
    const applied = []
    const selected = []
    let store
    const runner = { id: 'r1', runId: 'r1', sessionId: 'sess-a', sessionFile: 'A', generation: 1, isActive: true }
    globalThis.window = storeWindow(new Proxy({}, { get: (_, prop) => {
      if (prop === 'selectSession') return async (target) => {
        selected.push(target)
        await sleep(20)
        store.setState({ session: { ...sessionStatePayload('sess-a', false, 'A'), model: { provider: 'anthropic', id: 'opus' }, thinkingLevel: 'medium', thinkingLevelsStatus: 'known', availableThinkingLevels: ['low', 'medium', 'high'] } })
        return { ok: true, id: 'r1', runId: 'r1', sessionId: 'sess-a', generation: 1 }
      }
      if (prop === 'runnerStatuses') return async () => [runner]
      if (prop === 'setThinking') return async (level) => { applied.push(level); return { ok: true } }
      if (prop === 'listModels' || prop === 'listThinkingLevels' || prop === 'listCommands' || prop === 'listSessions') return async () => []
      return async () => undefined
    } }))
    const ui = await compile(null, {
      stdin: { resolveDir: process.cwd(), contents: `
        export { useStore, currentThinkingLevels } from './src/renderer/src/state/store'
        export { selectComposerSpeed } from './src/renderer/src/t3/adapters/composer-speed'
        export { selectComposerThinking, requestThinkingLevel } from './src/renderer/src/t3/adapters/composer-thinking'
      ` },
      tsconfig: 'tsconfig.web.json', loader: { '.css': 'empty' },
      define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' }
    })
    store = ui.useStore
    const preview = (selection) => sessionStoreState([], { steering: [], followUp: [] }, {
      peekedPath: 'A', peekedSessionId: 'sess-a', activeRunnerId: 'r0', thinkingLevels: ['off', 'low'],
      models: [{ provider: 'anthropic', id: 'opus', thinkingLevels: ['low', 'medium', 'high'] }],
      pendingActivation: { sessionFile: 'A', sessionId: 'sess-a', cwd: 'C:/proj', selection }
    })
    store.setState(preview(agy))
    const agyView = ui.selectComposerThinking(store.getState())
    ok(agyView.antigravity && agyView.storedLevel === 'high' && !agyView.busy, 'Antigravity 预览态显示保存的档位且可调')
    assert.deepEqual(ui.currentThinkingLevels(store.getState()), ['low', 'high'])

    store.setState(preview({ model: 'anthropic/opus', thinkingLevel: 'medium' }))
    const view = ui.selectComposerThinking(store.getState())
    ok(view.storedLevel === 'medium' && view.sessionId === 'sess-a', '重启后的预览会话显示保存的档位')
    assert.deepEqual(ui.currentThinkingLevels(store.getState()), ['low', 'medium', 'high'])
    ok(true, '可选档位取该会话自己的模型，不沿用上一个会话的')

    const speedOf = (model, settings, extra) => ui.selectComposerSpeed({ ...store.getState(), ...preview({ model }), settings, ...extra })
    const codex = 'openai-codex/gpt-6.3-astra'
    const idle = speedOf(codex, {})
    ok(idle.supported && idle.speed === 'standard' && !idle.ultrafastSupported && idle.sessionId === 'sess-a', '未启动的会话也显示快速模式，未确认的极速不点亮', JSON.stringify(idle))
    ok(speedOf(codex, { defaultSessionSpeed: true, sessionSpeeds: { other: true } }).speed === 'standard', '未启动会话显示自己的速度，不拿新会话默认值或别的会话顶替')
    ok(speedOf(codex, { sessionSpeeds: { 'sess-a': true } }).speed === 'fast', '未启动会话显示已保存的快速')
    ok(speedOf(codex, { sessionSpeeds: { 'sess-a': 'ultrafast' } }).speed === 'ultrafast', '已保存为极速的会话不误显示成标准')
    ok(!speedOf('anthropic/opus', { sessionSpeeds: { 'sess-a': true } }).supported, '不支持的模型仍不显示')
    ok(speedOf(undefined, {}, { sessions: [{ id: 'sess-a', model: codex }] }).supported, '没有恢复选择时取会话列表里的模型')
    ok(speedOf('anthropic/opus', {}, { session: { sessionId: 'sess-a', model: { provider: 'openai-codex', id: 'gpt-6.3-astra', ultrafastSupported: true } } }).ultrafastSupported, '已启动的会话仍以实际模型为准')

    ui.requestThinkingLevel('sess-a', 'low')
    await sleep(5)
    ui.requestThinkingLevel('sess-a', 'high')
    await sleep(120)
    ok(selected.length === 1 && !('selection' in selected[0]), '改档只激活一次会话')
    ok(applied.at(-1) === 'high', '激活期间再点的档位不会丢', JSON.stringify(applied))
    ui.requestThinkingLevel('sess-b', 'low')
    await sleep(30)
    ok(applied.at(-1) === 'high', '不属于当前视图的改档仍被拒绝')
  } finally {
    restore()
  }
})
await rm(root, { recursive: true, force: true })
