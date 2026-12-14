import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import * as Sentry from '@sentry/electron/main'
import { IPCMode } from '@sentry/electron/main'
import type { Event } from '@sentry/electron/main'
import { redactSecretText } from '../shared/redact-diagnostic'
import { scrubUserText, type TelemetryFeedbackRequest, type TelemetryFeedbackResult, type TelemetryRendererError } from '../shared/telemetry'

// DSN 只决定事件投递到哪个项目，按 Sentry 约定可以公开写进客户端。
const SENTRY_DSN = 'https://db35e7e4695c2b04b9259b1ce8c35c16@o4512597832564736.ingest.us.sentry.io/4512597838856192'
const RENDERER_ERROR_LIMIT = 30
const SCRUB_MAX_DEPTH = 12

type Integration = Omit<ReturnType<typeof Sentry.eventFiltersIntegration>, 'name'> & { name: string }
type MakeTransport = ReturnType<typeof Sentry.makeElectronOfflineTransport>
type Envelope = Parameters<ReturnType<MakeTransport>['send']>[0]

export interface TelemetryDeps {
  dataDir: string
  isEnabled(): Promise<boolean>
}

let started = false
let rendererErrors = 0
const seenRendererErrors = new Set<string>()

function shouldStart(): boolean {
  if (process.env.YAN_TELEMETRY === '0') return false
  return app.isPackaged || process.env.YAN_TELEMETRY_DEV === '1'
}

function installId(dataDir: string): string | undefined {
  const file = join(dataDir, 'telemetry-id')
  try {
    const existing = readFileSync(file, 'utf8').trim()
    if (/^[0-9a-f-]{36}$/i.test(existing)) return existing
  } catch {
  }
  const id = randomUUID()
  try {
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(file, id, 'utf8')
    return id
  } catch {
    return undefined
  }
}

function envelopeIsFeedback(envelope: Envelope): boolean {
  return envelope[1].some((item) => (item[0] as { type?: string }).type === 'feedback')
}

function scrubValue(value: unknown, scrub: (text: string) => string, depth: number): unknown {
  if (typeof value === 'string') return scrub(value)
  if (depth >= SCRUB_MAX_DEPTH || !value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, scrub, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) out[key] = scrubValue(item, scrub, depth + 1)
  return out
}

function markUnhandled(event: Event): Event {
  for (const value of event.exception?.values ?? []) value.mechanism = { type: 'onerror', handled: false }
  return event
}

function scrubIntegration(): Integration {
  const home = homedir()
  let name = ''
  try {
    name = userInfo().username
  } catch {
  }
  const paths = (text: string): string => scrubUserText(text, home, name)
  const full = (text: string): string => redactSecretText(paths(text))
  return {
    name: 'InkstoneScrub',
    processEvent(event: Event): Event {
      // 硬件上下文只清路径：密钥规则会把「Microsoft Basic Render Driver」这类设备名误判成凭据。
      const { contexts, ...rest } = event
      const next = scrubValue(rest, full, 0) as Event
      if (contexts) next.contexts = scrubValue(contexts, paths, 0) as Event['contexts']
      delete next.server_name
      next.breadcrumbs = []
      return next
    }
  }
}

// 只保留版本、系统、硬件与错误堆栈相关的集成；控制台/网络面包屑、局部变量、截图与预加载注入一律不开。
function integrations(): Integration[] {
  return [
    Sentry.sentryMinidumpIntegration(),
    Sentry.electronContextIntegration(),
    Sentry.onUncaughtExceptionIntegration(),
    Sentry.additionalContextIntegration({ deviceModelManufacturer: true }),
    Sentry.gpuContextIntegration(),
    Sentry.mainProcessSessionIntegration(),
    Sentry.eventFiltersIntegration(),
    Sentry.functionToStringIntegration(),
    Sentry.linkedErrorsIntegration(),
    Sentry.onUnhandledRejectionIntegration({ mode: 'none' }),
    Sentry.contextLinesIntegration(),
    Sentry.nodeContextIntegration({ cloudResource: false }),
    Sentry.normalizePathsIntegration(),
    scrubIntegration()
  ]
}

export function startTelemetry(deps: TelemetryDeps): void {
  if (started || !shouldStart()) return
  const allowed = (envelope: Envelope): Promise<boolean> =>
    envelopeIsFeedback(envelope) ? Promise.resolve(true) : deps.isEnabled().catch(() => false)
  const transport: MakeTransport = (options) => {
    const inner = Sentry.makeElectronOfflineTransport()(options)
    return {
      send: async (envelope) => (await allowed(envelope)) ? inner.send(envelope) : {},
      flush: (timeout) => inner.flush(timeout)
    }
  }
  try {
    Sentry.init({
      dsn: SENTRY_DSN,
      release: `inkstone@${app.getVersion()}`,
      environment: app.isPackaged ? 'production' : 'development',
      ipcMode: IPCMode.Classic,
      defaultIntegrations: false,
      integrations: integrations(),
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
        stackFrameVariables: false,
        genAI: { inputs: false, outputs: false },
        mcp: { inputs: false, outputs: false },
        databaseQueryData: false,
        queues: false
      },
      maxBreadcrumbs: 0,
      tracesSampleRate: 0,
      transport
    })
    const id = installId(deps.dataDir)
    if (id) Sentry.setUser({ id })
    started = true
  } catch (error) {
    console.warn(`[telemetry] init failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function telemetryAvailable(): boolean {
  return started
}

export function captureRendererError(report: TelemetryRendererError): void {
  if (!started || rendererErrors >= RENDERER_ERROR_LIMIT) return
  const key = `${report.name ?? ''}|${report.message}|${report.stack?.split('\n', 3).join('|') ?? ''}`
  if (seenRendererErrors.has(key)) return
  seenRendererErrors.add(key)
  rendererErrors += 1
  const error = new Error(report.message)
  error.name = report.name ?? 'Error'
  error.stack = report.stack ?? `${error.name}: ${report.message}`
  Sentry.withScope((scope) => {
    scope.setTags({ 'electron.process': 'renderer', 'error.source': report.kind })
    scope.addEventProcessor(markUnhandled)
    Sentry.captureException(error)
  })
}

export async function sendFeedback(request: TelemetryFeedbackRequest): Promise<TelemetryFeedbackResult> {
  if (!started) return { ok: false, reason: 'unavailable' }
  const email = request.contact && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(request.contact) ? request.contact : undefined
  const name = request.contact && !email ? request.contact : undefined
  try {
    const attachments = (request.attachments ?? []).map((item) => ({ filename: item.name, data: item.data, contentType: item.type }))
    Sentry.captureFeedback({ message: request.message, ...(email ? { email } : {}), ...(name ? { name } : {}) }, attachments.length ? { attachments } : {})
    const flushed = await Sentry.flush(attachments.length ? 45_000 : 8000)
    return flushed ? { ok: true } : { ok: false, reason: 'failed' }
  } catch (error) {
    return { ok: false, reason: 'failed', error: error instanceof Error ? error.message : String(error) }
  }
}
