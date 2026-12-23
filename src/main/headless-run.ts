import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { MainPush, RunnerStatus } from '../shared/ipc'
import type { PermissionMode } from '../shared/approval'
import type { TurnOutcome } from '../shared/turn-outcome'

export const HEADLESS_ARG_PREFIX = '--yan-run='

export const HEADLESS_DEFAULT_TIMEOUT_MS = 60 * 60_000
const SETTLE_GRACE_MS = 2_000
const POLL_MS = 2_000
const ABORT_WAIT_MS = 15_000
const EVENT_LINE_MAX = 256 * 1024

export interface HeadlessSpec {
  prompt: string
  cwd: string
  model?: { provider: string; id: string }
  thinking?: string
  permissionMode?: PermissionMode
  timeoutMs: number
  outDir: string
}

export type HeadlessStatus = 'completed' | 'failed' | 'stopped' | 'timeout' | 'error'

export const HEADLESS_EXIT_CODES: Record<HeadlessStatus, number> = {
  completed: 0,
  failed: 1,
  stopped: 1,
  timeout: 124,
  error: 2
}

export interface HeadlessResult {
  status: HeadlessStatus
  outcome?: TurnOutcome
  finalText: string
  cwd: string
  model?: string
  sessionId?: string
  sessionFile?: string
  startedAt: number
  durationMs: number
  stats?: unknown
  errors: string[]
  questionsExpired: number
  approvalsSeen: number
}

export function headlessSpecPath(argv: readonly string[]): string | undefined {
  const hit = argv.find((arg) => arg.startsWith(HEADLESS_ARG_PREFIX))
  const value = hit?.slice(HEADLESS_ARG_PREFIX.length).trim()
  return value ? resolve(value) : undefined
}

function parseModel(value: unknown): HeadlessSpec['model'] {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'object' && !Array.isArray(value)) {
    const box = value as Record<string, unknown>
    if (typeof box.provider === 'string' && box.provider && typeof box.id === 'string' && box.id) return { provider: box.provider, id: box.id }
  }
  if (typeof value === 'string') {
    // Model ids may themselves contain "/" (e.g. OpenRouter), so only the first "/" separates the provider.
    const slash = value.indexOf('/')
    if (slash > 0 && slash < value.length - 1) return { provider: value.slice(0, slash), id: value.slice(slash + 1) }
  }
  throw new Error('model must be "provider/id" or { provider, id }')
}

export function parseHeadlessSpec(raw: unknown, specFile: string, promptFromFile?: string): HeadlessSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('task file must be a JSON object')
  const box = raw as Record<string, unknown>
  const prompt = typeof box.prompt === 'string' ? box.prompt : promptFromFile
  if (!prompt?.trim()) throw new Error('prompt (or promptFile) is required')
  if (typeof box.cwd !== 'string' || !isAbsolute(box.cwd)) throw new Error('cwd must be an absolute path')
  const thinking = box.thinking === undefined ? undefined : String(box.thinking)
  const permissionMode = box.permissionMode === undefined ? undefined : box.permissionMode
  // 全部放开只能由用户在界面里确认，任务文件不能替用户选
  if (permissionMode !== undefined && permissionMode !== 'danger' && permissionMode !== 'all') throw new Error('permissionMode must be "danger" or "all"')
  const timeoutSec = box.timeoutSec === undefined ? HEADLESS_DEFAULT_TIMEOUT_MS / 1000 : Number(box.timeoutSec)
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) throw new Error('timeoutSec must be a positive number')
  const outDir = typeof box.outDir === 'string' && box.outDir.trim()
    ? resolve(dirname(specFile), box.outDir)
    : dirname(specFile)
  return {
    prompt,
    cwd: resolve(box.cwd),
    ...(parseModel(box.model) ? { model: parseModel(box.model) } : {}),
    ...(thinking ? { thinking } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    timeoutMs: Math.round(timeoutSec * 1000),
    outDir
  }
}

