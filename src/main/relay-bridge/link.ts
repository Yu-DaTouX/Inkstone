import { pick } from '../../shared/ui-lang'
import { SEALED_FRAME_MAX, type Pipe } from './tunnel'

const PING_MS = 25_000
const DEAD_MS = 75_000
const CONNECT_TIMEOUT_MS = 15_000
const MAX_PIPES = 32
const RELAY_MESSAGE_MAX = SEALED_FRAME_MAX + 4096

export interface WsLike {
  readonly readyState: number
  readonly bufferedAmount?: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'open' | 'message' | 'close' | 'error', fn: (ev: { data?: unknown; code?: number }) => void): void
}
export type WsCtor = new (url: string) => WsLike

export function relayWsBase(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/^http(s?):\/\//, 'ws$1://')
}

class VirtualPipe implements Pipe {
  onmessage?: (text: string) => void
  onclose?: () => void
  open = true
  constructor(private readonly link: RelayLink, readonly id: number) {}
  send(text: string): void {
    if (this.open) this.link.forward(this.id, text)
  }
  close(): void {
    if (!this.open) return
    this.link.kick(this.id)
    this.ended()
  }
  buffered(): number {
    return this.link.buffered()
  }
  ended(): void {
    if (!this.open) return
    this.open = false
    this.onclose?.()
  }
}

export interface RelayLinkOptions {
  url: string
  secret: string
  onPipe(pipe: Pipe): void
  onState?(connected: boolean, detail?: string): void
  log?(text: string): void
  WebSocket?: WsCtor
}

export class RelayLink {
  private ws: WsLike | undefined
  private readonly pipes = new Map<number, VirtualPipe>()
  private stopped = true
  private delayMs = 2_000
  private lastPong = 0
  private pinger: ReturnType<typeof setInterval> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private connectTimer: ReturnType<typeof setTimeout> | undefined
  connected = false

  constructor(private readonly opts: RelayLinkOptions) {}

  start(): void {
    this.stopped = false
    this.connect()
  }

  stop(): void {
    this.stopped = true
    if (this.retry) clearTimeout(this.retry)
    this.retry = undefined
    this.teardown()
  }

  forward(id: number, text: string): void {
    this.raw(JSON.stringify({ t: 'msg', c: id, d: text }))
  }

  buffered(): number {
    const amount = this.ws?.bufferedAmount
    return typeof amount === 'number' && Number.isFinite(amount) ? amount : 0
  }

  kick(id: number): void {
    this.pipes.delete(id)
    this.raw(JSON.stringify({ t: 'kick', c: id }))
  }

  private raw(text: string): void {
    try {
      if (this.ws && this.ws.readyState === 1) this.ws.send(text)
    } catch {
    }
  }

  private connect(): void {
    if (this.stopped) return
    const Ctor = this.opts.WebSocket ?? (globalThis.WebSocket as unknown as WsCtor)
    let ws: WsLike
    try {
      ws = new Ctor(`${relayWsBase(this.opts.url)}/v1/host?key=${encodeURIComponent(this.opts.secret)}`)
    } catch (error) {
      this.opts.log?.(`中继连接失败：${error instanceof Error ? error.message : String(error)}`)
      this.schedule()
      return
    }
    this.ws = ws
    this.connectTimer = setTimeout(() => {
      this.connectTimer = undefined
      if (this.ws !== ws || this.connected) return
      this.opts.log?.('中继连接超时，重连')
      this.opts.onState?.(false, pick('连接中继超时', 'Timed out connecting to the relay'))
      this.teardown(true)
      this.schedule()
    }, CONNECT_TIMEOUT_MS)
    this.connectTimer.unref?.()
    ws.addEventListener('open', () => {
      if (this.ws !== ws) return
      this.clearConnectTimer()
      this.connected = true
      this.lastPong = Date.now()
      this.opts.onState?.(true)
      this.pinger = setInterval(() => {
        if (Date.now() - this.lastPong > DEAD_MS) {
          this.opts.log?.('中继心跳超时，重连')
          this.teardown()
          this.schedule()
          return
        }
        this.raw('ping')
      }, PING_MS)
      this.pinger.unref?.()
    })
    ws.addEventListener('message', (ev) => {
      // 中继重启后管道编号可能复用。
      if (this.ws === ws) this.onRelayMessage(typeof ev.data === 'string' ? ev.data : String(ev.data))
    })
    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return
      const detail = ev.code === 4001 ? pick('另一个程序用同一个房间连上了中继，本机被顶替', 'Another program joined the relay with the same room and replaced this computer') : pick(`连接断开（${ev.code ?? '?'}）`, `Disconnected (${ev.code ?? '?'})`)
      this.teardown(true)
      this.opts.onState?.(false, detail)
      if (ev.code !== 4001) this.schedule()
    })
    ws.addEventListener('error', () => {
    })
  }

  private schedule(): void {
    if (this.stopped || this.retry) return
    const wait = this.delayMs
    this.delayMs = Math.min(this.delayMs * 2, 60_000)
    this.retry = setTimeout(() => {
      this.retry = undefined
      this.connect()
    }, wait)
    this.retry.unref?.()
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) clearTimeout(this.connectTimer)
    this.connectTimer = undefined
  }

  private teardown(silent = false): void {
    const was = this.connected
    this.connected = false
    this.clearConnectTimer()
    if (this.pinger) clearInterval(this.pinger)
    this.pinger = undefined
    const ws = this.ws
    this.ws = undefined
    try {
      ws?.close()
    } catch {
    }
    for (const p of this.pipes.values()) p.ended()
    this.pipes.clear()
    if (was && !silent) this.opts.onState?.(false)
  }

  private onRelayMessage(text: string): void {
    if (text === 'pong') {
      this.delayMs = 2_000
      this.lastPong = Date.now()
      return
    }
    if (text.length > RELAY_MESSAGE_MAX) {
      this.opts.log?.('中继消息过大，已丢弃')
      return
    }
    let msg: { t?: unknown; c?: unknown; d?: unknown }
    try {
      msg = JSON.parse(text) as typeof msg
    } catch {
      return
    }
    const id = Number(msg.c)
    if (!Number.isInteger(id)) return
    if (msg.t === 'open') {
      if (this.pipes.has(id)) return
      if (this.pipes.size >= MAX_PIPES) {
        this.opts.log?.('中继并发连接过多，已拒绝新连接')
        this.raw(JSON.stringify({ t: 'kick', c: id }))
        return
      }
      const pipe = new VirtualPipe(this, id)
      this.pipes.set(id, pipe)
      this.opts.onPipe(pipe)
    } else if (msg.t === 'msg' && typeof msg.d === 'string') {
      this.pipes.get(id)?.onmessage?.(msg.d)
    } else if (msg.t === 'close') {
      const pipe = this.pipes.get(id)
      this.pipes.delete(id)
      pipe?.ended()
    }
  }
}
