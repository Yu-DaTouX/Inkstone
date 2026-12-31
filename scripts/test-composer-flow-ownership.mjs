import './lib/test-isolate.mjs'
import { installStoreDom } from './lib/store-test-fixture.mjs'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { join, resolve } from 'node:path'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

installStoreDom({}, { docOverrides: { documentElement: { lang: 'zh-CN' } } })
const outfile = join(await mkdtemp(join(tmpdir(), 'yan-flow-')), 'fixture.mjs')
await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { useStore, pendingSendsForView } from './src/renderer/src/state/store'
  export { useTerminalJobs } from './src/renderer/src/state/terminal-jobs'
  export { reopenDraftInNewSession } from './src/renderer/src/t3/adapters/sidebar/draft'
  export { answerStopConfirm, stopConfirmSummary } from './src/renderer/src/features/session/stop-with-background'
  export { isWorktreeStarting, materializeWorktreeIntent, setWorktreeIntent } from './src/renderer/src/features/composer/worktree-intent'
  export { useWorktreeLaunches } from './src/renderer/src/state/worktree-setups'
  export { withSubmittingMessages, SUBMISSION_HANDOFF_MS } from './src/renderer/src/state/submitting-messages'
  export { useQueueAdapter } from './src/renderer/src/t3/adapters/composer-queue'
