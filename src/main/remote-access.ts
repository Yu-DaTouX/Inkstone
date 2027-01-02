import { pick } from '../shared/ui-lang'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'
import type { MainPush } from '../shared/ipc'
import {
  DEFAULT_REMOTE_ACCESS_SETTINGS,
  REMOTE_DEFAULT_PORT,
  type RemoteAccessSettings,
  type RemoteAccessStatus
} from '../shared/remote-protocol'
import { RemoteDeviceStore } from './remote-devices'
import { randomBytes } from 'node:crypto'
import { RelayBridge } from './relay-bridge'
import { DirectTunnelEndpoint } from './relay-bridge/direct'
import { REMOTE_TUNNEL_PATH, RemoteServer, type RemoteServerHandlers } from './remote-server'
import { RemotePushCoalescer } from './remote-push-coalesce'
import { piRemoteTarget, remotePushPayload } from './remote-host'
import { startPiRemote } from './pi-remote'
import { hostname } from 'node:os'
import { encodeWatchInvite, type SessionShareStartResult, type SessionShareView } from '../shared/session-watch'
import { watchProjection } from './session-watch-host'
import { buildPushNoticeFromEvent, RemoteWebPush } from './remote-web-push'
import { readFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { parseSshdConfig, parseSshHostKey } from '../shared/remote-ssh'
import type { RemoteSshInfo } from '../shared/remote-protocol'
import { RemoteSshProvisioner, type RemoteSshProvisionerDeps } from './remote-ssh-provision'

function sshConfigDir(): string {
  return process.platform === 'win32' ? join(process.env.ProgramData || 'C:\\ProgramData', 'ssh') : '/etc/ssh'
}

/** sshd 主机公钥放在哪：只读 .pub，私钥不碰 */
function sshHostKeyFiles(): string[] {
  const names = ['ssh_host_ed25519_key.pub', 'ssh_host_ecdsa_key.pub', 'ssh_host_rsa_key.pub']
  return names.map((name) => join(sshConfigDir(), name))
}

/** 给开了 SSH 的设备：本机账号、端口、sshd 主机公钥（经已校验过主机身份的隧道送过去，控制端用来钉住主机） */
export async function localSshInfo(files: string[] = sshHostKeyFiles(), configFile: string = join(sshConfigDir(), 'sshd_config')): Promise<RemoteSshInfo> {
  const hostKeys: string[] = []
  for (const file of files) {
    const text = await readFile(file, 'utf8').catch(() => '')
    const key = parseSshHostKey(text)
    if (key) hostKeys.push(key)
  }
  // 端口按已有 sshd 自己的配置来
  const config = parseSshdConfig(await readFile(configFile, 'utf8').catch(() => null))
  return { user: userInfo().username, port: config.port, hostKeys }
}

type AddressKind = RemoteAccessStatus['addresses'][number]['kind']

function isTailscaleIPv4(address: string): boolean {
  const [a, b] = address.split('.').map(Number)
  return a === 100 && b >= 64 && b <= 127
}

function isRadminIPv4(address: string, adapter: string): boolean {
  return /radmin/i.test(adapter) || address.split('.')[0] === '26'
}

const KIND_ORDER: Record<AddressKind, number> = { tailscale: 0, radmin: 1, lan: 2, loopback: 3 }

function isPrivateIPv4(address: string): boolean {
  const [a, b] = address.split('.').map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

export function candidateAddresses(): RemoteAccessStatus['addresses'] {
  const found: RemoteAccessStatus['addresses'] = []
  for (const [adapter, list] of Object.entries(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family !== 'IPv4' || item.internal || item.address.startsWith('169.254.')) continue
      const kind: AddressKind | null = isTailscaleIPv4(item.address)
        ? 'tailscale'
        : isRadminIPv4(item.address, adapter)
          ? 'radmin'
          : isPrivateIPv4(item.address)
            ? 'lan'
            : null
      const prefix = Number(item.cidr?.split('/')[1])
      if (kind && !found.some((entry) => entry.address === item.address)) found.push({ kind, address: item.address, ...(Number.isInteger(prefix) ? { prefix } : {}) })
    }
  }
  found.sort((left, right) => KIND_ORDER[left.kind] - KIND_ORDER[right.kind])
  return [...found, { kind: 'loopback', address: '127.0.0.1' }]
}

function tailscaleCliAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('tailscale', ['ip', '-4'], { timeout: 3000, windowsHide: true }, (error, stdout) => {
      if (error) return resolve(null)
      const address = String(stdout).split(/\s+/).find((line) => isTailscaleIPv4(line.trim()))
      resolve(address?.trim() ?? null)
    })
  })
}

