import './lib/test-isolate.mjs'
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 「控制其他电脑」：本机砚打开网页版控制窗口，经主进程代开的加密隧道连到另一台电脑上的砚。
// 这里在同一台机器上起两端：被控端监听 127.0.0.2（模拟 Tailscale / Radmin 地址），
// 控制端走 preload 的 MessagePort 桥 → 主进程 ws 客户端，全程不开浏览器

const electronStub = testModulePlugin('electron-stub', {
  namespace: 'electron-stub',
  imports: [[/^electron$/, 'electron']],
  load: () => ({
    contents: [
      'export const nativeImage = {}',
      'export const safeStorage = { isEncryptionAvailable: () => false }',
      "export const app = { getPath: () => process.env.TEMP || '.', getAppPath: () => '.', isPackaged: false, on() {} }",
      'export const BrowserWindow = class {}',
      'export const MessageChannelMain = class {}',
      'export const Notification = class { static isSupported() { return false } }',
      'export const ipcMain = { on() {}, handle() {} }',
      'export const session = { fromPartition() { return {} } }',
      'export const shell = { openExternal() {} }',
      'export const ipcRenderer = globalThis.__remoteControlIpc',
      'export const contextBridge = { exposeInMainWorld(key, value) { globalThis[key] = value; globalThis.window = globalThis } }',
      'export default {}'
    ].join('\n'),
    loader: 'js'
  })
})

const freePort = () => new Promise((resolve) => {
  const s = createServer()
  s.listen(0, '127.0.0.2', () => { const { port } = s.address(); s.close(() => resolve(port)) })
})

// 主进程拿到的是 MessagePortMain（事件带 data），Node 的 MessagePort 直接给值，包一层
const mainPort = (port) => ({
  postMessage: (message) => port.postMessage(message),
  on(event, listener) {
    if (event === 'message') port.on('message', (data) => listener({ data }))
    else port.on(event, listener)
    return this
  },
  start: () => port.start(),
  close: () => port.close()
})