export async function loadHeadlessSpec(specFile: string, read: (path: string) => Promise<string> = (path) => readFile(path, 'utf8')): Promise<HeadlessSpec> {
  const raw = JSON.parse(await read(specFile)) as Record<string, unknown>
  const promptFile = typeof raw?.promptFile === 'string' ? resolve(dirname(specFile), raw.promptFile) : undefined
  return parseHeadlessSpec(raw, specFile, promptFile ? await read(promptFile) : undefined)
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part): part is { type: 'text'; text: string } => !!part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' && typeof (part as { text?: unknown }).text === 'string')
    .map((part) => part.text)
    .join('')
}

export function lastAssistantText(jsonl: string): string {
  const lines = jsonl.split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index].trim()
    if (!line) continue
    let entry: { type?: unknown; message?: { role?: unknown; content?: unknown } }
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (entry.type !== 'message' || entry.message?.role !== 'assistant') continue
    const text = textOf(entry.message.content).trim()
    if (text) return text
  }
  return ''
}

const STATS_KEYS = ['userMessages', 'assistantMessages', 'toolCalls', 'toolResults', 'totalMessages', 'tokens', 'cost'] as const

export function summarizeStats(payload: unknown): Record<string, unknown> | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const box = payload as Record<string, unknown>
  return Object.fromEntries(STATS_KEYS.filter((key) => box[key] !== undefined).map((key) => [key, box[key]]))
}

const LOGGED_CHANNELS = new Set<MainPush['ch']>([
  'msg-add', 'tool', 'turn-settled', 'agent-error', 'approval', 'approval-close', 'ui-request', 'ui-resolved', 'stats', 'subagent', 'proc', 'notify', 'quota-wait'
])

export function eventLine(msg: MainPush, at: number): string | null {
  if (!LOGGED_CHANNELS.has(msg.ch) && !(msg.ch === 'log' && msg.payload.level === 'error')) return null
  const line = JSON.stringify({ at, ch: msg.ch, payload: msg.payload })
  if (line.length <= EVENT_LINE_MAX) return `${line}\n`
  return `${JSON.stringify({ at, ch: msg.ch, truncated: true, bytes: line.length })}\n`
}

export interface HeadlessPorts {
  subscribe(listener: (msg: MainPush) => void): () => void
  prepare(spec: HeadlessSpec): Promise<void>
  newSession(): Promise<{ ok: true; sessionId: string } | { ok: false; error: string }>
  setModel(sessionId: string, provider: string, id: string): Promise<{ ok: boolean; error?: string }>
  setThinking(sessionId: string, level: string): Promise<{ ok: boolean; error?: string }>
  send(sessionId: string, text: string): Promise<{ ok: boolean; error?: string }>
  status(sessionId: string): RunnerStatus | null
  activeSubagents(sessionId: string): number
  expireQuestion(id: string): boolean
  abort(sessionId: string): Promise<void>
  readText(path: string): Promise<string>
  now(): number
  log?(line: string): void
}

export interface HeadlessOutput {
  event(line: string): void
  result(result: HeadlessResult): Promise<void>
}

