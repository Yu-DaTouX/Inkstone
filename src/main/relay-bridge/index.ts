import { pick } from '../../shared/ui-lang'
import { createHmac } from 'node:crypto'
import { relayAddressKey, relayBackups } from '../../shared/relay-addresses'
import { hostname } from 'node:os'
import { formatHostFingerprint } from '../../shared/host-identity'
import { sha256, toB64u, type KeyPair } from './crypto'
import { RelayLink, relayWsBase, type WsCtor } from './link'
import { RelayBridgeStore, roomIdFor, type RelayClient, type RelayClientKind } from './store'
import { TunnelSession, type Pipe, type TunnelTarget } from './tunnel'

export interface RelayBridgeSettings {
  enabled: boolean
  url: string
  backups?: string[]
}

async function roomsFor(settings: RelayBridgeSettings, primary: string) {
  return Promise.all([settings.url, ...(settings.backups ?? [])].map(async (url, index) => {
    const secret = index === 0 ? primary : createHmac('sha256', primary)
      .update('inkstone/backup-room/v1:' + relayAddressKey(url)).digest('base64url').slice(0, 32)
    const roomId = await roomIdFor(secret)
    return { url, secret, roomId, join: `${relayWsBase(url)}/v1/join/${roomId}` }
  }))
}

export type RelayClientView = Omit<RelayClient, 'key' | 'kind'> & { kind: 'phone'; online: boolean; via?: 'direct' | 'relay' }

export interface RelayBridgeStatus {
  enabled: boolean
  url: string
  connected: boolean
  detail: string | null
  routes: { url: string; connected: boolean; detail: string | null }[]
  clients: RelayClientView[]
}

export interface RelayBridgeOptions {
  target(): TunnelTarget | null
  /** 经隧道连本机 sshd：按隧道身份查对应的设备是否开了 SSH，开了给 sshd 端口 */
  sshPort?(clientId: string): Promise<number | null>
  startYanPairing(): { code: string; expiresAt: number }
  log?(text: string, level?: 'info' | 'error'): void
  WebSocket?: WsCtor
}

export class RelayBridge {
  readonly store: RelayBridgeStore
  private readonly links = new Map<string, { link: RelayLink; detail: string | null }>()
  private linkVersion = 0
  private rotating?: Promise<void>
  private settings: RelayBridgeSettings = { enabled: false, url: '' }
  private detail: string | null = null
  private readonly sessions = new Set<TunnelSession>()
  private readonly relaySessions = new WeakSet<TunnelSession>()
  // 手机配对一律走这条加密隧道，只看隧道本身分不出是内网直连还是公网中继；记下每个身份最近一次实际走的路
  private readonly lastVia = new Map<string, 'direct' | 'relay'>()
  private key: KeyPair | null = null

  private readonly expirer: ReturnType<typeof setInterval>

  constructor(dataDir: string, private readonly opts: RelayBridgeOptions) {
    this.store = new RelayBridgeStore(dataDir)
    this.store.onMigrated = () => this.opts.log?.(pick('加密通道已升级到 X25519：主机身份已更换，手机需要重新配对', 'The encrypted channel now uses X25519: the host identity changed, so phones need to pair again'))
    this.expirer = setInterval(() => void this.sweepExpiredIdentities(), 60_000)
    this.expirer.unref?.()
  }

  async sweepExpiredIdentities(): Promise<void> {
    let expired: Set<string>
    try {
      expired = new Set(await this.store.expireUnpaired())
    } catch {
      return
    }
    let closed = 0
    for (const session of [...this.sessions]) {
      const id = session.client?.id
      if (!id) continue
      if (session.client?.kind === 'viewer') {
        if (this.store.shareActive(session.client.watchSessionId)) continue
        session.close()
        closed += 1
        continue
      }
      let alive = expired.has(id)
      if (!alive) alive = await this.store.isActive(id).catch(() => false)
      if (alive) continue
      session.close()
      closed += 1
    }
    if (closed) this.opts.log?.(pick('未完成配对或已失效的隧道身份已断开', 'Tunnel identities that never finished pairing or are no longer valid were disconnected'))
  }

