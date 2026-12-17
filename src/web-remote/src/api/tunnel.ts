import { x25519 } from '@noble/curves/ed25519.js'
import { gcm } from '@noble/ciphers/aes.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { randomBytes } from '@noble/hashes/utils.js'
import {
  RELAY_KEY_BYTES,
  RELAY_PROTOCOL_VERSION,
  RELAY_UPGRADE_CLOSE_CODE,
  RELAY_UPGRADE_MESSAGE,
  RelayChannel,
  concatRelayBytes,
  relayClientKeys,
  relayFrameCodec,
  relayUpgradeText,
  type RelayPrimitives
} from '@shared/relay-crypto'
import { formatHostFingerprint } from '@shared/host-identity'
import { pick } from '@shared/ui-lang'
import { RELAY_TCP_CHUNK, relayTcpFrame } from '@shared/relay-stream'
import { openTunnelSocket, type TunnelSocket } from './desktop'

export interface RelayTcpHandlers {
  onOpen(): void
  onData(bytes: Uint8Array): void
  onEnd(error?: string): void
}

const PROTOCOL_VERSION = RELAY_PROTOCOL_VERSION
const BASE64_WIRE = 1
const TEXT_PROTOCOL = 2
const HANDSHAKE_MS = 15_000
const DIRECT_MS = 2_500

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: false })

export function utf8ToBytes(text: string): Uint8Array {
  return encoder.encode(text)
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes)
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64U = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const B64_STD = new Int16Array(128).fill(-1)
const B64_URL = new Int16Array(128).fill(-1)
for (let i = 0; i < 64; i++) {
  B64_STD[B64.charCodeAt(i)] = i
  B64_URL[B64U.charCodeAt(i)] = i
}
const B64_CODES = Uint8Array.from(B64, (c) => c.charCodeAt(0))
const B64U_CODES = Uint8Array.from(B64U, (c) => c.charCodeAt(0))

function encodeB64(bytes: Uint8Array, codes: Uint8Array, pad: boolean): string {
  const parts: string[] = []
  const units = new Uint16Array(Math.min(4096, Math.ceil(bytes.length / 3) * 4))
  let u = 0
  const flush = (): void => {
    parts.push(String.fromCharCode.apply(null, units.subarray(0, u) as unknown as number[]))
    u = 0
  }
  const len = bytes.length
  const whole = len - (len % 3)
  for (let i = 0; i < whole; i += 3) {
    if (u + 4 > units.length) flush()
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    units[u++] = codes[(n >> 18) & 63]
    units[u++] = codes[(n >> 12) & 63]
    units[u++] = codes[(n >> 6) & 63]
    units[u++] = codes[n & 63]
  }
  if (u) flush()
  if (whole < len) {
    const n = (bytes[whole] << 16) | ((whole + 1 < len ? bytes[whole + 1] : 0) << 8)
    let tail = String.fromCharCode(codes[(n >> 18) & 63], codes[(n >> 12) & 63])
    if (whole + 1 < len) tail += String.fromCharCode(codes[(n >> 6) & 63])
    else if (pad) tail += '='
    if (pad) tail += '='
    parts.push(tail)
  }
  return parts.join('')
}

function decodeB64(text: string, table: Int16Array, error: string): Uint8Array {
  let end = text.length
  while (end > 0 && text.charCodeAt(end - 1) === 61) end--
  if (end % 4 === 1) throw new Error(error)
  const out = new Uint8Array(Math.floor((end * 3) / 4))
  let o = 0
  let i = 0
  const whole = end - (end % 4)
  for (; i < whole; i += 4) {
    const a = text.charCodeAt(i), b = text.charCodeAt(i + 1), c = text.charCodeAt(i + 2), d = text.charCodeAt(i + 3)
    const va = a < 128 ? table[a] : -1, vb = b < 128 ? table[b] : -1, vc = c < 128 ? table[c] : -1, vd = d < 128 ? table[d] : -1
    if ((va | vb | vc | vd) < 0) throw new Error(error)
    const n = (va << 18) | (vb << 12) | (vc << 6) | vd
    out[o++] = (n >> 16) & 255
    out[o++] = (n >> 8) & 255
    out[o++] = n & 255
  }
  if (i < end) {
    const a = text.charCodeAt(i), b = text.charCodeAt(i + 1)
    const va = a < 128 ? table[a] : -1, vb = b < 128 ? table[b] : -1
    if ((va | vb) < 0) throw new Error(error)
    out[o++] = ((va << 2) | (vb >> 4)) & 255
    if (i + 2 < end) {
      const c = text.charCodeAt(i + 2)
      const vc = c < 128 ? table[c] : -1
      if (vc < 0) throw new Error(error)
      out[o++] = (((vb & 15) << 4) | (vc >> 2)) & 255
    }
  }
  return out
}

