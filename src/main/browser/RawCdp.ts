import { pick } from '../../shared/ui-lang'
import { CDP_DOMAINS, type CdpChannel } from './CdpChannel'

interface WsLike {
  send(data: string): void
  close(): void
  addEventListener(type: string, cb: (ev: { data?: unknown }) => void): void
}

function WebSocketCtor(): new (url: string) => WsLike {
  const ctor = (globalThis as unknown as { WebSocket?: new (url: string) => WsLike }).WebSocket
  if (!ctor) throw new Error('当前 Node 没有全局 WebSocket（需要 Node 22+）')
  return ctor
}

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const REQUEST_TIMEOUT = 20_000

function safeClose(ws: WsLike | null): void {
  if (!ws) return
  try {
    ws.close()
  } catch {
  }
}

export class RawCdp implements CdpChannel {
  private ws: WsLike | null = null
  private openingWs: WsLike | null = null
  private nextId = 1
  private pending = new Map<number, Pending>()
  private attaching: Promise<void> | null = null
  private attached = false
  private closed = false
  private readonly listeners = new Map<string, Set<(params: Record<string, unknown>, sessionId?: string) => void>>()

  constructor(private readonly webSocketDebuggerUrl: string) {}

  on(method: string, cb: (params: Record<string, unknown>, sessionId?: string) => void): () => void {
    let set = this.listeners.get(method)
    if (!set) {
      set = new Set()
      this.listeners.set(method, set)
    }
    set.add(cb)
    return () => {
      set?.delete(cb)
    }
  }

  async attach(): Promise<void> {
    if (this.attached && this.ws && !this.closed) return
    if (this.attaching) return this.attaching

    const task = (async () => {
      if (this.closed) throw new Error(pick('Chrome DevTools 连接已关闭', 'Chrome DevTools connection is closed'))
      const ws = new (WebSocketCtor())(this.webSocketDebuggerUrl)
      this.openingWs = ws

      try {
        await new Promise<void>((resolve, reject) => {
          let settled = false
          const finish = (err?: Error): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            if (err) {
              safeClose(ws)
              reject(err)
            } else {
              resolve()
            }
          }
          const timer = setTimeout(() => {
            finish(new Error('连接 Chrome DevTools WebSocket 超时'))
          }, REQUEST_TIMEOUT)
          timer.unref?.()
          ws.addEventListener('open', () => finish())
          ws.addEventListener('error', () => finish(new Error('无法连接 Chrome DevTools WebSocket')))
          ws.addEventListener('close', () => finish(new Error('Chrome DevTools 连接已断开')))
        })
      } finally {
        if (this.openingWs === ws) this.openingWs = null
      }

      if (this.closed) {
        safeClose(ws)
        throw new Error(pick('Chrome DevTools 连接已关闭', 'Chrome DevTools connection is closed'))
      }

      ws.addEventListener('message', (ev) => {
        if (this.ws === ws) this.onMessage(ev.data)
      })
      ws.addEventListener('close', () => {
        if (this.ws !== ws) return
        this.closed = true
        this.attached = false
        this.ws = null
        this.failAll(new Error('Chrome DevTools 连接已断开'))
      })

      this.ws = ws
      try {
        for (const method of CDP_DOMAINS) {
          if (this.closed || this.ws !== ws) throw new Error(pick('Chrome DevTools 连接已关闭', 'Chrome DevTools connection is closed'))
          await this.sendOn(ws, method)
        }
      } catch (error) {
        if (this.ws === ws) {
          this.ws = null
          this.attached = false
          this.failAll(error instanceof Error ? error : new Error(String(error)))
        }
        safeClose(ws)
        throw error
      }

      if (this.closed || this.ws !== ws) {
        safeClose(ws)
        throw new Error(pick('Chrome DevTools 连接已关闭', 'Chrome DevTools connection is closed'))
      }
      this.attached = true
    })().finally(() => {
      if (this.attaching === task) this.attaching = null
    })

