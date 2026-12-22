import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { WebSocket, WebSocketServer } from 'ws'
import type { Pipe } from './tunnel'

const MAX_FRAME_BYTES = 16 * 1024 * 1024
const MAX_SOCKETS = 32
const PING_MS = 25_000

export class DirectTunnelEndpoint {
  private wss: WebSocketServer | null = null
  private wssLoading: Promise<WebSocketServer> | null = null
  private disposed = false
  private readonly alive = new WeakMap<WebSocket, boolean>()
  private readonly held = new WeakSet<WebSocket>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly onPipe: (pipe: Pipe) => void) {}

  private ensureServer(): Promise<WebSocketServer> {
    if (this.wss) return Promise.resolve(this.wss)
    this.wssLoading ??= import('ws').then(({ WebSocketServer }) => {
      const server = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false })
      this.wss = server
      if (this.disposed) {
        server.close()
        return server
      }
      this.timer = setInterval(() => {
        for (const ws of server.clients) {
          if (this.alive.get(ws) === false && !this.held.has(ws)) {
            ws.terminate()
            continue
          }
          this.alive.set(ws, false)
          ws.ping()
        }
      }, PING_MS)
      this.timer.unref?.()
      return server
    })
    return this.wssLoading
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (this.disposed) {
      socket.destroy()
      return
    }
    const handle = (wss: WebSocketServer): void => {
      if (this.disposed || wss.clients.size >= MAX_SOCKETS) {
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws))
    }
    if (this.wss) {
      handle(this.wss)
      return
    }
    void this.ensureServer().then(handle, () => socket.destroy())
  }

  private accept(ws: WebSocket): void {
    this.alive.set(ws, true)
    const pipe: Pipe = {
      send: (text) => {
        if (ws.readyState === ws.OPEN) ws.send(text)
      },
      close: (code, reason) => ws.close(code ?? 1000, reason),
      buffered: () => ws.bufferedAmount,
      pause: () => {
        this.held.add(ws)
        ws.pause()
      },
      resume: () => {
        this.held.delete(ws)
        this.alive.set(ws, true)
        ws.resume()
      }
    }
    ws.on('pong', () => this.alive.set(ws, true))
    ws.on('message', (data, binary) => {
      this.alive.set(ws, true)
      if (binary) {
        ws.close(1003, 'text only')
        return
      }
      pipe.onmessage?.(Buffer.isBuffer(data) ? data.toString('utf8') : Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data).toString('utf8'))
    })
    ws.on('close', () => pipe.onclose?.())
    ws.on('error', () => ws.terminate())
    this.onPipe(pipe)
  }

  stop(): void {
    if (!this.wss) return
    for (const ws of this.wss.clients) ws.terminate()
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.stop()
    this.wss?.close()
  }
}