await runSuite(import.meta.url, async (ok, compile) => {
  // 被控端要用 ws 等 CommonJS 依赖，得落盘后再导入
  const S = await compile(null, {
    stdin: {
      contents: `
        export * from './src/shared/remote-control'
        export { remoteControlAssetPath, remoteControlCsp } from './src/main/remote-control-window'
        export { createRemoteControlSockets } from './src/main/remote-control-socket'
        export { RemoteAccess } from './src/main/remote-access'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    plugins: [electronStub]
  })

  // 1. 地址白名单：直连只认隧道路径，其它只放行 wss 中继
  ok(S.remoteControlSocketUrlAllowed('ws://100.64.0.9:37892/remote/v1/tunnel'), 'Tailscale 直连隧道地址放行')
  ok(S.remoteControlSocketUrlAllowed('ws://26.10.0.3:37892/remote/v1/tunnel'), 'Radmin 直连隧道地址放行')
  ok(S.remoteControlSocketUrlAllowed('wss://relay.example/v1/join/abc'), 'wss 中继地址放行')
  ok(!S.remoteControlSocketUrlAllowed('ws://100.64.0.9:37892/remote/v1/events'), '明文 ws 的其它路径拒绝')
  ok(!S.remoteControlSocketUrlAllowed('ws://100.64.0.9:37892/remote/v1/tunnel?x=1'), '隧道路径带查询串拒绝')
  ok(!S.remoteControlSocketUrlAllowed('http://100.64.0.9:37892/remote/v1/tunnel'), '非 WebSocket 协议拒绝')
  ok(!S.remoteControlSocketUrlAllowed('wss://user:pw@relay.example/x'), '带账号密码的地址拒绝')
  ok(!S.remoteControlSocketUrlAllowed(42) && !S.remoteControlSocketUrlAllowed('not a url'), '非字符串和坏地址拒绝')

  // 2. 防火墙命令只放行监听地址和端口，来源限定虚拟网段
  const ts = S.remoteFirewallCommand({ host: '100.101.102.103', port: 37892 })
  ok(ts?.includes('localip=100.101.102.103') && ts.includes('localport=37892') && ts.includes('remoteip=100.64.0.0/10'), 'Tailscale 地址生成限定网段的防火墙命令')
  ok(S.remoteFirewallCommand({ host: '26.1.2.3', port: 37892 })?.includes('remoteip=26.0.0.0/8'), 'Radmin 地址限定 26.0.0.0/8')
  ok(S.remoteFirewallCommand({ host: '192.168.1.5', port: 37892 })?.includes('remoteip=LocalSubnet'), '局域网地址限定本地子网')
  ok(S.remoteFirewallCommand({ host: '127.0.0.1', port: 37892 }) === null, '只监听本机时不给防火墙命令')
  ok(S.remoteFirewallCommand({ host: '100.64.0.1', port: 37892, program: 'C:\\a"b.exe' }) === null, '程序路径带引号时不生成命令')
  ok(S.remoteFirewallCommand({ host: '999.1.1.1', port: 37892 }) === null && S.remoteFirewallCommand({ host: '100.64.0.1', port: 0 }) === null, '坏地址和坏端口不生成命令')

  // 3. 控制窗口的本地文件和 CSP
  const root = join(process.cwd(), 'out', 'remote-web')
  ok(S.remoteControlAssetPath(root, 'inkstone-remote://app/assets/a.js') === join(root, 'assets', 'a.js'), '自家协议下的资源映射到网页版目录')
  const dotted = S.remoteControlAssetPath(root, 'inkstone-remote://app/%2e%2e/secret.txt')
  ok(dotted === null || dotted.startsWith(root + (root.endsWith(sep) ? '' : sep)), '编码的 .. 被规范化后仍留在网页版目录内', dotted)
  ok(S.remoteControlAssetPath(root, 'inkstone-remote://app/a%2f..%2f..%2fsecret.txt') === null, '编码斜杠拼出的路径穿越被拒绝')
  ok(S.remoteControlAssetPath(root, 'inkstone-remote://app/a%5c..%5c..%5csecret') === null, '反斜杠路径被拒绝')
  ok(S.remoteControlAssetPath(root, 'inkstone-remote://evil/a.js') === null, '其它来源的请求不映射')
  const csp = S.remoteControlCsp('<script>console.log(1)</script><script src="/a.js"></script>')
  ok(/script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/.test(csp) && csp.includes("connect-src 'self' data: blob:") && !csp.includes('ws:'), 'CSP 只放行自家脚本和内联脚本哈希，网页不能自己开网络连接')

  // 4. 两端互连：被控端监听 127.0.0.2，控制端经主进程代开隧道完成配对、拉快照、发消息、回答审批
  await withTestDir('inkstone-remote-control-', async (dataDir) => {
    const staticDir = join(dataDir, 'web')
    await mkdir(staticDir, { recursive: true })
    await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>Inkstone</title>', 'utf8')
    const sent = []
    const answers = []
    let questions = [{
      id: 'q1', sessionId: 's1', runId: 'r1', method: 'confirm', title: '允许执行 npm test？', message: 'npm test', sensitive: true, deadline: Date.now() + 60_000
    }]
    const handlers = {
      async snapshot() { return { activeSessionId: 's1', sessions: [{ id: 's1', title: '被控端会话', updatedAt: Date.now(), messageCount: 1 }] } },
      async history() { return { ok: true, data: { messages: [{ id: 'm1', role: 'assistant', text: '你好' }] } } },
      async command(cmd) { sent.push(cmd); return { ok: true, data: { accepted: true } } },
      async questions() { return questions },
      async answer(id, answer) { answers.push({ id, answer }); questions = questions.filter((q) => q.id !== id); return { ok: true } },
      // 假的 sshd：回送收到的字节
      async sshInfo() { return { user: 'tester', port: sshd.address().port, hostKeys: [] } }
    }
    const sshd = createTcpServer((socket) => {
      socket.on('data', (chunk) => socket.write(chunk))
      socket.on('error', () => undefined)
    })
    await new Promise((resolve) => sshd.listen(0, '127.0.0.1', resolve))
    const port = await freePort()
    const env = { enable: process.env.YAN_REMOTE_ENABLE, host: process.env.YAN_REMOTE_HOST, port: process.env.YAN_REMOTE_PORT }
    process.env.YAN_REMOTE_ENABLE = '1'
    process.env.YAN_REMOTE_HOST = '127.0.0.2'
    process.env.YAN_REMOTE_PORT = String(port)
    // SSH 一键配置在测试里一律按非 Windows 走，绝不在跑测试的电脑上弹管理员确认
    const access = new S.RemoteAccess(dataDir, handlers, () => undefined, { staticDir, ssh: { platform: 'linux' } })
    const sockets = S.createRemoteControlSockets()
    const notices = []
    globalThis.__remoteControlIpc = {
      postMessage(channel, message, ports) {
        if (channel === S.REMOTE_CONTROL_SOCKET_CHANNEL) sockets.open(message.url, mainPort(ports[0]))
      },
      send(channel, payload) {
        if (channel === S.REMOTE_CONTROL_NOTIFY_CHANNEL) notices.push(payload)
      },
      on(channel, handler) {
        ipcListeners.set(channel, handler)
      },
      async invoke(channel, target) {
        if (channel !== S.REMOTE_CONTROL_SSH_PREPARE_CHANNEL) throw new Error(`unexpected ${channel}`)
        prepared.push(target)
        return { ok: true, alias: 'inkstone-test' }
      }
    }
    const ipcListeners = new Map()
    const prepared = []
    const savedArgv = process.argv
    process.argv = [...process.argv, `--yan-remote-device=${encodeURIComponent('书房电脑')}`]
    try {
      await access.apply({ enabled: true, bind: '127.0.0.2', port })
      await access.relayPair()
      const link = (await access.status()).relay?.pairing?.link
      ok(typeof link === 'string' && link.includes('#p='), '被控端生成配对链接')

      // preload 只在控制窗口里跑：模拟注入 window.inkstoneDesktop
      await importTestBundle({
        stdin: { contents: `import './src/preload/remote-control'`, resolveDir: process.cwd(), loader: 'ts' },
        plugins: [electronStub]
      })
      ok(globalThis.inkstoneDesktop?.kind === 'desktop' && globalThis.inkstoneDesktop.deviceName === '书房电脑', 'preload 注入桌面桥并带上本机名')

      const W = await importTestBundle({
        stdin: {
          contents: `
            export * from './src/web-remote/src/api/tunnel'
            export * from './src/web-remote/src/api/desktop'
            export { pairViaPayload, RemoteClient, defaultBrowserDeviceName } from './src/web-remote/src/api/client'
            export { prepareSsh } from './src/web-remote/src/api/ssh'
          `,
          resolveDir: process.cwd(),
          loader: 'ts'
        },
        alias: { '@shared': `${process.cwd()}/src/shared` }
      })
      ok(W.isDesktopController() && W.defaultBrowserDeviceName() === '书房电脑', '网页版识别出桌面控制窗口，默认设备名用本机名')

      const pairing = W.parsePairingPayload(link)
      ok(pairing?.direct?.[0] === `ws://127.0.0.2:${port}/remote/v1/tunnel`, '配对链接带直连隧道地址')
      const conn = await W.pairViaPayload(pairing)
      ok(!!conn.token && !!conn.deviceId, '控制端经主进程代开的隧道完成端到端加密配对')
      ok(sockets.size >= 1, '隧道由主进程的 WebSocket 客户端承载')
      const device = (await access.status()).devices.find((d) => d.id === conn.deviceId)
      ok(device?.name === '书房电脑', '被控端设备列表里看到控制端的名字')

      const client = new W.RemoteClient(conn)
      const snap = await client.snapshot()
      ok(snap.sessions?.[0]?.title === '被控端会话', '控制端拉到被控端的会话')
      await client.send('s1', '跑一下单测')
      ok(sent.some((c) => c.action === 'send' && c.text === '跑一下单测'), '控制端发出的消息到达被控端')

      const pending = await client.questions()
      ok(pending.questions?.[0]?.id === 'q1', '被控端的审批出现在控制端')
      await client.answer('q1', { confirmed: false })
      ok(answers.some((a) => a.id === 'q1' && a.answer.confirmed === false), '控制端的审批答复回到被控端')

      // SSH 附加开关：控制端交公钥，被控端打开开关前 info 不带 SSH 目标
      const { generateKeyPairSync } = await import('node:crypto')
      const x = Buffer.from(generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x, 'base64url')
      const sshStr = (b) => { const l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]) }
      const sshKey = `ssh-ed25519 ${Buffer.concat([sshStr(Buffer.from('ssh-ed25519')), sshStr(x)]).toString('base64')}`
      let badKey = false
      try { await client.uploadSshKey('ssh-rsa AAAA') } catch { badKey = true }
      ok(badKey, '被控端拒绝不合法的 SSH 公钥')
      await client.uploadSshKey(sshKey)
      ok((await access.status()).devices.find((d) => d.id === conn.deviceId)?.ssh !== true, '交了公钥 SSH 仍是关的')
      ok(!(await client.info()).ssh, '被控端没打开开关时 info 不带 SSH 目标')
      ok(await access.setDeviceSsh(conn.deviceId, true), '被控端在设置里打开这台设备的 SSH')
      const withSsh = await client.info()
      ok(withSsh.ssh?.port === sshd.address().port && withSsh.ssh.user === 'tester' && Array.isArray(withSsh.ssh.hostKeys), '打开后 info 带出 SSH 用户名、端口和主机公钥')
      ok((await access.status()).devices.find((d) => d.id === conn.deviceId)?.ssh === true, '被控端设备列表显示 SSH 已开')
      await access.sshSetup.idle()
      const sshStatus = (await access.status()).ssh
      ok(sshStatus?.auto === false && sshStatus.jobs.find((j) => j.deviceId === conn.deviceId)?.reason === 'unsupported', '非 Windows 打开开关后提示手动配置，不提权')

      // 经加密隧道的 SSH：控制端登记别名，ssh 连进本机入口的字节经网页加密送到被控端本机 sshd 再回来
      const reg = await W.prepareSsh(client, withSsh.ssh)
      ok(reg?.ok && prepared[0]?.computer && prepared[0].hostKey === conn.relay.hostKey && prepared[0].user === 'tester', '控制端按被控电脑名和主机身份登记 SSH 目标')
      const streamHandler = ipcListeners.get(S.REMOTE_CONTROL_SSH_STREAM_CHANNEL)
      const echoBack = await new Promise((resolve, reject) => {
        const { port1, port2 } = new MessageChannel()
        let got = Buffer.alloc(0)
        const timer = setTimeout(() => reject(new Error('隧道 SSH 回送超时')), 5000)
        port1.onmessage = (event) => {
          if (event.data?.t !== 'data') return
          got = Buffer.concat([got, Buffer.from(event.data.d)])
          if (got.length >= 9) {
            clearTimeout(timer)
            port1.postMessage({ t: 'end' })
            port1.close()
            resolve(got.toString())
          }
        }
        streamHandler({ ports: [port2] }, { alias: 'inkstone-test' })
        port1.postMessage({ t: 'data', d: new Uint8Array(Buffer.from('SSH-2.0-x')) })
      }).catch((error) => String(error))
      ok(echoBack === 'SSH-2.0-x', '经加密隧道连到被控端本机 sshd，字节原样往返', echoBack)
      await access.setDeviceSsh(conn.deviceId, false)
      const refusedSsh = await new Promise((resolve) => {
        client.openSshStream({ onOpen: () => resolve('opened'), onData: () => undefined, onEnd: (error) => resolve(error ?? 'ended') })
        setTimeout(() => resolve('timeout'), 5000)
      })
      ok(refusedSsh !== 'opened' && refusedSsh !== 'timeout', '被控端关掉开关后隧道不再放行 SSH', refusedSsh)

      W.RelayTunnel.closeAll()
      await new Promise((r) => setTimeout(r, 100))
      ok(sockets.size === 0, '关闭后主进程的隧道连接随之释放')

      // 吊销后再连会被拒
      ok(await access.revoke(conn.deviceId), '被控端吊销控制端设备')
      let refused = false
      try { await new W.RemoteClient(conn).snapshot() } catch { refused = true }
      ok(refused, '被控端吊销后控制端不能再访问')
      W.RelayTunnel.closeAll()
    } finally {
      process.argv = savedArgv
      sockets.closeAll()
      sshd.close()
      await access.stop()
      for (const [key, name] of [['enable', 'YAN_REMOTE_ENABLE'], ['host', 'YAN_REMOTE_HOST'], ['port', 'YAN_REMOTE_PORT']]) {
        if (env[key] === undefined) delete process.env[name]
        else process.env[name] = env[key]
      }
    }
  })
})