export async function fileOutput(outDir: string): Promise<HeadlessOutput> {
  await mkdir(outDir, { recursive: true })
  const events = join(outDir, 'events.jsonl')
  await writeFile(events, '')
  let queue = Promise.resolve()
  return {
    event(line) {
      queue = queue.then(() => appendFile(events, line)).catch(() => undefined)
    },
    async result(result) {
      await queue
      await writeFile(join(outDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`)
    }
  }
}

export interface HeadlessTiming {
  settleGraceMs?: number
  pollMs?: number
  abortWaitMs?: number
}

export function runHeadless(spec: HeadlessSpec, ports: HeadlessPorts, output: HeadlessOutput, timing: HeadlessTiming = {}): Promise<HeadlessResult> {
  const graceMs = timing.settleGraceMs ?? SETTLE_GRACE_MS
  const pollMs = timing.pollMs ?? POLL_MS
  const abortWaitMs = timing.abortWaitMs ?? ABORT_WAIT_MS
  const startedAt = ports.now()
  const errors: string[] = []
  let sessionId: string | undefined
  let outcome: TurnOutcome | undefined
  let stats: unknown
  let questionsExpired = 0
  let approvalsSeen = 0
  let checkTimer: ReturnType<typeof setTimeout> | null = null
  let deadline: ReturnType<typeof setTimeout> | null = null
  let finished = false
  let unsubscribe: () => void = () => undefined

  return new Promise<HeadlessResult>((resolvePromise) => {
    const finish = async (status: HeadlessStatus): Promise<void> => {
      if (finished) return
      finished = true
      if (checkTimer) clearTimeout(checkTimer)
      if (deadline) clearTimeout(deadline)
      unsubscribe()
      const runner = sessionId ? ports.status(sessionId) : null
      const sessionFile = runner?.sessionFile
      const finalText = sessionFile ? lastAssistantText(await ports.readText(sessionFile).catch(() => '')) : ''
      const result: HeadlessResult = {
        status,
        ...(outcome ? { outcome } : {}),
        finalText,
        cwd: spec.cwd,
        ...(spec.model ? { model: `${spec.model.provider}/${spec.model.id}` } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(sessionFile ? { sessionFile } : {}),
        startedAt,
        durationMs: ports.now() - startedAt,
        ...(stats !== undefined ? { stats } : {}),
        errors,
        questionsExpired,
        approvalsSeen
      }
      await output.result(result).catch((error: unknown) => ports.log?.(`[headless] result write failed: ${String(error)}`))
      resolvePromise(result)
    }

    const fail = (message: string): void => {
      errors.push(message)
      void finish('error')
    }

    const check = (): void => {
      checkTimer = null
      if (finished || !sessionId || !outcome) return
      const runner = ports.status(sessionId)
      if (!runner) return fail('runner disappeared before the run finished')
      if (runner.running || runner.waiting || ports.activeSubagents(sessionId) > 0) {
        checkTimer = setTimeout(check, pollMs)
        return
      }
      void finish(outcome)
    }

    const scheduleCheck = (delay: number): void => {
      if (checkTimer) clearTimeout(checkTimer)
      checkTimer = setTimeout(check, delay)
    }

    unsubscribe = ports.subscribe((msg) => {
      if (finished) return
      const line = eventLine(msg, ports.now() - startedAt)
      if (line) output.event(line)
      switch (msg.ch) {
        case 'turn-settled':
          if (sessionId && msg.payload.sessionId && msg.payload.sessionId !== sessionId) return
          outcome = msg.payload.outcome
          scheduleCheck(graceMs)
          return
        case 'ui-request':
          // Nobody can answer: expire host questions now so the model takes the existing "continue on stated assumptions" path.
          if (ports.expireQuestion(msg.payload.id)) questionsExpired++
          return
        case 'approval':
          approvalsSeen++
          return
        case 'stats':
          stats = summarizeStats(msg.payload)
          return
        case 'agent-error':
          errors.push(msg.payload.message)
          return
      }
    })

    deadline = setTimeout(() => {
      if (finished) return
      errors.push(`timed out after ${spec.timeoutMs} ms`)
      const abort = sessionId ? ports.abort(sessionId).catch(() => undefined) : Promise.resolve()
      const stop = setTimeout(() => void finish('timeout'), abortWaitMs)
      void abort.then(() => {
        clearTimeout(stop)
        void finish('timeout')
      })
    }, spec.timeoutMs)

    void (async () => {
      try {
        await ports.prepare(spec)
        const created = await ports.newSession()
        if (!created.ok) return fail(created.error)
        sessionId = created.sessionId
        if (spec.model) {
          const set = await ports.setModel(sessionId, spec.model.provider, spec.model.id)
          if (!set.ok) return fail(`model ${spec.model.provider}/${spec.model.id}: ${set.error ?? 'rejected'}`)
        }
        if (spec.thinking) {
          const set = await ports.setThinking(sessionId, spec.thinking)
          if (!set.ok) return fail(`thinking ${spec.thinking}: ${set.error ?? 'rejected'}`)
        }
        const sent = await ports.send(sessionId, spec.prompt)
        if (!sent.ok) return fail(sent.error ?? 'send rejected')
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error))
      }
    })()
  })
}
