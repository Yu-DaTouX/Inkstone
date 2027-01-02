import './lib/test-isolate.mjs'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { createServer as createTcpServer } from 'node:net'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { randomBytes } from 'node:crypto'
import { importTestBundle } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 「控制其他电脑」：主进程登记被控电脑（配对、交 SSH 公钥、后台隧道），主窗口右栏的面板加载网页版，
// 经主进程代开的加密隧道看进度、批准操作。这里在同一台机器上起两端：被控端监听 127.0.0.2（模拟 Tailscale / Radmin 地址），
// 控制端是主进程服务 + preload 的 MessagePort 桥 → 主进程 ws 客户端，全程不开浏览器

const electronStub = testModulePlugin('electron-stub', {
  namespace: 'electron-stub',
  imports: [[/^electron$/, 'electron']],
  load: () => ({
    contents: [
      'export const nativeImage = {}',
      'export const safeStorage = { isEncryptionAvailable: () => false }',
      "export const app = { getPath: () => process.env.TEMP || '.', getAppPath: () => '.', isPackaged: false, on() {} }",
      'export const BrowserWindow = class {}',
      'export const WebContentsView = class {}',
      'export const protocol = { handle() {} }',
      'export const net = {}',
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
        export { remoteControlAssetPath, remoteControlCsp } from './src/main/remote-control-panel'
        export { createRemoteControlSockets, openNodeTunnelSocket } from './src/main/remote-control-socket'
        export { createRemoteComputers } from './src/main/remote-computers'
        export { remoteTargets } from './src/main/remote-targets'
        export { saveRemoteSshTarget, readRemoteSshTargets, removeRemoteSshTarget } from './src/main/remote-control-ssh-targets'
        export { RelayTunnel as NodeRelayTunnel } from './src/shared/remote-tunnel-client'
        export { nodeRelayPrimitives } from './src/main/relay-bridge/crypto'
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

  // 3. 面板的本地文件和 CSP
  const root = join(process.cwd(), 'out', 'remote-web')
  ok(S.remoteControlAssetPath(root, 'inkstone-remote://app/assets/a.js') === join(root, 'assets', 'a.js'), '自家协议下的资源映射到网页版目录')
  const dotted = S.remoteControlAssetPath(root, 'inkstone-remote://app/%2e%2e/secret.txt')
  ok(dotted === null || dotted.startsWith(root + (root.endsWith(sep) ? '' : sep)), '编码的 .. 被规范化后仍留在网页版目录内', dotted)
  ok(S.remoteControlAssetPath(root, 'inkstone-remote://app/a%2f..%2f..%2fsecret.txt') === null, '编码斜杠拼出的路径穿越被拒绝')
  ok(S.remoteControlAssetPath(root, 'inkstone-remote://app/a%5c..%5c..%5csecret') === null, '反斜杠路径被拒绝')
  ok(S.remoteControlAssetPath(root, 'inkstone-remote://evil/a.js') === null, '其它来源的请求不映射')
  const csp = S.remoteControlCsp('<script>console.log(1)</script><script src="/a.js"></script>')
  ok(/script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/.test(csp) && csp.includes("connect-src 'self' data: blob:") && !csp.includes('ws:'), 'CSP 只放行自家脚本和内联脚本哈希，网页不能自己开网络连接')

  // 配对文件读不了时不能当成空列表再保存覆盖
  await withTestDir('inkstone-remote-computers-file-', async (dataDir) => {
    const file = join(dataDir, 'computers.json')
    await writeFile(file, '{ not json', 'utf8')
    const broken = S.createRemoteComputers({ file, sshDir: join(dataDir, 'ssh') })
    await assert.rejects(broken.list(), /备份|backup/)
    ok(!(await readdir(dataDir)).some((name) => name.startsWith('computers.json.corrupt-')), '损坏的配对文件不当空列表处理，也不另留明文副本')
    await mkdir(join(dataDir, 'dir'))
    const unreadable = S.createRemoteComputers({ file: join(dataDir, 'dir'), sshDir: join(dataDir, 'ssh') })
    await assert.rejects(unreadable.list())
    ok((await readFile(file, 'utf8')) === '{ not json', '读取失败时不改写原文件')
  })

  // 握手中途重置隧道：连接要以失败返回，不能一直挂着
  {
    const key = Buffer.alloc(32, 7).toString('base64url')
    const socket = { onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} }
    const tunnel = new S.NodeRelayTunnel({ join: 'wss://relay.example/join', hostKey: key, clientKey: key }, 'test', {
      primitives: S.nodeRelayPrimitives,
      randomBytes: (length) => new Uint8Array(length).fill(1),
      openSocket: () => socket,
      secureOnly: () => false
    })
    const attempt = tunnel.connect().then(() => 'connected', (error) => `rejected ${error.message}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
    tunnel.reset()
    const outcome = await Promise.race([attempt, new Promise((resolve) => setTimeout(() => resolve('hung'), 1000))])
    ok(outcome.startsWith('rejected'), '握手中途重置隧道，连接立即失败而不是挂起', outcome)
  }

  // 4. 两端互连：被控端监听 127.0.0.2；控制端主进程配对、交公钥、登记 SSH，面板经主进程代开的隧道拉快照、发消息、回答审批
  await withTestDir('inkstone-remote-control-', async (dataDir) => {
    const registry = join(dataDir, 'registry')
    const machines = ['a', 'b', 'c'].map(letter => ({
      computer: 'PC', hostKey: letter.repeat(43), user: 'test', host: '127.0.0.1', port: 22, via: 'direct', hostKeys: []
    }))
    await Promise.all(machines.map(machine => S.saveRemoteSshTarget(registry, machine)))
    const entries = await S.readRemoteSshTargets(registry)
    ok(new Set(entries.map(entry => entry.alias)).size === 3, '并发刷新同名主机保留各自的 SSH 别名')
    await Promise.all([S.removeRemoteSshTarget(registry, machines[0].hostKey), S.saveRemoteSshTarget(registry, machines[1])])
    ok((await S.readRemoteSshTargets(registry)).length === 2, '刷新与移除同时进行不会复活已移除的记录')
    const targetFile = join(registry, 'targets.json')
    const damaged = JSON.stringify([entries[0], { ...entries[1], port: null }, entries[2]])
    await writeFile(targetFile, damaged)
    await S.saveRemoteSshTarget(registry, machines[2]).catch(() => undefined)
    const remaining = JSON.parse(await readFile(targetFile, 'utf8'))
    ok(remaining.some(entry => entry.hostId === entries[1].hostId), '刷新其他主机不能悄悄抹掉端口损坏的登记')

    const staticDir = join(dataDir, 'web')
    await mkdir(staticDir, { recursive: true })
    await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>Inkstone</title>', 'utf8')
    const sent = []
    const answers = []
    let questions = [{
      id: 'q1', sessionId: 's1', runId: 'r1', method: 'confirm', title: '允许执行 npm test？', message: 'npm test', sensitive: true, deadline: Date.now() + 60_000
    }]
    const desktop = []
    const handlers = {
      async desktop(device, args) { desktop.push({ device, args }); return { ok: true, data: { result: 'observed' } } },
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
    let changes = 0
    const linuxChecks = []
    let linuxAnswer
    const computers = S.createRemoteComputers({
      file: join(dataDir, 'control', 'computers.json'),
      sshDir: join(dataDir, 'control', 'ssh'),
      deviceName: () => '书房电脑',
      onChange: () => { changes++ },
      inspectLinux: (host) => { linuxChecks.push(host); return new Promise((resolve, reject) => { linuxAnswer = { resolve, reject } }) },
      ssh: { platform: 'linux', launch: () => undefined, linuxTerminal: () => null, restrictFile: async () => undefined }
    })
    let activeId = null
    let panelConnections = []
    globalThis.__remoteControlIpc = {
      postMessage(channel, message, ports) {
        if (channel === S.REMOTE_CONTROL_SOCKET_CHANNEL) sockets.open(message.url, mainPort(ports[0]))
      },
      send() {},
      sendSync(channel) {
        if (channel !== S.REMOTE_CONTROL_COMPUTERS_CHANNEL) throw new Error(`unexpected ${channel}`)
        return { connections: panelConnections, activeId }
      },
      async invoke(channel, id) {
        if (channel === S.REMOTE_CONTROL_FORGET_CHANNEL) { await computers.remove(id); return }
        throw new Error(`unexpected ${channel}`)
      }
    }
    const savedArgv = process.argv
    process.argv = [...process.argv, `--yan-remote-device=${encodeURIComponent('书房电脑')}`]
    try {
      await access.apply({ enabled: true, bind: '127.0.0.2', port })
      await access.relayPair()
      const link = (await access.status()).relay?.pairing?.link
      ok(typeof link === 'string' && link.includes('#p='), '被控端生成配对链接')

      // 主进程配对：粘贴链接 → 端到端加密配对 → 自动交 SSH 公钥
      ok((await computers.pair('not a link')).ok === false, '坏链接配对失败')
      const paired = await computers.pair(link)
      ok(paired.ok && paired.computer?.state === 'online' && paired.computer.via === 'direct', '主进程经直连隧道完成配对', paired)
      const id = paired.computer.id
      ok(changes > 0, '配对后通知主窗口刷新列表')
      const views = await computers.list()
      ok(views.length === 1 && !('token' in views[0]) && !('relay' in views[0]), '主窗口拿到的列表不含令牌和隧道钥匙')
      const conn = (await computers.connections())[0]
      const device = (await access.status()).devices.find((d) => d.id === conn.deviceId)
      ok(device?.name === '书房电脑', '被控端设备列表里看到控制端的名字')
      ok(paired.computer.ssh === null, '被控端没给这台设备打开 SSH 时没有 SSH 目标')
      ok((await computers.pair(link)).ok === false, '一次性配对链接不能再用')

      ok(await access.setDeviceSsh(conn.deviceId, true), '被控端在设置里打开这台设备的 SSH')
      await access.sshSetup.idle()
      const refreshed = await computers.refresh(id)
      ok(refreshed?.ssh?.alias?.startsWith('inkstone-') && refreshed.ssh.user === 'tester' && refreshed.ssh.via === 'direct', '连上后自动交了公钥，对方打开 SSH 后刷新登记了直连别名', refreshed)

      await computers.saveComputer(id, '设计电脑')
      const renamed = await computers.refresh(id)
      ok(renamed.nickname === '设计电脑' && renamed.ssh.alias === refreshed.ssh.alias, '刷新后备注名保留，SSH 标识不变')
      await computers.saveComputer('', '云主机', 'my-devbox')
      const linuxView = async () => (await computers.list()).find(t => t.linuxHost === 'my-devbox')
      ok((await linuxView()).checking && linuxChecks.length === 1, '添加 Linux 主机后马上检查一次连接')
      linuxAnswer.reject(new Error('本机还没确认过 my-devbox 的主机公钥'))
      await new Promise((resolve) => setTimeout(resolve, 20))
      ok((await linuxView()).state === 'offline' && (await linuxView()).error.includes('主机公钥'), '连不上时列表里留着原因', await linuxView())
      const checkingAgain = computers.refresh((await linuxView()).id)
      await new Promise((resolve) => setTimeout(resolve, 20))
      linuxAnswer.resolve({ user: 'dev', system: 'Ubuntu 24.04 LTS', bash: true })
      const checked = await checkingAgain
      ok(checked.state === 'online' && checked.system === 'dev · Ubuntu 24.04 LTS' && !checked.error && !checked.checking, '刷新后变为可用，带上账号和系统', checked)
      await assert.rejects(computers.saveComputer('', '', '-oProxyCommand=bad'))
      await assert.rejects(computers.saveComputer('', '', 'MY-DEVBOX'))
      const targets = await S.remoteTargets(computers)
      ok(targets.some(t => t.alias === 'ssh:my-devbox' && t.nickname === '云主机') && targets.some(t => t.nickname === '设计电脑'), '配对主机和 Linux 别名都可用备注搜索')
      const reopened = S.createRemoteComputers({ file: join(dataDir, 'control', 'computers.json'), sshDir: join(dataDir, 'control', 'ssh') })
      const restored = await reopened.list()
      ok(restored.find(t => t.id === id)?.nickname === '设计电脑' && restored.find(t => t.linuxHost === 'my-devbox')?.nickname === '云主机', '重开后保留本机备注名和 Linux 主机')
      const linuxId = targets.find(t => t.alias === 'ssh:my-devbox').id
      ok(restored.some(t => t.id === linuxId), 'Linux 主机登记身份重启后保持不变')
      await computers.remove(linuxId)
      await computers.saveComputer('', '重新登记', 'my-devbox')
      const replacement = (await computers.list()).find(t => t.linuxHost === 'my-devbox')
      ok(replacement && replacement.id !== linuxId && !await computers.remove(linuxId), '删除后同名重建的主机不能继承旧项目绑定')
      await computers.remove(replacement.id)

      // A2 F9: saveComputer 写盘失败时回滚内存（新增 Linux 主机与修改配对电脑备注）
      {
        const failDir = join(dataDir, 'control-save-fail')
        const blockedFile = join(failDir, 'computers.json')
        await mkdir(failDir, { recursive: true })
        await writeFile(blockedFile, JSON.stringify({
          version: 1,
          computers: [{
            id: 'paired-1',
            baseUrl: 'relay://demo',
            relay: { hostKey: 'a'.repeat(64), clientKey: 'b'.repeat(64) },
            token: 'tok',
            deviceId: 'dev-1',
            computerName: 'DemoPC',
            deviceName: 'Self',
            fingerprint: 'FP',
            pairedAt: 1,
            nickname: '原备注'
          }],
          linux: [{ id: 'ssh:existing', host: 'keep-box', nickname: '原Linux名' }]
        }))
        const rollbackTest = S.createRemoteComputers({ file: blockedFile, sshDir: join(failDir, 'ssh') })
        // 先触发 load() 把记录读入内存，再把目标文件换成目录制造写盘失败
        const initial = await rollbackTest.list()
        ok(initial.length === 2, '回滚测试预加载两条记录')
        {
          const fs = (await import('node:fs/promises')).default
          const { syncBuiltinESMExports } = await import('node:module')
          const rename = fs.rename
          let failOnce = true
          fs.rename = async (from, to) => {
            if (to === blockedFile && failOnce) {
              failOnce = false
              throw Object.assign(new Error('first save failed'), { code: 'EIO' })
            }
            return rename(from, to)
          }
          syncBuiltinESMExports()
          try {
            const first = rollbackTest.saveComputer('paired-1', '先改')
            const last = rollbackTest.saveComputer('paired-1', '后改')
            await Promise.all([assert.rejects(first, /first save failed/), last])
            const memory = (await rollbackTest.list()).find(c => c.id === 'paired-1')?.nickname
            const disk = JSON.parse(await readFile(blockedFile, 'utf8')).computers.find(c => c.id === 'paired-1')?.nickname
            ok(memory === '后改' && disk === '后改', '较早写入失败不能撤销后一次成功的备注修改', JSON.stringify({ memory, disk }))
          } finally {
            fs.rename = rename
            syncBuiltinESMExports()
          }
          await rollbackTest.saveComputer('paired-1', '原备注')
        }
        await rm(blockedFile, { force: true })
        await mkdir(blockedFile, { recursive: true })

        const linuxId = initial.find(c => c.linuxHost === 'keep-box').id
        for (const [id, host] of [['paired-1'], [linuxId, 'keep-box']]) {
          await Promise.all(['坏备注', '第二次失败'].map(name => assert.rejects(rollbackTest.saveComputer(id, name, host))))
        }
        await assert.rejects(rollbackTest.saveComputer('', '坏Linux', 'new-box'))
        await assert.rejects(rollbackTest.saveComputer(linuxId, '改坏名', 'keep-box'))

        const afterFail = await rollbackTest.list()
        ok(afterFail.find(c => c.id === 'paired-1')?.nickname === '原备注', '保存失败后配对电脑备注回滚到原值', afterFail)
        ok(!afterFail.some(c => c.linuxHost === 'new-box'), '保存失败后新增 Linux 主机从内存回滚', afterFail)
        ok(afterFail.find(c => c.linuxHost === 'keep-box')?.nickname === '原Linux名', '保存失败后已有 Linux 主机备注回滚到原值', afterFail)
      }
      const request = { channel: 'a'.repeat(32), tool: 'Snapshot', args: {} }
      await assert.rejects(computers.desktop(id, refreshed.ssh.alias, request))
      ok(await access.setDeviceDesktop(conn.deviceId, true), '已配对设备额外开启桌面协助')
      await computers.refresh(id)
      await assert.rejects(computers.desktop(id, 'inkstone-wrong', request))
      const result = await computers.desktop(id, refreshed.ssh.alias, request)
      ok(result.result === 'observed' && desktop.length === 1 && desktop[0].device === conn.deviceId, '桌面请求经配对隧道发给该设备，错误别名不能调用')
      await access.setDeviceDesktop(conn.deviceId, false)
      await assert.rejects(computers.desktop(id, refreshed.ssh.alias, request))
      ok(desktop.length === 1, '被控端撤销立即生效，即使控制端仍有旧状态')
      // 面板：preload 注入桌面桥，网页版只看到主进程给的这一台
      activeId = id
      panelConnections = await computers.connections()
      await importTestBundle({
        stdin: { contents: `import './src/preload/remote-control'`, resolveDir: process.cwd(), loader: 'ts' },
        plugins: [electronStub]
      })
      ok(globalThis.inkstoneDesktop?.kind === 'desktop' && globalThis.inkstoneDesktop.deviceName === '书房电脑', 'preload 注入桌面桥并带上本机名')
      const bridged = globalThis.inkstoneDesktop.computers()
      ok(bridged.activeId === id && bridged.connections[0]?.token === conn.token, '面板从主进程取到这台电脑的连接')

      const W = await importTestBundle({
        stdin: {
          contents: `
            export * from './src/web-remote/src/api/tunnel'
            export * from './src/web-remote/src/api/desktop'
            export { RemoteClient, defaultBrowserDeviceName } from './src/web-remote/src/api/client'
          `,
          resolveDir: process.cwd(),
          loader: 'ts'
        },
        alias: { '@shared': `${process.cwd()}/src/shared` }
      })
      ok(W.isDesktopController() && W.defaultBrowserDeviceName() === '书房电脑', '网页版识别出桌面面板，默认设备名用本机名')

      const client = new W.RemoteClient(bridged.connections[0])
      const snap = await client.snapshot()
      ok(snap.sessions?.[0]?.title === '被控端会话', '面板拉到被控端的会话')
      ok(sockets.size >= 1, '面板的隧道由主进程的 WebSocket 客户端承载')
      await client.send('s1', '跑一下单测')
      ok(sent.some((c) => c.action === 'send' && c.text === '跑一下单测'), '面板发出的消息到达被控端')
      const pending = await client.questions()
      ok(pending.questions?.[0]?.id === 'q1', '被控端的审批出现在面板')
      await client.answer('q1', { confirmed: false })
      ok(answers.some((a) => a.id === 'q1' && a.answer.confirmed === false), '面板的审批答复回到被控端')
      ok((await computers.list())[0].state === 'online', '面板和主进程各开一条隧道，互不挤掉')

      // 主进程这一侧的隧道也能转 TCP：SSH 入口就是用它把字节送到被控端本机 sshd
      const nodeTunnel = new S.NodeRelayTunnel(conn.relay, '书房电脑', {
        primitives: S.nodeRelayPrimitives,
        randomBytes: (n) => new Uint8Array(randomBytes(n)),
        openSocket: (url) => S.openNodeTunnelSocket(url),
        secureOnly: () => false
      })
      const echoBack = await new Promise((resolve, reject) => {
        let got = Buffer.alloc(0)
        const timer = setTimeout(() => reject(new Error('隧道 SSH 回送超时')), 5000)
        const stream = nodeTunnel.openTcp({
          onOpen: () => stream.write(new Uint8Array(Buffer.from('SSH-2.0-x'))),
          onData: (bytes) => {
            got = Buffer.concat([got, Buffer.from(bytes)])
            if (got.length >= 9) { clearTimeout(timer); stream.end(); resolve(got.toString()) }
          },
          onEnd: (error) => { clearTimeout(timer); resolve(`ended ${error ?? ''}`) }
        })
      }).catch((error) => String(error))
      ok(echoBack === 'SSH-2.0-x', '主进程经加密隧道连到被控端本机 sshd，字节原样往返', echoBack)
      nodeTunnel.close()
      W.RelayTunnel.closeAll()
      await new Promise((r) => setTimeout(r, 100))
      ok(sockets.size === 0, '关闭面板后主进程代开的连接随之释放')

      // 移除：请对方吊销，再从本机删掉
      ok(await computers.remove(id), '主进程移除这台电脑')
      ok((await computers.list()).length === 0, '移除后列表为空')
      const gone = (await access.status()).devices.find((d) => d.id === conn.deviceId)
      ok(!gone || gone.revokedAt !== null, '被控端吊销了这台设备', gone)
      let refused = false
      try { await new W.RemoteClient(conn).snapshot() } catch { refused = true }
      ok(refused, '吊销后旧连接不能再访问')
      W.RelayTunnel.closeAll()
    } finally {
      computers.close()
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
