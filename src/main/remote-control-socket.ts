import { WebSocket } from 'ws'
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

export function createRemoteControlSockets(opts: { log?: (text: string) => void; WebSocketImpl?: typeof WebSocket } = {}): RemoteControlSockets {
  const live = new Set<WebSocket>()
  const Impl = opts.WebSocketImpl ?? WebSocket

  const open = (url: unknown, port: BridgePort): boolean => {
    const post = (frame: RemoteControlPortFrame): void => {
      try { port.postMessage(frame) } catch { }
    }
    if (!remoteControlSocketUrlAllowed(url)) {
      post({ t: 'error', message: 'url not allowed' })
      post({ t: 'close', code: 1008, reason: 'url not allowed' })
      port.close()
      return false
    }
    if (live.size >= REMOTE_CONTROL_MAX_SOCKETS) {
      post({ t: 'error', message: 'too many sockets' })
      post({ t: 'close', code: 1013, reason: 'too many sockets' })
      port.close()
      return false
    }
    // 不带 Origin：被控端的隧道入口只放行无来源、同源或手机 App 的连接
    const ws = new Impl(url as string, { handshakeTimeout: HANDSHAKE_MS, perMessageDeflate: false, maxPayload: MAX_FRAME_BYTES, followRedirects: false })
    live.add(ws)
    let closed = false
    let alive = true
    const ping = setInterval(() => {
      if (ws.readyState !== ws.OPEN) return
      if (!alive) {
        ws.terminate()
        return
      }
      alive = false
      try { ws.ping() } catch { }
    }, PING_MS)
    ping.unref?.()
    const finish = (code: number, reason: string): void => {
      if (closed) return
      closed = true
      clearInterval(ping)
      live.delete(ws)
      post({ t: 'close', code, reason })
      try { port.close() } catch { }
    }
    ws.on('open', () => post({ t: 'open' }))
    ws.on('pong', () => { alive = true })
    ws.on('message', (data, binary) => {
      alive = true
      if (binary) {
        ws.close(1003, 'text only')
        return
      }
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data).toString('utf8')
      post({ t: 'msg', d: text })
    })
    ws.on('error', (error) => {
      opts.log?.(pick(`远程控制隧道出错：${error.message}`, `Remote control tunnel error: ${error.message}`))
      post({ t: 'error' })
    })
    ws.on('close', (code, reason) => finish(code || 1006, reason.toString('utf8').slice(0, 120)))
    port.on('message', (event) => {
      const frame = event.data as Partial<RemoteControlPortFrame> | null
      if (!frame || typeof frame !== 'object') return
      if (frame.t === 'send' && typeof frame.d === 'string') {
        if (ws.readyState === ws.OPEN) ws.send(frame.d)
        return
      }
      if (frame.t === 'close') {
        const code = typeof frame.code === 'number' && (frame.code === 1000 || (frame.code >= 3000 && frame.code <= 4999)) ? frame.code : 1000
        const reason = typeof frame.reason === 'string' ? frame.reason.slice(0, 120) : ''
        if (ws.readyState === ws.CONNECTING) ws.terminate()
        else ws.close(code, reason)
      }
    })
    port.on('close', () => {
      if (ws.readyState === ws.CONNECTING || ws.readyState === ws.OPEN) ws.terminate()
      finish(1001, 'window closed')
    })
    port.start()
    return true
  }

  return {
    open,
    closeAll() {
      for (const ws of [...live]) ws.terminate()
    },
    get size() {
      return live.size
    }
  }
}

/** 主进程自己用的隧道连接（配对、交公钥、中继上的 SSH）：和网页那边一样的地址白名单、心跳和帧大小上限 */
export function openNodeTunnelSocket(url: string, opts: { WebSocketImpl?: typeof WebSocket; log?: (text: string) => void } = {}): TunnelSocket {
  const socket: TunnelSocket = {
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send() {
      throw new Error('socket closed')
    },
    close() {}
  }
  if (!remoteControlSocketUrlAllowed(url)) {
    setTimeout(() => {
      socket.onerror?.()
      socket.onclose?.({ code: 1008, reason: 'url not allowed' })
    }, 0)
    return socket
  }
  const Impl = opts.WebSocketImpl ?? WebSocket
  const ws = new Impl(url, { handshakeTimeout: HANDSHAKE_MS, perMessageDeflate: false, maxPayload: MAX_FRAME_BYTES, followRedirects: false })
  let closed = false
  let alive = true
  const ping = setInterval(() => {
    if (ws.readyState !== ws.OPEN) return
    if (!alive) {
      ws.terminate()
      return
    }
    alive = false
    try { ws.ping() } catch { }
  }, PING_MS)
  ping.unref?.()
  const finish = (code: number, reason: string): void => {
    if (closed) return
    closed = true
    clearInterval(ping)
    socket.onclose?.({ code, reason })
  }
  ws.on('open', () => {
    if (!closed) socket.onopen?.()
  })
  ws.on('pong', () => { alive = true })
  ws.on('message', (data, binary) => {
    alive = true
    if (closed) return
    if (binary) {
      ws.close(1003, 'text only')
      return
    }
    const text = Buffer.isBuffer(data) ? data.toString('utf8') : Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data).toString('utf8')
    socket.onmessage?.({ data: text })
  })
  ws.on('error', (error) => {
    opts.log?.(pick(`远程控制隧道出错：${error.message}`, `Remote control tunnel error: ${error.message}`))
    if (!closed) socket.onerror?.()
  })
  ws.on('close', (code, reason) => finish(code || 1006, reason.toString('utf8').slice(0, 120)))
  socket.send = (text: string) => {
    if (closed || ws.readyState !== ws.OPEN) throw new Error('socket closed')
    ws.send(text)
  }
  socket.close = (code?: number, reason?: string) => {
    if (closed) return
    if (ws.readyState === ws.CONNECTING) ws.terminate()
    else {
      const safe = typeof code === 'number' && (code === 1000 || (code >= 3000 && code <= 4999)) ? code : 1000
      ws.close(safe, typeof reason === 'string' ? reason.slice(0, 120) : '')
    }
    finish(code ?? 1000, reason ?? '')
  }
  return socket
}
