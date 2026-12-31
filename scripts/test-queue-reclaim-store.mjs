#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { installStoreGlobals, rendererStoreBundle, sessionSnapshot, storeWindow, sessionImage as image } from './lib/session-test-fixtures.mjs'
import { mkdtemp } from 'node:fs/promises'
import { importTestBundle } from './lib/test-bundle.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const report = { pass: 0, fail: 0 }
function ok(cond, label, detail) {
  if (cond) {
    report.pass += 1
    console.log(`  ✓ ${label}`)
  } else {
    report.fail += 1
    console.error(`  ✗ ${label}${detail === undefined ? '' : ` -> ${detail}`}`)
  }
}

installStoreGlobals()
globalThis.window = storeWindow()

const temp = await mkdtemp(join(tmpdir(), 'yan-queue-reclaim-'))
const { useStore } = await rendererStoreBundle(temp)('src/renderer/src/state/store.ts', 'store.mjs')

const runtimeSnapshot = (sessionId, runId, generation, draft, sessionFile, draftAttachments = []) =>
  sessionSnapshot(sessionId, {
    runId, generation, draft, draftAttachments,
    session: { sessionId, sessionFile, cwd: 'C:/p' },
    queue: { steering: [{ id: 'q1', text: '旧队列' }], followUp: [] }
  })

const coldStart = () =>
  useStore.setState({
    session: null,
    peekedSessionId: null,
    peekedPath: null,
    activeRunnerId: null,
    runners: [],
    sessionRuntimes: {},
    attachments: [],
    queueRestore: null,
    notices: [],
    queue: { steering: [], followUp: [] }
  })

const view = (sessionId, extra = {}) =>
  useStore.setState({
    session: { sessionId, sessionFile: `C:/s/${sessionId}.jsonl`, cwd: 'C:/p' },
    peekedSessionId: sessionId,
    peekedPath: `C:/s/${sessionId}.jsonl`,
    activeRunnerId: `r-${sessionId}`,
    runners: [{ id: `r-${sessionId}`, runId: `r-${sessionId}`, sessionId, sessionFile: `C:/s/${sessionId}.jsonl`, generation: 1 }],
    ...extra
  })

const reclaim = (sessionId, payload = {}) =>
  useStore.getState().applyPush({
    ch: 'queue-reclaimed',
    payload: {
      sessionId,
      steering: ['R3-RECOVER-A：被打断前排队的第一条。'],
      followUp: ['R3-RECOVER-B：被打断前排队的第二条。'],
      ...payload
    }
  })

const noticesText = () => (useStore.getState().notices ?? []).map((n) => n.text)
const reclaimNoticed = (count = 2) => noticesText().some((text) => text.includes(String(count)) && text.includes('排队'))

console.log('\n## 冷启动：会话还没就绪时先留住回填文本，提示照常送达')
{
  coldStart()
  useStore.setState({ sessionRuntimes: { S1: runtimeSnapshot('S1', 'r-S1', 1, '', 'C:/s/S1.jsonl') } })
  reclaim('S1')
  const after = useStore.getState()
  ok(after.queueRestore === null, '当前没有会话时不写进输入框', JSON.stringify(after.queueRestore))
  ok(reclaimNoticed(), '提示一定送达', JSON.stringify(noticesText()))
  ok(!after.sessionRuntimes.S1?.draft, '不写后台会话的草稿缓存（composer 不会读它）', JSON.stringify(after.sessionRuntimes.S1?.draft))

  view('S1')
  const ready = useStore.getState()
  ok(ready.queueRestore === 'R3-RECOVER-A：被打断前排队的第一条。\nR3-RECOVER-B：被打断前排队的第二条。', '会话就绪后文本进输入框', JSON.stringify(ready.queueRestore))
  ok(ready.sessionRuntimes.S1?.queue?.steering?.length === 0, '该会话缓存的旧队列被清掉', JSON.stringify(ready.sessionRuntimes.S1?.queue))
  useStore.getState().consumeQueueRestore()
  useStore.setState({ session: null, peekedSessionId: null, sessionRuntimes: {} })
  ok(useStore.getState().queueRestore === null, '消费后不再重复回填')
}

