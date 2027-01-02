import { request as httpRequest, type ClientRequest } from 'node:http'
import { connect as tcpConnect, type Socket } from 'node:net'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { RELAY_TCP_CHUNK, RELAY_TCP_MAX_STREAMS, relayTcpFrame, type RelayTcpFrame } from '../../shared/relay-stream'
import { StringDecoder } from 'node:string_decoder'
import { encapsulateRelay } from '../../shared/relay-kem'
import { fromB64u, generateKeyPair, nodeRelayPrimitives, nodePairingReplacedProof, RELAY_PROTOCOL_VERSION, serverSession, toB64u, type KeyPair, type SecureChannel } from './crypto'
import { RELAY_UPGRADE_CLOSE_CODE, RELAY_UPGRADE_MESSAGE } from '../../shared/relay-crypto'
import { BINARY_FRAMES_FIELD, COMPRESS_FRAMES_FIELD, decodeInnerFrame, defaultInnerHooks, encodeInnerFrame, type InnerCodecHooks, type InnerFrameMessage } from '../../shared/relay-frames'
import type { RelayClient, RelayClientKind } from './store'
import { REMOTE_CALL_PREFIX, REMOTE_IDEMPOTENCY_HEADER, REMOTE_MESSAGE_MAX_BYTES, REMOTE_VERSION_HEADER } from '../../shared/remote-protocol'
import { pick } from '../../shared/ui-lang'

export interface Pipe {
  send(text: string): void
  close(code?: number, reason?: string): void
  onmessage?: (text: string) => void
  onclose?: () => void
  buffered?(): number
  pause?(): void
  resume?(): void
}

export interface TunnelTarget {
  host: string
  port: number
  relayToken: string
}

export interface TunnelHooks {
  hostKey: KeyPair
  authenticate(clientKey: string, name: string, pair: string | undefined, kind: RelayClientKind | undefined): Promise<{ ok: true; client: RelayClient } | { ok: false; reason: string }>
  target(): TunnelTarget | null
  /** 这台设备能不能经隧道连本机 sshd：能就给 sshd 端口，否则 null */
  sshPort?(client: RelayClient): Promise<number | null>
  onOpen?(session: TunnelSession): void
  onClose?(session: TunnelSession): void
  log?(text: string): void
}

const HANDSHAKE_TIMEOUT_MS = 10_000
const MAX_BODY_B64 = 1_200_000
const VOICE_MAX_BODY_BYTES = 6 * 1024 * 1024
const INLINE_RESPONSE = 600 * 1024
const CHUNK = 512 * 1024
const MAX_REQUESTS = 16
const MAX_STREAMS = 4
const COALESCE_MS = 50
const REQUEST_TIMEOUT_MS = 120_000
const SEND_HIGH_BYTES = 8 * 1024 * 1024
const SEND_LOW_BYTES = 2 * 1024 * 1024
const STREAM_BACKLOG_BYTES = 12 * 1024 * 1024
const INBOUND_HIGH_BYTES = 8 * 1024 * 1024
const INBOUND_LOW_BYTES = 2 * 1024 * 1024
const DRAIN_POLL_MS = 20
const FORWARD_HEADERS = ['authorization', 'content-type', 'x-yan-remote-token', REMOTE_IDEMPOTENCY_HEADER, REMOTE_VERSION_HEADER, 'last-event-id', 'accept']
const VIEWER_PATHS = new Set(['/remote/v1/health', '/remote/v1/info', '/remote/v1/pair', '/remote/v1/devices/self/revoke', '/remote/v1/watch', '/remote/v1/watch/events'])
// 帧里正文的写法（x 字段）：1 = base64，2 = 文本。和加密协议版本（v）分开算
const BASE64_WIRE = 1
const TEXT_PROTOCOL = 2

function textual(contentType: string | undefined): boolean {
  const type = (contentType ?? '').toLowerCase()
  return type.startsWith('text/') || type.includes('json') || type.includes('javascript') || type.includes('xml')
}

const STREAM_BROKEN = (): string => pick('电脑上的事件流异常断开', 'The event stream on the computer was interrupted')
const BODY_BROKEN = (): string => pick('电脑上的响应传输中断', 'The response transfer from the computer was interrupted')

type Pending = { req: ClientRequest; stream: boolean; finish?(error?: string): void }

const HANDSHAKE_FRAME_MAX = 4096
export const SEALED_FRAME_MAX = 24 * 1024 * 1024

