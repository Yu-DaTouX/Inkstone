import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  runPushRoutingTests(ok, await compile('src/renderer/src/state/push-routing.ts', { platform: 'neutral' }))
})

export function runPushRoutingTests(ok, { routePush, viewingSessionId }) {
  const runtimeA = { sessionId: 'session-a', runId: 'r1', projectId: 'p', generation: 2 }
  const base = {
    runners: [{ id: 'r1', runId: 'r1', generation: 2 }],
    activeRunnerId: 'r1',
    sessionRuntimes: {},
    peekedSessionId: null,
    session: { sessionId: 'session-a' }
  }
  const msg = (runtime) => ({ ch: 'msg-add', runtime, payload: { id: 'm1', role: 'assistant', text: 'x' } })

  const delta = { ch: 'msg-update', runtime: runtimeA, payload: { id: 'm1', patch: { textDelta: 'x' } } }
  const deferred = routePush({ ...base, get sessionRuntimes() { throw Error('不应提前归约') } }, delta)
  ok(deferred.project && deferred.patch && !deferred.patch.sessionRuntimes, '增量仍通过归属判断，运行时归约留给帧末')
  const own = routePush(base, msg(runtimeA))
  ok(own.project === true && !!own.patch?.sessionRuntimes?.['session-a'], '当前实例、当前会话的推送：写缓存并投影到视图')

  const stale = routePush(base, msg({ ...runtimeA, generation: 1 }))
  ok(stale.project === false && stale.patch === null, '比当前运行实例更旧的代次直接丢弃')

  const background = routePush(base, msg({ sessionId: 'session-b', runId: 'r2', projectId: 'p', generation: 1 }))
  ok(background.project === false && !!background.patch?.sessionRuntimes?.['session-b'], '后台实例的推送只进缓存，不改当前视图')

  const reused = routePush({ ...base, peekedSessionId: 'session-new' }, msg(runtimeA))
  ok(reused.project === false && !!reused.patch?.sessionRuntimes, '实例被复用到新会话时，旧会话迟到的帧只进缓存')

  const first = routePush({ ...base, activeRunnerId: null, runners: [] }, msg(runtimeA))
  ok(first.project === true && first.patch?.activeRunnerId === 'r1', '还没对齐身份时以第一条推送的实例为当前视图')

  const file = 'C:\\Users\\me\\.pi\\sessions\\a.jsonl'
  const unsaved = { ...base, runners: [{ id: 'r1', runId: 'r1', generation: 3 }], session: { sessionId: 'session-a', sessionFile: file } }
  const reloaded = { ch: 'state', runtime: { sessionId: 'session-a2', runId: 'r1', projectId: 'p', generation: 3 }, payload: { sessionId: 'session-a2', sessionFile: file.replace(/\\/g, '/').toUpperCase() } }
  ok(routePush(unsaved, reloaded).project === true, '当前实例刷新后同一路径的空会话换了 id：状态推送投影到视图，视图跟着换')
  ok(routePush({ ...unsaved, activeRunnerId: 'r2' }, reloaded).project === false, '不是当前实例的同路径推送不接管视图')
  ok(routePush({ ...unsaved, peekedSessionId: 'session-a' }, reloaded).project === false, '正在 peek 时不按路径接管')
  ok(routePush(unsaved, { ...reloaded, payload: { ...reloaded.payload, sessionFile: 'C:/other.jsonl' } }).project === false, '路径不同的新会话不接管视图')
  ok(routePush(unsaved, { ch: 'msg-add', runtime: reloaded.runtime, payload: { id: 'm1', role: 'assistant', text: 'x' } }).project === false, '只有状态推送能按路径接管，其它推送等视图换好后再投影')

  const global = routePush(base, { ch: 'runners', payload: [] })
  ok(global.project === true && global.patch === null, '不带身份的全局推送直接投影')

  ok(viewingSessionId({ peekedSessionId: 'peek', session: { sessionId: 'a' } }) === 'peek', '正在看的会话优先取待确认的 peek')
  ok(viewingSessionId({ peekedSessionId: null, session: { sessionId: 'a' } }) === 'a', '没有 peek 时取已确认的会话')
}
