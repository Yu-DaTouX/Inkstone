import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _, { compileInline }) => {
  const { RemoteEventStream, RelayTunnel, RelayError, RemoteRefresh } = await compileInline(`
    export { RemoteRefresh } from './src/web-remote/src/api/refresh'
    export { RemoteEventStream } from './src/web-remote/src/api/client'
    export { RelayTunnel, RelayError } from './src/web-remote/src/api/tunnel'
  `, { alias: { '@shared': `${process.cwd()}/src/shared` } })
  const refresh = new RemoteRefresh()
  for (let seq = 1; seq <= 10000; seq++) {
    refresh.accept({ channel: 'msg-add', seq, payload: { id: 'message-' + seq, role: 'user' } }, 's')
    if (seq % 100 === 0) refresh.beginHistory('s')(seq)
  }
  ok(!refresh.ledger.liveWrites.size, '已按序号对账的历史不再持有全部实时消息 ID')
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
  const make = () => new RemoteEventStream(connection, {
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
    assert.deepEqual(probes, ['wake', undefined])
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
    const flapping = make()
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
