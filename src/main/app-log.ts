import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { format } from 'node:util'
import { redactSecretText } from '../shared/redact-diagnostic'
import { pick } from '../shared/ui-lang'
import { PORTABLE_DATA_DIR, YAN_DIR, hasExplicitDataDirOverride, inkstoneControlDir } from './paths'

export type AppLogLevel = 'info' | 'warn' | 'error'

const FILE_PATTERN = /^inkstone-(\d{4}-\d{2}-\d{2})\.log$/
const KEEP_DAYS = 14
const MAX_FILE_BYTES = 10 * 1024 ** 2
const HARD_FILE_BYTES = 12 * 1024 ** 2
const MAX_TOTAL_BYTES = 50 * 1024 ** 2
const MAX_ENTRY_CHARS = 8000
const REPEAT_WINDOW_MS = 5000

// Not under yan/: legacy migration rmSyncs and renames that folder, so entries written there during the move vanish
// and an open log file could block the rename. Explicit YAN_* runs keep logs beside their isolated data.
export function appLogDir(env: NodeJS.ProcessEnv = process.env, argv: readonly string[] = process.argv): string {
  const override = env.YAN_LOG_DIR?.trim() || argv.find((arg) => arg.startsWith('--yan-log-dir='))?.slice('--yan-log-dir='.length).trim()
  if (override) return override
  if (PORTABLE_DATA_DIR) return join(PORTABLE_DATA_DIR, 'logs')
  if (hasExplicitDataDirOverride(env, argv)) return join(YAN_DIR, 'logs')
  return join(inkstoneControlDir(env), 'logs')
}

export function ensureAppLogDir(): string {
  const dir = appLogDir()
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
  }
  return dir
}

export function appLogFile(day = new Date().toISOString().slice(0, 10)): string {
  return join(appLogDir(), `inkstone-${day}.log`)
}

export function appLogNote(): string {
  return pick(`详细日志：${appLogFile()}`, `Details are logged in: ${appLogFile()}`)
}

interface WriterState {
  day: string
  bytes: number
  capped: boolean
  last?: { key: string; at: number; repeats: number }
}

let state: WriterState | undefined
let writing = false

function prune(dir: string, today: string): void {
  let files: Array<{ path: string; day: string; size: number }>
  try {
    files = readdirSync(dir).flatMap((name) => {
      const day = FILE_PATTERN.exec(name)?.[1]
      if (!day) return []
      const path = join(dir, name)
      try {
        return [{ path, day, size: statSync(path).size }]
      } catch {
        return []
      }
    })
  } catch {
    return
  }
  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10)
  files.sort((a, b) => a.day.localeCompare(b.day))
  let total = files.reduce((sum, file) => sum + file.size, 0)
  for (const file of files) {
    if (file.day === today) continue
    if (file.day >= cutoff && total <= MAX_TOTAL_BYTES) continue
    try {
      rmSync(file.path, { force: true })
      total -= file.size
    } catch {
    }
  }
}

function writerFor(day: string): WriterState {
  if (state?.day === day) return state
  const dir = ensureAppLogDir()
  prune(dir, day)
  let bytes = 0
  try {
    bytes = statSync(join(dir, `inkstone-${day}.log`)).size
  } catch {
  }
  state = { day, bytes, capped: false }
  return state
}

function oneEntry(text: string): string {
  const clean = redactSecretText(text).replace(/\r\n?/g, '\n').trimEnd()
  const cut = clean.length > MAX_ENTRY_CHARS ? `${clean.slice(0, MAX_ENTRY_CHARS)}…(${clean.length} chars)` : clean
  // Continuation lines are indented so every entry still starts with a timestamp when grepped.
  return cut.replace(/\n/g, '\n    ')
}

function append(writer: WriterState, line: string): boolean {
  try {
    appendFileSync(appLogFile(writer.day), line, 'utf8')
    writer.bytes += Buffer.byteLength(line)
    return true
  } catch {
    return false
  }
}

export function appLog(level: AppLogLevel, source: string, text: string): void {
  if (writing) return
  writing = true
  try {
    const now = new Date()
    const stamp = now.toISOString()
    const writer = writerFor(stamp.slice(0, 10))
    const body = oneEntry(text)
    const key = `${level}\u0000${source}\u0000${body}`
    const last = writer.last
    if (last && last.key === key && now.getTime() - last.at < REPEAT_WINDOW_MS) {
      last.repeats++
      last.at = now.getTime()
      return
    }
    const prefix = `${stamp} ${process.pid} ${level.toUpperCase().padEnd(5)} [${source}]`
    if (last?.repeats) append(writer, `${stamp} ${process.pid} INFO  [log] previous entry repeated ${last.repeats} more times\n`)
    writer.last = { key, at: now.getTime(), repeats: 0 }
    if (writer.bytes >= HARD_FILE_BYTES) return
    if (writer.bytes >= MAX_FILE_BYTES) {
      if (!writer.capped) {
        writer.capped = true
        append(writer, `${stamp} ${process.pid} WARN  [log] file reached ${MAX_FILE_BYTES} bytes; only errors are kept for the rest of the day\n`)
      }
      if (level !== 'error') return
    }
    append(writer, `${prefix} ${body}\n`)
  } catch {
  } finally {
    writing = false
  }
}

export function errorDetail(error: unknown): string {
  if (!(error instanceof Error)) return typeof error === 'string' ? error : format('%o', error)
  const errno = error as NodeJS.ErrnoException & { dest?: string }
  const fields = [
    errno.code ? `code=${errno.code}` : '',
    errno.syscall ? `syscall=${errno.syscall}` : '',
    errno.path ? `path=${errno.path}` : '',
    errno.dest ? `dest=${errno.dest}` : ''
  ].filter(Boolean)
  const head = fields.length ? `${error.message} (${fields.join(' ')})` : error.message
  const stack = error.stack?.split('\n').slice(1).join('\n')
  const cause = error.cause !== undefined ? `\ncause: ${errorDetail(error.cause)}` : ''
  return `${head}${stack ? `\n${stack}` : ''}${cause}`
}

const consoleOriginals: Partial<Record<'error' | 'warn', (...args: unknown[]) => void>> = {}

// For callers that already wrote the entry with appLog and only want the stderr echo.
export function consoleOnly(method: 'error' | 'warn', ...args: unknown[]): void {
  const write = consoleOriginals[method] ?? console[method].bind(console)
  write(...args)
}

export function captureConsoleToAppLog(): void {
  if (consoleOriginals.error) return
  for (const [method, level] of [['error', 'error'], ['warn', 'warn']] as const) {
    const original = console[method].bind(console)
    consoleOriginals[method] = original
    console[method] = (...args: unknown[]): void => {
      original(...args)
      appLog(level, 'console', args.map((arg) => (arg instanceof Error ? errorDetail(arg) : typeof arg === 'string' ? arg : format('%o', arg))).join(' '))
    }
  }
}

export function logAppStartup(fields: Record<string, string | number | boolean | undefined>): void {
  const lines = Object.entries(fields).flatMap(([key, value]) => (value === undefined || value === '' ? [] : [`${key}=${value}`]))
  appLog('info', 'startup', lines.join('\n'))
}
