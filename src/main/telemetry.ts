import { app } from 'electron'
import type {
  TelemetryFeedbackRequest,
  TelemetryFeedbackResult,
  TelemetryRendererError
} from '../shared/telemetry'

export interface TelemetryDeps {
  dataDir: string
  isEnabled(): Promise<boolean>
}

type SentryBackend = typeof import('./telemetry-sentry')

let backend: SentryBackend | null = null
let starting: Promise<SentryBackend | null> | null = null
let started = false
const pendingRendererErrors: TelemetryRendererError[] = []

function shouldStart(): boolean {
  if (process.env.YAN_TELEMETRY === '0') return false
  return app.isPackaged || process.env.YAN_TELEMETRY_DEV === '1'
}

export function startTelemetry(deps: TelemetryDeps): void {
  if (started || starting || !shouldStart()) return
  // 异步按需载入 @sentry/electron，避免冷启动时同步解析 1MB+ 遥测依赖
  starting = import('./telemetry-sentry')
    .then((mod) => {
      if (!mod.initSentryTelemetry(deps)) return null
      backend = mod
      started = true
      for (const report of pendingRendererErrors.splice(0)) mod.captureRendererErrorImpl(report)
      return mod
    })
    .catch((error) => {
      console.warn(`[telemetry] load failed: ${error instanceof Error ? error.message : String(error)}`)
      pendingRendererErrors.length = 0
      return null
    })
}

export function telemetryAvailable(): boolean {
  return started || starting !== null
}

export function captureRendererError(report: TelemetryRendererError): void {
  if (backend && started) {
    backend.captureRendererErrorImpl(report)
    return
  }
  if (starting && pendingRendererErrors.length < 30) pendingRendererErrors.push(report)
}

export async function sendFeedback(request: TelemetryFeedbackRequest): Promise<TelemetryFeedbackResult> {
  if (!started && starting) await starting
  if (!backend || !started) return { ok: false, reason: 'unavailable' }
  return backend.sendFeedbackImpl(request)
}

export function noteIpcCall(channel: string, args: readonly unknown[]): void {
  if (!backend || !started) return
  backend.noteIpcCallImpl(channel, args)
}

export function noteMessageSent(model: { provider?: string; id?: string } | undefined): void {
  if (!backend || !started) return
  backend.noteMessageSentImpl(model)
}
