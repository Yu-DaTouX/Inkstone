import { monitorEventLoopDelay } from 'node:perf_hooks'

const SLOW_MS = 1_000

const ms = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined

export interface HandshakeReport {
  text: string
  slow: boolean
}

/** 从拉起 pi 到收到 ready 的耗时；两侧各记最长停顿，慢的时候才分得清是主进程、pi 还是中间的回环通信 */
export class ProjectHandshakeTiming {
  private readonly lag = monitorEventLoopDelay({ resolution: 20 })
  private stopped = false

  constructor(private readonly spawnedAt = Date.now()) {
    this.lag.enable()
  }

  private mainLagMs(): number {
    return Math.round(this.lag.max / 1e6)
  }

  received(timing: unknown, now = Date.now()): HandshakeReport | null {
    if (this.stopped) return null
    const mainLag = this.mainLagMs()
    this.stop()
    const raw = timing && typeof timing === 'object' ? (timing as Record<string, unknown>) : {}
    const attempt = ms(raw.attempt) ?? 1
    const startedAt = ms(raw.startedAt)
    const sentAt = ms(raw.sentAt)
    const waited = startedAt === undefined ? undefined : Math.max(0, now - startedAt)
    const fields: Array<[string, number | undefined]> = [
      ['attempt', attempt],
      ['waitedMs', waited],
      ['transitMs', sentAt === undefined ? undefined : Math.max(0, now - sentAt)],
      ['sinceSpawnMs', Math.max(0, now - this.spawnedAt)],
      ['mainLagMs', mainLag],
      ['piLagMs', ms(raw.piLagMs)]
    ]
    return {
      text: `ready ${fields.flatMap(([key, value]) => (value === undefined ? [] : [`${key}=${value}`])).join(' ')}`,
      slow: attempt > 1 || (waited ?? 0) >= SLOW_MS
    }
  }

  pending(now = Date.now()): string | null {
    return this.stopped ? null : `pending sinceSpawnMs=${Math.max(0, now - this.spawnedAt)} mainLagMs=${this.mainLagMs()}`
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.lag.disable()
  }
}
