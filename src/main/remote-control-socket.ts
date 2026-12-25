import type { WebSocket } from 'ws'
import { REMOTE_CONTROL_MAX_SOCKETS, remoteControlSocketUrlAllowed, type RemoteControlPortFrame } from '../shared/remote-control'
import { pick } from '../shared/ui-lang'
import type { TunnelSocket } from '../shared/remote-tunnel-client'

// 隧道帧本身已端到端加密，主进程只转发密文，不碰密钥
const MAX_FRAME_BYTES = 24 * 1024 * 1024 + 4096
const HANDSHAKE_MS = 10_000
const PING_MS = 25_000

/** MessagePortMain 用到的那一小部分，测试里可以换成内存假端口 */
export interface BridgePort {
  postMessage(message: unknown): void
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown
  on(event: 'close', listener: () => void): unknown
  start(): void
  close(): void
}

export interface RemoteControlSockets {
  open(url: unknown, port: BridgePort): boolean
  closeAll(): void
  readonly size: number
}

let cachedWebSocket: typeof WebSocket | null = null
let loadingWebSocket: Promise<typeof WebSocket> | null = null

function loadWebSocket(): Promise<typeof WebSocket> {
  if (cachedWebSocket) return Promise.resolve(cachedWebSocket)
  loadingWebSocket ??= import('ws').then((mod) => {
    cachedWebSocket = mod.WebSocket
    return cachedWebSocket
  })
  return loadingWebSocket
}

function safeCloseCode(code: unknown): number {
  return typeof code === 'number' && (code === 1000 || (code >= 3000 && code <= 4999)) ? code : 1000
}

function wsText(data: Buffer | ArrayBuffer | Buffer[]): string {
  return Buffer.isBuffer(data) ? data.toString('utf8') : Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data).toString('utf8')
}

interface ManagedSocket {
  send(data: string): boolean
  close(code?: number, reason?: string): void
  terminate(): void
}

function connectNodeWs(
  url: string,
  opts: { WebSocketImpl?: typeof WebSocket; log?: (text: string) => void },
  handlers: { onOpen(): void; onText(text: string): void; onError(): void; onClose(code: number, reason: string): void }
): ManagedSocket {
  let ws: WebSocket | null = null
  let closed = false
  let alive = true
  let ping: ReturnType<typeof setInterval> | null = null
  const finish = (code: number, reason: string): void => {
    if (closed) return
    closed = true
    if (ping) { clearInterval(ping); ping = null }
    handlers.onClose(code, reason)
  }
  const attach = (Impl: typeof WebSocket): void => {
    if (closed) return
    // 不带 Origin：被控端的隧道入口只放行无来源、同源或手机 App 的连接
    const next = new Impl(url, { handshakeTimeout: HANDSHAKE_MS, perMessageDeflate: false, maxPayload: MAX_FRAME_BYTES, followRedirects: false })
    ws = next
    ping = setInterval(() => {
      if (next.readyState !== next.OPEN) return
      if (!alive) { next.terminate(); return }
      alive = false
      try { next.ping() } catch {}
    }, PING_MS)
    ping.unref?.()
    next.on('open', () => { if (!closed) handlers.onOpen() })
    next.on('pong', () => { alive = true })
    next.on('message', (data, binary) => {
      alive = true
      if (closed) return
      if (binary) { next.close(1003, 'text only'); return }
      handlers.onText(wsText(data as Buffer | ArrayBuffer | Buffer[]))
    })
    next.on('error', (error) => {
      opts.log?.(pick(`远程控制隧道出错：${error.message}`, `Remote control tunnel error: ${error.message}`))
      if (!closed) handlers.onError()
    })
    next.on('close', (code, reason) => finish(code || 1006, reason.toString('utf8').slice(0, 120)))
  }
  const syncImpl = opts.WebSocketImpl ?? cachedWebSocket
  if (syncImpl) attach(syncImpl)
  else void loadWebSocket().then(attach, (error: unknown) => {
    opts.log?.(pick(`远程控制隧道加载失败：${error instanceof Error ? error.message : String(error)}`, `Remote control tunnel load failed: ${error instanceof Error ? error.message : String(error)}`))
    if (!closed) handlers.onError()
    finish(1006, 'load failed')
  })
  return {
    send(data) {
      if (closed || !ws || ws.readyState !== ws.OPEN) return false
      ws.send(data)
      return true
    },
    close(code, reason) {
      if (closed) return
      const safe = safeCloseCode(code)
      const text = typeof reason === 'string' ? reason.slice(0, 120) : ''
      if (!ws) finish(safe, text)
      else if (ws.readyState === ws.CONNECTING) ws.terminate()
      else ws.close(safe, text)
    },
    terminate() {
      if (ws && (ws.readyState === ws.CONNECTING || ws.readyState === ws.OPEN)) ws.terminate()
      else finish(1001, 'closed')
    }
  }
}

