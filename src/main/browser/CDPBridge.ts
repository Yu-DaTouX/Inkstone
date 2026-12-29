import type { WebContents } from 'electron'
import { pick } from '../../shared/ui-lang'
import { CDP_DOMAINS, type CdpChannel } from './CdpChannel'

export const SCREENSHOT_TIMEOUT_MS = 10_000
export const DEFAULT_COMMAND_TIMEOUT_MS = 20_000

export class ScreenshotTimeoutError extends Error {
  readonly code = 'SCREENSHOT_TIMEOUT'

  constructor(timeoutMs: number, detail?: string) {
    super(
      `截图 ${Math.round(timeoutMs / 1000)} 秒没有返回：浏览器面板没显示（原生网页隐藏时不产出画面）。可以展开右侧浏览器面板后重试。${detail ? `（${detail}）` : ''}`
    )
    this.name = 'ScreenshotTimeoutError'
  }
}

function withTimeout<T>(work: Promise<T>, timeoutMs: number, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(onTimeout())
    }, timeoutMs)
    timer.unref?.()
    work.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

type BridgeState = 'idle' | 'attaching' | 'attached' | 'detached'

export class CDPBridge implements CdpChannel {
  private state: BridgeState = 'idle'
  private attaching: Promise<void> | null = null
  private epoch = 0
  private readonly listeners = new Map<string, Set<(params: Record<string, unknown>, sessionId?: string) => void>>()
  private readonly inflight = new Set<(error: Error) => void>()

  private readonly onMessage = (
    _event: unknown,
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ): void => {
    const set = this.listeners.get(method)
    if (!set) return
    for (const cb of [...set]) {
      try {
        cb(params ?? {}, sessionId)
      } catch {
      }
    }
  }

  private readonly onDebuggerDetach = (_event: unknown, reason?: string): void => {
    this.epoch++
    if (this.state !== 'detached') this.state = 'idle'
    this.failInflight(new Error(pick(`浏览器调试通道已断开${reason ? `（${reason}）` : ''}`, `Browser debugger detached${reason ? ` (${reason})` : ''}`)))
  }

  constructor(private readonly contents: WebContents) {
    contents.debugger.on('message', this.onMessage)
    contents.debugger.on('detach', this.onDebuggerDetach)
  }

  on(method: string, cb: (params: Record<string, unknown>, sessionId?: string) => void): () => void {
    let set = this.listeners.get(method)
    if (!set) this.listeners.set(method, (set = new Set()))
    set.add(cb)
    return () => set?.delete(cb)
  }

  async attach(): Promise<void> {
    if (this.state === 'attached') {
      if (this.contents.debugger.isAttached()) return
      this.state = 'idle'
    }
    if (this.attaching) return this.attaching

    const myEpoch = ++this.epoch
    this.state = 'attaching'
    const task = (async () => {
      if (this.contents.debugger.isAttached()) {
        if (this.epoch === myEpoch && this.state === 'attaching') this.state = 'attached'
        return
      }
      this.contents.debugger.attach('1.3')
      try {
        await Promise.all(
          CDP_DOMAINS.map((method) => this.sendRaw(method, undefined, undefined, DEFAULT_COMMAND_TIMEOUT_MS))
        )
        await this.sendRaw('Emulation.setFocusEmulationEnabled', { enabled: true }, undefined, DEFAULT_COMMAND_TIMEOUT_MS).catch(
          () => undefined
        )
      } catch (error) {
        if (this.epoch === myEpoch) {
          this.state = 'idle'
          try {
            if (this.contents.debugger.isAttached()) this.contents.debugger.detach()
          } catch {
          }
        }
        throw error
      }
      if (this.epoch !== myEpoch || this.state !== 'attaching') {
        try {
          if (this.contents.debugger.isAttached()) this.contents.debugger.detach()
        } catch {
        }
        throw new Error(pick('浏览器调试通道已关闭', 'Browser debugger channel closed'))
      }
      this.state = 'attached'
    })().finally(() => {
      if (this.attaching === task) this.attaching = null
    })

    this.attaching = task
    return task
  }

  async send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS
  ): Promise<T> {
    await this.attachIfNeeded()
    return this.sendRaw<T>(method, params, sessionId, timeoutMs)
  }

  async screenshot(timeoutMs = SCREENSHOT_TIMEOUT_MS): Promise<Buffer> {
    const painted = await this.capturePainted(timeoutMs)
    if (painted instanceof Buffer) return painted
    await this.attachIfNeeded()
    const result = await withTimeout(
      this.sendRaw<{ data: string }>(
        'Page.captureScreenshot',
        { format: 'png', fromSurface: true },
        undefined,
        0
      ),
      timeoutMs,
      () => new ScreenshotTimeoutError(timeoutMs, typeof painted === 'string' ? painted : undefined)
    )
    return Buffer.from(result.data, 'base64')
  }

  private async capturePainted(timeoutMs: number): Promise<Buffer | string> {
    if (typeof this.contents.capturePage !== 'function') return 'capturePage 不可用'
    try {
      const image = await withTimeout(
        this.contents.capturePage(),
        timeoutMs,
        () => new Error(`capturePage ${timeoutMs}ms 未返回`)
      )
      return image.isEmpty() ? 'capturePage 得到空图' : image.toPNG()
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  async detach(): Promise<void> {
    this.epoch++
    this.state = 'detached'
    this.attaching = null
    this.listeners.clear()
    this.failInflight(new Error(pick('浏览器调试通道已关闭', 'Browser debugger channel closed')))
    const dbg = this.contents.debugger as WebContents['debugger'] & {
      removeListener?: (event: string, listener: (...args: never[]) => void) => void
    }
    dbg.removeListener?.('message', this.onMessage as (...args: never[]) => void)
    dbg.removeListener?.('detach', this.onDebuggerDetach as (...args: never[]) => void)
    try {
      if (this.contents.debugger.isAttached()) this.contents.debugger.detach()
    } catch {
    }
  }

  private async attachIfNeeded(): Promise<void> {
    if (this.state !== 'attached' || !this.contents.debugger.isAttached()) await this.attach()
  }

  private sendRaw<T>(
    method: string,
    params: Record<string, unknown> | undefined,
    sessionId: string | undefined,
    timeoutMs: number
  ): Promise<T> {
    const command = new Promise<T>((resolve, reject) => {
      let settled = false
      const cancel = (error: Error): void => {
        if (settled) return
        settled = true
        this.inflight.delete(cancel)
        reject(error)
      }
      this.inflight.add(cancel)
      const raw = this.contents.debugger.sendCommand(method, params, sessionId) as Promise<T>
      raw.then(
        (value) => {
          if (settled) return
          settled = true
          this.inflight.delete(cancel)
          resolve(value)
        },
        (error) => {
          if (settled) return
          settled = true
          this.inflight.delete(cancel)
          reject(error)
        }
      )
    })
    if (timeoutMs <= 0) return command
    return withTimeout(
      command,
      timeoutMs,
      () => new Error(pick(`CDP 命令 ${method} 超时`, `CDP command ${method} timed out`))
    )
  }

  private failInflight(error: Error): void {
    const pending = [...this.inflight]
    this.inflight.clear()
    for (const cancel of pending) cancel(error)
  }
}