` }, outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent', alias: { '@/state/store': './src/renderer/src/state/store' }, define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' }, plugins: [{ name: 'adapter-ports', setup(b) {
  b.onResolve({ filter: /^@\/state\/store$/ }, (a) => a.importer.endsWith('composer-queue.ts') ? { path: 'store-proxy', namespace: 'queue-port' } : undefined)
  b.onResolve({ filter: /^audit-real-store$/ }, () => ({ path: resolve('src/renderer/src/state/store.ts') }))
  b.onResolve({ filter: /^(react|\.\.\/\.\.\/i18n|\.\.\/\.\.\/ui)$/ }, (a) => a.importer.endsWith('composer-queue.ts') ? { path: a.path, namespace: 'queue-port' } : undefined)
  b.onLoad({ filter: /.*/, namespace: 'queue-port' }, (a) => ({ contents: a.path === 'store-proxy' ? `import { useStore as real } from 'audit-real-store'; export { pendingSendsForView } from 'audit-real-store'; export const useStore = Object.assign(fn => fn(real.getState()), { getState: real.getState, setState: real.setState })` : a.path === 'react' ? 'export const useCallback = f=>f, useMemo = f=>f()' : a.path.endsWith('i18n') ? 'export const useT = () => key => key' : 'export const showToast = (_, options) => { globalThis.undoClear = options.action.onAction }' }))
}}] })
const { useStore, pendingSendsForView, useTerminalJobs, answerStopConfirm, stopConfirmSummary, useQueueAdapter, isWorktreeStarting, materializeWorktreeIntent, setWorktreeIntent, useWorktreeLaunches, withSubmittingMessages, SUBMISSION_HANDOFF_MS } = await import(pathToFileURL(outfile).href)
const get = useStore.getState
const baseline = get()
const runtime = (id) => ({ sessionId: id, runId: `run-${id}`, generation: 1 })
const runner = (id) => ({ ...runtime(id), id: `run-${id}`, cwd: 'C:/fixture', sessionFile: `${id}.jsonl`, isActive: true, running: true })
const session = (id, extra = {}) => ({ sessionId: id, sessionFile: `${id}.jsonl`, cwd: 'C:/fixture', isAgentRunning: true, ...extra })
const switchView = (id, extra = {}) => useStore.setState({ session: session(id, extra), activeRunnerId: `run-${id}`, peekedPath: null, peekedSessionId: null })
const reset = (extra = {}) => {
  useStore.setState(baseline, true)
  switchView('A')
  useStore.setState({ runners: [runner('A'), runner('B')], ...extra })
}
const tick = () => new Promise(r => setTimeout(r, 5))
const record = (name, data) => console.log(name, JSON.stringify(data))

const initialYan = window.yan
for (const old of [null, 'run-A']) {
  window.yan = {}
  let activate, setLevel
  reset({
    activeRunnerId: old, peekedPath: 'B.jsonl', peekedSessionId: 'B',
    pendingActivation: { sessionFile: 'B.jsonl', sessionId: 'B', cwd: 'C:/fixture' },
    reloadModels: async () => {}, reloadCommands: async () => {}, syncRunners: async () => {}
  })
  window.yan.selectSession = () => new Promise(resolve => { activate = resolve })
  window.yan.setThinking = () => new Promise(resolve => { setLevel = resolve })
  const changing = get().setThinking('high')
  let finished = false
  const send = materializeWorktreeIntent().then(result => { finished = true; return result })
  await tick()
  assert.equal(finished, false, '预览激活期间发送应等待：' + old)
  activate({ ok: true, runId: 'run-B', sessionId: 'B' })
  await tick()
  assert.equal(finished, false, '改档回执前不能发送')
  setLevel({ ok: true })
  await changing
  assert.equal((await send).kind, 'none', '同一预览正常激活不是切走')
  assert.equal(get().activeRunnerId, 'run-B')
}
{
  let resolveLevel
  reset({ peekedPath: 'B.jsonl', peekedSessionId: 'B', syncRunners: async () => {} })
  window.yan.setThinking = () => new Promise(resolve => { resolveLevel = resolve })
  const changing = get().setThinking('high')
  const move = materializeWorktreeIntent()
  await tick()
  switchView('A')
  resolveLevel({ ok: true })
  await changing
  assert.equal((await move).kind, 'failed', '旧 runner 未变但用户离开预览时仍须拦截')
}
window.yan = initialYan

{
  const file = { id: 'original-file', kind: 'file', path: 'C:/fixture/a.txt' }
  let created
  reset({ messages: [], session: session('A', { isAgentRunning: false }), attachments: [file], newSession: () => new Promise(resolve => { created = resolve }) })
  const worktreeRunner = { id: 'run-new', runId: 'run-new', sessionId: 'new', generation: 7, cwd: 'C:/fixture-wt', isolationBranch: 'Inkstone/fixture', isActive: false, running: false }
  useStore.setState({ syncRunners: async () => { if (!get().runners.some(item => item.id === 'run-new')) useStore.setState({ runners: [...get().runners, worktreeRunner] }) } })
  setWorktreeIntent('run-A')
  const move = materializeWorktreeIntent()
  assert.equal(isWorktreeStarting('run-A'), true)
  switchView('B')
  useStore.setState({ attachments: [] })
  created({ ok: true, runId: 'run-new', sessionId: 'new' })
  const outcome = await move
  assert.equal(isWorktreeStarting('run-A'), false)
  assert.equal(isWorktreeStarting('run-new'), false)
  assert.equal(outcome.kind, 'created')
  assert.equal(outcome.shown(), false)
  assert.deepEqual(outcome.expected, { sessionId: 'new', runId: 'run-new', generation: 7 })
  assert.equal(outcome.origin.sessionId, 'A')
  assert.equal(get().session.sessionId, 'B')
  assert.deepEqual(get().attachments, [])
  record('WORKTREE_SWITCH_AWAY_CONTINUES', { selected: get().session.sessionId, target: outcome.expected.runId })
}

{
  let created
  let target
  reset({ messages: [], session: session('A', { isAgentRunning: false }), newSession: (t) => { target = t; return new Promise(resolve => { created = resolve }) } })
  const worktreeRunner = { id: 'run-new', runId: 'run-new', sessionId: 'new', generation: 7, cwd: 'C:/fixture-wt', isolationBranch: 'Inkstone/fixture', isActive: false, running: false }
  useStore.setState({ syncRunners: async () => { if (!get().runners.some(item => item.id === 'run-new')) useStore.setState({ runners: [...get().runners, worktreeRunner] }) } })
  setWorktreeIntent('run-A')
  let started = 0
  const move = materializeWorktreeIntent({ text: 'fixture-launch', onStart: () => { started += 1 } })
  assert.equal(started, 1)
  const bubble = get().submittingMessages.find(item => item.message.text === 'fixture-launch')
  assert.equal(bubble?.identity.sessionId, 'A')
  const launch = Object.values(useWorktreeLaunches.getState())[0]
  assert.equal(launch.messageId, bubble.message.id)
  assert.equal(launch.step, 'repo')
  assert.equal(target.setupId, launch.id)
  get().applyPush({ ch: 'worktree-setup', payload: { id: launch.id, step: 'checkout', branch: 'Inkstone/fixture' } })
  get().applyPush({ ch: 'worktree-setup', payload: { id: launch.id, step: 'start', branch: 'Inkstone/fixture' } })
  const live = useWorktreeLaunches.getState()[launch.id]
  assert.deepEqual(live.steps.map(step => step.key), ['repo', 'checkout'])
  assert.equal(live.step, 'start')
  assert.equal(live.branch, 'Inkstone/fixture')
  created({ ok: true, runId: 'run-new', sessionId: 'new' })
  const outcome = await move
  assert.equal(outcome.kind, 'created')
  assert.equal(useWorktreeLaunches.getState()[launch.id].sessionId, 'new')
  assert.equal(get().submittingMessages.find(item => item.message.id === bubble.message.id)?.identity.sessionId, 'new')
  outcome.handoff()
  assert.equal(get().submittingMessages.length, 0)
  assert.equal(useWorktreeLaunches.getState()[launch.id], undefined)

  reset({ messages: [], session: session('A', { isAgentRunning: false }), newSession: async () => ({ ok: false }) })
  setWorktreeIntent('run-A')
  const failed = await materializeWorktreeIntent({ text: 'fixture-fail', onStart: () => {} })
  assert.equal(failed.kind, 'failed')
  assert.equal(failed.restored, undefined)
  assert.equal(get().submittingMessages.length, 0)
  assert.deepEqual(useWorktreeLaunches.getState(), {})
  record('WORKTREE_LAUNCH_LIVE', { steps: live.steps.length, settled: 'new', cleanedOnFail: true })
}

{
  const agy = (extra = {}) => ({ provider: 'antigravity', id: 'gemini-fixture', ...extra })
  const calls = []
  let created
  reset({ messages: [], session: session('A', { isAgentRunning: false, model: agy(), antigravity: { mode: 'auto', thinking: { current: 'high' } } }), newSession: () => new Promise(resolve => { created = resolve }) })
  const worktreeRunner = { id: 'run-new', runId: 'run-new', sessionId: 'new', generation: 7, cwd: 'C:/fixture-wt', isolationBranch: 'Inkstone/fixture', isActive: false, running: false }
  useStore.setState({ syncRunners: async () => { if (!get().runners.some(item => item.id === 'run-new')) useStore.setState({ runners: [...get().runners, worktreeRunner] }) } })
  const background = { sessionId: 'new', cwd: 'C:/fixture-wt', model: { provider: 'pi', id: 'default' }, antigravity: {} }
  const publish = () => get().applyPush({ ch: 'state', runtime: { sessionId: 'new', runId: 'run-new', generation: 7 }, payload: { ...background } })
  window.yan = {
    setModel: async (provider, id, expected) => { calls.push(['model', id, expected]); background.model = agy({ id }); publish(); return { ok: true } },
    antigravity: { setMode: async (mode, expected) => { calls.push(['mode', mode, expected]); background.antigravity = { ...background.antigravity, mode }; publish(); return { ok: true } } },
    setThinking: async (effort, expected) => { calls.push(['thinking', effort, expected]); background.antigravity = { ...background.antigravity, thinking: { current: effort } }; publish(); return { ok: true } }
  }
  setWorktreeIntent('run-A')
  const move = materializeWorktreeIntent()
  switchView('B')
  created({ ok: true, runId: 'run-new', sessionId: 'new' })
  const outcome = await move
  assert.equal(outcome.kind, 'created')
  assert.deepEqual(calls.map(([kind, value]) => `${kind}:${value}`), ['model:gemini-fixture', 'mode:auto', 'thinking:high'])
  assert.ok(calls.every(([, , expected]) => expected.runId === 'run-new' && expected.generation === 7))
  assert.equal(get().session.sessionId, 'B')
  record('WORKTREE_AGY_SETUP_BACKGROUND', { calls: calls.length, selected: get().session.sessionId })
}

{
  let created
  reset({ messages: [], session: session('A', { isAgentRunning: false, model: { provider: 'antigravity', id: 'gemini-fixture' } }), newSession: () => new Promise(resolve => { created = resolve }) })
  const worktreeRunner = { id: 'run-new', runId: 'run-new', sessionId: 'new', generation: 7, cwd: 'C:/fixture-wt', isActive: false, running: false }
  useStore.setState({ syncRunners: async () => { if (!get().runners.some(item => item.id === 'run-new')) useStore.setState({ runners: [...get().runners, worktreeRunner] }) } })
  window.yan = { setModel: async () => ({ ok: false, error: 'fixture agy down' }) }
  setWorktreeIntent('run-A')
  const move = materializeWorktreeIntent()
  switchView('B')
  created({ ok: true, runId: 'run-new', sessionId: 'new' })
  assert.equal((await move).kind, 'failed')
  assert.equal(get().session.sessionId, 'B')
  switchView('A', { isAgentRunning: false })
  useStore.setState({ messages: [] })
  let again = false
  useStore.setState({ newSession: async () => { again = true; return { ok: false } } })
  await materializeWorktreeIntent()
  assert.equal(again, true)
  record('WORKTREE_AGY_FAIL_KEEPS_INTENT', { retriesWorktree: again })
}

{
  reset()
  const sent = []
  let activated = false
  useStore.setState({ ensureActivated: async () => { activated = true; return true } })
  window.yan = { send: async (text, images, mode, expected) => { sent.push({ text, expected }); return { ok: true } } }
  const expected = { sessionId: 'new', runId: 'run-new', generation: 7 }
  const ok = await get().send('fixture-bound', undefined, undefined, { identity: { draftKey: 'new', sessionId: 'new', runId: 'run-new', generation: 7 }, expected, attachments: [] })
  assert.equal(ok, true)
  assert.equal(activated, false)
  assert.deepEqual(sent, [{ text: 'fixture-bound', expected }])
  record('SEND_BOUND_OWNER', { viewing: get().session.sessionId, target: sent[0].expected.runId })
}

{
  const { reopenDraftInNewSession } = await import(pathToFileURL(outfile).href)
  const created = Promise.withResolvers()
  reset({ sessions: [{ id: 'B', path: 'B.jsonl', cwd: 'C:/fixture' }] })
  get().setSessionDraft('只属于旧草稿', 'source')
  window.yan = {
    newSession: () => created.promise,
    peekSession: async () => ({ sessionId: 'B', messages: [{ id: 'b', role: 'user', text: 'B' }], total: 1, truncated: 0 }),
    selectSession: async () => ({ ok: true, deferred: true, sessionId: 'B' })
  }
  const opening = reopenDraftInNewSession('source', 'C:/fixture')
  await get().switchSession('B.jsonl')
  assert.equal(get().peekedSessionId, 'B')
  assert.equal(get().session, null)
  created.resolve({ ok: true, sessionId: 'C', runId: 'run-C' })
  await opening
  assert.deepEqual([get().editorInject, get().sessionRuntimes.source?.draft], [null, '只属于旧草稿'],
    '预览 B 时，迟到的新建 C 不得替换 B 输入框或删除来源草稿')
}

{
  let releaseB
  reset({ messages: [{ id: 'stable-A', role: 'user', text: 'stable' }], sessions: ['A', 'B', 'C'].map(id => ({ id, path: `${id}.jsonl`, cwd: 'C:/fixture' })) })
  window.yan = {
    peekSession: async path => ({ sessionId: path[0], messages: [{ id: path, role: 'user', text: path }], total: 1, truncated: 0 }),
    selectSession: async target => target.sessionId === 'B' ? new Promise(resolve => { releaseB = resolve }) : { ok: false, error: 'fixture failure' }
  }
  const b = get().switchSession('B.jsonl')
  for (let i = 0; !releaseB && i < 10; i++) await tick()
  assert.equal(typeof releaseB, 'function')
  await get().switchSession('C.jsonl')
  releaseB({ ok: true, deferred: true, sessionId: 'B' })
  await b
  assert.equal(get().session?.sessionId, 'A')
  assert.equal(get().messages[0]?.id, 'stable-A')
  record('NAV_ROLLBACK_STABLE', { selected: get().session.sessionId })
}

{
  reset()
  useTerminalJobs.setState({ loaded: true, jobs: [{ id: 'job-A', owners: ['A'], state: 'running', command: 'fixture', startedAt: 1 }] })
  const stopped = []
  window.yan = { terminal: { stopJob: async id => { stopped.push(id) } }, abort: async expected => { stopped.push(expected.sessionId); return { steering: [], followUp: [] } } }
  const stopping = get().abort()
  await tick()
  assert.deepEqual(stopConfirmSummary()?.ids, ['job-A'])
  switchView('B')
  answerStopConfirm('turn')
  await stopping
  assert.deepEqual(stopped, [])
  record('STOP_RETARGET', { confirmedFor: 'A', aborted: stopped[0] })
}

{
  reset()
  useTerminalJobs.setState({ loaded: false, jobs: [] })
  let finishJobs
  const stopped = []
  window.yan = { terminal: { jobs: () => new Promise(resolve => { finishJobs = resolve }) }, abort: async expected => { stopped.push(expected.sessionId); return { steering: [], followUp: [] } } }
  const stopping = get().abort()
  assert.equal(stopConfirmSummary(), null)
  switchView('B')
  finishJobs([{ id: 'job-A', owners: ['A'], state: 'running', command: 'fixture', startedAt: 1 }])
  await stopping
  assert.deepEqual(stopped, [])
  assert.equal(stopConfirmSummary(), null)
  record('STOP_RETARGET_BEFORE_DIALOG', { clickedIn: 'A', aborted: stopped[0], showedDialog: false })
}

{
  reset()
  const sent = []
  useStore.setState({ send: async text => { sent.push(text); return true } })
  const compacting = { id: 'fixture', status: 'running', reason: 'manual' }
  get().applyPush({ ch: 'state', runtime: runtime('A'), payload: session('A', { isCompacting: true, compaction: compacting }) })
  get().holdSend('fixture-held')
  switchView('B')
  get().applyPush({ ch: 'state', runtime: runtime('A'), payload: session('A', { isCompacting: false, lastCompaction: { ...compacting, status: 'completed' } }) })
  const a = get().sessionRuntimes.A.session
  assert.equal(a.isCompacting, false)
  useStore.setState({ session: a, activeRunnerId: 'run-A' })
  get().applyPush({ ch: 'state', runtime: runtime('A'), payload: a })
  await tick()
  assert.deepEqual(sent, ['fixture-held'])
  assert.equal(pendingSendsForView(get()).length, 0)
  record('BACKGROUND_COMPACTION', { autoReleased: sent.length, pendingAfterReturn: pendingSendsForView(get()).length })
}

{
  const row = { id: 'old', text: '只插给第一轮', images: [] }
  const sent = []
  const turn = taskId => ({ runners: [{ ...runner('A'), taskId }], session: session('A', { taskId }) })
  reset({ ...turn('t1'), queue: { steering: [row], followUp: [] },
    applyQueueOp: async () => { useStore.setState({ queue: { steering: [], followUp: [] } }); return true } })
  window.yan = { send: async (text, images, mode, owner) => {
    sent.push([text, mode, owner.taskId])
    return { ok: true }
  } }
  await useQueueAdapter().clearAll()
  useStore.setState(turn('t2'))
  globalThis.undoClear()
  await tick()
  assert.deepEqual(sent, [], '撤销旧队列的清空不能向同一实例的新任务插话')
  assert.ok([get().queueRestore, get().sessionRuntimes.A?.draft].includes(row.text), '换轮后应恢复到草稿而非丢弃')
}

{
  const row = { id: 'q1', text: 'fixture-queue', images: [{ data: 'AAAA', mimeType: 'image/png' }] }
  const sent = []
  reset({ queue: { steering: [], followUp: [row] }, applyQueueOp: async () => { useStore.setState({ queue: { steering: [], followUp: [] } }); return true }, send: async (text, images, mode) => { sent.push({ sid: get().session.sessionId, text, images: images.length, mode }); return true } })
  await useQueueAdapter().clearAll()
  assert.equal(get().queue.followUp.length, 0)
  switchView('B')
  globalThis.undoClear()
  await tick()
  assert.deepEqual(sent, [])
  assert.equal(get().sessionRuntimes.A.draft, row.text)
  assert.equal(get().sessionRuntimes.A.draftAttachments[0].data, 'AAAA')
  record('QUEUE_UNDO_ORIGINAL', { sent: sent.length, restoredTo: 'A' })
}

{
  const row = { id: 'q1', text: '', images: [{ data: 'AAAA', mimeType: 'image/png' }] }
  const sent = []
  reset({ queue: { steering: [], followUp: [row] }, applyQueueOp: async () => { useStore.setState({ queue: { steering: [], followUp: [] } }); return true }, send: async (...args) => { sent.push(args); return true } })
  await useQueueAdapter().clearAll()
  useStore.setState({ runners: [ { ...runner('A'), running: false } ] })
  globalThis.undoClear()
  await tick()
  assert.equal(sent.length, 0)
  assert.equal(get().attachments[0]?.data, 'AAAA')
  assert.equal(get().pendingSends.length, 0)
  assert.equal(get().queueRestore, null)
  record('QUEUE_UNDO_IDLE_IMAGE', { sent: sent.length, attachments: get().attachments.length, pending: get().pendingSends.length, draft: get().queueRestore })
}

{
  const idle = { session: session('A', { isAgentRunning: false, isStreaming: false }), runners: [{ ...runner('A'), running: false }] }
  const old = { id: 'u0', role: 'user', text: '同一句话' }
  const shown = () => withSubmittingMessages(get().messages, get().submittingMessages).map(item => item.id.startsWith('submitting-') ? '占位' : item.id)
  const sendWith = (reply) => { window.yan = { send: async () => reply } }

  sendWith({ ok: true })
  reset({ ...idle, messages: [old] })
  assert.equal(await get().send('同一句话'), true)
  assert.deepEqual(shown(), ['u0', '占位'], '主进程收下后、正式消息到达前，占位必须还在')
  useStore.setState({ messages: [old, { id: 'u1', role: 'user', text: '同一句话（被扩展改写）' }] })
  assert.deepEqual(shown(), ['u0', 'u1'], '正式消息一到就在同一次渲染里顶替占位，文字被改写也一样')
  await new Promise(resolve => setTimeout(resolve, SUBMISSION_HANDOFF_MS + 50))
  assert.equal(get().submittingMessages.length, 0, '到时限后占位必须清掉')

  reset({ ...idle, messages: [old], ensureActivated: async () => { useStore.setState({ messages: [{ ...old, id: 'u0-live' }] }); return true } })
  assert.equal(await get().send('预览里直接发'), true)
  assert.deepEqual(shown(), ['u0-live', '占位'], '激活后旧消息换了 id，不能被当成刚发出的那条')

  const dropsNow = async (name, args, state = {}, reply = { ok: true }) => {
    sendWith(reply)
    reset({ ...idle, messages: [old], ...state })
    await get().send(...args)
    assert.equal(get().submittingMessages.length, 0, `${name}：不会有正式消息，占位立即撤下`)
  }
  await dropsNow('斜杠命令', ['/compact'])
  await dropsNow('排队', ['稍后再做', undefined, 'followUp'])
  await dropsNow('运行中插话', ['插一句'], { session: session('A'), runners: [runner('A')] })
  await dropsNow('发送失败', ['发不出去'], {}, { ok: false, error: 'fixture' })
  record('SUBMISSION_HANDOFF', { holdMs: SUBMISSION_HANDOFF_MS })
}
