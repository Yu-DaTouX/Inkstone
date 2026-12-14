import { isBenignFrictionError } from '../../../../shared/friction'
import type { TelemetryRendererError } from '../../../../shared/telemetry'
import { isStaleChunkError } from '../../lib/preload-recovery'

function fromReason(kind: TelemetryRendererError['kind'], reason: unknown): TelemetryRendererError | null {
  if (reason instanceof Error) {
    return { kind, name: reason.name, message: reason.message || reason.name, ...(reason.stack ? { stack: reason.stack } : {}) }
  }
  if (reason === undefined || reason === null) return null
  const message = typeof reason === 'string' ? reason : (() => {
    try {
      return JSON.stringify(reason)
    } catch {
      return String(reason)
    }
  })()
  return message ? { kind, message } : null
}

function send(report: TelemetryRendererError | null): void {
  if (!report || isBenignFrictionError(report.message) || isStaleChunkError(report.message)) return
  void window.yan.telemetry.reportError(report).catch(() => undefined)
}

export function reportRendererError(error: unknown): void {
  send(fromReason('error', error))
}

// 只收本应用脚本抛出的错误；扩展、跨域脚本的 "Script error." 没有堆栈，对排查无用。
function fromOwnScript(event: ErrorEvent): boolean {
  if (event.error instanceof Error) return true
  return !!event.filename && event.filename.startsWith(window.location.origin)
}

export function installErrorReporting(): () => void {
  const onError = (event: ErrorEvent): void => {
    if (!fromOwnScript(event)) return
    send(event.error instanceof Error ? fromReason('error', event.error) : { kind: 'error', message: String(event.message || 'Error') })
  }
  const onRejection = (event: PromiseRejectionEvent): void => send(fromReason('unhandledrejection', event.reason))
  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onRejection)
  return () => {
    window.removeEventListener('error', onError)
    window.removeEventListener('unhandledrejection', onRejection)
  }
}