async function resolveBindHost(bind: RemoteAccessSettings['bind']): Promise<string | null> {
  if (bind === 'loopback') return '127.0.0.1'
  if (bind === 'tailscale') {
    return candidateAddresses().find((entry) => entry.kind === 'tailscale')?.address ?? (await tailscaleCliAddress())
  }
  if (bind === 'radmin') return candidateAddresses().find((entry) => entry.kind === 'radmin')?.address ?? null
  return bind
}

export function defaultRemoteWebDir(): string | undefined {
  const candidates = [
    process.resourcesPath ? join(process.resourcesPath, 'remote-web') : '',
    typeof __dirname === 'string' ? resolve(__dirname, '../remote-web') : '',
    resolve(process.cwd(), 'out/remote-web')
  ].filter(Boolean)
  return candidates.find((dir) => existsSync(join(dir, 'index.html')))
}

function desktopFontDir(): string | undefined {
  const dir = process.resourcesPath ? join(process.resourcesPath, 'app.asar.unpacked', 'out', 'renderer', 'assets') : ''
  return dir && existsSync(dir) ? dir : undefined
}

function directWsUrlFromOrigin(originUrl: string): string | null {
  try {
    const parsed = new URL(originUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:'
    return `${proto}//${parsed.host}${REMOTE_TUNNEL_PATH}`
  } catch {
    return null
  }
}

export class RemoteAccess {
  readonly devices: RemoteDeviceStore
  readonly webPush: RemoteWebPush
  private readonly staticDir?: string
  readonly sshSetup: RemoteSshProvisioner
  private readonly serverHandlers: RemoteServerHandlers
  private server: RemoteServer | null = null
  private settings: RemoteAccessSettings = DEFAULT_REMOTE_ACCESS_SETTINGS
  private lastError: string | null = null
  private applying: Promise<void> = Promise.resolve()
  private stopped = false
  readonly relay: RelayBridge
  private relayServer: RemoteServer | null = null
  private relayToken = ''
  private identityVersion = 0
  private relayPairing: { link: string; expiresAt: number } | null = null
  private readonly outgoing: RemotePushCoalescer
  private readonly direct: DirectTunnelEndpoint
  private readonly stopPiRemote?: () => void
  private readonly shares = new Map<string, { title: string; invite: string; startedAt: number }>()
  onSharesChanged: (sessionId: string) => void = () => undefined
  // 新旁观者第一次加入时问人；没接上提问界面就一律拒绝
  approveViewer: (request: { sessionId: string; title: string; deviceName: string }) => Promise<boolean> = async () => false

  constructor(
    dataDir: string,
    handlers: RemoteServerHandlers,
    private readonly log: (text: string, level?: 'info' | 'error') => void = () => undefined,
    opts: { staticDir?: string; ssh?: Partial<RemoteSshProvisionerDeps> } = {}
  ) {
    this.devices = new RemoteDeviceStore(dataDir)
    this.sshSetup = new RemoteSshProvisioner({ dir: dataDir, log: this.log, ...opts.ssh })
    this.webPush = new RemoteWebPush(dataDir, { log: this.log })
    this.staticDir = opts.staticDir ?? defaultRemoteWebDir()
    this.serverHandlers = {
      ...handlers,
      pushVapidKey: async (deviceId) => ({
        ok: true,
        data: { publicKey: await this.webPush.vapidPublicKey(), endpointHash: deviceId ? await this.webPush.endpointHash(deviceId) : undefined }
      }),
      pushSubscribe: async (deviceId, subscription) => {
        const saved = await this.webPush.subscribe(deviceId, subscription)
        return saved ? { ok: true, data: { subscribed: true } } : { ok: false, status: 400, error: pick('推送订阅无效', 'Invalid push subscription') }
      },
      pushUnsubscribe: async (deviceId, endpoint) => ({ ok: true, data: { removed: await this.webPush.unsubscribe(deviceId, endpoint) } }),
      sshInfo: handlers.sshInfo ?? (() => localSshInfo())
    }
    this.outgoing = new RemotePushCoalescer((message) => this.deliver(message))
    this.relay = new RelayBridge(dataDir, {
      target: () => (this.relayServer?.running ? { host: '127.0.0.1', port: this.relayServer.info.port, relayToken: this.relayToken } : null),
      sshPort: (clientId) => this.sshTunnelPort(clientId),
      startYanPairing: () => this.devices.startPairing(),
      log: this.log
    })
    this.direct = new DirectTunnelEndpoint((pipe) => this.relay.acceptPipe(pipe))
    this.stopPiRemote = startPiRemote(piRemoteTarget, this.log)
  }

  private envOverride(): { host: string; port: number; token?: string } | null {
    const rawPort = process.env.YAN_REMOTE_PORT?.trim()
    if (process.env.YAN_REMOTE_ENABLE !== '1' && !rawPort) return null
    return {
      host: process.env.YAN_REMOTE_HOST?.trim() || '127.0.0.1',
      port: rawPort ? Number(rawPort) : REMOTE_DEFAULT_PORT,
      token: process.env.YAN_REMOTE_TOKEN
    }
  }

  apply(settings: RemoteAccessSettings | undefined): Promise<void> {
    if (this.stopped) return this.applying
    this.settings = settings ?? DEFAULT_REMOTE_ACCESS_SETTINGS
    this.applying = this.applying.then(() => this.applyNow()).catch((error: unknown) => {
      this.lastError = error instanceof Error ? error.message : String(error)
      this.log(`远程服务启动失败：${this.lastError}`, 'error')
    })
    return this.applying
  }

  private async applyNow(): Promise<void> {
    if (this.stopped) return
    const env = this.envOverride()
    const wanted = env ?? (this.settings.enabled ? { host: await resolveBindHost(this.settings.bind), port: this.settings.port } : null)
    if (this.stopped) return
    await this.applyRelay(!!wanted?.host)
    if (this.stopped) return
    if (wanted && !wanted.host) {
      await this.stopServer()
      this.lastError = this.settings.bind === 'radmin'
        ? pick('没有找到 Radmin VPN 地址，请先连接 Radmin VPN', 'Radmin VPN address not found; connect to Radmin VPN first')
        : pick('没有找到 Tailscale 地址，请先登录 Tailscale', 'Tailscale address not found; sign in to Tailscale first')
      return
    }
    const current = this.server?.info
    if (wanted && current && current.host === wanted.host && current.port === wanted.port) return
    await this.stopServer()
    if (this.stopped) return
    this.lastError = null
    if (!wanted?.host) return
    await this.relay.prepare()
    if (this.stopped) return
    const server = new RemoteServer({
      host: wanted.host,
      port: wanted.port,
      token: env?.token,
      devices: this.devices,
      handlers: this.serverHandlers,
      staticDir: this.staticDir,
      staticFontDir: desktopFontDir(),
      tunnel: {
        upgrade: (req, socket, head) => this.direct.upgrade(req, socket, head),
        invite: () => this.relay.invite(),
        inviteActive: (code) => this.relay.inviteActive(code),
        stop: () => this.direct.stop()
      },
      relayClientPaired: (clientId) => this.relay.store.markPaired(clientId).then(() => undefined),
      relayClientRevoked: (clientId) => this.relay.revoke(clientId).then(() => undefined),
      deviceRevoked: (deviceId) => this.cleanupSsh(deviceId),
      onLog: this.log
    })
    await server.start()
    if (this.stopped) {
      await server.stop().catch(() => undefined)
      return
    }
    this.server = server
    if (env && server.info.token) this.log('旧版单令牌模式已启用')
  }

  private async applyRelay(direct: boolean): Promise<void> {
    const relay = this.settings.relay
    if (direct || (relay?.enabled && relay.url.trim())) {
      if (this.stopped) return
      if (!this.relayServer) {
        this.relayToken = randomBytes(24).toString('base64url')
        const server = new RemoteServer({
          host: '127.0.0.1',
          port: 0,
          devices: this.devices,
          handlers: this.serverHandlers,
          relayToken: this.relayToken,
          relayClientPaired: (clientId) => this.relay.store.markPaired(clientId).then(() => undefined),
          relayClientRevoked: (clientId) => this.relay.revoke(clientId).then(() => undefined),
          deviceRevoked: (deviceId) => this.cleanupSsh(deviceId),
          viewersChanged: (sessionId) => this.onSharesChanged(sessionId),
          approveViewer: async ({ sessionId, deviceName }) => {
            const share = this.shares.get(sessionId)
            return !!share && (await this.approveViewer({ sessionId, title: share.title, deviceName })) && this.shares.has(sessionId)
          },
          onLog: this.log
        })
        await server.start()
        if (this.stopped) {
          await server.stop().catch(() => undefined)
          return
        }
        this.relayServer = server
      }
    } else if (this.relayServer) {
      const server = this.relayServer
      this.relayServer = null
      await server.stop().catch(() => undefined)
    }
    if (this.stopped) return
    await this.relay.apply(relay)
  }

  async relayPair(): Promise<void> {
    const info = this.server?.running ? this.server.info : null
    const direct: string[] = []
    const customDirectOrigin = this.settings.directUrl?.trim().replace(/\/+$/, '') || ''
    if (customDirectOrigin) {
      const ws = directWsUrlFromOrigin(customDirectOrigin)
      if (ws) direct.push(ws)
    }
    const rawHost = info && !['127.0.0.1', 'localhost', '::1'].includes(info.host) ? info.host : ''
    if (rawHost && info) {
      const formattedHost = rawHost.includes(':') ? `[${rawHost}]` : rawHost
      const ws = `ws://${formattedHost}:${info.port}${REMOTE_TUNNEL_PATH}`
      if (!direct.includes(ws)) direct.push(ws)
    }

    const relay = this.settings.relay
    const viaRelay = !!relay?.enabled && !!relay.url.trim()
    let webBaseUrl: string | undefined
    if (viaRelay) {
      const customWeb = relay.webUrl?.trim().replace(/\/+$/, '')
      webBaseUrl = customWeb ? `${customWeb}/` : `${relay.url.trim().replace(/\/+$/, '')}/r/`
    } else if (customDirectOrigin) {
      webBaseUrl = `${customDirectOrigin}/`
    } else if (rawHost && info) {
      const formattedHost = rawHost.includes(':') ? `[${rawHost}]` : rawHost
      webBaseUrl = `http://${formattedHost}:${info.port}/`
    }

    const version = this.identityVersion
    const { link, expiresAt } = await this.relay.pairLink('phone', direct, webBaseUrl)
    if (version !== this.identityVersion) return
    this.relayPairing = { link, expiresAt }
  }

  cancelRelayPairing(): void {
    this.relayPairing = null
    this.devices.cancelPairing()
  }

  async relayRevoke(id: string): Promise<boolean> {
    this.serverHandlers.stopDesktop?.()
    return this.relay.revoke(id)
  }

  relayForget(id: string): Promise<boolean> {
    return this.relay.forget(id)
  }

  private async stopServer(): Promise<void> {
    const server = this.server
    this.server = null
    for (const sessionId of [...this.shares.keys()]) this.stopShare(sessionId)
    if (server) await server.stop().catch(() => undefined)
  }

  private directTunnelUrl(): string | null {
    const info = this.server?.running ? this.server.info : null
    if (!info) return null
    return `ws://${info.host.includes(':') ? `[${info.host}]` : info.host}:${info.port}${REMOTE_TUNNEL_PATH}`
  }

  async startShare(sessionId: string, title: string): Promise<SessionShareStartResult> {
    const direct = this.directTunnelUrl()
    if (!direct || !this.relayServer?.running) {
      return { ok: false, reason: 'remote-off', error: pick('先在「设置 → 手机与远程」里打开手机接入', 'Turn on phone access in Settings → Phone & remote first') }
    }
    const existing = this.shares.get(sessionId)
    if (existing) return { ok: true, share: this.shareView(sessionId)! }
    try {
      const version = this.identityVersion
      await this.relay.prepare()
      const code = randomBytes(24).toString('base64url')
      const invite = await this.watchInvite(direct, code, title, sessionId)
      if (version !== this.identityVersion) throw new Error(pick('配对身份已更换，请重新共享', 'Pairing identity changed. Start sharing again.'))
      this.relay.allowShare(code, sessionId)
      this.devices.allowShare(code, sessionId)
      this.shares.set(sessionId, { title: title.slice(0, 200), invite, startedAt: Date.now() })
      this.log(pick(`开始共享会话：${sessionId}`, `Sharing session: ${sessionId}`))
      return { ok: true, share: this.shareView(sessionId)! }
    } catch (error) {
      return { ok: false, reason: 'failed', error: error instanceof Error ? error.message : String(error) }
    }
  }

  private async watchInvite(direct: string, code: string, title: string, sessionId: string): Promise<string> {
    return encodeWatchInvite({
      hostKey: await this.relay.hostPublicKey(),
      host: hostname().slice(0, 60),
      direct: [direct],
      code,
      fingerprint: await this.relay.identity(),
      title: title.slice(0, 200),
      sessionId
    })
  }

  shareView(sessionId: string): SessionShareView | null {
    const share = this.shares.get(sessionId)
    if (!share) return null
    return {
      sessionId,
      title: share.title,
      invite: share.invite,
      startedAt: share.startedAt,
      viewers: this.devices.viewers(sessionId).map((device) => ({ id: device.id, name: device.name, createdAt: device.createdAt, lastSeenAt: device.lastSeenAt }))
    }
  }

  // 有手机连着、正在分享或被旁观：重启会断开对方
  inUse(): boolean {
    return this.shares.size > 0 || this.server?.hasStreams === true || this.relayServer?.hasStreams === true
  }

  sharedSessions(): string[] {
    return [...this.shares.keys()]
  }

  stopShare(sessionId: string): boolean {
    if (!this.shares.delete(sessionId)) return false
    const removed = this.devices.dropShare(sessionId)
    this.relayServer?.endWatch(sessionId)
    for (const id of removed) this.relayServer?.disconnectDevice(id)
    this.relay.dropShare(sessionId)
    this.log(pick(`已停止共享会话：${sessionId}`, `Stopped sharing session: ${sessionId}`))
    this.onSharesChanged(sessionId)
    return true
  }

  // 移出旁观者时换一个新邀请：旧链接不能再加入，被移出的人拿旧链接回不来。
  // 加密通道仍认旧码，好让留下的人断线后能重连；没有新码就拿不到旁观令牌，只靠通道什么也看不到。
  async removeViewer(sessionId: string, deviceId: string): Promise<boolean> {
    if (!this.devices.viewers(sessionId).some((device) => device.id === deviceId)) return false
    this.devices.removeViewer(deviceId)
    this.relayServer?.disconnectDevice(deviceId)
    const share = this.shares.get(sessionId)
    if (share) {
      const code = randomBytes(24).toString('base64url')
      this.devices.rotateShare(code, sessionId)
      this.relay.allowShare(code, sessionId)
      const direct = this.directTunnelUrl()
      try {
        if (!direct) throw new Error('remote-off')
        share.invite = await this.watchInvite(direct, code, share.title, sessionId)
      } catch (error) {
        share.invite = ''
        this.log(pick(`没能生成新的共享邀请，请停止共享后重新开始：${error instanceof Error ? error.message : String(error)}`, `Could not create a new share invite. Stop sharing and start again: ${error instanceof Error ? error.message : String(error)}`))
      }
      this.log(pick(`已移出旁观者并更换邀请：${sessionId}`, `Removed a viewer and replaced the invite: ${sessionId}`))
    }
    this.onSharesChanged(sessionId)
    return true
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.stopPiRemote?.()
    await this.applying.catch(() => undefined)
    this.serverHandlers.stopDesktop?.()
    this.outgoing.dispose()
    this.relay.stop()
    this.direct.dispose()
    const relayServer = this.relayServer
    this.relayServer = null
    await relayServer?.stop().catch(() => undefined)
    return this.stopServer()
  }

  publish(message: MainPush): void {
    if (!this.server && !this.relayServer) return
    const payload = remotePushPayload(message.ch, message.payload)
    if (message.ch === 'runs') {
      if (Array.isArray(payload)) for (const sid of payload) {
        if (typeof sid !== 'string' || this.serverHandlers.unreadRuns?.(sid).length !== 0) continue
        this.server?.publishSeen(sid)
        this.relayServer?.publishSeen(sid)
      }
      return
    }
    const projected = { ...message, payload } as MainPush
    this.outgoing.push(projected)
    const notice = buildPushNoticeFromEvent(projected.ch, projected.payload)
    if (notice) void this.webPush.notify(notice).catch(() => undefined)
    if (!this.shares.size || !this.relayServer) return
    const watch = watchProjection(message, (sessionId) => this.shares.has(sessionId))
    if (watch) this.relayServer.publishWatch(watch.sessionId, watch.channel, watch.payload)
  }

  private deliver(message: MainPush): void {
    if (!this.server && !this.relayServer) return
    this.server?.publish(message)
    this.relayServer?.publish(message)
  }

  startPairing(): { code: string; expiresAt: number } {
    return this.devices.startPairing()
  }

  cancelPairing(): void {
    this.devices.cancelPairing()
  }

  async revoke(deviceId: string): Promise<boolean> {
    const tunnelClientId = (await this.devices.list()).find((device) => device.id === deviceId)?.tunnelClientId
    const revoked = await this.devices.revoke(deviceId)
    if (revoked) {
      // 写过 SSH 授权的设备：吊销时一并清理（需要时再弹一次管理员确认）
      void this.cleanupSsh(deviceId)
      this.serverHandlers.stopDesktop?.(deviceId)
      this.server?.disconnectDevice(deviceId)
      this.relayServer?.disconnectDevice(deviceId)
      void this.webPush.unsubscribe(deviceId).catch(() => undefined)
      if (tunnelClientId) await this.relay.revoke(tunnelClientId)
    }
    return revoked
  }

  /**
   * SSH 完全控制开关：只有被控端自己的设置页能调。打开时在 Windows 上一键配置（检测已有 sshd、经 UAC 提权装服务、
   * 加授权、收紧防火墙），关掉时同样清理；其它系统和配置不成时设置页给出可复制的命令
   */
  async setDeviceSsh(deviceId: string, on: boolean): Promise<boolean> {
    const changed = await this.devices.setSsh(deviceId, on)
    if (!changed) return false
    if (!on) {
      this.serverHandlers.stopDesktop?.(deviceId)
      const tunnelClientId = (await this.devices.list()).find((device) => device.id === deviceId)?.tunnelClientId
      if (tunnelClientId) this.relay.closeSshStreams(tunnelClientId)
    }
    this.log(on
      ? pick('已为一台设备打开 SSH 完全控制开关', 'Turned on SSH full control for a device')
      : pick('已为一台设备关闭 SSH 完全控制开关', 'Turned off SSH full control for a device'))
    // 任务先排上队再返回，设置页马上能看到进度；不等它跑完
    await this.startSshSetup(deviceId)
    return true
  }

  /** 经加密隧道连本机 sshd：隧道身份对应的设备开着 SSH、没吊销、交过公钥才给端口 */
  private async sshTunnelPort(clientId: string): Promise<number | null> {
    const device = (await this.devices.list()).find((item) => item.tunnelClientId === clientId)
    if (!device || !device.ssh || device.revokedAt !== null || device.kind === 'viewer' || !device.sshPublicKey) return null
    return (await this.serverHandlers.sshInfo?.())?.port ?? null
  }

  async setDeviceDesktop(deviceId: string, on: boolean): Promise<boolean> {
    if (on && !this.serverHandlers.desktop) return false
    const saved = await this.devices.setDesktop(deviceId, on)
    if (!on) this.serverHandlers.stopDesktop?.(deviceId)
    if (saved) this.log(on ? 'Desktop assistance enabled for a paired device' : 'Desktop assistance revoked')
    return saved
  }

  /** 按开关现在的状态配置或清理；失败后设置页的「重试」也走这里 */
  async runSshSetup(deviceId: string): Promise<void> {
    const started = await this.startSshSetup(deviceId)
    await started?.done
  }

  private async startSshSetup(deviceId: string): Promise<{ done: Promise<unknown> } | null> {
    const device = (await this.devices.list()).find((item) => item.id === deviceId)
    if (!device) return null
    if (device.ssh && device.revokedAt === null && device.sshPublicKey) {
      const host = this.server?.info.host ?? ''
      const prefix = candidateAddresses().find((entry) => entry.address === host)?.prefix
      return { done: this.sshSetup.enable({ deviceId, publicKey: device.sshPublicKey, host, prefix }) }
    }
    return { done: this.sshSetup.disable({ deviceId }) }
  }

  async forget(deviceId: string): Promise<boolean> {
    const tunnelClientId = (await this.devices.list()).find((device) => device.id === deviceId)?.tunnelClientId
    const forgotten = await this.devices.forget(deviceId)
    if (forgotten) {
      void this.cleanupSsh(deviceId)
      void this.webPush.unsubscribe(deviceId).catch(() => undefined)
    }
    if (forgotten && tunnelClientId) {
      await this.relay.revoke(tunnelClientId)
      await this.relay.forget(tunnelClientId)
    }
    return forgotten
  }

  /** 吊销已经生效，清理失败只记日志，不回滚；设置页仍能从 SSH 任务状态看到失败 */
  private async cleanupSsh(deviceId: string): Promise<void> {
    try {
      const job = await this.sshSetup.disable({ deviceId })
      if (job?.phase === 'failed') this.log(pick(`SSH 授权清理失败（设备 ${deviceId}）：${job.reason ?? 'failed'}`, `SSH authorization cleanup failed (device ${deviceId}): ${job.reason ?? 'failed'}`), 'error')
    } catch (error) {
      this.log(pick(`SSH 授权清理失败（设备 ${deviceId}）：${error instanceof Error ? error.message : String(error)}`, `SSH authorization cleanup failed (device ${deviceId}): ${error instanceof Error ? error.message : String(error)}`), 'error')
    }
  }

  hostIdentity(): Promise<string> {
    return this.relay.identity()
  }

  async resetIdentity(): Promise<{ revokedDevices: number; hostFingerprint: string }> {
    this.serverHandlers.stopDesktop?.()
    let revokedDevices = 0
    for (const device of await this.devices.list()) {
      if (device.revokedAt === null && await this.devices.revoke(device.id)) revokedDevices += 1
      void this.cleanupSsh(device.id)
    }
    this.server?.disconnectAll()
    this.relayServer?.disconnectAll()
    await this.webPush.resetVapidKeys().catch(() => undefined)
    const hostFingerprint = await this.relay.resetIdentity()
    this.identityVersion++
    this.cancelRelayPairing()
    for (const sessionId of [...this.shares.keys()]) this.stopShare(sessionId)
    this.log(pick('已更换本机配对身份：主机密钥已更换，旧连接失效，所有设备需要重新配对', 'Host identity replaced: the host key changed, old connections no longer work and every device must pair again'))
    return { revokedDevices, hostFingerprint }
  }

  async status(): Promise<RemoteAccessStatus> {
    const info = this.server?.info
    return {
      enabled: this.settings.enabled || this.envOverride() !== null,
      hostFingerprint: await this.relay.identity().catch(() => ''),
      running: !!this.server?.running,
      host: info?.host ?? '',
      port: info?.port ?? this.settings.port,
      addresses: candidateAddresses(),
      pairing: this.devices.currentPairing(),
      devices: await this.devices.list(),
      error: this.lastError,
      relay: {
        ...(await this.relay.status()),
        pairing: this.relayPairing && this.relayPairing.expiresAt > Date.now() ? this.relayPairing : null
      },
      ssh: await this.sshSetup.status()
    }
  }
}
