import './lib/test-isolate.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const { RelayBridge } = await compile('src/main/relay-bridge/index.ts')
  const hosts = new Set()
  class Socket {
    constructor(url) { this.url = url; hosts.add(this) }
    addEventListener() {}
    close() { hosts.delete(this) }
  }
  const dir = await tempDir()
  const bridge = new RelayBridge(dir, { WebSocket: Socket, target: () => null })
  const config = { enabled: true, url: 'http://127.0.0.1' }
  try {
    await bridge.prepare()
    await bridge.apply(config)
    await bridge.apply(config)
    ok(hosts.size === 1, '串行重复设置复用同一条 host')
    await bridge.apply(undefined)
    const started = bridge.apply(config)
    await bridge.apply(undefined)
    await started
    const afterDisable = hosts.size
    await bridge.apply(undefined)
    await Promise.all([bridge.apply(config), bridge.apply(config)])
    const afterStart = hosts.size
    bridge.stop()
    const afterStop = hosts.size
    await bridge.apply(config)
    const rotating = bridge.resetIdentity()
    bridge.stop()
    await rotating
    const afterReset = hosts.size
    bridge.stop()
    ok(afterDisable === 0 && afterStart === 1 && !afterStop, '启动途中停用、并发启动和停止不留游离 host', `停用后 ${afterDisable}，并发 ${afterStart}，停止后 ${afterStop}，身份重置后 ${afterReset}`)
    ok(!afterReset, '重置身份完成时不恢复已停止的桥')
    await bridge.apply(config)
    const previous = [...hosts][0].url
    await Promise.all([bridge.resetIdentity(), bridge.apply(config)])
    ok(hosts.size === 1 && [...hosts][0].url !== previous, '换钥过程中重新启用，只连接新身份的房间')
    await bridge.apply(undefined)
    const closing = bridge.apply(config)
    bridge.stop()
    await closing
    ok(!hosts.size, '异步取完身份不能复活已停止的桥')
  } finally { bridge.stop() }
})
