import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mock } from 'node:test'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { RelayLink } = await compile('src/main/relay-bridge/link.ts')
  mock.method(Math, 'random', () => 0.5)
  const clock = mock.timers
  const hosts = [], probes = [], states = []
  let pongs = true, route = 'normal'
  class Socket extends EventEmitter {
    readyState = 0
    constructor(url) {
      super()
      this.host = url.includes('/v1/host?')
      if (this.host) hosts.push(this)
      else {
        assert.equal(url, 'ws://127.0.0.1/v1/join/test-room')
        probes.push(this)
      }
    }
    addEventListener(...args) { this.on(...args) }
    open() { this.readyState = 1; this.emit('open') }
    close(code = 1000) {
      if (this.readyState === 3) return
      this.readyState = 3
      this.emit('close', { code })
    }
    send(data) {
      if (this.host) {
        if (data === 'ping' && pongs) this.emit('message', { data: 'pong' })
        return
      }
      this.hello = data
      if (route === 'normal') this.deliver(hosts.at(-1))
      if (typeof route === 'number') this.close(route)
    }
    deliver(host) {
      const c = probes.indexOf(this) + 1
      const frame = msg => host.emit('message', { data: JSON.stringify({ ...msg, c }) })
      frame({ t: 'open' }); frame({ t: 'msg', d: this.hello }); frame({ t: 'close' })
    }
  }
  const link = new RelayLink({ url: 'http://127.0.0.1', secret: 'synthetic', roomId: 'test-room', WebSocket: Socket,
    onState: (connected, detail) => states.push({ connected, detail }), onPipe() {} })
  const probe = () => {
    const next = probes.at(-1)
    if (next?.readyState === 0) next.open()
  }
  const tick = ms => { clock.tick(ms); probe() }
  clock.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 })
  try {
    link.start()
    const first = hosts[0]
    first.open()
    ok(!link.connected && !states.some(s => s.connected), '只打开 host 还不能显示已连接')
    probe()
    ok(link.connected && probes[0].readyState === 3, '握手回到本机才上线，立即关闭探测连接')
    for (let i = 0; i < 3456; i++) tick(25000)
    ok(hosts.length === 1 && states.length === 1 && probes.length > 1 && probes.length <= 1153 && !link.pipes.size,
      '正常一天只有一条 host，无重复上线通知或遗留管道')
    route = 4029
    for (let i = 0; i < 6; i++) tick(25000)
    ok(hosts.length === 1 && link.connected, '房间满员不是 host 离线，不抢占现有会话')
    route = 'stall'
    for (let i = 0; i < 4; i++) tick(25000)
    ok(!link.connected && hosts.length === 1, 'join 停顿不报在线，也不凭超时反抢房间')
    const stale = probes.at(-1)
    first.close(1006); tick(2000)
    const second = hosts.at(-1)
    second.open(); probe()
    stale.emit('close', { code: 4004 }); stale.deliver(first)
    first.emit('close', { code: 4001 })
    ok(!link.connected && second.readyState === 1 && !link.retry, '断网换网后旧探测与旧 host 的晚关闭不影响新连接')
    route = 'normal'
    tick(25000)
    ok(link.connected && hosts.length === 2, '换网后恢复可达')
    pongs = false
    for (let i = 0; i < 4; i++) tick(25000)
    ok(!link.connected && second.readyState === 3, '换网半开、无 pong 时原有心跳仍生效')
    tick(3999)
    assert.equal(hosts.length, 2, '验证恢复后没收到新的 pong，不提前清零退避')
    tick(1); pongs = true
    route = 4004
    for (const delay of [8, 16, 32, 60, 60]) {
      const count = hosts.length
      hosts.at(-1).open(); probe()
      assert.equal(link.connected, false)
      tick(delay * 1000 - 1)
      assert.equal(hosts.length, count, `不可达至少退避 ${delay}s`)
      tick(1)
      assert.equal(hosts.length, count + 1)
    }
    ok(true, '持续 4004 不因 pong 清零退避，封顶 60 秒')
    const last = hosts.at(-1)
    last.open(); probe()
    const count = hosts.length
    last.close(4001)
    for (let i = 0; i < 8; i++) tick(25000)
    ok(hosts.length === count && !link.retry && !link.connected && /顶替|replaced/.test(states.at(-1).detail), '重试等待中收到 4001 永久让位')
    link.stop()
    link.start(); hosts.at(-1).open(); probe()
    route = 'other-host'
    tick(60000)
    tick(15000)
    ok(hosts.length === count + 1 && !link.connected, '退避期间已有别的 host 接管，二次加入不再返回 4004 就不能抢占')
    route = 'normal'
    tick(25000)
    ok(link.connected, '后续校验回到本机时恢复状态')
    tick(25000)
    const sleeping = hosts.at(-1)
    clock.setTime(Date.now() + 600000)
    tick(25000)
    tick(2000)
    sleeping.emit('close', { code: 1006 })
    hosts.at(-1).open(); probe()
    ok(hosts.length === count + 2 && link.connected && !link.retry, '休眠唤醒只有一次重建，旧 host 迟到关闭不重复拨号')
    link.stop()
    link.start(); hosts.at(-1).open()
    const pending = probes.at(-1)
    link.stop()
    assert.equal(pending.readyState, 3, '停用时立刻关掉未完成的自检')
    pending.emit('close', { code: 4004 }); tick(120000)
    ok(pending.readyState === 3 && !link.retry && hosts.length === count + 3, '关闭时取消未完成的自检及其重试')
  } finally { link.stop(); clock.reset() }
})