console.log('\n## 后台会话回填：不覆盖当前会话的输入框')
{
  coldStart()
  useStore.setState({
    session: { sessionId: 'B', sessionFile: 'C:/s/B.jsonl', cwd: 'C:/p' },
    peekedSessionId: 'B',
    peekedPath: 'C:/s/B.jsonl',
    activeRunnerId: 'r-B',
    runners: [{ id: 'r-B', runId: 'r-B', sessionId: 'B', sessionFile: 'C:/s/B.jsonl', generation: 1 }],
    sessionRuntimes: { B: runtimeSnapshot('B', 'r-B', 1, 'B 正在写', 'C:/s/B.jsonl', [image('b1')]) },
    attachments: [image('b1')]
  })
  reclaim('S2', {
    steering: ['S2 的排队'],
    followUp: [],
    items: { steering: [], followUp: [{ id: 'q', text: 'S2 的排队', images: [{ data: 'AAAA', mimeType: 'image/png' }] }] }
  })
  const after = useStore.getState()
  ok(after.queueRestore === null, '当前会话 B 的输入框没被塞东西', JSON.stringify(after.queueRestore))
  ok(after.sessionRuntimes.B?.draft === 'B 正在写', 'B 的草稿缓存没被改写', JSON.stringify(after.sessionRuntimes.B?.draft))
  ok(after.attachments.length === 1 && after.attachments[0].id === 'b1', 'B 的附件没被 S2 的图片污染', JSON.stringify(after.attachments.map((a) => a.id)))
  ok(!(after.sessionRuntimes.S2?.draft ?? '').includes('S2 的排队'), '不写后台会话草稿（留给待激活队列）')
  ok(reclaimNoticed(1), '后台回填仍提示用户', JSON.stringify(noticesText()))

  view('S2')
  const switched = useStore.getState()
  ok(switched.queueRestore === 'S2 的排队', '切到 S2 后回填到输入框', JSON.stringify(switched.queueRestore))
  ok(switched.attachments.some((a) => a.kind === 'image' && a.data === 'AAAA'), 'S2 的排队图片一并回到输入框', JSON.stringify(switched.attachments.map((a) => a.id)))
}

console.log('\n## 当前会话收到回填：直接进输入框，不需要待激活')
{
  coldStart()
  view('S3', { sessionRuntimes: { S3: runtimeSnapshot('S3', 'r-S3', 1, '', 'C:/s/S3.jsonl') } })
  reclaim('S3')
  const after = useStore.getState()
  ok(after.queueRestore === 'R3-RECOVER-A：被打断前排队的第一条。\nR3-RECOVER-B：被打断前排队的第二条。', '同会话直接进 queueRestore', JSON.stringify(after.queueRestore))
  ok(after.queue.steering.length === 0 && after.queue.followUp.length === 0, '当前队列快照清零', JSON.stringify(after.queue))
  ok(reclaimNoticed(), '同会话也提示', JSON.stringify(noticesText()))
}

console.log('\n## 多次推送同一会话：合并且只回填一次')
{
  coldStart()
  reclaim('S4', { steering: ['第一条'], followUp: [] })
  reclaim('S4', { steering: [], followUp: ['第二条'] })
  ok(useStore.getState().queueRestore === null, '会话就绪前仍不写输入框')
  view('S4')
  const after = useStore.getState()
  ok(after.queueRestore === '第一条\n第二条', '顺序与内容都保留', JSON.stringify(after.queueRestore))
  useStore.getState().consumeQueueRestore()
  view('S5')
  view('S4')
  ok(useStore.getState().queueRestore === null, '来回切换不重复回填', JSON.stringify(useStore.getState().queueRestore))
}