function declaredKind(value: unknown): RelayClientKind | undefined {
  return value === 'phone' || value === 'viewer' ? value : undefined
}

const nodeInnerHooks: InnerCodecHooks = {
  ...defaultInnerHooks,
  deflateRaw: (bytes) => new Uint8Array(deflateRawSync(bytes)),
  inflateRaw: (bytes) => new Uint8Array(inflateRawSync(bytes, { maxOutputLength: SEALED_FRAME_MAX }))
}

export class TunnelSession {
  private state: 'hello' | 'auth' | 'open' | 'closed' = 'hello'
  private channel: SecureChannel | undefined
  private hybrid = false
  private clientKey = ''
  private version = BASE64_WIRE
  private binaryFrames = false
  private compressFrames = false
  private chain: Promise<void> = Promise.resolve()
  private readonly timer: ReturnType<typeof setTimeout>
  private readonly pending = new Map<string, Pending>()
  private readonly sockets = new Map<string, Socket>()
  private sealing = 0
  private inbound = 0
  private inboundPaused = false
  client: RelayClient | null = null

  constructor(readonly pipe: Pipe, private readonly hooks: TunnelHooks) {
    pipe.onmessage = (text) => {
      this.inbound += text.length
      if (!this.inboundPaused && this.inbound > INBOUND_HIGH_BYTES) {
        this.inboundPaused = true
        pipe.pause?.()
      }
      this.chain = this.chain.then(() => this.handle(text)).catch((error: unknown) => this.abort(error instanceof Error ? error.message : String(error))).finally(() => {
        this.inbound -= text.length
        if (this.inboundPaused && this.inbound <= INBOUND_LOW_BYTES) {
          this.inboundPaused = false
          if (this.state !== 'closed') pipe.resume?.()
        }
      })
    }
    pipe.onclose = () => this.closed()
    this.timer = setTimeout(() => {
      if (this.state !== 'open') this.abort('握手超时')
    }, HANDSHAKE_TIMEOUT_MS)
    this.timer.unref?.()
  }

  get isOpen(): boolean {
    return this.state === 'open'
  }

  close(): void {
    this.pipe.close(1000, '')
    this.closed()
  }

  private load(): number {
    return this.sealing + (this.pipe.buffered?.() ?? 0)
  }

  private drained(): Promise<void> {
    return new Promise((resolve) => {
      const tick = (): void => {
        if (this.state === 'closed' || this.load() <= SEND_LOW_BYTES) return resolve()
        setTimeout(tick, DRAIN_POLL_MS).unref?.()
      }
      tick()
    })
  }

  private post(msg: InnerFrameMessage, size = 0): void {
    const channel = this.channel
    if (!channel || (this.state !== 'open' && msg.t !== 'welcome' && msg.t !== 'denied')) return
    this.sealing += size
    const sealed = this.binaryFrames || this.compressFrames
      ? channel.sealBytes(encodeInnerFrame(msg, { binary: this.binaryFrames, compress: this.compressFrames, hooks: nodeInnerHooks }))
      : channel.seal(msg)
    void sealed.then((frame) => {
      this.sealing -= size
      this.pipe.send(frame)
    }, () => {
      this.sealing -= size
      this.abort('加密失败')
    })
  }

  private abort(reason: string): void {
    if (this.state === 'closed') return
    this.hooks.log?.(`中继连接断开：${reason}`)
    this.pipe.close(4400, 'protocol')
    this.closed()
  }

  private closed(): void {
    if (this.state === 'closed') return
    const wasOpen = this.state === 'open'
    this.state = 'closed'
    clearTimeout(this.timer)
    for (const p of this.pending.values()) {
      p.finish?.()
      p.req.destroy()
    }
    this.pending.clear()
    for (const socket of this.sockets.values()) socket.destroy()
    this.sockets.clear()
    if (wasOpen) this.hooks.onClose?.(this)
  }

  /** 关掉经隧道开的 SSH 连接（被控端关了开关或吊销设备时） */
  closeStreams(): void {
    for (const [id, socket] of [...this.sockets]) {
      this.sockets.delete(id)
      socket.destroy()
      this.post({ t: 'tcp', id, op: 'end', error: pick('被控电脑关掉了 SSH', 'SSH was turned off on the remote computer') })
    }
  }

