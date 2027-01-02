import './lib/test-isolate.mjs'
import { mock } from 'node:test'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _, { compileInline }) => {
  const { RemoteReconnect, retryDelay, RelayError } = await compileInline(`
    export * from './src/main/remote-reconnect'
    export { RelayError } from './src/shared/remote-tunnel-client'
  `)
  ok(retryDelay(5000, 0) === 4000 && retryDelay(5000, 1) === 6000 && retryDelay(60000, 1) === 60000, '重试带抖动，不超过一分钟')
  const clock = mock.timers
  mock.method(Math, 'random', () => 0.5)
  clock.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const dialed = [], states = [], probes = []
  let fail = true, denied = false
  const tunnel = {
    connected: false,
    async connect() {
      dialed.push(Date.now())
      if (fail) throw new RelayError('offline', denied)
      this.connected = true
    },
    checkNetwork(reason) { probes.push(reason) },
    request() { throw new Error('不得重放请求') }
  }
  const tick = async ms => { clock.tick(ms); await Promise.resolve() }
  const recovery = new RemoteReconnect(tunnel, state => states.push(state))
  try {
    recovery.offline()
    for (const seconds of [5, 10, 20, 40, 60, 60]) {
      const n = dialed.length
      await tick(seconds * 1000 - 1)
      if (dialed.length !== n) throw Error('early retry')
      await tick(1)
      ok(dialed.length === n + 1, `${seconds}s 退避`)
    }
    fail = false
    recovery.probe('wake'); await tick(0)
    recovery.probe('network-change')
    ok(states.at(-1) === 'online' && probes.join() === 'wake,network-change', '唤醒立即握手，在线换网只探活')
    tunnel.connected = false
    fail = true
    recovery.offline(); await tick(5000)
    ok(states.at(-1) === 'offline', '连上后复位退避')
    denied = true
    recovery.probe('network-change'); await tick(0)
    const last = dialed.length
    recovery.probe('wake'); await tick(120000)
    ok(states.at(-1) === 'revoked' && last === dialed.length, '已撤销的不因换网、定时器或唤醒重试')
    const removed = new RemoteReconnect(tunnel, () => { throw Error('late update') })
    removed.offline(); removed.stop(); await tick(120000)
    ok(dialed.length === last, '移除或退出后取消重试')
  } finally { recovery.stop(); clock.reset(); mock.restoreAll() }
})