  async apply(settings: RelayBridgeSettings | undefined): Promise<void> {
    const url = (settings?.url ?? '').trim()
    const next = { enabled: !!settings?.enabled, url, backups: relayBackups(url, settings?.backups) }
    const same = this.links.size && next.enabled && next.url === this.settings.url &&
      JSON.stringify(next.backups) === JSON.stringify(this.settings.backups)
    this.settings = next
    if (same) return
    this.stopLink()
    if (!next.enabled) return
    if (!/^(https?|wss?):\/\/[^\s/]+/.test(next.url)) {
      this.detail = pick('中继地址无效：应为 https://… 开头', 'Invalid relay address: it must start with https://')
      return
    }
    const version = this.linkVersion
    if (this.rotating) await this.rotating
    const hostKey = await this.store.hostKey()
    const rooms = await roomsFor(next, await this.store.secret())
    if (version !== this.linkVersion) return
    for (const { url, secret, roomId } of rooms) {
      const link = new RelayLink({
        url, secret, roomId,
        WebSocket: this.opts.WebSocket,
        log: (text) => this.opts.log?.(text),
        onState: (connected, detail) => {
          const route = this.links.get(url)
          if (route?.link !== link) return
          route.detail = connected ? null : (detail ?? pick('中继连接断开，正在重连', 'Relay connection lost; reconnecting'))
        },
        onPipe: (pipe) => {
          if (version !== this.linkVersion) return pipe.close(1001, 'stopped')
          this.open(pipe, hostKey, true)
        }
      })
      this.links.set(url, { link, detail: pick('正在连接中继…', 'Connecting to the relay…') })
      link.start()
    }
  }

  private open(pipe: Pipe, hostKey: KeyPair, viaRelay: boolean): void {
    const session = new TunnelSession(pipe, {
      hostKey,
      authenticate: (key, name, pair, kind) => this.store.authenticate(key, name, pair, kind),
      target: () => this.opts.target(),
      sshPort: (client) => this.opts.sshPort?.(client.id) ?? Promise.resolve(null),
      onOpen: (s) => {
        this.sessions.add(s)
        if (s.client?.id) this.lastVia.set(s.client.id, viaRelay ? 'relay' : 'direct')
      },
      onClose: (s) => this.sessions.delete(s),
      log: (text) => this.opts.log?.(text)
    })
    if (viaRelay) this.relaySessions.add(session)
  }

  async prepare(): Promise<void> {
    if (this.rotating) await this.rotating
    if (this.key) return
    const key = await this.store.hostKey()
    if (!this.rotating) this.key = key
  }

  acceptPipe(pipe: Pipe): void {
    if (!this.key) {
      pipe.close(1013, 'not ready')
      return
    }
    this.open(pipe, this.key, false)
  }

  async invite(kind: RelayClientKind | 'any' = 'any'): Promise<{ hostKey: string; code: string; hostFingerprint: string }> {
    const hostKey = await this.store.hostKey()
    return { hostKey: toB64u(hostKey.raw), code: this.store.startPairing(kind).code, hostFingerprint: await this.identity() }
  }

  inviteActive(code: string): boolean {
    return this.store.pairingCodeActive(code)
  }

  allowShare(code: string, sessionId: string): void {
    this.store.allowShare(code, sessionId)
  }

  dropShare(sessionId: string, graceMs = 500): void {
    this.store.dropShare(sessionId)
    const close = (): void => {
      for (const s of [...this.sessions]) {
        if (s.client?.kind === 'viewer' && s.client.watchSessionId === sessionId && !this.store.shareActive(sessionId)) s.close()
      }
    }
    if (graceMs <= 0) return close()
    setTimeout(close, graceMs).unref?.()
  }

  async hostPublicKey(): Promise<string> {
    return toB64u((await this.store.hostKey()).raw)
  }