  private async tcp(frame: RelayTcpFrame): Promise<void> {
    const { id } = frame
    const end = (error?: string): void => this.post({ t: 'tcp', id, op: 'end', ...(error ? { error } : {}) })
    if (frame.op === 'open') {
      if (this.sockets.has(id)) return end(pick('连接 id 重复', 'Duplicate stream id'))
      if (this.sockets.size >= RELAY_TCP_MAX_STREAMS) return end(pick('同时打开的 SSH 连接太多', 'Too many SSH connections'))
      const client = this.client
      const port = client && client.kind !== 'viewer' ? await this.hooks.sshPort?.(client).catch(() => null) : null
      if (this.state !== 'open') return
      if (!port) return end(pick('被控电脑没有给这台设备打开 SSH', 'SSH is not turned on for this device on the remote computer'))
      const socket = tcpConnect({ host: '127.0.0.1', port })
      this.sockets.set(id, socket)
      socket.setNoDelay(true)
      let paused = false
      socket.on('connect', () => this.post({ t: 'tcp', id, op: 'ok' }))
      socket.on('data', (chunk: Buffer) => {
        for (let at = 0; at < chunk.length; at += RELAY_TCP_CHUNK) {
          const part = chunk.subarray(at, at + RELAY_TCP_CHUNK)
          this.post({ t: 'tcp', id, op: 'data', d: part.toString('base64') }, part.length)
        }
        if (paused || this.load() <= SEND_HIGH_BYTES) return
        paused = true
        socket.pause()
        void this.drained().then(() => {
          paused = false
          if (this.sockets.get(id) === socket) socket.resume()
        })
      })
      const finish = (error?: Error): void => {
        if (this.sockets.get(id) !== socket) return
        this.sockets.delete(id)
        end(error ? pick(`连不上本机 sshd：${error.message}`, `Cannot reach the local sshd: ${error.message}`) : undefined)
      }
      socket.on('error', (error) => finish(error))
      socket.on('close', () => finish())
      return
    }
    const socket = this.sockets.get(id)
    if (!socket) return
    if (frame.op === 'data' && frame.d) socket.write(Buffer.from(frame.d, 'base64'))
    else if (frame.op === 'end') {
      this.sockets.delete(id)
      socket.end()
    }
  }