export function createRemoteControlSockets(opts: { log?: (text: string) => void; WebSocketImpl?: typeof WebSocket } = {}): RemoteControlSockets {
  const live = new Set<ManagedSocket>()

  const open = (url: unknown, port: BridgePort): boolean => {
    const post = (frame: RemoteControlPortFrame): void => { try { port.postMessage(frame) } catch {} }
    const reject = (code: number, message: string): false => {
      post({ t: 'error', message })
      post({ t: 'close', code, reason: message })
      port.close()
      return false
    }
    if (!remoteControlSocketUrlAllowed(url)) return reject(1008, 'url not allowed')
    if (live.size >= REMOTE_CONTROL_MAX_SOCKETS) return reject(1013, 'too many sockets')
    const managed = connectNodeWs(url as string, opts, {
      onOpen: () => post({ t: 'open' }),
      onText: (d) => post({ t: 'msg', d }),
      onError: () => post({ t: 'error' }),
      onClose: (code, reason) => {
        live.delete(managed)
        post({ t: 'close', code, reason })
        try { port.close() } catch {}
      }
    })
    live.add(managed)
    port.on('message', (event) => {
      const frame = event.data as Partial<RemoteControlPortFrame> | null
      if (!frame || typeof frame !== 'object') return
      if (frame.t === 'send' && typeof frame.d === 'string') managed.send(frame.d)
      else if (frame.t === 'close') managed.close(frame.code, frame.reason)
    })
    port.on('close', () => managed.terminate())
    port.start()
    return true
  }

  return {
    open,
    closeAll() { for (const ws of [...live]) ws.terminate() },
    get size() { return live.size }
  }
}

/** 主进程自己用的隧道连接（配对、交公钥、中继上的 SSH）：和网页那边一样的地址白名单、心跳和帧大小上限 */
export function openNodeTunnelSocket(url: string, opts: { WebSocketImpl?: typeof WebSocket; log?: (text: string) => void } = {}): TunnelSocket {
  const socket: TunnelSocket = {
    onopen: null, onmessage: null, onerror: null, onclose: null,
    send() { throw new Error('socket closed') },
    close() {}
  }
  if (!remoteControlSocketUrlAllowed(url)) {
    setTimeout(() => { socket.onerror?.(); socket.onclose?.({ code: 1008, reason: 'url not allowed' }) }, 0)
    return socket
  }
  const managed = connectNodeWs(url, opts, {
    onOpen: () => socket.onopen?.(),
    onText: (data) => socket.onmessage?.({ data }),
    onError: () => socket.onerror?.(),
    onClose: (code, reason) => socket.onclose?.({ code, reason })
  })
  socket.send = (text) => { if (!managed.send(text)) throw new Error('socket closed') }
  socket.close = (code, reason) => {
    managed.close(code, reason)
    socket.onclose?.({ code: code ?? 1000, reason: reason ?? '' })
  }
  return socket
}
