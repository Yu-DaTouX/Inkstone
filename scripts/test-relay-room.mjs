import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mock } from 'node:test'
import { WebSocketServer } from 'ws'
import { setTimeout as pause } from 'node:timers/promises'
import { runSuite } from './lib/test-suite.mjs'

// 模拟旧中继同步关闭旧 host 时误删登记；被删的连接仍能回答心跳。
await runSuite(import.meta.url, async (ok, _, { compileInline, tempDir }) => {
  const { RelayBridge, roomIdFor } = await compileInline(`
    export { RelayBridge } from './src/main/relay-bridge'
    export { roomIdFor } from './src/main/relay-bridge/store'
  `)
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(relay, 'listening')
  const url = `ws://127.0.0.1:${relay.address().port}`
  const hosts = [], joins = []
  let registered, room, pongs = 0, next = 0
  relay.on('connection', async (ws, req) => {
    const address = new URL(req.url, url)
    if (address.pathname === '/v1/host') {
      room = await roomIdFor(address.searchParams.get('key'))
      hosts.push(ws)
      const previous = registered
      previous?.close(4001, 'replaced')
      registered = previous ? undefined : ws
      ws.on('close', () => { if (registered === ws) registered = undefined })
      ws.on('message', data => {
        if (String(data) === 'ping') { pongs++; ws.send('pong') }
      })
      return
    }
    joins.push(address.pathname)
    const host = registered
    if (!host || address.pathname !== '/v1/join/' + room) return ws.close(4004, 'offline')
    const c = ++next
    host.send(JSON.stringify({ t: 'open', c }))
    ws.on('message', data => {
      if (host.readyState === 1) host.send(JSON.stringify({ t: 'msg', c, d: String(data) }))
    })
    ws.on('close', () => { if (host.readyState === 1) host.send(JSON.stringify({ t: 'close', c })) })
  })
  const dir = await tempDir()
  const options = { target: () => null }
  const first = new RelayBridge(dir, options), second = new RelayBridge(dir, options)
  const settings = { enabled: true, url }
  mock.method(Math, 'random', () => 0.5)
  const clock = mock.timers
  const until = async (condition, reason) => {
    const deadline = performance.now() + 3000
    while (!condition()) {
      assert.ok(performance.now() < deadline, reason)
      await pause(2)
    }
  }
  try {
    await first.prepare()
    clock.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.now() })
    await first.apply(settings)
    await until(() => first.links.get(url).link.connected, '首个 host 上线')
    await second.apply(settings)
    await until(() => hosts.length === 2 && !first.links.get(url).link.connected, '重启后旧 host 被替换')
    await until(() => second.links.get(url).link.retry, '新 host 从 join 的 4004 发现登记丢失')
    ok(!(await second.status()).connected && /顶替|replaced/.test((await first.status()).detail), '立即重启后不报假在线，旧 host 保留 4001 说明')
    clock.tick(2000)
    await until(() => second.links.get(url).link.connected, '自动恢复登记')
    ok(hosts.length === 3 && registered === hosts[2] && joins.every(path => path === '/v1/join/' + room), '仅新 host 重登，房间与配对协议一致')
    await until(() => relay.clients.size === 1 && !second.links.get(url).link.pipes.size, '探测连接清理')
    ok((await second.status()).clients.length === 0, '探测没有配对、登记设备或留下管道')
    // 先让服务端丢掉登记，再推进主机时钟。WebSocket 的 I/O 和测试看门狗继续走真实事件循环。
    registered = undefined
    for (let i = 0; i < 3; i++) {
      clock.tick(25000)
      await until(() => pongs > i || !second.links.get(url).link.connected, '等待心跳')
      if (!second.links.get(url).link.connected) break
    }
    await until(() => !second.links.get(url).link.connected, '持续有 pong 也要复查 join')
    ok(pongs > 0 && !(await second.status()).connected, '有 pong 但登记消失，设置不再显示已连接')
    clock.tick(2000)
    await until(() => second.links.get(url).link.connected, '运行中丢失登记后自动重建')
    ok(hosts.length === 4 && registered === hosts[3] && !first.links.get(url).link.connected, '原 host 不反抢，只有当前 host 恢复')
  } finally {
    clock.reset()
    first.stop(); second.stop()
    for (const ws of relay.clients) ws.terminate()
    await new Promise(done => relay.close(done))
  }
})
