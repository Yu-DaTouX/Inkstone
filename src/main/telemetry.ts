import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import * as Sentry from '@sentry/electron/main'
import { IPCMode } from '@sentry/electron/main'
import type { Breadcrumb, ErrorEvent, Event } from '@sentry/electron/main'
import { redactSecretText } from '../shared/redact-diagnostic'
import {
  admitError,
  featuresFromIpc,
  telemetryErrorKey,
  type ErrorBudgetState,
  scrubUserText,
  telemetryModelAttrs,
  type TelemetryFeedbackRequest,
  type TelemetryFeedbackResult,
  type TelemetryRendererError,
  type TelemetryUsage
} from '../shared/telemetry'

// DSN 只决定事件投递到哪个项目，按 Sentry 约定可以公开写进客户端。
const SENTRY_DSN = 'https://db35e7e4695c2b04b9259b1ce8c35c16@o4512597832564736.ingest.us.sentry.io/4512597838856192'
const RENDERER_ERROR_LIMIT = 30
const SCRUB_MAX_DEPTH = 12
const MAX_BREADCRUMBS = 100
// 轮询频道每秒都在调，同一频道短时间内只记一次，免得把出错前的操作挤出缓冲区。
const IPC_BREADCRUMB_GAP_MS = 60_000
const USAGE_FLUSH_MS = 60 * 60_000
const USAGE_METRIC = 'inkstone.feature'
const USAGE_FILE = 'telemetry-usage.json'
const BUDGET_FILE = 'telemetry-budget.json'
const ELECTRON_APP_EVENTS = ['ready', 'before-quit', 'will-quit', 'window-all-closed', 'child-process-gone', 'render-process-gone', 'second-instance']
const ELECTRON_CONTENTS_EVENTS = ['render-process-gone', 'unresponsive', 'responsive', 'destroyed']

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
const ipcBreadcrumbAt = new Map<string, number>()
const usage = new Map<string, TelemetryUsage & { count: number }>()
let usageFile = ''
let budgetFile = ''
const budget: ErrorBudgetState = { day: '', today: 0, run: 0, seen: new Set() }

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

function loadBudget(dataDir: string): void {
  budgetFile = join(dataDir, BUDGET_FILE)
  try {
    const saved = JSON.parse(readFileSync(budgetFile, 'utf8')) as { day?: unknown; count?: unknown }
    if (saved.day === today() && typeof saved.count === 'number' && saved.count >= 0) {
      budget.day = saved.day
      budget.today = Math.floor(saved.count)
    }
  } catch {
  }
}

// 每日计数落盘：崩溃后反复重启时，单次运行的上限会被重置，只靠它拦不住。
function errorBudget(event: ErrorEvent): ErrorEvent | null {
  if (!admitError(budget, telemetryErrorKey(event), today())) return null
  try {
    writeFileSync(budgetFile, JSON.stringify({ day: budget.day, count: budget.today }), 'utf8')
  } catch {
  }
  return event
}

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
      return next
    }
  }
}

// 面包屑只留事件名：Electron 集成会附带页面网址（内置浏览器也在其中），其他来源一律丢弃。
function keepBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  if (breadcrumb.category !== 'electron' && breadcrumb.category !== 'ipc') return null
  return { category: breadcrumb.category, message: breadcrumb.message, timestamp: breadcrumb.timestamp, type: breadcrumb.type, level: 'info' }
}

// 只保留版本、系统、硬件、错误堆栈与操作事件名相关的集成；控制台/网络面包屑、局部变量、截图与预加载注入一律不开。
function integrations(): Integration[] {
  return [
    Sentry.electronBreadcrumbsIntegration({
      app: ELECTRON_APP_EVENTS,
      autoUpdater: false,
      webContents: ELECTRON_CONTENTS_EVENTS,
      screen: false,
      powerMonitor: true,
      captureWindowTitles: false
    }),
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
  loadBudget(deps.dataDir)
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
      maxBreadcrumbs: MAX_BREADCRUMBS,
      beforeBreadcrumb: keepBreadcrumb,
      beforeSend: errorBudget,
      tracesSampleRate: 0,
      transport
    })
    const id = installId(deps.dataDir)
    if (id) Sentry.setUser({ id })
    started = true
    startUsage(deps.dataDir)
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
    if (request.log) attachments.push({ filename: 'inkstone-log.txt', data: new TextEncoder().encode(redactSecretText(request.log)), contentType: 'text/plain' })
    Sentry.captureFeedback({ message: request.message, ...(email ? { email } : {}), ...(name ? { name } : {}) }, attachments.length ? { attachments } : {})
    const flushed = await Sentry.flush(attachments.length ? 45_000 : 8000)
    return flushed ? { ok: true } : { ok: false, reason: 'failed' }
  } catch (error) {
    return { ok: false, reason: 'failed', error: error instanceof Error ? error.message : String(error) }
  }
}

function usageKey(item: TelemetryUsage): string {
  return `${item.feature}|${Object.entries(item.attrs).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('&')}`
}

function bumpUsage(item: TelemetryUsage, count = 1): void {
  const key = usageKey(item)
  const current = usage.get(key)
  if (current) current.count += count
  else usage.set(key, { ...item, count })
}

function flushUsage(): void {
  if (!started || usage.size === 0) return
  for (const item of usage.values()) Sentry.metrics.count(USAGE_METRIC, item.count, { attributes: { feature: item.feature, ...item.attrs } })
  usage.clear()
}

function loadPendingUsage(): void {
  try {
    const saved = JSON.parse(readFileSync(usageFile, 'utf8')) as unknown
    if (Array.isArray(saved)) {
      for (const raw of saved as Array<Partial<TelemetryUsage & { count: number }>>) {
        if (typeof raw?.feature !== 'string' || typeof raw.count !== 'number' || raw.count < 1 || !raw.attrs || typeof raw.attrs !== 'object') continue
        bumpUsage({ feature: raw.feature, attrs: raw.attrs }, Math.min(Math.floor(raw.count), 100_000))
      }
    }
  } catch {
  }
  rmSync(usageFile, { force: true })
}

// 退出时来不及等网络，把还没发的计数写盘，下次启动再发。
function savePendingUsage(): void {
  if (usage.size === 0) return
  try {
    writeFileSync(usageFile, JSON.stringify([...usage.values()]), 'utf8')
    usage.clear()
  } catch {
  }
}

function startUsage(dataDir: string): void {
  usageFile = join(dataDir, USAGE_FILE)
  loadPendingUsage()
  flushUsage()
  setInterval(flushUsage, USAGE_FLUSH_MS).unref()
  app.on('will-quit', savePendingUsage)
}

export function noteIpcCall(channel: string, args: readonly unknown[]): void {
  if (!started) return
  const now = Date.now()
  if (now - (ipcBreadcrumbAt.get(channel) ?? 0) >= IPC_BREADCRUMB_GAP_MS) {
    ipcBreadcrumbAt.set(channel, now)
    Sentry.addBreadcrumb({ category: 'ipc', message: channel, type: 'default', level: 'info' })
  }
  for (const item of featuresFromIpc(channel, args)) bumpUsage(item)
}

export function noteMessageSent(model: { provider?: string; id?: string } | undefined): void {
  if (!started) return
  bumpUsage({ feature: 'message.send', attrs: telemetryModelAttrs(model?.provider, model?.id) })
}
