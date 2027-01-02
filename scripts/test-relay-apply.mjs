import './lib/test-isolate.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const { RelayBridge } = await compile('src/main/relay-bridge/index.ts')
  const { relayBackups } = await compile('src/shared/relay-addresses.ts')
  const backups = relayBackups('https://one.test', ['wss://ONE.test/', 'bad', ' https://two.test ', 'https://two.test/', 'https://three.test', 'https://four.test', 'https://five.test'])
  ok(backups.join() === 'https://two.test,https://three.test,https://four.test', '清洗备用地址：去重、排除主站和非法地址、限制三条')
  const hosts = new Set()
  class Socket {
    constructor(url) { this.url = url; hosts.add(this) }
    addEventListener() {}
    close() { hosts.delete(this) }
  }
  const dir = await tempDir()
  const bridge = new RelayBridge(dir, { WebSocket: Socket, target: () => null, startYanPairing: () => ({ code: 'fixture', expiresAt: Date.now() + 1000 }) })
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
    const multi = { ...config, backups }
    await Promise.all([bridge.apply(multi), bridge.apply(multi)])
    const keys = () => [...hosts].map(socket => new URL(socket.url).searchParams.get('key'))
    await bridge.resetIdentity()
    ok(bridge.key === await bridge.store.hostKey(), '启用多中继时重置身份后直连也使用新主机密钥')
    const before = keys()
    ok(before.length === 4 && new Set(before).size === 4 && before.every(key => /^[a-zA-Z0-9_-]{32}$/.test(key)) &&
      before[0] === await bridge.store.secret(), '并发启动四条线路，主密钥不变，备用密钥各自独立')
    const payload = JSON.parse(Buffer.from((await bridge.pairLink('phone')).link.split('#p=')[1], 'base64url'))
    const { roomIdFor } = await compile('src/main/relay-bridge/store.ts')
    const rooms = await Promise.all(before.map(roomIdFor))
    ok(payload.v === 2 && [payload.r, ...payload.b].every((url, i) => url.endsWith('/v1/join/' + rooms[i])) && payload.b.length === 3, '配对载荷与各中继实际房间一致')
    bridge.links.get(backups[0]).link.connected = true
    const status = await bridge.status()
    ok(status.connected && status.routes.length === 4 && !status.routes[0].connected && status.routes[1].connected, '只有备用在线时汇总仍在线')
    await Promise.all([bridge.resetIdentity(), bridge.apply(multi)])
    ok(hosts.size === 4 && keys().every(key => !before.includes(key)), '重置与启动并发时全部换钥且无旧连接')
    await bridge.apply(undefined)
    ok(!hosts.size, '停用关闭所有线路')
    const closing = bridge.apply(multi)
    bridge.stop()
    await closing
    ok(!hosts.size, '异步取完身份不能复活已停止的桥')
  } finally { bridge.stop() }
})