console.log('\n## 空回填不打扰：没有排队内容不提示也不写状态')
{
  coldStart()
  useStore.getState().applyPush({ ch: 'queue-reclaimed', payload: { sessionId: 'S6', steering: [], followUp: [] } })
  const after = useStore.getState()
  ok(after.notices.length === 0, '没有内容时不提示', JSON.stringify(noticesText()))
  ok(after.queueRestore === null, '没有内容时不写 queueRestore')
  view('S6')
  ok(useStore.getState().queueRestore === null, '切到该会话也没有假回填')
}

{
  const { requiredSessionActionAgent, planQueueEditOp } = await importTestBundle({
    stdin: { resolveDir: process.cwd(), contents: `
      export { requiredSessionActionAgent } from './src/main/ipc/session-action-target'
      export { planQueueEditOp } from './src/main/queue-edit'
    ` }
  })
  for (const next of ['t1', 't2', 'edited']) {
    coldStart()
    const turn = taskId => ({ id: 'r', runId: 'r', sessionId: 'S', generation: 1, taskId, running: true })
    const queue = taskId => ({ steering: [], followUp: [{ id: taskId, text: taskId }] })
    const refresh = Promise.withResolvers(), started = Promise.withResolvers()
    let current = turn('t1'), live = queue('t1')
    const agent = { getState: () => current }
    const host = { runners: () => ({ statuses: () => [current], agentOf: () => agent }) }
    window.yan = {
      runnerStatuses: () => { started.resolve(); return refresh.promise },
      queueEdit: async (op, owner) => {
        if (!requiredSessionActionAgent(host, owner)) return { ok: false }
        if (next === 'edited') live.followUp[0].text = '改后'
        const plan = planQueueEditOp(live, op)
        if ('error' in plan) return { ok: false }
        live = plan.next
        return { ok: true }
      }
    }
    useStore.setState({ activeRunnerId: 'r', runners: [current], session: current, queue: live })
    const clearing = useStore.getState().applyQueueOp({ op: 'clear' })
    await Promise.race([started.promise, clearing])
    current = turn(next === 'edited' ? 't1' : next)
    live = queue(current.taskId)
    useStore.setState({ session: current, queue: live })
    refresh.resolve([current])
    await clearing
    ok(live.followUp.length === (next === 't1' ? 0 : 1),
      next === 't1' ? '原任务的队列可以清空' : next === 'edited' ? '宿主排队期间已编辑，不能清掉新内容' : '等待运行状态期间已换轮，不能清掉新任务的队列', JSON.stringify(live))
  }
}

{
  const entry = 'src/renderer/src/state/slices/queue-recovery.ts'
  const { holdQueueReclaim, heldQueueReclaims } = await rendererStoreBundle(temp)(entry, 'before-restart.mjs')
  for (const [id, data] of [['small', 'AAAA'], ['large', 'B'.repeat(1_000_000)]]) {
    holdQueueReclaim(id, { text: id, images: [{ data, mimeType: 'image/png' }], idPrefix: id, notice: '' })
  }
  const restarted = await rendererStoreBundle(temp)(entry, 'after-restart.mjs')
  ok(restarted.heldQueueReclaims.get('small')?.images[0]?.data === 'AAAA', '一个会话超限不能清空其他会话落盘的小图')
  ok(restarted.heldQueueReclaims.get('large')?.text === 'large' && heldQueueReclaims.get('large')?.images.length === 1, '超限时仍保留落盘文字和内存中的原图')
  ok(localStorage.getItem('yan.heldQueueReclaims.v1').length <= 1_000_000, '图片回填不超出原有存储预算')
}

console.log(`\n${report.fail === 0 ? 'PASS' : 'FAIL'}: ${report.pass} passed, ${report.fail} failed`)
if (report.fail > 0 || report.pass === 0) process.exitCode = 1