export const toB64u = (bytes: Uint8Array): string => encodeB64(bytes, B64U_CODES, false)
export const fromB64u = (text: string): Uint8Array => decodeB64(text, B64_URL, 'invalid base64url')
export const toB64 = (bytes: Uint8Array): string => encodeB64(bytes, B64_CODES, true)
export const fromB64 = (text: string): Uint8Array => decodeB64(text, B64_STD, 'invalid base64')

export const webRelayPrimitives: RelayPrimitives = {
  publicKey: (secret) => x25519.getPublicKey(secret),
  ecdh: (secret, publicRaw) => x25519.getSharedSecret(secret, publicRaw),
  sha256: (bytes) => sha256(bytes),
  hkdf: (ikm, salt, info, length) => hkdf(sha256, ikm, salt, info, length),
  encrypt: (key, iv, plain) => gcm(key, iv).encrypt(plain),
  decrypt: (key, iv, sealed) => gcm(key, iv).decrypt(sealed),
  utf8: utf8ToBytes,
  text: bytesToUtf8,
  toB64u,
  fromB64u
}

const codec = relayFrameCodec(webRelayPrimitives)

export interface RelayConfig {
  join?: string
  direct?: string[]
  hostKey: string
  clientKey: string
}

export interface RelayPairing {
  join?: string
  direct?: string[]
  hostKey: string
  relayCode: string
  code: string
  computerName: string
  fingerprint?: string
}

export function newClientKey(): string {
  return toB64u(randomBytes(RELAY_KEY_BYTES))
}

export function hostFingerprint(hostKey: string): string {
  return formatHostFingerprint(sha256(fromB64u(hostKey)))
}

export function relayConfigCurrent(config: Pick<RelayConfig, 'hostKey' | 'clientKey'>): boolean {
  try {
    return fromB64u(config.hostKey).length === RELAY_KEY_BYTES && fromB64u(config.clientKey).length === RELAY_KEY_BYTES
  } catch {
    return false
  }
}

