import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks'
import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { YAN_DIR } from './paths'

export interface MainStallRecord {
  at: number
  lagMs: number
  p99Ms: number
  severe: boolean
  phase: string
  uptimeMs: number
  rssMb: number
  heapUsedMb: number
}

export interface MainStallMonitorOptions {
  /** 触发记录的停顿下限（默认 1500ms） */
  warnMs?: number
  /** 标记为严重卡顿的阈值（默认 5000ms，对应 >5s 启动/运行停顿排查） */
  severeMs?: number
  /** 轮询检查周期（默认 1000ms） */
  checkIntervalMs?: number
  /** 诊断日志目录（默认 YAN_DIR） */
  logDir?: string
  /** 是否跳过写盘 */
  noFile?: boolean
  onStall?: (record: MainStallRecord) => void
}

export interface MainStallMonitor {
  setPhase(phase: string): void
  /** 电脑即将睡眠：睡眠期间计时照走，醒来不能算成卡顿 */
  suspend(): void
  resume(): void
  sampleNow(): MainStallRecord | null
  recent(): MainStallRecord[]
  stop(): void
}

const DEFAULT_WARN_MS = 1_500
const DEFAULT_SEVERE_MS = 5_000
const DEFAULT_CHECK_MS = 1_000
const MAX_RING = 50
const STALL_LOG_NAME = 'main-stalls.jsonl'

export function createMainStallMonitor(opts: MainStallMonitorOptions = {}): MainStallMonitor {
  const warnMs = opts.warnMs ?? DEFAULT_WARN_MS
  const severeMs = opts.severeMs ?? DEFAULT_SEVERE_MS
  const checkIntervalMs = opts.checkIntervalMs ?? DEFAULT_CHECK_MS
  const logDir = opts.logDir ?? YAN_DIR
  const startedAt = performance.now()
  const ring: MainStallRecord[] = []
  let phase = 'startup'
  let stopped = false
  let suspended = false
  let histogram: IntervalHistogram | null = null
  let lastTickAt = performance.now()
  let writeTail: Promise<void> = Promise.resolve()

  try {
    histogram = monitorEventLoopDelay({ resolution: Math.min(50, Math.max(10, Math.floor(warnMs / 10))) })
    histogram.enable()
  } catch {
    histogram = null
  }

  const persist = (record: MainStallRecord): void => {
    if (opts.noFile) return
    const file = join(logDir, STALL_LOG_NAME)
    writeTail = writeTail
      .then(() => mkdir(logDir, { recursive: true }))
      .then(() => appendFile(file, `${JSON.stringify(record)}\n`, 'utf8'))
      .catch(() => undefined)
  }

  const restart = (): void => {
    lastTickAt = performance.now()
    histogram?.reset()
  }

  const sampleNow = (): MainStallRecord | null => {
    if (stopped) return null
    if (suspended) {
      restart()
      return null
    }
    const nowMono = performance.now()
    const wallDrift = Math.max(0, Math.round(nowMono - lastTickAt - checkIntervalMs))
    lastTickAt = nowMono
    const histMax = histogram ? Math.round(histogram.max / 1e6) : 0
    const p99Ms = histogram ? Math.round(histogram.percentile(99) / 1e6) : wallDrift
    histogram?.reset()
    const lagMs = Math.max(histMax, wallDrift)
    if (lagMs < warnMs) return null
    const mem = process.memoryUsage()
    const record: MainStallRecord = {
      at: Date.now(),
      lagMs,
      p99Ms,
      severe: lagMs >= severeMs,
      phase,
      uptimeMs: Math.round(nowMono - startedAt),
      rssMb: Math.round(mem.rss / 1_048_576),
      heapUsedMb: Math.round(mem.heapUsed / 1_048_576)
    }
    ring.push(record)
    if (ring.length > MAX_RING) ring.shift()
    const tag = record.severe ? '[main-stall:severe]' : '[main-stall]'
    console.warn(`${tag} lagMs=${record.lagMs} p99Ms=${record.p99Ms} phase=${record.phase} uptimeMs=${record.uptimeMs} rssMb=${record.rssMb}`)
    persist(record)
    opts.onStall?.(record)
    return record
  }

  const timer = setInterval(sampleNow, checkIntervalMs)
  timer.unref?.()

  return {
    setPhase(next: string) {
      phase = next
    },
    suspend() {
      suspended = true
    },
    resume() {
      suspended = false
      restart()
    },
    sampleNow,
    recent: () => [...ring],
    stop() {
      if (stopped) return
      stopped = true
      clearInterval(timer)
      try {
        histogram?.disable()
      } catch {
      }
    }
  }
}