  private async handle(text: string): Promise<void> {
    if (this.state === 'closed') return
    if (text.length > SEALED_FRAME_MAX) throw new Error('frame too large')
    if (this.state === 'hello') return this.hello(text)
    const plain = await this.channel!.openBytes(text)
    // 握手只证明对方知道本机公钥；认证通过且协商过压缩之后才肯解压
    const msg = decodeInnerFrame(plain, this.state === 'open' && this.compressFrames ? nodeInnerHooks : defaultInnerHooks)
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) throw new Error('消息格式不对')
    if (this.state === 'auth') return this.auth(msg)
    await this.frame(msg)
  }

  private async hello(text: string): Promise<void> {
    if (text.length > HANDSHAKE_FRAME_MAX) throw new Error('handshake frame too large')
    const msg = JSON.parse(text) as { t?: unknown; v?: unknown; x?: unknown; c?: unknown; e?: unknown; pq?: unknown; bin?: unknown; z?: unknown }
    if (msg.t === 'hi' && typeof msg.v === 'number' && msg.v !== RELAY_PROTOCOL_VERSION) return this.refuseVersion(msg.v)
    if (msg.t !== 'hi' || msg.v !== RELAY_PROTOCOL_VERSION || typeof msg.c !== 'string' || typeof msg.e !== 'string') throw new Error('握手消息不对')
    this.version = typeof msg.x === 'number' && msg.x >= TEXT_PROTOCOL ? TEXT_PROTOCOL : BASE64_WIRE
    this.binaryFrames = msg[BINARY_FRAMES_FIELD] === 1
    this.compressFrames = msg[COMPRESS_FRAMES_FIELD] === 1
    const serverEph = await generateKeyPair()
    const kem = msg.pq === undefined ? undefined : encapsulateRelay(nodeRelayPrimitives, msg.pq)
    this.hybrid = !!kem
    this.channel = await serverSession({ serverStatic: this.hooks.hostKey, serverEph, clientStaticRaw: fromB64u(msg.c), clientEphRaw: fromB64u(msg.e), kem })
    kem?.sharedSecret.fill(0)
    this.clientKey = msg.c
    this.state = 'auth'
    this.pipe.send(JSON.stringify({
      t: 'hi',
      v: RELAY_PROTOCOL_VERSION,
      x: this.version,
      ...(this.binaryFrames ? { [BINARY_FRAMES_FIELD]: 1 } : {}),
      ...(this.compressFrames ? { [COMPRESS_FRAMES_FIELD]: 1 } : {}),
      ...(kem ? { pq: toB64u(kem.cipherText) } : {}),
      e: toB64u(serverEph.raw)
    }))
  }

  // 对方协议版本不同：明文告诉它要更新并重新配对，再断开（新版对端据此给出明确提示）
  private refuseVersion(version: number): void {
    this.hooks.log?.(pick(`中继连接断开：对方的加密协议版本是 ${version}，需要更新并重新配对`, `Relay connection closed: the peer uses encryption protocol ${version}; update and re-pair`))
    this.pipe.send(JSON.stringify({ t: RELAY_UPGRADE_MESSAGE, v: RELAY_PROTOCOL_VERSION }))
    this.pipe.close(RELAY_UPGRADE_CLOSE_CODE, 'upgrade')
    this.closed()
  }

  private async auth(msg: Record<string, unknown>): Promise<void> {
    if (msg.t !== 'auth') throw new Error('应先认证')
    // 必须先核对加密声明，再消费一次性配对码。旧客户端不会发送声明。
    if (msg.pq !== (this.hybrid ? 1 : undefined)) throw new Error('Inconsistent ML-KEM offer')
    const result = await this.hooks.authenticate(this.clientKey, typeof msg.name === 'string' ? msg.name : '', typeof msg.pair === 'string' ? msg.pair : undefined, declaredKind(msg.kind))
    if (this.state !== 'auth') return
    if (!result.ok) {
      let replacedProof: string | undefined
      try {
        replacedProof = nodePairingReplacedProof(this.hooks.hostKey, fromB64u(this.clientKey))
      } catch {
      }
      this.post({ t: 'denied', reason: result.reason, ...(replacedProof ? { replacedProof } : {}) })
      this.hooks.log?.(`中继设备认证失败：${result.reason}`)
      setTimeout(() => this.close(), 200).unref?.()
      this.state = 'closed'
      clearTimeout(this.timer)
      return
    }
    this.client = result.client
    this.state = 'open'
    clearTimeout(this.timer)
    this.post({ t: 'welcome', pq: 1, kind: result.client.kind, name: result.client.name })
    this.hooks.onOpen?.(this)
  }

  private frame(msg: Record<string, unknown>): void | Promise<void> {
    if (msg.t === 'ping') return this.post({ t: 'pong' })
    if (msg.t === 'abort' && typeof msg.id === 'string') {
      const pending = this.pending.get(msg.id)
      this.pending.delete(msg.id)
      pending?.finish?.()
      pending?.req.destroy()
      return
    }
    if (msg.t === 'req') return void this.request(msg)
    if (msg.t === 'tcp') {
      const frame = relayTcpFrame(msg)
      if (frame) return this.tcp(frame)
    }
  }

  private fail(id: string, status: number, error: string): void {
    const text = JSON.stringify({ ok: false, error })
    this.post({ t: 'res', id, status, headers: { 'content-type': 'application/json; charset=utf-8' }, ...(this.version >= TEXT_PROTOCOL ? { text } : { body: Buffer.from(text).toString('base64') }) })
  }

  private request(msg: Record<string, unknown>): void {
    const id = typeof msg.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(msg.id) ? msg.id : null
    if (!id) return
    if (this.pending.has(id)) return this.fail(id, 400, pick('请求 id 重复', 'Duplicate request id'))
    const method = msg.method === 'GET' || msg.method === 'POST' ? msg.method : null
    const path = typeof msg.path === 'string' ? msg.path : ''
    let url: URL
    try {
      url = new URL(path, 'http://relay.local')
    } catch {
      return this.fail(id, 400, pick('路径无效', 'Invalid path'))
    }
    if (!method || !path.startsWith('/') || url.origin !== 'http://relay.local' || !url.pathname.startsWith('/remote/v1/') || url.pathname.includes('..')) {
      return this.fail(id, 403, pick('经中继只能访问砚的远程接口', 'Only the Inkstone remote API is reachable through the relay'))
    }
    const kind = this.client?.kind ?? 'phone'
    if (kind === 'viewer' && !VIEWER_PATHS.has(url.pathname)) return this.fail(id, 403, pick('旁观只能读取被共享的会话', 'A viewer can only read the shared session'))
    if (msg.stream === 'in') return this.fail(id, 400, pick('这个请求不支持流式上传', 'This request does not accept a streamed upload'))
    if (this.pending.size >= MAX_REQUESTS) return this.fail(id, 429, pick('同时进行的请求太多', 'Too many concurrent requests'))
    const target = this.hooks.target()
    if (!target) return this.fail(id, 503, pick('电脑上的远程服务没有运行', 'The remote service on the computer is not running'))

    const body = typeof msg.body === 'string' ? msg.body : ''
    const bodyText = typeof msg.text === 'string' ? msg.text : null
    const maxBytes = method !== 'POST' ? null
      : url.pathname === `${REMOTE_CALL_PREFIX}voice.transcribe` ? VOICE_MAX_BODY_BYTES
        : url.pathname === `${REMOTE_CALL_PREFIX}session.send` ? REMOTE_MESSAGE_MAX_BYTES : null
    const limit = maxBytes === null ? MAX_BODY_B64 : 4 * Math.ceil(maxBytes / 3)
    if (bodyText !== null ? Buffer.byteLength(bodyText) > (maxBytes ?? MAX_BODY_B64) : body.length > limit) return this.fail(id, 413, pick('请求太大', 'Request too large'))
    let payload = bodyText !== null ? Buffer.from(bodyText, 'utf8') : body ? Buffer.from(body, 'base64') : Buffer.alloc(0)
    if (maxBytes !== null && payload.length > maxBytes) return this.fail(id, 413, pick('请求太大', 'Request too large'))
    const given = msg.headers && typeof msg.headers === 'object' ? (msg.headers as Record<string, unknown>) : {}
    const headers: Record<string, string> = {}
    for (const name of FORWARD_HEADERS) {
      const value = given[name] ?? given[name.toLowerCase()]
      if (typeof value === 'string' && value.length <= 4096 && !/[\r\n]/.test(value)) headers[name] = value
    }
    if (url.pathname === '/remote/v1/pair' && method === 'POST') {
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(payload.toString('utf8') || '{}') as Record<string, unknown>
      } catch {
        return this.fail(id, 400, pick('配对请求格式不对', 'Invalid pairing request'))
      }
      payload = Buffer.from(JSON.stringify({ ...parsed, kind }))
      headers['content-type'] = 'application/json'
    }
    headers['x-yan-relay'] = target.relayToken
    headers['x-yan-relay-kind'] = kind
    if (this.client) headers['x-yan-relay-client'] = this.client.id
    if (payload.length) headers['content-length'] = String(payload.length)

    const req = httpRequest({ host: target.host, port: target.port, method, path: `${url.pathname}${url.search}`, headers, timeout: REQUEST_TIMEOUT_MS }, (res) => {
      const entry = this.pending.get(id)
      if (!entry || entry.req !== req) {
        res.destroy()
        return
      }
      const status = res.statusCode ?? 502
      const resHeaders: Record<string, string> = {}
      for (const name of ['content-type', 'cache-control', 'content-disposition', 'x-yan-idempotent-replay']) {
        const v = res.headers[name]
        if (typeof v === 'string') resHeaders[name] = v
      }
      const streaming = (resHeaders['content-type'] ?? '').startsWith('text/event-stream')
      const asText = this.version >= TEXT_PROTOCOL && textual(resHeaders['content-type'])
      const decoder = asText ? new StringDecoder('utf8') : null
      const chunk = (bytes: Buffer, last = false): void => {
        if (!decoder) {
          if (bytes.length) this.post({ t: 'chunk', id, data: bytes.toString('base64') }, bytes.length)
          return
        }
        const text = decoder.write(bytes) + (last ? decoder.end() : '')
        if (text) this.post({ t: 'chunk', id, text }, bytes.length)
      }
      entry.stream = streaming
      if (streaming && [...this.pending.values()].filter((p) => p.stream).length > MAX_STREAMS) {
        res.destroy()
        this.pending.delete(id)
        return this.fail(id, 429, pick('同时打开的事件流太多', 'Too many open event streams'))
      }
      if (streaming) {
        this.post({ t: 'res', id, status, headers: resHeaders, stream: true })
        let buf: Buffer[] = []
        let queuedBytes = 0
        let timer: ReturnType<typeof setTimeout> | undefined
        let finished = false
        const finish = (error?: string, discard = false) => {
          if (finished) return
          if (!discard && this.pending.get(id) === entry) flush()
          if (finished) return
          finished = true
          if (timer) clearTimeout(timer)
          if (this.pending.get(id) === entry) {
            if (!discard && decoder) chunk(Buffer.alloc(0), true)
            this.pending.delete(id)
            this.post({ t: 'end', id, ...(error ? { error } : {}) })
          }
          buf = []
        }
        const overflow = () => {
          finish(pick('事件流发送积压，请重新连接并用 last-event-id 续传', 'Event stream backlog; reconnect and resume with last-event-id'), true)
          req.destroy()
        }
        const flush = () => {
          clearTimeout(timer)
          timer = undefined
          if (!buf.length || finished) return
          if (this.load() > STREAM_BACKLOG_BYTES) return overflow()
          chunk(Buffer.concat(buf, queuedBytes))
          buf = []
          queuedBytes = 0
        }
        entry.finish = finish
        res.on('data', (c: Buffer) => {
          if (finished) return
          buf.push(c)
          queuedBytes += c.length
          const load = this.load()
          if (load > STREAM_BACKLOG_BYTES) return overflow()
          // 慢链路合并更多小事件；历史回放突发时按字节提前发，避免单帧过大。
          if (queuedBytes >= CHUNK - 64 * 1024) return flush()
          timer ??= setTimeout(flush, load > SEND_LOW_BYTES ? COALESCE_MS * 2 : COALESCE_MS)
        })
        res.on('end', () => finish())
        res.on('error', () => finish(STREAM_BROKEN()))
        res.on('aborted', () => finish(STREAM_BROKEN()))
        res.on('close', () => finish(STREAM_BROKEN()))
        return
      }
      let held: Buffer[] = []
      let heldBytes = 0
      let started = false
      let finished = false
      let paused = false
      const declared = Number(res.headers['content-length'])
      const begin = (): void => {
        started = true
        this.post({ t: 'res', id, status, headers: resHeaders, stream: true })
      }
      const sendHeld = (final: boolean): void => {
        if (!heldBytes && !final) return
        const all = held.length === 1 ? held[0] : Buffer.concat(held)
        let off = 0
        while (all.length - off >= CHUNK) {
          chunk(all.subarray(off, off + CHUNK))
          off += CHUNK
        }
        const tail = all.subarray(off)
        if (final) {
          chunk(tail, true)
          held = []
          heldBytes = 0
        } else {
          held = tail.length ? [tail] : []
          heldBytes = tail.length
        }
      }
      const finishBody = (error?: string): void => {
        if (finished) return
        finished = true
        if (this.pending.get(id) !== entry) {
          held = []
          return
        }
        this.pending.delete(id)
        if (!started) {
          if (error) {
            held = []
            return this.fail(id, 502, pick('电脑上的远程服务没有响应', 'The remote service on the computer is not responding'))
          }
          const all = held.length === 1 ? held[0] : Buffer.concat(held)
          held = []
          this.post({ t: 'res', id, status, headers: resHeaders, ...(!all.length ? {} : asText ? { text: all.toString('utf8') } : { body: all.toString('base64') }) }, all.length)
          return
        }
        if (!error) sendHeld(true)
        held = []
        this.post({ t: 'end', id, ...(error ? { error } : {}) })
      }
      entry.finish = (error) => {
        if (error) finishBody(error)
        else {
          finished = true
          held = []
        }
      }
      if (Number.isFinite(declared) && declared > INLINE_RESPONSE) begin()
      res.on('data', (c: Buffer) => {
        if (finished) return
        held.push(c)
        heldBytes += c.length
        if (!started) {
          if (heldBytes <= INLINE_RESPONSE) return
          begin()
        }
        if (heldBytes >= CHUNK) sendHeld(false)
        if (paused || this.load() <= SEND_HIGH_BYTES) return
        paused = true
        res.pause()
        void this.drained().then(() => {
          paused = false
          if (!finished) res.resume()
        })
      })
      res.on('end', () => finishBody())
      res.on('error', () => finishBody(BODY_BROKEN()))
      res.on('aborted', () => finishBody(BODY_BROKEN()))
      res.on('close', () => finishBody(BODY_BROKEN()))
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', () => {
      const entry = this.pending.get(id)
      if (!entry || entry.req !== req) return
      if (entry.finish) return entry.finish(entry.stream ? STREAM_BROKEN() : BODY_BROKEN())
      this.pending.delete(id)
      this.fail(id, 502, pick('电脑上的远程服务没有响应', 'The remote service on the computer is not responding'))
    })
    this.pending.set(id, { req, stream: false })
    req.end(payload)
  }
}