  async identity(): Promise<string> {
    return formatHostFingerprint(await sha256((await this.store.hostKey()).raw))
  }

  async resetIdentity(): Promise<string> {
    const wasEnabled = this.settings.enabled && !!this.settings.url
    this.stopLink()
    const version = this.linkVersion
    for (const s of [...this.sessions]) s.close()
    this.sessions.clear()
    this.key = null
    const rotating = this.rotating = this.store.resetIdentity()
    try {
      await rotating
    } finally {
      if (this.rotating === rotating) this.rotating = undefined
      // 没换成时旧身份仍有效，也要把直连和中继接回来
      await this.prepare()
      if (wasEnabled && version === this.linkVersion) await this.apply(this.settings)
    }
    this.opts.log?.(pick('已更换主机身份，旧连接与旧配对全部失效', 'Host identity replaced; old connections and pairings no longer work'))
    return this.identity()
  }

  private stopLink(): void {
    this.linkVersion++
    for (const { link } of this.links.values()) link.stop()
    this.links.clear()
    for (const s of [...this.sessions]) {
      if (!this.relaySessions.has(s)) continue
      s.close()
      this.sessions.delete(s)
    }
    this.detail = null
  }

  stop(): void {
    clearInterval(this.expirer)
    this.stopLink()
  }

  async status(): Promise<RelayBridgeStatus> {
    const routes = Array.from(this.links, ([url, { link, detail }]) => ({ url, connected: link.connected, detail }))
    const connected = routes.some(route => route.connected)
    const online = new Set([...this.sessions].filter((s) => s.isOpen).map((s) => s.client?.id))
    return {
      enabled: this.settings.enabled,
      url: this.settings.url,
      connected,
      routes,
      detail: connected ? null : routes[0]?.detail ?? this.detail,
      clients: (await this.store.list()).flatMap(({ key: _key, ...c }) => {
        if (c.kind === 'viewer') return []
        const via = this.lastVia.get(c.id)
        return [{ ...c, kind: 'phone' as const, online: online.has(c.id), ...(via ? { via } : {}) }]
      })
    }
  }

  async pairLink(kind: RelayClientKind, direct: string[] = [], webBaseUrl?: string): Promise<{ link: string; expiresAt: number }> {
    const viaRelay = this.settings.enabled && !!this.settings.url
    if (!viaRelay && !direct.length) throw new Error(pick('先打开手机接入或自建中继', 'Turn on phone access or the self-hosted relay first'))
    const hostKey = await this.store.hostKey()
    const [primary, ...backups] = viaRelay ? await roomsFor(this.settings, await this.store.secret()) : []
    const relay = this.store.startPairing(kind)
    const yan = this.opts.startYanPairing()
    const payload = {
      v: 2,
      k: 'yan',
      m: kind,
      s: toB64u(hostKey.raw),
      n: hostname().slice(0, 60),
      c: relay.code,
      ...(primary ? { r: primary.join } : {}),
      ...(backups.length ? { b: backups.map(room => room.join) } : {}),
      ...(direct.length ? { d: direct } : {}),
      y: yan.code,
      f: await this.identity()
    }
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
    const base = webBaseUrl?.trim()
    const link = base ? `${base.replace(/#.*$/, '')}#p=${encoded}` : `yan://relay#p=${encoded}`
    return { link, expiresAt: Math.min(relay.expiresAt, yan.expiresAt) }
  }

  /** 被控端关掉某台设备的 SSH 后，断开它经隧道开着的 SSH 连接 */
  closeSshStreams(clientId: string): void {
    for (const s of this.sessions) if (s.client?.id === clientId) s.closeStreams()
  }

  async revoke(id: string): Promise<boolean> {
    try {
      return await this.store.revoke(id)
    } finally {
      for (const s of this.sessions) if (s.client?.id === id) s.close()
    }
  }

  async reviveWithCode(id: string): Promise<boolean> {
    return this.store.forget(id)
  }

  forget(id: string): Promise<boolean> {
    return this.store.forget(id)
  }
}
