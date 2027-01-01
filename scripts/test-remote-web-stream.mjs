import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _, { compileInline }) => {
  const { RemoteEventStream, RelayTunnel, RelayError, RemoteRefresh, mergeHistoryTail } = await compileInline(`
    export { RemoteRefresh, mergeHistoryTail } from './src/web-remote/src/api/refresh'
    export { RemoteEventStream } from './src/web-remote/src/api/client'
    export { RelayTunnel, RelayError } from './src/web-remote/src/api/tunnel'
  `, { alias: { '@shared': `${process.cwd()}/src/shared` } })
  const refresh = new RemoteRefresh()
  for (let seq = 1; seq <= 10000; seq++) {
    refresh.accept({ channel: 'msg-add', seq, payload: { id: 'message-' + seq, role: 'user' } }, 's')
    if (seq % 100 === 0) refresh.beginHistory('s')(seq)
  }
  ok(!refresh.ledger.liveWrites.size, '已按序号对账的历史不再持有全部实时消息 ID')
  {
    // 已覆盖的脱敏消息回放不重复触发历史重读；无游标、换会话、新序号、todos/queue 仍照常触发
    const r = new RemoteRefresh()
    let reads = 0
    const onInvalidate = scope => { assert.equal(scope, 'history'); reads++ }
    assert.equal(r.accept({ channel: 'msg-add', seq: 1, payload: { sessionId: 's' } }, 's', onInvalidate), false)
    assert.equal(reads, 1, '无游标时脱敏消息应触发历史重读')
    r.beginHistory('s')(1000)
    reads = 0
    for (let seq = 1; seq <= 100; seq++) {
      const ch = ['msg-add', 'msg-update', 'tool'][seq % 3]
      assert.equal(r.accept({ channel: ch, seq, payload: { sessionId: 's' } }, 's', onInvalidate), false)
    }
    assert.equal(reads, 0, '历史游标已覆盖的脱敏实时事件不应再触发重读')
    assert.equal(r.accept({ channel: 'msg-add', seq: 999, payload: { sessionId: 'other' } }, 'other', onInvalidate), false)
    assert.equal(r.accept({ channel: 'tool', seq: 1001, payload: { sessionId: 's' } }, 's', onInvalidate), false)
    assert.equal(r.accept({ channel: 'todos', seq: 500, payload: { sessionId: 's' } }, 's', onInvalidate), false)
    assert.equal(r.accept({ channel: 'queue', seq: 501, payload: { sessionId: 's' } }, 's', onInvalidate), false)
    assert.equal(reads, 4, '换会话、新序号及脱敏 todos/queue 仍须触发重读')
    assert.equal(r.accept({ channel: 'todos', seq: 502, payload: [] }, null, () => { throw new Error('unexpected') }), false)
    ok(true, '游标去重先于脱敏重读，且不漏掉无游标/换会话/todos/queue')
  }
  {
    // 分支切换复用位置 id 但 entryId 变化时不拼接旧分支前缀；缺失 entryId（旧电脑端）保持拼接
    const prev = {
      messages: [
        { id: '1', role: 'user', text: '旧分支前缀', entryId: 'e1' },
        { id: '2', role: 'assistant', text: '旧分支消息', entryId: 'e2-old' }
      ],
      hasMore: true,
      nextBefore: '1'
    }
    const switched = mergeHistoryTail(prev, {
      messages: [{ id: '2', role: 'assistant', text: '新分支消息', entryId: 'e2-new' }],
      hasMore: true,
      nextBefore: '2'
    }, refresh.ledger)
    assert.deepEqual(switched.messages.map(m => m.id), ['2'], 'entryId 变化时不能拼接旧分支前缀')
    assert.equal(switched.nextBefore, '2')
    assert.equal(switched.hasMore, true)

    const sameEntry = mergeHistoryTail(prev, {
      messages: [{ id: '2', role: 'assistant', text: '更新正文', entryId: 'e2-old' }, { id: '3', role: 'user', text: '新消息', entryId: 'e3' }],
      hasMore: true,
      nextBefore: '2'
    }, refresh.ledger)
    assert.deepEqual(sameEntry.messages.map(m => m.id), ['1', '2', '3'], 'entryId 一致时保留旧页前缀')
    assert.equal(sameEntry.nextBefore, '1')

    const legacy = mergeHistoryTail(
      { messages: [{ id: '1', role: 'user', text: '旧页' }, { id: '2', role: 'assistant', text: '重叠' }], hasMore: true, nextBefore: '1' },
      { messages: [{ id: '2', role: 'assistant', text: '重叠更新' }, { id: '3', role: 'user', text: '新增' }], hasMore: true, nextBefore: '2' },
      refresh.ledger
    )
    assert.deepEqual(legacy.messages.map(m => m.id), ['1', '2', '3'], '旧电脑端缺失 entryId 时仍按 id 拼接')
    assert.equal(legacy.nextBefore, '1')
    ok(true, 'mergeHistoryTail 校验 entryId 分支替换并兼容缺失 entryId')
  }
  const clock = mock.timers
  const connection = { relay: { join: 'ws://127.0.0.1' } }
  const tunnel = RelayTunnel.for(connection.relay)
  const active = new Set(), events = [], probes = []
  let opens = 0, resets = 0, denied = 0, current
  tunnel.stream = (path, headers, h) => {
    opens++
    current = { ...h, path, end(error) { if (active.delete(h)) h.onEnd(error) } }
    active.add(h)
    return current.end
  }
  tunnel.reset = () => resets++
  tunnel.checkNetwork = reason => probes.push(reason)
  const make = (active = false) => new RemoteEventStream(connection, {
    isActive: () => active,
    onState: () => {}, onUnauthorized: () => denied++,
    onEvent: e => events.push(e.payload), onResync: e => events.push(e.reason)
  })
  const data = (seq, payload) => `data: ${JSON.stringify({ seq, payload })}\n\n`
  const ready = (streamId, latestSeq) => current.onChunk(`event: ready\ndata: ${JSON.stringify({ streamId, latestSeq })}\n\n`)
  clock.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 })
  try {
    let snapshots = 0
    const changed = seq => refresh.accept({ channel: 'sessions-changed', seq, payload: {} }, null, scope => {
      assert.equal(scope, 'sessions')
      snapshots++
    })
    for (let seq = 1; seq <= 100; seq++) changed(seq)
    clock.tick(250)
    assert.equal(snapshots, 1, '重连补发的一批目录变更只重读一次，不能挤满隧道')
    changed(101)
    refresh.reset()
    clock.tick(250)
    assert.equal(snapshots, 1, '切换连接后不再向旧电脑读取目录')

    // 脱敏 session-title 合并重读目录；完整 title 透传；快照重放保留 turn-settled / session-seen 且排除 agent-error
    let titleSnapshots = 0
    const titleRefresh = new RemoteRefresh()
    assert.equal(titleRefresh.accept({ channel: 'session-title', seq: 1, payload: { sessionId: 's1' } }, 's1', scope => {
      assert.equal(scope, 'sessions')
      titleSnapshots++
    }), false)
    assert.equal(titleRefresh.accept({ channel: 'session-title', seq: 2, payload: { sessionId: 's1', title: '  ' } }, 's1', () => { titleSnapshots++ }), false)
    clock.tick(250)
    assert.equal(titleSnapshots, 1, '脱敏或空白标题合并刷新目录')
    assert.equal(titleRefresh.accept({ channel: 'session-title', seq: 3, payload: { sessionId: 's1', title: '新标题' } }, 's1', () => {
      throw new Error('完整标题不应重读目录')
    }), true)
    const finishSnap = titleRefresh.beginSnapshot()
    const finishHist = titleRefresh.beginHistory('s1')
    titleRefresh.accept({ channel: 'agent-error', seq: 4, payload: { sessionId: 's1' } }, 's1')
    titleRefresh.accept({ channel: 'turn-settled', seq: 5, payload: { sessionId: 's1', outcome: 'completed' } }, 's1')
    titleRefresh.accept({ channel: 'session-seen', seq: 6, payload: { sessionId: 's1' } }, 's1')
    assert.deepEqual(finishSnap().map(e => e.channel), ['turn-settled', 'session-seen'], '快照期间按序缓存 turn-settled 与 session-seen，不含 agent-error')
    assert.deepEqual(finishHist(7).map(e => e.channel), ['session-seen'], '历史期间缓存 session-seen')
    ok(true, '脱敏标题刷新目录，快照与历史正确缓存完成/已读事件')
    const stream = make()
    stream.start(); current.onStart(200); ready('a', 0)
    current.onChunk(data(1, '甲') + data(2, '乙').slice(0, -1))
    current.end(); stream.networkChanged(); current.onStart(200); ready('a', 3)
    assert.match(current.path, /since=1$/)
    current.onChunk(data(1, '甲') + data(2, '乙') + data(3, '丙'))
    assert.deepEqual(events, ['甲', '乙', '丙'])
    current.onChunk(data(5, '戊') + data(4, '丁'))
    ready('b', 9); current.onChunk(data(9, '旧') + data(10, '新'))
    assert.deepEqual(events.slice(3), ['buffer_overflow', 'server_restarted', '新'])
    ok(active.size === 1, '半截事件按游标重读，重复不追加，乱序和重启补快照')
    stream.wake(); stream.networkChanged()
    assert.deepEqual(probes, ['wake', 'network-change'])
    clock.setTime(Date.now() + 120000)
    stream.wake(); stream.wake()
    ok(resets === 1 && active.size === 1 && current.path.endsWith('since=10'), '冻结两分钟后只重建一次，保留游标')
    stream.stop()

    const gap = make()
    gap.start(); current.onStart(200); ready('c', 0)
    current.onChunk(data(2, '漏掉第一条'))
    ok(events.at(-1) === 'buffer_overflow', '从零游标开始的第一次跳号也要补快照')
    ready('down', 0)
    current.onChunk('event: resync\ndata: {"reason":"server_restarted","latestSeq":0}\n\n' + data(1, '从头开始'))
    assert.deepEqual(events.slice(-2), ['server_restarted', '从头开始'])
    gap.stop()
    const busy = make(true)
    const before = probes.length
    busy.start(); current.onStart(200)
    clock.tick(9900); current.onChunk(': heartbeat\n\n')
    clock.tick(9900)
    assert.equal(probes.length, before)
    clock.tick(100)
    assert.equal(probes.at(-1), 'idle')
    assert.equal(active.size, 1)
    for (const delay of [1, 2, 4, 5, 5]) {
      current.end(new Error('offline'))
      clock.tick(delay * 1000 - 1)
      assert.equal(active.size, 0)
      clock.tick(1)
      assert.equal(active.size, 1)
    }
    busy.stop()
    const flapping = make(true)
    flapping.start()
    for (const delay of [1, 2, 4, 8, 16, 30, 30]) {
      current.onStart(200); ready('a', 0); current.end()
      clock.tick(delay * 1000 - 1)
      assert.equal(active.size, 0, `短连接应退避 ${delay}s`)
      clock.tick(1)
      assert.equal(active.size, 1)
    }
    current.end(); flapping.networkChanged(); flapping.wake()
    ok(active.size === 1, '恢复网络打断长退避，仅订阅一次')
    current.onStart(200); clock.tick(30000); current.onChunk(': heartbeat\n\n'); current.end()
    clock.tick(1000)
    ok(active.size === 1, '稳定后恢复短退避')
    flapping.stop()

    for (const status of [401, 0]) {
      const unauthorized = make()
      unauthorized.start()
      if (status) current.onStart(status)
      else current.end(new RelayError('denied', true))
      ok(!unauthorized.watchdog && !unauthorized.retryTimer && !active.size, '拒绝访问立即清理订阅和看门狗：' + status)
    }
    assert.equal(denied, 2)
    const long = make()
    long.start(); long.start()
    assert.equal(active.size, 1, '重复启动不会增加订阅')
    for (let i = 0; i < 1000; i++) {
      current.onStart(200); current.end(); long.wake()
      assert.equal(active.size, 1)
    }
    long.stop()
    const count = opens
    clock.tick(120000)
    ok(opens === count && !active.size && !long.watchdog && !long.retryTimer, '千次重连后无残余订阅或定时重试')
  } finally { clock.reset(); RelayTunnel.closeAll() }
})