export function directTunnelUrl(baseUrl: string, path: string): string | null {
  const match = /^(https?):\/\/([^/\s?#]+)/i.exec(baseUrl.trim())
  if (!match) return null
  const scheme = match[1].toLowerCase() === 'https' ? 'wss' : 'ws'
  return `${scheme}://${match[2]}${path.startsWith('/') ? path : `/${path}`}`
}

function isAllowedWsUrl(url: string): boolean {
  return /^wss?:\/\/[^\s/]+/.test(url)
}

/**
 * Parses pairing links in any supported form:
 * - https://.../r/#p=<b64u>
 * - http://100.x.x.x:37892/#p=<b64u>
 * - yan://relay#p=<b64u>
 * - #p=<b64u>
 */
export function parsePairingPayload(input: string): RelayPairing | null {
  const trimmed = input.trim()
  const match = /(?:^|#)p=([A-Za-z0-9_-]+)/.exec(trimmed)
  if (!match) return null
  try {
    const raw = JSON.parse(bytesToUtf8(fromB64u(match[1]))) as Record<string, unknown>
    if (raw.v !== 2 || raw.k !== 'yan' || raw.m !== 'phone') return null
    const join = typeof raw.r === 'string' && isAllowedWsUrl(raw.r) ? raw.r : undefined
    const direct = Array.isArray(raw.d)
      ? raw.d.filter((x): x is string => typeof x === 'string' && isAllowedWsUrl(x)).slice(0, 6)
      : []
    if (!join && !direct.length) return null
    if (typeof raw.s !== 'string' || typeof raw.c !== 'string' || typeof raw.y !== 'string') return null
    if (fromB64u(raw.s).length !== RELAY_KEY_BYTES) return null
    const fingerprint = hostFingerprint(raw.s)
    if (typeof raw.f === 'string' && raw.f && raw.f !== fingerprint) return null
    return {
      ...(join ? { join } : {}),
      ...(direct.length ? { direct } : {}),
      hostKey: raw.s,
      relayCode: raw.c,
      code: raw.y,
      computerName: typeof raw.n === 'string' && raw.n.trim() ? raw.n.trim().slice(0, 60) : 'Inkstone',
      fingerprint
    }
  } catch {
    return null
  }
}

export class RelayError extends Error {
  constructor(message: string, readonly denied = false, readonly timedOut = false) {
    super(message)
    this.name = 'RelayError'
  }
}

export class TunnelResponse {
  private _text?: string
  private _bytes?: Uint8Array
  private _base64?: string

  constructor(
    readonly status: number,
    readonly headers: Record<string, string>,
    raw: { text?: string; bytes?: Uint8Array; base64?: string }
  ) {
    this._text = raw.text
    this._bytes = raw.bytes
    this._base64 = raw.base64
  }

  get text(): string {
    return (this._text ??= bytesToUtf8(this.bytes))
  }

  get bytes(): Uint8Array {
    return (this._bytes ??= this._base64 !== undefined ? fromB64(this._base64) : utf8ToBytes(this._text ?? ''))
  }

  get base64(): string {
    return (this._base64 ??= toB64(this.bytes))
  }

  get byteLength(): number {
    return this._bytes?.length ?? (this._base64 !== undefined ? Math.floor((this._base64.replace(/=+$/, '').length * 3) / 4) : this.bytes.length)
  }
}

type Pending = {
  resolve(res: TunnelResponse): void
  reject(error: Error): void
  status?: number
  headers?: Record<string, string>
  chunks: Uint8Array[]
  texts: string[]
  stream: boolean
  onStart?(status: number): void
  onChunk?(chunk: Uint8Array): void
  onText?(text: string): void
}

function pageIsHttps(): boolean {
  return typeof location !== 'undefined' && location.protocol === 'https:'
}

function compatibleDirectUrls(urls: readonly string[] | undefined): string[] {
  if (!urls?.length) return []
  const https = pageIsHttps()
  return urls.filter((u) => (https ? u.startsWith('wss://') : isAllowedWsUrl(u)))
}

export class RelayTunnel {
  private static readonly shared = new Map<string, RelayTunnel>()

  static for(config: RelayConfig, deviceName = 'Web'): RelayTunnel {
    const key = `${config.join ?? ''}|${(config.direct ?? []).join(',')}|${config.hostKey}|${config.clientKey}`
    let tunnel = this.shared.get(key)
    if (!tunnel) {
      tunnel = new RelayTunnel(config, deviceName)
      this.shared.set(key, tunnel)
    }
    return tunnel
  }

  static closeAll(): void {
    for (const tunnel of [...this.shared.values()]) tunnel.close()
    this.shared.clear()
  }

  private ws: TunnelSocket | null = null
  private channel: RelayChannel | null = null
  private ready: Promise<void> | null = null
  private version = BASE64_WIRE
  private seq = 0
  private generation = 0
  private readonly pending = new Map<string, Pending>()
  private readonly tcpStreams = new Map<string, RelayTcpHandlers>()
  via: 'direct' | 'relay' | null = null
  /** 直连成功时用的那条地址；SSH 只连这个主机 */
  directUrl: string | null = null

  private constructor(readonly config: RelayConfig, private readonly deviceName: string) {}

  private openDirect(): Promise<TunnelSocket | null> {
    const urls = compatibleDirectUrls(this.config.direct)
    if (!urls.length) return Promise.resolve(null)
    const winners = new Map<TunnelSocket, string>()
    return new Promise<TunnelSocket | null>((resolve) => {
      let settled = false
      let left = urls.length
      const sockets: TunnelSocket[] = []
      const finish = (winner: TunnelSocket | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        for (const s of sockets) {
          if (s !== winner) {
            try { s.close() } catch {}
          }
        }
        resolve(winner)
      }
      const timer = setTimeout(() => finish(null), DIRECT_MS)
      for (const url of urls) {
        let s: TunnelSocket
        try {
          s = openTunnelSocket(url)
        } catch {
          if (--left === 0) finish(null)
          continue
        }
        sockets.push(s)
        winners.set(s, url)
        const drop = (): void => {
          if (--left === 0) finish(null)
        }
        s.onopen = () => {
          s.onopen = s.onerror = s.onclose = null
          finish(s)
        }
        s.onerror = drop
        s.onclose = drop
      }
    }).then((winner) => {
      this.directUrl = winner ? winners.get(winner) ?? null : null
      return winner
    })
  }

  connect(pairCode?: string): Promise<void> {
    if (this.ready) return this.ready
    const generation = ++this.generation
    const attempt = this.openDirect().then((direct) => new Promise<void>((resolve, reject) => {
      if (generation !== this.generation) {
        try { direct?.close() } catch {}
        reject(new RelayError(pick('与电脑的连接断开了', 'Disconnected from desktop')))
        return
      }
      const joinUrl = this.config.join && (!pageIsHttps() || this.config.join.startsWith('wss://')) ? this.config.join : undefined
      if (!direct && !joinUrl) {
        reject(new RelayError(
          pageIsHttps() && this.config.direct?.length
            ? pick('当前页面为 HTTPS，无法直连明文 ws:// 地址；请开启公网中继或通过电脑本地地址访问', 'HTTPS pages cannot connect to plaintext ws://; enable relay or open the local address')
            : pick('连不上电脑：请确认手机与电脑在同一个 Tailscale / Radmin 网络，且电脑上的砚在运行', 'Cannot reach desktop. Check Tailscale/Radmin and ensure Inkstone is running.')
        ))
        return
      }
      if (!relayConfigCurrent(this.config)) {
        try { direct?.close() } catch {}
        reject(new RelayError(relayUpgradeText(), true))
        return
      }

      const clientSecret = fromB64u(this.config.clientKey)
      const ephSecret = randomBytes(RELAY_KEY_BYTES)
      let ws: TunnelSocket
      try {
        ws = direct ?? openTunnelSocket(joinUrl!)
      } catch (error) {
        reject(new RelayError(error instanceof Error ? error.message : pick('无法建立加密连接', 'Failed to open encrypted connection')))
        return
      }
      this.ws = ws
      this.via = direct ? 'direct' : 'relay'
      let state: 'hello' | 'auth' | 'open' = 'hello'
      const fail = (error: Error): void => {
        clearTimeout(timer)
        if (this.ws !== ws) return
        if (state !== 'open') reject(error)
        this.teardown(error)
      }
      const timer = setTimeout(() => fail(new RelayError(pick('连接电脑超时：请确认电脑上的砚在运行', 'Timed out connecting to desktop'))), HANDSHAKE_MS)
      const hello = (): void => {
        if (this.ws !== ws) return
        ws.send(JSON.stringify({
          t: 'hi',
          v: PROTOCOL_VERSION,
          x: TEXT_PROTOCOL,
          c: toB64u(x25519.getPublicKey(clientSecret)),
          e: toB64u(x25519.getPublicKey(ephSecret))
        }))
      }
      if (direct) hello()
      else ws.onopen = hello

      ws.onmessage = (event) => {
        if (this.ws !== ws) return
        const text = String(event.data)
        try {
          if (state === 'hello') {
            const hi = JSON.parse(text) as { t?: unknown; x?: unknown; e?: unknown }
            if (hi.t === RELAY_UPGRADE_MESSAGE) throw new RelayError(relayUpgradeText(), true)
            if (hi.t !== 'hi' || typeof hi.e !== 'string') throw new RelayError(pick('电脑的握手消息不对', 'Invalid handshake from desktop'))
            this.version = hi.x === TEXT_PROTOCOL ? TEXT_PROTOCOL : BASE64_WIRE
            this.channel = new RelayChannel(
              relayClientKeys(webRelayPrimitives, {
                clientSecret,
                ephSecret,
                hostRaw: fromB64u(this.config.hostKey),
                hostEphRaw: fromB64u(hi.e)
              }),
              codec
            )
            state = 'auth'
            ws.send(this.channel.seal({ t: 'auth', name: this.deviceName, ...(pairCode ? { pair: pairCode } : {}) }))
            return
          }
          const msg = this.channel!.open(text)
          if (state === 'auth') {
            if (msg.t === 'denied') throw new RelayError(String(msg.reason ?? pick('电脑拒绝了连接', 'Desktop refused the connection')), true)
            if (msg.t !== 'welcome') throw new RelayError(pick('电脑的回应不对', 'Invalid response from desktop'))
            state = 'open'
            clearTimeout(timer)
            resolve()
            return
          }
          this.frame(msg)
        } catch (error) {
          fail(error instanceof Error ? error : new RelayError(String(error)))
        }
      }
      ws.onerror = () => fail(new RelayError(direct ? pick('与电脑的连接断开了', 'Disconnected from desktop') : pick('连不上中继服务器：请检查网络或中继地址', 'Cannot reach relay server')))
      ws.onclose = (event) => {
        if (state === 'hello' && (event.code === RELAY_UPGRADE_CLOSE_CODE || event.code === 4400)) {
          fail(new RelayError(relayUpgradeText(), true))
          return
        }
        fail(new RelayError(
          event.code === 4004
            ? pick('电脑不在线：请确认电脑开机、砚在运行并开启了中继接入', 'Desktop offline. Check that Inkstone is running with relay enabled.')
            : pick('与电脑的连接断开了', 'Disconnected from desktop')
        ))
      }
    }))

    const ready = attempt.catch((error: unknown) => {
      if (this.ready === ready) this.teardown(error instanceof Error ? error : new RelayError(String(error)))
      throw error
    })
    this.ready = ready
    return ready
  }

  private teardown(error: Error): void {
    const ws = this.ws
    this.generation++
    this.ws = null
    this.channel = null
    this.ready = null
    try { ws?.close() } catch {}
    for (const p of this.pending.values()) p.reject(error)
    this.pending.clear()
    const streams = [...this.tcpStreams.values()]
    this.tcpStreams.clear()
    for (const s of streams) s.onEnd(error.message)
  }

  /** 经加密隧道连被控电脑本机的 sshd；被控端没给这台设备开 SSH 时立刻结束 */
  openTcp(handlers: RelayTcpHandlers): { write(bytes: Uint8Array): void; end(): void } {
    const id = `t${++this.seq}`
    this.tcpStreams.set(id, handlers)
    const fail = (error: unknown): void => {
      if (this.tcpStreams.delete(id)) handlers.onEnd(error instanceof Error ? error.message : String(error))
    }
    void this.send({ t: 'tcp', id, op: 'open' }).catch(fail)
    return {
      write: (bytes) => {
        if (!this.tcpStreams.has(id)) return
        for (let at = 0; at < bytes.length; at += RELAY_TCP_CHUNK) {
          const d = toB64(bytes.subarray(at, at + RELAY_TCP_CHUNK))
          void this.send({ t: 'tcp', id, op: 'data', d }).catch(fail)
        }
      },
      end: () => {
        if (!this.tcpStreams.delete(id)) return
        void this.send({ t: 'tcp', id, op: 'end' }).catch(() => undefined)
      }
    }
  }

  private tcpFrame(msg: Record<string, unknown>): void {
    const frame = relayTcpFrame(msg)
    const handlers = frame && this.tcpStreams.get(frame.id)
    if (!frame || !handlers) return
    if (frame.op === 'ok') handlers.onOpen()
    else if (frame.op === 'data' && frame.d) handlers.onData(fromB64(frame.d))
    else if (frame.op === 'end') {
      this.tcpStreams.delete(frame.id)
      handlers.onEnd(frame.error)
    }
  }

  reset(): void {
    this.teardown(new RelayError(pick('与电脑的连接断开了', 'Disconnected from desktop')))
  }

  close(): void {
    this.teardown(new RelayError(pick('连接已关闭', 'Connection closed')))
    for (const [key, value] of RelayTunnel.shared) if (value === this) RelayTunnel.shared.delete(key)
  }

  private frame(msg: Record<string, unknown>): void {
    if (msg.t === 'tcp') return this.tcpFrame(msg)
    const id = typeof msg.id === 'string' ? msg.id : ''
    const p = this.pending.get(id)
    if (!p) return
    try {
      if (msg.t === 'res') {
        p.status = Number(msg.status)
        p.headers = (msg.headers ?? {}) as Record<string, string>
        p.onStart?.(p.status)
        if (this.pending.get(id) !== p) return
        if (msg.stream) {
          p.stream = true
          return
        }
        this.pending.delete(id)
        p.resolve(new TunnelResponse(
          p.status,
          p.headers,
          typeof msg.text === 'string' ? { text: msg.text } : typeof msg.body === 'string' ? { base64: msg.body } : {}
        ))
      } else if (msg.t === 'chunk' && typeof msg.text === 'string') {
        if (p.onText) p.onText(msg.text)
        else p.texts.push(msg.text)
      } else if (msg.t === 'chunk' && typeof msg.data === 'string') {
        const bytes = fromB64(msg.data)
        if (p.onChunk) p.onChunk(bytes)
        else p.chunks.push(bytes)
      } else if (msg.t === 'end') {
        this.pending.delete(id)
        if (typeof msg.error === 'string') p.reject(new RelayError(msg.error))
        else p.resolve(new TunnelResponse(
          p.status ?? 502,
          p.headers ?? {},
          p.texts.length && !p.chunks.length ? { text: p.texts.join('') } : { bytes: concatRelayBytes(...p.chunks) }
        ))
      }
    } catch (error) {
      this.pending.delete(id)
      p.reject(error instanceof Error ? error : new RelayError(String(error)))
    }
  }

  private async send(frame: Record<string, unknown> | (() => Record<string, unknown>)): Promise<void> {
    await this.connect()
    if (!this.ws || !this.channel) throw new RelayError(pick('与电脑的连接断开了', 'Disconnected from desktop'))
    this.ws.send(this.channel.seal(typeof frame === 'function' ? frame() : frame))
  }

  async request(method: 'GET' | 'POST', path: string, init: { headers?: Record<string, string>; body?: string; timeoutMs?: number } = {}): Promise<TunnelResponse> {
    const id = `w${++this.seq}`
    const result = new Promise<TunnelResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        void this.send({ t: 'abort', id }).catch(() => undefined)
        reject(new RelayError(pick('请求超时：请确认电脑上的砚在运行', 'Timed out waiting for desktop'), false, true))
      }, init.timeoutMs ?? 20_000)
      this.pending.set(id, {
        resolve: (r) => { clearTimeout(timer); resolve(r) },
        reject: (e) => { clearTimeout(timer); reject(e) },
        chunks: [],
        texts: [],
        stream: false
      })
    })
    try {
      const body = init.body
      await this.send(() => ({
        t: 'req',
        id,
        method,
        path,
        headers: init.headers ?? {},
        ...(body === undefined ? {} : this.version >= TEXT_PROTOCOL ? { text: body } : { body: toB64(utf8ToBytes(body)) })
      }))
    } catch (error) {
      this.pending.get(id)?.reject(error instanceof Error ? error : new RelayError(String(error)))
      this.pending.delete(id)
    }
    return result
  }

  stream(
    path: string,
    headers: Record<string, string>,
    handlers: { onStart(status: number): void; onChunk(text: string): void; onEnd(error?: Error): void }
  ): () => void {
    const id = `s${++this.seq}`
    let done = false
    const end = (error?: Error): void => {
      if (done) return
      done = true
      handlers.onEnd(error)
    }
    const streamDecoder = new TextDecoder('utf-8', { fatal: false })
    this.pending.set(id, {
      resolve: () => end(),
      reject: (e) => end(e),
      chunks: [],
      texts: [],
      stream: true,
      onStart: handlers.onStart,
      onText: (text) => { if (text) handlers.onChunk(text) },
      onChunk: (bytes) => {
        const text = streamDecoder.decode(bytes, { stream: true })
        if (text) handlers.onChunk(text)
      }
    })
    void this.send({ t: 'req', id, method: 'GET', path, headers }).catch((error: unknown) => {
      this.pending.delete(id)
      end(error instanceof Error ? error : new RelayError(String(error)))
    })
    return () => {
      if (!this.pending.has(id)) return
      this.pending.delete(id)
      void this.send({ t: 'abort', id }).catch(() => undefined)
      end()
    }
  }
}