    this.attaching = task
    return task
  }

  async send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T> {
    if (this.closed) throw new Error(pick('Chrome DevTools 连接已关闭', 'Chrome DevTools connection is closed'))
    if (!this.attached) await this.attach()
    const ws = this.ws
    if (this.closed || !ws) throw new Error('Chrome DevTools 未连接')
    return this.sendOn<T>(ws, method, params, sessionId)
  }

  async screenshot(): Promise<Buffer> {
    const result = await this.send<{ data: string }>('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true
    })
    return Buffer.from(result.data, 'base64')
  }

  async detach(): Promise<void> {
    const ws = this.ws
    const opening = this.openingWs
    this.attached = false
    this.closed = true
    this.ws = null
    this.openingWs = null
    this.attaching = null
    this.listeners.clear()
    this.failAll(new Error('Chrome DevTools 通道已关闭'))
    safeClose(ws)
    if (opening && opening !== ws) safeClose(opening)
  }

  private sendOn<T>(
    ws: WsLike,
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string
  ): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP 命令 ${method} 超时`))
      }, REQUEST_TIMEOUT)
      timer.unref?.()
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer
      })
      try {
        ws.send(
          JSON.stringify({
            id,
            method,
            ...(params === undefined ? {} : { params }),
            ...(sessionId ? { sessionId } : {})
          })
        )
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private onMessage(data: unknown): void {
    let msg: {
      id?: number
      method?: string
      params?: Record<string, unknown>
      result?: unknown
      error?: { message?: string }
      sessionId?: string
    }
    try {
      msg = JSON.parse(typeof data === 'string' ? data : String(data)) as typeof msg
    } catch {
      return
    }
    if (msg.id === undefined) {
      if (msg.method) {
        const set = this.listeners.get(msg.method)
        if (set) {
          for (const cb of [...set]) {
            try {
              cb(msg.params ?? {}, msg.sessionId)
            } catch {
            }
          }
        }
      }
      return
    }
    const p = this.pending.get(msg.id)
    if (!p) return
    clearTimeout(p.timer)
    this.pending.delete(msg.id)
    if (msg.error) p.reject(new Error(msg.error.message ?? 'CDP 命令失败'))
    else p.resolve(msg.result)
  }

  private failAll(error: Error): void {
    const entries = [...this.pending.values()]
    this.pending.clear()
    for (const p of entries) {
      clearTimeout(p.timer)
      p.reject(error)
    }
  }
}

export interface CdpTarget {
  id: string
  type: string
  title: string
  url: string
  webSocketDebuggerUrl?: string
}

export async function cdpReady(port: number, timeoutMs = 800, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false
  try {
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: combined })
    return res.ok
  } catch {
    return false
  }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms))
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'))
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('Aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export async function waitForCdp(
  port: number,
  timeoutMs = 15_000,
  intervalMs = 200,
  signal?: AbortSignal
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (signal?.aborted) throw signal.reason ?? new Error('Aborted')
    if (await cdpReady(port, 800, signal)) return
    if (signal?.aborted) throw signal.reason ?? new Error('Aborted')
    if (Date.now() >= deadline) throw new Error(`Chrome 调试端口 ${port} 在 ${timeoutMs}ms 内未就绪`)
    await sleepAbortable(intervalMs, signal)
  }
}

export async function listTargets(port: number, timeoutMs = 4000): Promise<CdpTarget[]> {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!res.ok) throw new Error(`列出 Chrome 目标失败：HTTP ${res.status}`)
  const raw = (await res.json()) as unknown
  if (!Array.isArray(raw)) return []
  return raw
    .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
    .map((t) => ({
      id: String(t.id ?? ''),
      type: String(t.type ?? ''),
      title: String(t.title ?? ''),
      url: String(t.url ?? ''),
      webSocketDebuggerUrl: typeof t.webSocketDebuggerUrl === 'string' ? t.webSocketDebuggerUrl : undefined
    }))
}

export function pickPageTarget(targets: CdpTarget[]): CdpTarget | undefined {
  return targets.find((t) => t.type === 'page' && !!t.webSocketDebuggerUrl)
}

export async function createTab(port: number, url: string): Promise<CdpTarget | undefined> {
  const res = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, {
    method: 'PUT',
    signal: AbortSignal.timeout(6000)
  })
  if (!res.ok) return undefined
  const t = (await res.json()) as Record<string, unknown>
  return {
    id: String(t.id ?? ''),
    type: String(t.type ?? 'page'),
    title: String(t.title ?? ''),
    url: String(t.url ?? url),
    webSocketDebuggerUrl: typeof t.webSocketDebuggerUrl === 'string' ? t.webSocketDebuggerUrl : undefined
  }
}

export async function closeTarget(port: number, id: string): Promise<void> {
  try {
    await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(4000)
    })
  } catch {
  }
}
