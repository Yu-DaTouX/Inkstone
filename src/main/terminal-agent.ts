import { createRequire } from 'node:module'
import { existsSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Script, createContext } from 'node:vm'
import { CapabilityCommandError, type CapabilityCommandResult } from './capability-server'
import { safeTerminalCut } from './terminal-registry'
import { buildTerminalNotice, type TerminalNoticeState } from '../shared/host-notice-text'
import { pick } from '../shared/ui-lang'
import type { PermissionMode } from '../shared/approval'
import type { TerminalJob } from '../shared/terminal-jobs'
import { addTerminalJob, terminalJob, updateTerminalJob } from './terminal-jobs'
import type { TerminalSessionInfo, TerminalSnapshot, TerminalStartOptions, TerminalStartResult, TerminalStream, TerminalAgentPhase } from './terminal'
import type { TerminalProgramStatus } from '../shared/ipc'

const requireModule = createRequire(import.meta.url)

export const TERMINAL_SUMMARY_CHARS = 8000
export const TERMINAL_SUMMARY_LINES = 150
export const TERMINAL_READ_LINES_MAX = 2000
export const TERMINAL_RUN_TIMEOUT_MS = 120_000
export const TERMINAL_RUN_TIMEOUT_MAX_MS = 900_000
export const TERMINAL_QUIET_MS = 15_000
export const TERMINAL_BACKGROUND_TIMEOUT_MS = 3 * 3600_000
export const TERMINAL_BACKGROUND_TIMEOUT_MAX_MS = 24 * 3600_000
export const TERMINAL_BACKGROUND_SETTLE_MS = 3000
const BACKGROUND_NOTICE_LINES = 40
const BACKGROUND_NOTICE_CHARS = 4000
const AGENT_INTERRUPT_GRACE_MS = 10_000
export const TERMINAL_WRITE_WAIT_MS = 1500
export const TERMINAL_WRITE_WAIT_MAX_MS = 30_000
const SETTLE_IDLE_MS = 500
const UNTIL_MATCH_TIMEOUT_MS = 200
const WRITE_IDLE_MS = 300
const READY_TIMEOUT_MS = 8000
const NEW_TERMINAL_SETTLE_MS = 1200
const POLL_MS = 100
const PROCESS_RECHECK_MS = 1500
const AGENT_TERMINAL_COLS = 120
const AGENT_TERMINAL_ROWS = 30

const KEY_SEQUENCES: Record<string, string> = {
  enter: '\r',
  return: '\r',
  tab: '\t',
  escape: '\x1b',
  esc: '\x1b',
  backspace: '\x7f',
  delete: '\x1b[3~',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  home: '\x1b[H',
  end: '\x1b[F',
  pageup: '\x1b[5~',
  pagedown: '\x1b[6~',
  space: ' '
}

export function keySequence(raw: string): string | null {
  const name = raw.trim().toLowerCase()
  if (!name) return null
  if (KEY_SEQUENCES[name] !== undefined) return KEY_SEQUENCES[name]
  const ctrl = /^(?:ctrl|control)\+([a-z\[\\\]])$/.exec(name)
  if (ctrl) {
    const code = ctrl[1].charCodeAt(0)
    return String.fromCharCode(code >= 97 ? code - 96 : code - 64)
  }
  if (/^[a-z0-9]$/.test(name)) return name
  return null
}

export function keysToSequence(list: readonly string[]): { data: string; unknown: string[] } {
  let data = ''
  const unknown: string[] = []
  for (const key of list) {
    const sequence = keySequence(key)
    if (sequence === null) unknown.push(key)
    else data += sequence
  }
  return { data, unknown }
}

export function planSubmission(pending: string, data: string): { submitted: string[]; pending: string } {
  const submitted: string[] = []
  let line = pending
  for (let i = 0; i < data.length; i++) {
    const ch = data[i]
    if (ch === '\x1b') {
      const next = data[i + 1]
      if (next === '[' || next === 'O') {
        i += 2
        while (i < data.length && !/[@-~]/.test(data[i])) i++
      } else i += 1
      continue
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\n' && data[i - 1] === '\r') continue
      if (line.trim()) submitted.push(line)
      line = ''
    } else if (ch === '\x03' || ch === '\x15') line = ''
    else if (ch === '\x7f' || ch === '\b') line = line.slice(0, -1)
    else if (ch >= ' ') line += ch
  }
  return { submitted, pending: line }
}

const CSI_OR_SS3 = /^\x1b(?:\[([0-9;:?<=>!]*)[ -\/]*([@-~])|O([@-~]))/
// 焦点、光标位置与设备属性等由终端自动回报，不是有人在编辑命令行
const REPORT_FINALS = new Set(['I', 'O', 'R', 'c', 'n', 't', 'y'])
// Tab 补全，Ctrl+N/P/R/S 翻历史，Ctrl+W/Y 删词与粘贴：之后行里是什么只有 shell 知道
const LINE_EDIT_CONTROLS = new Set(['\t', '\x0e', '\x10', '\x12', '\x13', '\x17', '\x19'])

/** 回车时，命令行是否被翻历史、补全或移动光标改过，以致跟踪到的文字不等于真正执行的命令。 */
export function planUnseenEdits(pending: boolean, data: string): { submitted: boolean; pending: boolean } {
  let edited = pending
  let submitted = false
  for (let i = 0; i < data.length; i++) {
    const ch = data[i]
    if (ch === '\x1b') {
      const sequence = CSI_OR_SS3.exec(data.slice(i, i + 64))
      if (!sequence) {
        if (i + 1 < data.length) edited = true
        continue
      }
      const [whole, params, final] = sequence
      const paste = final === '~' && (params === '200' || params === '201')
      if (!paste && !(final && REPORT_FINALS.has(final))) edited = true
      i += whole.length - 1
    } else if (ch === '\r' || ch === '\n') {
      if (edited) submitted = true
      edited = false
    } else if (ch === '\x03') edited = false
    else if (LINE_EDIT_CONTROLS.has(ch)) edited = true
  }
  return { submitted, pending: edited }
}

const ANSI_PATTERN = /\x1b\[[0-9;?<=>!]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[@-Z\\-_]/g

export function stripTerminalControls(raw: string): string {
  const plain = raw.replace(ANSI_PATTERN, '')
  const lines: string[] = []
  for (const segment of plain.split('\n')) {
    const parts = segment.split('\r')
    let line = ''
    for (const part of parts) line = part.length >= line.length ? part : part + line.slice(part.length)
    lines.push(line.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ''))
  }
  return lines.join('\n')
}

const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f]/g
const MAX_ESCAPE_CARRY = 4096

function unfinishedEscapeIndex(text: string): number {
  let index = 0
  while (index < text.length) {
    const at = text.indexOf('\x1b', index)
    if (at < 0) return -1
    const rest = text.slice(at + 1)
    if (!rest) return at
    const head = rest[0]
    const lineBreak = rest.search(/[\r\n]/)
    if (head === '[') {
      const complete = /^\[[0-9;:?<=>!]*[ -\/]*[@-~]/.exec(rest)
      if (complete) {
        index = at + 1 + complete[0].length
        continue
      }
      if (lineBreak >= 0) {
        index = at + 1
        continue
      }
      if (/^\[[0-9;:?<=>!]*[ -\/]*$/.test(rest)) return at
      index = at + 1
      continue
    }
    if (head === ']' || head === 'P' || head === 'X' || head === '^' || head === '_') {
      const terminated = /\x07|\x1b\\/.exec(rest)
      if (terminated) {
        index = at + 1 + terminated.index + terminated[0].length
        continue
      }
      if (lineBreak >= 0) {
        index = at + 1
        continue
      }
      return at
    }
    if (head === '(' || head === ')' || head === '#' || head === '%') {
      if (rest.length < 2) return at
      index = at + 3
      continue
    }
    index = at + 2
  }
  return -1
}

export class TerminalPlainText {
  private head = ''
  private line = ''
  private segment = ''
  private carry = ''
  private cached = ''

  get text(): string {
    return this.cached
  }

  push(chunk: string): string {
    if (!chunk) return this.cached
    let text = this.carry + chunk
    this.carry = ''
    const at = unfinishedEscapeIndex(text)
    if (at >= 0) {
      this.carry = text.slice(at)
      text = text.slice(0, at)
      if (this.carry.length > MAX_ESCAPE_CARRY) this.carry = ''
    }
    if (text) this.consume(text.replace(ANSI_PATTERN, ''))
    this.cached = this.head + this.merge().replace(CONTROL_CHARS, '')
    return this.cached
  }

  private consume(text: string): void {
    let start = 0
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i]
      if (ch !== '\r' && ch !== '\n') continue
      this.segment += text.slice(start, i)
      this.line = this.merge()
      this.segment = ''
      if (ch === '\n') {
        this.head += this.line.replace(CONTROL_CHARS, '') + '\n'
        this.line = ''
      }
      start = i + 1
    }
    this.segment += text.slice(start)
  }

  private merge(): string {
    return this.segment.length >= this.line.length ? this.segment : this.segment + this.line.slice(this.segment.length)
  }
}

interface PlainStreamState {
  from: number
  start: number
  next: number
  tracker: TerminalPlainText
}

interface TruncatedPlainState {
  start: number
  total: number
  text: string
}

const plainStreams = new Map<string, PlainStreamState>()
const truncatedPlains = new Map<string, TruncatedPlainState>()

export function plainSince(id: string, stream: Pick<TerminalStream, 'buffer' | 'total'>, from: number): string {
  const start = stream.total - stream.buffer.length
  if (from >= stream.total) {
    plainStreams.delete(id)
    truncatedPlains.delete(id)
    return ''
  }
  if (from < start) {
    plainStreams.delete(id)
    const cached = truncatedPlains.get(id)
    if (cached && cached.start === start && cached.total === stream.total) return cached.text
    const text = stripTerminalControls(stream.buffer)
    truncatedPlains.set(id, { start, total: stream.total, text })
    return text
  }
  truncatedPlains.delete(id)
  const cached = plainStreams.get(id)
  if (!cached || cached.from !== from || cached.start !== start || cached.next > stream.total) {
    const tracker = new TerminalPlainText()
    tracker.push(stream.buffer.slice(from - start))
    plainStreams.set(id, { from, start, next: stream.total, tracker })
    return tracker.text
  }
  if (cached.next < stream.total) {
    cached.tracker.push(stream.buffer.slice(cached.next - start))
    cached.next = stream.total
  }
  return cached.tracker.text
}

export function programBusy(program: TerminalProgramStatus | undefined, childCount: number | null): boolean {
  if (childCount === null) return program?.state === 'working' || program?.state === 'blocked'
  return childCount > 0
}

export function lastNonEmptyLine(text: string): string {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].replace(/\s+$/, '')
    if (line) return line
  }
  return ''
}

export function afterEcho(plain: string): string {
  const newline = plain.indexOf('\n')
  return newline < 0 ? '' : plain.slice(newline + 1)
}

export function looksLikePrompt(line: string): boolean {
  const text = line.replace(/\s+$/, '')
  if (!text || text.length > 400) return false
  return /^PS [^\n]*>$/.test(text) || /^[A-Za-z]:\\[^\n]*>$/.test(text) || /[$#%❯›]$/.test(text)
}

export function tailText(text: string, maxLines = TERMINAL_SUMMARY_LINES, maxChars = TERMINAL_SUMMARY_CHARS): { text: string; truncated: boolean; lines: number } {
  const all = text.split('\n')
  let lines = all.length > maxLines ? all.slice(-maxLines) : all
  let joined = lines.join('\n')
  let truncated = lines.length < all.length
  if (joined.length > maxChars) {
    joined = joined.slice(joined.length - maxChars)
    const cut = joined.indexOf('\n')
    if (cut >= 0 && cut < 400) joined = joined.slice(cut + 1)
    truncated = true
    lines = joined.split('\n')
  }
  return { text: joined, truncated, lines: all.length }
}

const RENDER_CONTEXT_CHARS = 64 * 1024

export function sliceSince(stream: Pick<TerminalStream, 'buffer' | 'total'>, from: number): { raw: string; truncated: boolean; context: string } {
  const start = stream.total - stream.buffer.length
  if (from >= stream.total) return { raw: '', truncated: false, context: '' }
  if (from < start) return { raw: stream.buffer, truncated: true, context: '' }
  const offset = from - start
  const before = stream.buffer.slice(0, offset)
  const context = before.length > RENDER_CONTEXT_CHARS ? before.slice(safeTerminalCut(before, before.length - RENDER_CONTEXT_CHARS)) : before
  return { raw: stream.buffer.slice(offset), truncated: false, context }
}

let headlessModule: typeof import('@xterm/headless') | null = null
let headlessFailed = false

function loadHeadless(): typeof import('@xterm/headless') | null {
  if (headlessModule) return headlessModule
  if (headlessFailed) return null
  try {
    headlessModule = requireModule('@xterm/headless') as typeof import('@xterm/headless')
    return headlessModule
  } catch (error) {
    headlessFailed = true
    console.warn('[terminal-agent] @xterm/headless 加载失败，终端输出改用去控制序列的原文：', error)
    return null
  }
}

export const TERMINAL_FALLBACK_NOTICE = '[终端渲染降级：原始文本]'
const FALLBACK_MAX_COLUMN = 5000
const FALLBACK_MAX_MOVE = 1000

interface FallbackCell {
  ch: string
  raw: boolean
}

export function fallbackTerminalText(raw: string, context = ''): string {
  const contextLength = Array.from(context).length
  const chars = Array.from(context + raw)
  const total = chars.length
  let lines: FallbackCell[][] = [[]]
  let row = 0
  let col = 0
  let boundary = 0
  let inRaw = false
  const cell = (ch: string): FallbackCell => ({ ch, raw: inRaw })
  const put = (ch: string): void => {
    const line = lines[row]
    while (line.length < col) line.push(cell(' '))
    line[col] = cell(ch)
    col += 1
  }
  const amount = (params: string, fallback: number): number => {
    const value = Number.parseInt(params.split(';')[0] || '', 10)
    return Math.min(FALLBACK_MAX_MOVE, Number.isFinite(value) && value > 0 ? value : fallback)
  }
  const csi = (rawParams: string, final: string): void => {
    if (/^[<=>?]/.test(rawParams)) return
    const line = lines[row]
    const mode = Number.parseInt(rawParams.split(';')[0] || '0', 10) || 0
    switch (final) {
      case 'K':
        if (mode === 0) line.splice(col)
        else if (mode === 1) for (let k = 0; k <= col && k < line.length; k++) line[k] = cell(' ')
        else lines[row] = []
        break
      case 'J':
        if (mode === 2 || mode === 3) {
          lines = [[]]
          row = 0
          boundary = 0
        } else if (mode === 0) line.splice(col)
        break
      case 'C':
        col = Math.min(FALLBACK_MAX_COLUMN, col + amount(rawParams, 1))
        break
      case 'D':
        col = Math.max(0, col - amount(rawParams, 1))
        break
      case 'G':
        col = Math.min(FALLBACK_MAX_COLUMN, amount(rawParams, 1) - 1)
        break
      case 'P':
        line.splice(col, amount(rawParams, 1))
        break
      case 'X': {
        const count = amount(rawParams, 1)
        for (let k = col; k < col + count && k < line.length; k++) line[k] = cell(' ')
        break
      }
      case '@':
        if (col < line.length) line.splice(col, 0, ...Array.from({ length: amount(rawParams, 1) }, () => cell(' ')))
        break
      default:
    }
  }
  let i = 0
  while (i < total) {
    if (!inRaw && i >= contextLength) {
      inRaw = true
      boundary = row
    }
    const ch = chars[i]
    if (ch === '\x1b') {
      const next = chars[i + 1]
      if (next === undefined) break
      if (next === '[') {
        let j = i + 2
        while (j < total && chars[j] >= '0' && chars[j] <= '?') j++
        const paramsEnd = j
        while (j < total && chars[j] >= ' ' && chars[j] <= '/') j++
        if (j >= total) break
        const final = chars[j]
        if (final >= '@' && final <= '~') {
          csi(chars.slice(i + 2, paramsEnd).join(''), final)
          i = j + 1
        } else i = j
        continue
      }
      if (next === ']' || next === 'P' || next === 'X' || next === '^' || next === '_') {
        let j = i + 2
        while (j < total) {
          if (next === ']' && chars[j] === '\x07') {
            j += 1
            break
          }
          if (chars[j] === '\x1b' && chars[j + 1] === '\\') {
            j += 2
            break
          }
          j += 1
        }
        i = j
        continue
      }
      i += '()*+-./#%'.includes(next) ? 3 : 2
      continue
    }
    i += 1
    if (ch === '\r') col = 0
    else if (ch === '\n') {
      row += 1
      lines[row] = []
      col = 0
    } else if (ch === '\b') col = Math.max(0, col - 1)
    else if (ch === '\t') col = Math.min(FALLBACK_MAX_COLUMN, (Math.floor(col / 8) + 1) * 8)
    else if (ch >= ' ' && ch !== '\x7f') put(ch)
  }
  if (!inRaw) boundary = row
  const out: string[] = []
  for (let r = boundary; r < lines.length; r++) {
    out.push(
      lines[r]
        .filter((item) => item.raw)
        .map((item) => item.ch)
        .join('')
        .replace(/\s+$/, '')
    )
  }
  while (out.length > 0 && !out[out.length - 1]) out.pop()
  while (out.length > 0 && !out[0]) out.shift()
  return out.length > 0 ? `${TERMINAL_FALLBACK_NOTICE}\n${out.join('\n')}` : TERMINAL_FALLBACK_NOTICE
}

export async function renderTerminalText(raw: string, cols: number, context = ''): Promise<string> {
  if (!raw) return ''
  const headless = loadHeadless()
  if (!headless) return fallbackTerminalText(raw, context)
  const term = new headless.Terminal({ cols: Math.max(20, Math.min(cols, 1000)), rows: 50, scrollback: 20_000, allowProposedApi: true })
  try {
    let first = 0
    if (context) {
      await new Promise<void>((done) => term.write(context, done))
      first = term.buffer.active.baseY + term.buffer.active.cursorY
    }
    await new Promise<void>((done) => term.write(raw, done))
    const buffer = term.buffer.active
    while (first > 0 && buffer.getLine(first)?.isWrapped) first--
    const lines: string[] = []
    for (let i = first; i < buffer.length; i++) {
      const line = buffer.getLine(i)
      if (!line) continue
      const text = line.translateToString(true)
      if (line.isWrapped && lines.length > 0) lines[lines.length - 1] += text
      else lines.push(text)
    }
    while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop()
    return lines.join('\n')
  } finally {
    term.dispose()
  }
}

export interface DangerRules {
  dangerReasons(toolName: string, input: { command: string }, cwd: string, prefs: unknown): { critical: string[]; reasons: string[]; outside: string[] }
  shellLocationAfter(command: string, base: string | null, toolName?: string): string | null
  sshRemoteDanger?(toolName: string, input: { command: string }, allowed: string[], hosts?: string[] | null): { critical: string[]; reasons: string[] }
  reasonLevel?(reason: string): string
  criticalBlockReason?(reasons: string[], why: string): string
}

let dangerRules: Promise<DangerRules | null> | null = null

function dangerGuardPath(): string | undefined {
  const here = fileURLToPath(new URL('.', import.meta.url))
  return [
    process.resourcesPath ? join(process.resourcesPath, 'yan-thin', 'danger-guard.js') : '',
    join(here, '..', '..', 'resources', 'pi-extensions', 'danger-guard.js'),
    join(process.cwd(), 'resources', 'pi-extensions', 'danger-guard.js')
  ].find((path) => path && existsSync(path))
}

export function loadDangerRules(): Promise<DangerRules | null> {
  dangerRules ??= (async () => {
    const path = dangerGuardPath()
    if (!path) return null
    try {
      const mod = (await import(/* @vite-ignore */ pathToFileURL(path).href)) as Partial<DangerRules>
      return typeof mod.dangerReasons === 'function' && typeof mod.shellLocationAfter === 'function' ? (mod as DangerRules) : null
    } catch {
      return null
    }
  })()
  return dangerRules
}

export interface TerminalGuardPrefs {
  mode: PermissionMode
  outsideWrites: boolean
  allowRoots: string[]
  sshHosts?: string[] | null
}

export interface TerminalConfirmRequest {
  detail: string
  reasons: string[]
  outsideDirs: string[]
  cwd: string | null
  critical?: boolean
}

export interface TerminalAgentHost {
  available(): boolean
  list(): TerminalSnapshot[]
  stream(id: string): TerminalStream | null
  start(options: TerminalStartOptions): TerminalStartResult
  write(id: string, data: string): boolean
  kill(id: string): boolean
  announce(id: string, phase: TerminalAgentPhase, action: string): void
  sameOwner(a: string, b: string): boolean
  childCount(pid: number): Promise<number | null>
  render(raw: string, cols: number, context?: string): Promise<string>
  rules(): Promise<DangerRules | null>
  prefs(): Promise<TerminalGuardPrefs>
  now(): number
  sleep(ms: number): Promise<void>
}

export interface TerminalAgentContext {
  ownerKeys(): string[]
  cwd(): string
  confirm(request: TerminalConfirmRequest): Promise<{ allowed: boolean; feedback?: string }>
  notify?(text: string, stillOwner: () => boolean, wake: boolean): void
  turnSignal?(): AbortSignal | undefined
}

type WaitState = 'completed' | 'matched' | 'quiet' | 'timeout' | 'exited' | 'cancelled' | 'settled'

const agentTerminals = new Set<string>()

export function agentTerminalIds(): string[] {
  return [...agentTerminals]
}
const typedLines = new Map<string, string>()
const unseenEdits = new Map<string, 'user' | 'agent'>()
// 并行的 run 各自异步判断终端是否空闲；选中后立即占住，否则会把两条命令打进同一个终端
const claimedTerminals = new Set<string>()
const terminalLocations = new Map<string, string | null>()
const lastUsed = new Map<string, string>()
const backgroundJobs = new Map<string, AbortController>()
const agentInterrupts = new Map<string, number>()
const userInputChains = new Map<string, Promise<void>>()

export function forgetTerminalAgentState(id: string): void {
  agentTerminals.delete(id)
  typedLines.delete(id)
  unseenEdits.delete(id)
  claimedTerminals.delete(id)
  terminalLocations.delete(id)
  plainStreams.delete(id)
  truncatedPlains.delete(id)
  for (const [owner, last] of [...lastUsed]) if (last === id) lastUsed.delete(owner)
  if (!backgroundJobs.has(id)) agentInterrupts.delete(id)
  const pending = userInputChains.get(id)
  if (pending) {
    void pending.then(() => {
      typedLines.delete(id)
      unseenEdits.delete(id)
      terminalLocations.delete(id)
    })
  }
}

export function terminalAgentStateOf(id: string): { agentOpened: boolean; typedLine: boolean; location: boolean; lastUsed: boolean; plain: boolean; truncatedPlain: boolean; interrupt: boolean } {
  return {
    agentOpened: agentTerminals.has(id),
    typedLine: typedLines.has(id),
    location: terminalLocations.has(id),
    lastUsed: [...lastUsed.values()].includes(id),
    plain: plainStreams.has(id),
    truncatedPlain: truncatedPlains.has(id),
    interrupt: agentInterrupts.has(id)
  }
}

export function resetTerminalAgentState(): void {
  for (const job of backgroundJobs.values()) job.abort()
  backgroundJobs.clear()
  agentInterrupts.clear()
  agentTerminals.clear()
  typedLines.clear()
  unseenEdits.clear()
  claimedTerminals.clear()
  terminalLocations.clear()
  lastUsed.clear()
  userInputChains.clear()
  plainStreams.clear()
  truncatedPlains.clear()
}

export function pendingTerminalUserInput(id: string): Promise<void> {
  return userInputChains.get(id) ?? Promise.resolve()
}

const LOCATION_SAFE_HEADS = new Set([
  'ls', 'dir', 'cat', 'type', 'echo', 'printf', 'write-output', 'write-host', 'pwd', 'get-location', 'gl',
  'git', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'node', 'nodejs',
  'python', 'python3', 'py', 'pip', 'pip3', 'uv', 'poetry', 'conda',
  'cargo', 'rustc', 'rustup', 'go', 'java', 'javac', 'mvn', 'mvnw', 'gradle', 'gradlew', 'dotnet',
  'make', 'cmake', 'ninja', 'msbuild', 'docker', 'docker-compose', 'kubectl', 'helm', 'gh',
  'rg', 'grep', 'find', 'findstr', 'select-string', 'sls', 'fzf', 'sed', 'awk',
  'head', 'tail', 'get-content', 'gc', 'wc', 'sort', 'uniq', 'diff', 'compare-object',
  'curl', 'wget', 'invoke-webrequest', 'iwr', 'tar', 'unzip', 'zip', 'gzip',
  'cp', 'copy', 'copy-item', 'mv', 'move', 'move-item', 'rm', 'del', 'remove-item', 'mkdir', 'md', 'new-item', 'rmdir', 'touch',
  'code', 'vim', 'nvim', 'nano', 'less', 'more', 'man', 'help', 'get-help',
  'where', 'where.exe', 'which', 'get-command', 'test-path', 'get-childitem', 'gci',
  'tree', 'ps', 'tasklist', 'taskkill', 'kill', 'stop-process', 'export', 'set', 'env', 'printenv',
  'clear', 'cls', 'clear-host', 'history', 'get-history', 'whoami', 'hostname', 'date', 'time',
  'ping', 'ipconfig', 'nslookup', 'netstat', 'format', 'prettier', 'eslint', 'tsc', 'vite', 'esbuild'
])

const SHELL_LAUNCHERS = new Set(['bash', 'sh', 'zsh', 'dash', 'fish', 'nu', 'pwsh', 'powershell', 'cmd', 'cmd.exe', 'wsl', 'ssh', 'mintty', 'winpty', 'script', 'tmux', 'screen'])

const LOCATION_COMMAND_HEADS = new Set(['cd', 'chdir', 'pushd', 'popd', 'push-location', 'pop-location', 'set-location', 'sl'])

function commandHeads(command: string): string[] {
  const text = command.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, ' ')
  return text
    .split(/\r?\n|&&|\|\||[;|]|\$\(|`/)
    .map((part) => part.trim().replace(/^[({]+/, '').split(/\s+/)[0] ?? '')
    .map((head) => head.replace(/^['"]|['"]$/g, '').toLowerCase())
    .filter(Boolean)
}

export function userLocationAfterUserInput(rules: DangerRules, command: string, base: string | null): string | null {
  const heads = commandHeads(command)
  if (!heads.length) return base
  if (heads.some((head) => SHELL_LAUNCHERS.has(head))) return null
  if (heads.some((head) => !LOCATION_SAFE_HEADS.has(head) && !LOCATION_COMMAND_HEADS.has(head))) return null
  return rules.shellLocationAfter(command, base)
}

function setUnseenEdits(id: string, edited: boolean, by: 'user' | 'agent'): void {
  if (edited) unseenEdits.set(id, by)
  else unseenEdits.delete(id)
}

export function noteTerminalUserInput(id: string, data: string, cwd: string): Promise<void> {
  const previous = userInputChains.get(id) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(async () => {
    const plan = planSubmission(typedLines.get(id) ?? '', data)
    typedLines.set(id, plan.pending)
    setUnseenEdits(id, planUnseenEdits(unseenEdits.has(id), data).pending, 'user')
    if (!plan.submitted.length) return
    const rules = await loadDangerRules()
    const base = terminalLocations.has(id) ? (terminalLocations.get(id) ?? null) : cwd || null
    const command = plan.submitted.join('\n')
    terminalLocations.set(id, rules ? userLocationAfterUserInput(rules, command, base) : null)
  })
  const settled = next.catch(() => undefined)
  userInputChains.set(id, settled)
  void settled.then(() => {
    if (userInputChains.get(id) === settled) userInputChains.delete(id)
  })
  return next
}

function stringParam(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

function numberParam(params: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const raw = params[key]
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN
  if (!Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.round(value)))
}

function flagParam(params: Record<string, unknown>, key: string): boolean {
  const raw = params[key]
  return raw === true || raw === 'true' || raw === '1'
}

function secondsParam(params: Record<string, unknown>, key: string, fallbackMs: number, maxMs: number): number {
  const raw = params[key]
  const seconds = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN
  if (!Number.isFinite(seconds) || seconds <= 0) return fallbackMs
  return Math.min(maxMs, Math.round(seconds * 1000))
}

export function createUntilMatcher(pattern: RegExp): (text: string) => boolean {
  const script = new Script('pattern.test(text)')
  const context = createContext({ pattern, text: '' })
  return (text) => {
    context.text = text
    try {
      return script.runInContext(context, { timeout: UNTIL_MATCH_TIMEOUT_MS }) === true
    } catch {
      throw new CapabilityCommandError('terminal_bad_until', `--until pattern timed out; use a simpler one: ${pattern.source}`)
    }
  }
}

function untilPattern(params: Record<string, unknown>): RegExp | null {
  const source = stringParam(params, 'until')
  if (!source) return null
  try {
    return new RegExp(source, 'm')
  } catch {
    throw new CapabilityCommandError('terminal_bad_until', `--until 不是合法的正则：${source}`)
  }
}

function describe(info: TerminalSessionInfo, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: info.id,
    title: info.title,
    cwd: info.cwd,
    alive: info.alive,
    ...(info.alive ? {} : { exitCode: info.exitCode ?? null }),
    ...(info.status ? { program: info.status.state } : {}),
    agentOpened: agentTerminals.has(info.id),
    ...extra
  }
}

function shellToolName(info: TerminalSessionInfo): string {
  return /(?:pwsh|powershell)(?:\.exe)?$/i.test(basename(info.shell)) ? 'powershell' : 'bash'
}

export class TerminalAgentCommands {
  constructor(private readonly host: TerminalAgentHost, private readonly ctx: TerminalAgentContext) {}

  async run(action: string, params: Record<string, unknown>, requestSignal?: AbortSignal): Promise<CapabilityCommandResult> {
    if (!this.host.available()) throw new CapabilityCommandError('terminal_unavailable', '终端组件不可用（node-pty 未加载）')
    const turn = this.ctx.turnSignal?.()
    const signal = turn && requestSignal ? AbortSignal.any([requestSignal, turn]) : turn ?? requestSignal
    switch (action) {
      case 'list':
        return this.list()
      case 'read':
        return this.read(params)
      case 'run':
        return this.runCommand(params, signal)
      case 'write':
        return this.write(params, signal)
      case 'keys':
        return this.keys(params, signal)
      case 'start':
        return this.start(params, signal)
      case 'stop':
        return this.stop(params)
      default:
        throw new CapabilityCommandError('terminal_unknown_action', `未知的 terminal 动作：${action}`)
    }
  }

  private ownerKey(): string {
    const key = this.ctx.ownerKeys().find(Boolean)
    if (!key) throw new CapabilityCommandError('terminal_no_session', '当前会话还没有身份，暂时不能使用终端')
    return key
  }

  private owned(info: TerminalSessionInfo): boolean {
    if (!info.owner) return false
    return this.ctx.ownerKeys().some((key) => key && this.host.sameOwner(info.owner as string, key))
  }

  private ownedTerminals(): TerminalSnapshot[] {
    return this.host.list().filter((item) => this.owned(item))
  }

  private target(params: Record<string, unknown>): TerminalStream {
    const id = stringParam(params, 'id').trim()
    if (!id) throw new CapabilityCommandError('terminal_id_required', '缺少 --id（先用 yan terminal list 查看）')
    const stream = this.host.stream(id)
    if (!stream || !this.owned(stream.info)) {
      throw new CapabilityCommandError('terminal_not_found', `本会话没有这个终端：${id}（用 yan terminal list 查看）`)
    }
    return stream
  }

  private async busy(stream: TerminalStream): Promise<boolean> {
    if (backgroundJobs.has(stream.info.id) || claimedTerminals.has(stream.info.id)) return true
    return this.programRunning(stream)
  }

  private async programRunning(stream: TerminalStream): Promise<boolean> {
    const count = stream.pid ? await this.host.childCount(stream.pid) : 0
    return programBusy(stream.info.status, count)
  }

  private async claimIdle(stream: TerminalStream): Promise<boolean> {
    if (await this.busy(stream)) return false
    if (claimedTerminals.has(stream.info.id)) return false
    claimedTerminals.add(stream.info.id)
    return true
  }

  private async pickForRun(params: Record<string, unknown>): Promise<{ stream: TerminalStream; created: boolean }> {
    if (stringParam(params, 'id').trim()) {
      if (flagParam(params, 'new')) {
        throw new CapabilityCommandError('terminal_conflicting_args', pick('--id 与 --new 不能同时传；复用已有终端只传 --id，新开终端只传 --new', '--id and --new cannot be combined; pass --id to reuse a terminal or --new to open a new one'))
      }
      const stream = this.target(params)
      if (!stream.info.alive) throw new CapabilityCommandError('terminal_exited', `终端已退出（退出码 ${stream.info.exitCode ?? '—'}），换一个或用 yan terminal start 新开`)
      if (!(await this.claimIdle(stream))) {
        throw new CapabilityCommandError('terminal_busy', '这个终端里还有程序在运行；要和它交互用 write / keys，要另跑命令就不带 --id（会换空闲终端）或加 --new')
      }
      return { stream, created: false }
    }
    if (!flagParam(params, 'new')) {
      const owner = this.ownerKey()
      const alive = this.ownedTerminals().filter((item) => item.alive).reverse()
      const preferred = lastUsed.get(owner)
      alive.sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred))
      for (const candidate of alive.slice(0, 2)) {
        const stream = this.host.stream(candidate.id)
        if (stream && (await this.claimIdle(stream))) return { stream, created: false }
      }
    }
    const opened = this.open(params)
    claimedTerminals.add(opened.info.id)
    return { stream: opened, created: true }
  }

  private open(params: Record<string, unknown>): TerminalStream {
    const owner = this.ownerKey()
    const requested = stringParam(params, 'cwd').trim()
    const base = this.ctx.cwd()
    const cwd = requested ? (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(requested) ? requested : join(base, requested)) : base
    if (requested) {
      let isDir = false
      try {
        isDir = statSync(cwd).isDirectory()
      } catch {
        isDir = false
      }
      if (!isDir) throw new CapabilityCommandError('terminal_bad_cwd', `目录不存在：${cwd}`)
    }
    const title = stringParam(params, 'title').trim().slice(0, 60)
    const started = this.host.start({ cwd, fallbackCwd: base, cols: AGENT_TERMINAL_COLS, rows: AGENT_TERMINAL_ROWS, owner, ...(title ? { title } : {}) })
    if (!started.ok) {
      const why = started.reason === 'limit' ? '已达到本会话的终端上限' : started.message
      throw new CapabilityCommandError('terminal_start_failed', `没能新开终端：${why}`)
    }
    const snapshot = started.snapshot
    agentTerminals.add(snapshot.id)
    const stream = this.host.stream(snapshot.id)
    if (!stream) throw new CapabilityCommandError('terminal_start_failed', '新开的终端已经退出')
    return stream
  }

  private async waitReady(id: string, signal?: AbortSignal, minimumMs = 0): Promise<void> {
    const started = this.host.now()
    while (this.host.now() - started < READY_TIMEOUT_MS) {
      if (signal?.aborted) return
      const stream = this.host.stream(id)
      if (!stream || !stream.info.alive) return
      const quiet = this.host.now() - stream.lastOutputAt
      if (this.host.now() - started >= minimumMs && stream.total > 0 && quiet >= WRITE_IDLE_MS && looksLikePrompt(lastNonEmptyLine(stripTerminalControls(stream.buffer.slice(-2000))))) return
      await this.host.sleep(POLL_MS)
    }
  }

  private ensureOpen(id: string): void {
    if (this.host.stream(id)) return
    forgetTerminalAgentState(id)
    throw new CapabilityCommandError('terminal_closed', '终端已关闭')
  }

  private writeOrFail(id: string, data: string): void {
    if (this.host.write(id, data)) return
    this.ensureOpen(id)
    throw new CapabilityCommandError('terminal_write_failed', '写入终端失败（终端可能已退出）')
  }

  /** 只在 shell 提示符处才算提交命令；菜单、编辑器等程序里的方向键和回车不问。 */
  private async guardUnseenEdits(stream: TerminalStream, data: string): Promise<boolean> {
    const id = stream.info.id
    const carried = unseenEdits.get(id)
    if (!carried && !planUnseenEdits(false, data).submitted && !planUnseenEdits(false, data).pending) return false
    const running = await this.programRunning(stream)
    const line = lastNonEmptyLine(await this.host.render(stream.buffer, stream.info.cols))
    this.ensureOpen(id)
    if (running) return false
    // 用户在 less、vim 里按过方向键也会留下记号；提示符后面是空的就说明没有残留的命令
    const edits = planUnseenEdits(carried === 'agent' || (carried === 'user' && !looksLikePrompt(line)), data)
    if (!edits.submitted) return edits.pending
    const { mode } = await this.host.prefs()
    this.ensureOpen(id)
    if (mode === 'open') {
      terminalLocations.set(id, null)
      return edits.pending
    }
    // 同一次按键里既翻历史又回车，审批卡上还看不到将要执行的命令；先让它把命令行显示出来
    if (planUnseenEdits(false, data.replaceAll('\t', '')).submitted) {
      throw new CapabilityCommandError('terminal_split_keys', 'History, completion and cursor keys cannot be sent together with Enter. Send them without Enter first, check the command line shown in the result, then send Enter; or run the full command with yan terminal run.')
    }
    const reason = pick('回车会执行翻历史、补全或改动过的命令行，无法事先检查内容', 'Enter would run a command line changed by history, completion or cursor edits, so it cannot be checked first')
    const base = terminalLocations.get(id)
    const answer = await this.ctx.confirm({ detail: carried ? line : `${line}\n${data.replace(/\r/g, '\n')}`.trim(), reasons: [reason], outsideDirs: [], cwd: base === undefined ? stream.info.cwd || this.ctx.cwd() : base })
    this.ensureOpen(id)
    if (!answer.allowed) {
      const why = answer.feedback ? `The user declined this operation and said: ${answer.feedback}` : 'The user did not approve it'
      throw new CapabilityCommandError('terminal_blocked', `Blocked: the command line was changed by history, completion or cursor keys and cannot be checked. ${why}. The line is still in the terminal; clear it with keys ctrl+c. If the user did not object to the command itself, send it in full with yan terminal run.`)
    }
    terminalLocations.set(id, null)
    return edits.pending
  }

  private async guard(stream: TerminalStream, data: string): Promise<void> {
    await pendingTerminalUserInput(stream.info.id)
    this.ensureOpen(stream.info.id)
    const edited = await this.guardUnseenEdits(stream, data)
    const plan = planSubmission(typedLines.get(stream.info.id) ?? '', data)
    if (plan.submitted.length > 0) {
      const prefs = await this.host.prefs()
      this.ensureOpen(stream.info.id)
      const command = plan.submitted.join('\n')
      const rules = await this.host.rules()
      this.ensureOpen(stream.info.id)
      const root = this.ctx.cwd()
      const tracked = terminalLocations.get(stream.info.id)
      const base = tracked === undefined ? stream.info.cwd || root : tracked
      if (prefs.mode !== 'open') {
        if (!rules) throw new CapabilityCommandError('terminal_guard_unavailable', '危险命令检查不可用，暂不执行写入终端的命令')
        const tool = shellToolName(stream.info)
        const local = rules.dangerReasons(tool, { command }, root, { ...prefs, base })
        // 登录后敲的每一行还会再检查，这里只补 ssh 引号里确定危险的远端命令
        const remote = rules.sshRemoteDanger?.(tool, { command }, [], prefs.sshHosts)
        const critical = [...local.critical, ...(remote?.critical ?? [])]
        const reasons = [...new Set([...critical, ...local.reasons, ...(remote?.reasons.filter((reason) => rules.reasonLevel?.(reason) === 'certain') ?? [])])]
        const outside = local.outside
        if (reasons.length > 0) {
          const answer = await this.ctx.confirm({ detail: command, reasons, outsideDirs: outside, cwd: base, ...(critical.length ? { critical: true } : {}) })
          this.ensureOpen(stream.info.id)
          if (!answer.allowed) {
            const why = answer.feedback ? `The user declined this operation and said: ${answer.feedback}` : critical.length ? 'The user did not approve it' : 'The user declined this operation'
            throw new CapabilityCommandError(
              'terminal_blocked',
              (critical.length ? rules.criticalBlockReason?.(critical, why) : undefined) ??
                `High-risk operation not confirmed by the user: ${reasons.join('; ')}. ${why}. Do not retry this operation or reach the same result by another route. If the run continues, work only on authorized steps that do not depend on it. Report the skipped step and any remaining blocker.`
            )
          }
        }
      }
      if (rules) terminalLocations.set(stream.info.id, rules.shellLocationAfter(command, base, shellToolName(stream.info)))
    }
    typedLines.set(stream.info.id, plan.pending)
    setUnseenEdits(stream.info.id, edited, 'agent')
  }

  private async waitFor(
    id: string,
    from: number,
    options: { mode: 'command' | 'settle' | 'match'; timeoutMs: number; quietMs: number; idleMs: number; until: RegExp | null },
    signal?: AbortSignal
  ): Promise<WaitState> {
    const started = this.host.now()
    const matcher = options.until ? createUntilMatcher(options.until) : null
    const needsPlain = options.mode === 'command'
    let nextProcessCheck = 0
    let plain = ''
    let plainKey = ''
    let renderedKey = ''
    while (true) {
      if (signal?.aborted || (options.mode === 'match' && agentInterrupts.has(id))) return 'cancelled'
      const stream = this.host.stream(id)
      if (!stream || !stream.info.alive) return 'exited'
      const now = this.host.now()
      const key = `${stream.total}:${stream.buffer.length}`
      if (needsPlain && key !== plainKey) {
        plainKey = key
        plain = plainSince(id, stream, from)
        if (matcher?.(plain)) return 'matched'
      }
      const quietFor = now - Math.max(stream.lastOutputAt, started)
      const sawOutput = stream.total > from
      if (options.mode === 'match' && matcher && sawOutput && quietFor >= SETTLE_IDLE_MS && renderedKey !== key) {
        renderedKey = key
        const rendered = await this.host.render(stream.buffer, stream.info.cols)
        if (signal?.aborted || agentInterrupts.has(id)) return 'cancelled'
        if (matcher(rendered)) return 'matched'
      }
      if (options.mode === 'settle') {
        if ((sawOutput && quietFor >= options.idleMs) || now - started >= options.timeoutMs) return 'settled'
      } else {
        if (options.mode === 'command' && sawOutput && quietFor >= options.idleMs && looksLikePrompt(lastNonEmptyLine(afterEcho(plain))) && now >= nextProcessCheck) {
          const count = stream.pid ? await this.host.childCount(stream.pid) : 0
          if (count === 0 || count === null) return 'completed'
          nextProcessCheck = this.host.now() + PROCESS_RECHECK_MS
        }
        if (quietFor >= options.quietMs) return 'quiet'
        if (now - started >= options.timeoutMs) return 'timeout'
      }
      await this.host.sleep(POLL_MS)
    }
  }

  private async outputSince(id: string, from: number, screen = false): Promise<{ text: string; truncated: boolean; cursor: number; info: TerminalSessionInfo | null }> {
    const stream = this.host.stream(id)
    if (!stream) return { text: '', truncated: false, cursor: from, info: null }
    const slice = sliceSince(stream, from)
    const text = screen ? await this.host.render(stream.buffer, stream.info.cols) : await this.host.render(slice.raw, stream.info.cols, slice.context)
    return { text, truncated: slice.truncated, cursor: stream.total, info: stream.info }
  }

  private async withAnnounce<T>(id: string, action: string, work: () => Promise<T>): Promise<T> {
    this.host.announce(id, 'start', action)
    try {
      return await work()
    } finally {
      this.host.announce(id, 'end', action)
    }
  }

  private result(action: string, info: TerminalSessionInfo, output: { text: string; truncated: boolean; cursor: number }, extra: Record<string, unknown>): CapabilityCommandResult {
    const tail = tailText(output.text)
    const summary = {
      kind: 'terminal',
      action,
      ...describe(info),
      ...extra,
      cursor: output.cursor,
      output: tail.text,
      outputLines: tail.lines,
      ...(tail.truncated || output.truncated ? { outputTruncated: true } : {})
    }
    return { summary, data: { ...summary, output: output.text } }
  }

  private list(): CapabilityCommandResult {
    const terminals = this.ownedTerminals().map((item) => describe(item, { lastOutputAgoMs: Math.max(0, this.host.now() - (this.host.stream(item.id)?.lastOutputAt ?? this.host.now())) }))
    return { summary: { kind: 'terminal', action: 'list', count: terminals.length, terminals }, data: { terminals } }
  }

  private async read(params: Record<string, unknown>): Promise<CapabilityCommandResult> {
    const stream = this.target(params)
    const sinceRaw = stringParam(params, 'since').trim()
    const lines = numberParam(params, 'lines', 80, 1, TERMINAL_READ_LINES_MAX)
    if (sinceRaw) {
      const since = Number(sinceRaw)
      if (!Number.isFinite(since) || since < 0) throw new CapabilityCommandError('terminal_bad_since', '--since 要用上次结果里的 cursor')
      const output = await this.outputSince(stream.info.id, since)
      return this.result('read', stream.info, { ...output, text: tailText(output.text, lines, Number.MAX_SAFE_INTEGER).text }, { since })
    }
    const text = await this.host.render(stream.buffer, stream.info.cols)
    const shown = tailText(text, lines, Number.MAX_SAFE_INTEGER)
    return this.result('read', stream.info, { text: shown.text, truncated: shown.truncated, cursor: stream.total }, {})
  }

  private async runCommand(params: Record<string, unknown>, signal?: AbortSignal): Promise<CapabilityCommandResult> {
    const command = stringParam(params, 'command').replace(/[\r\n]+$/, '')
    if (!command.trim()) throw new CapabilityCommandError('terminal_command_required', '缺少 --command')
    const until = untilPattern(params)
    const timeoutMs = secondsParam(params, 'timeout', TERMINAL_RUN_TIMEOUT_MS, TERMINAL_RUN_TIMEOUT_MAX_MS)
    const quietMs = secondsParam(params, 'quiet', TERMINAL_QUIET_MS, TERMINAL_RUN_TIMEOUT_MAX_MS)
    const background = flagParam(params, 'background')
    const { stream, created } = await this.pickForRun(params)
    try {
      return await this.runIn(stream, created, { command, until, timeoutMs, quietMs, background }, params, signal)
    } finally {
      claimedTerminals.delete(stream.info.id)
    }
  }

  private async runIn(
    stream: TerminalStream,
    created: boolean,
    { command, until, timeoutMs, quietMs, background }: { command: string; until: RegExp | null; timeoutMs: number; quietMs: number; background: boolean },
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<CapabilityCommandResult> {
    const id = stream.info.id
    await this.guard(stream, `${command}\r`)
    this.ensureOpen(id)
    const owner = this.ownerKey()
    lastUsed.set(owner, id)
    return this.withAnnounce(id, 'run', async () => {
      if (created || stream.total === 0) await this.waitReady(id, signal, created ? NEW_TERMINAL_SETTLE_MS : 0)
      if (signal?.aborted) {
        return this.result('run', this.host.stream(id)?.info ?? stream.info, { text: '', truncated: false, cursor: this.host.stream(id)?.total ?? stream.total }, { command, state: 'cancelled', created })
      }
      const from = this.host.stream(id)?.total ?? stream.total
      this.writeOrFail(id, `${command}\r`)
      if (background) {
        const startedAt = this.host.now()
        const first = await this.waitFor(id, from, { mode: 'command', timeoutMs: TERMINAL_BACKGROUND_SETTLE_MS, quietMs: Number.POSITIVE_INFINITY, idleMs: SETTLE_IDLE_MS, until }, signal)
        if (first === 'cancelled') {
          if (this.host.stream(id)?.info.alive) this.host.write(id, '\x03')
          const stopped = await this.outputSince(id, from)
          return this.result('run', stopped.info ?? stream.info, stopped, { command, state: 'cancelled', created })
        }
        const early = await this.outputSince(id, from)
        if (first === 'completed' || first === 'matched' || first === 'exited') {
          return this.result('run', early.info ?? stream.info, early, { command, state: first, created })
        }
        const backgroundTimeoutMs = secondsParam(params, 'timeout', 0, TERMINAL_BACKGROUND_TIMEOUT_MAX_MS)
        const job = this.watchBackground({ id, from, command, until, timeoutMs: backgroundTimeoutMs || TERMINAL_BACKGROUND_TIMEOUT_MS, timeoutAsked: backgroundTimeoutMs > 0, owner, startedAt, cwd: (early.info ?? stream.info).cwd })
        return this.result('run', early.info ?? stream.info, early, {
          command,
          state: 'background',
          jobId: job.id,
          created,
          hint: '命令在后台运行，它自己结束、命中 --until 或到了你给的 --timeout 时砚会通知你，你空闲时也会叫醒你；不要 sleep 或轮询；继续做不依赖它的事，或结束本轮。你自己停掉的不再通知。看进度用 read --id <id> --since <cursor>，停止用 keys ctrl+c'
        })
      }
      const state = await this.waitFor(id, from, { mode: 'command', timeoutMs, quietMs, idleMs: SETTLE_IDLE_MS, until }, signal)
      const output = await this.outputSince(id, from)
      const info = output.info ?? stream.info
      const hint =
        state === 'quiet' || state === 'timeout'
          ? '命令可能还在运行或在等输入：用 yan terminal read --id <id> --since <cursor> 看后续输出，用 write / keys 交互，必要时 keys ctrl+c 中断'
          : undefined
      return this.result('run', info, output, { command, state, created, ...(hint ? { hint } : {}) })
    })
  }

  private watchBackground(job: { id: string; from: number; command: string; until: RegExp | null; timeoutMs: number; timeoutAsked: boolean; owner: string; startedAt: number; cwd: string; matchOnly?: boolean }): TerminalJob {
    const controller = new AbortController()
    backgroundJobs.get(job.id)?.abort()
    backgroundJobs.set(job.id, controller)
    agentInterrupts.delete(job.id)
    const record = addTerminalJob({ terminalId: job.id, owners: this.ctx.ownerKeys(), command: job.command, cwd: job.cwd, startedAt: job.startedAt })
    const release = (): void => {
      if (backgroundJobs.get(job.id) === controller) backgroundJobs.delete(job.id)
    }
    void (async () => {
      const waited = await this.waitFor(job.id, job.from, { mode: job.matchOnly ? 'match' : 'command', timeoutMs: job.timeoutMs, quietMs: Number.POSITIVE_INFINITY, idleMs: SETTLE_IDLE_MS, until: job.until }, controller.signal)
      release()
      const stopping = terminalJob(record.id)?.state === 'stopping'
      if (waited !== 'completed' && waited !== 'matched' && waited !== 'exited' && waited !== 'timeout') {
        updateTerminalJob(record.id, { state: 'stopped', endedAt: this.host.now() })
        return
      }
      const interruptedAt = agentInterrupts.get(job.id)
      agentInterrupts.delete(job.id)
      const byAgent = waited !== 'timeout' && waited !== 'matched' && interruptedAt !== undefined && this.host.now() - interruptedAt <= AGENT_INTERRUPT_GRACE_MS
      const state: TerminalNoticeState = (stopping || byAgent) && waited !== 'timeout' ? 'stopped' : waited
      const keepWatching = waited === 'timeout' && job.timeoutAsked && !stopping && !controller.signal.aborted
      updateTerminalJob(record.id, keepWatching ? { state } : { state, endedAt: this.host.now(), ...this.exitOf(job.id, state) })
      if (keepWatching) void this.watchAfterTimeout(job.id, job.from, record.id, controller, job.until, job.matchOnly)
      if (byAgent || (waited === 'timeout' && !job.timeoutAsked)) return
      const output = await this.outputSince(job.id, job.from, job.matchOnly)
      const tail = tailText(output.text, BACKGROUND_NOTICE_LINES, BACKGROUND_NOTICE_CHARS)
      const text = buildTerminalNotice({
        id: job.id,
        command: job.command,
        state,
        seconds: (this.host.now() - job.startedAt) / 1000,
        exitCode: output.info?.exitCode ?? null,
        output: tail.text,
        truncated: tail.truncated || output.truncated,
        since: job.matchOnly ? undefined : job.from
      })
      this.ctx.notify?.(text, () => this.ctx.ownerKeys().some((key) => key && this.host.sameOwner(job.owner, key)), state !== 'stopped')
    })().catch((error: unknown) => {
      release()
      if (terminalJob(record.id)?.endedAt === undefined) updateTerminalJob(record.id, { state: 'stopped', endedAt: this.host.now() })
      console.warn('[terminal-agent] 后台命令监视失败：', error)
    })
    return record
  }

  private exitOf(id: string, state: TerminalNoticeState): { exitCode?: number | null } {
    return state === 'exited' ? { exitCode: this.host.stream(id)?.info.exitCode ?? null } : {}
  }

  private async watchAfterTimeout(id: string, from: number, jobId: string, controller: AbortController, until: RegExp | null, matchOnly = false): Promise<void> {
    backgroundJobs.set(id, controller)
    try {
      const waited = await this.waitFor(id, from, { mode: matchOnly ? 'match' : 'command', timeoutMs: TERMINAL_BACKGROUND_TIMEOUT_MS, quietMs: Number.POSITIVE_INFINITY, idleMs: SETTLE_IDLE_MS, until }, controller.signal)
      const stopping = terminalJob(jobId)?.state === 'stopping' || agentInterrupts.has(id)
      const state: TerminalNoticeState = stopping || (waited !== 'completed' && waited !== 'matched' && waited !== 'exited' && waited !== 'timeout') ? 'stopped' : waited
      updateTerminalJob(jobId, { state, endedAt: this.host.now(), ...this.exitOf(id, state) })
    } catch {
      if (terminalJob(jobId)?.endedAt === undefined) updateTerminalJob(jobId, { state: 'stopped', endedAt: this.host.now() })
    } finally {
      if (backgroundJobs.get(id) === controller) backgroundJobs.delete(id)
      agentInterrupts.delete(id)
    }
  }

  private async write(params: Record<string, unknown>, signal?: AbortSignal): Promise<CapabilityCommandResult> {
    const stream = this.target(params)
    if (!stream.info.alive) throw new CapabilityCommandError('terminal_exited', '终端已退出')
    const text = stringParam(params, 'text')
    const data = flagParam(params, 'enter') ? `${text}\r` : text
    if (!data) throw new CapabilityCommandError('terminal_text_required', '缺少 --text（要回车就加 --enter）')
    return this.send(stream, data, 'write', params, signal)
  }

  private async keys(params: Record<string, unknown>, signal?: AbortSignal): Promise<CapabilityCommandResult> {
    const stream = this.target(params)
    if (!stream.info.alive) throw new CapabilityCommandError('terminal_exited', '终端已退出')
    const list = stringParam(params, 'keys').split(/[,\s]+/).filter(Boolean)
    if (list.length === 0) throw new CapabilityCommandError('terminal_keys_required', '缺少 --keys，例如 --keys ctrl+c 或 --keys down,down')
    const { data, unknown } = keysToSequence(list)
    if (unknown.length > 0) {
      throw new CapabilityCommandError('terminal_bad_keys', `不认识的按键：${unknown.join(', ')}。可用：enter tab escape backspace delete up down left right home end pageup pagedown space ctrl+<字母> 或单个字母数字`)
    }
    return this.send(stream, data, 'keys', params, signal)
  }

  private async send(stream: TerminalStream, data: string, action: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<CapabilityCommandResult> {
    const id = stream.info.id
    const background = flagParam(params, 'background')
    const until = background ? untilPattern(params) : null
    if (background && !until) throw new CapabilityCommandError('terminal_until_required', pick('交互式后台等待需要 --until，匹配程序真正输出的完成标记；请用整行匹配，避免命中输入回显', 'Interactive background waits require --until. Match the whole line containing the completion marker, not echoed input.'))
    if (background && backgroundJobs.has(id)) throw new CapabilityCommandError('terminal_busy', pick('这个终端已有后台等待；用普通 write / keys 交互，不要重复登记', 'This terminal already has a background wait. Use ordinary write / keys without registering another wait.'))
    await this.guard(stream, data)
    const waitMs = numberParam(params, 'wait', TERMINAL_WRITE_WAIT_MS, 0, TERMINAL_WRITE_WAIT_MAX_MS)
    return this.withAnnounce(id, action, async () => {
      const from = this.host.stream(id)?.total ?? stream.total
      if (signal?.aborted) return this.result(action, stream.info, { text: '', truncated: false, cursor: from }, { state: 'cancelled' })
      if (background) agentInterrupts.delete(id)
      const startedAt = this.host.now()
      this.writeOrFail(id, data)
      if (data.includes('\x03') && backgroundJobs.has(id)) agentInterrupts.set(id, this.host.now())
      const state = waitMs > 0 ? await this.waitFor(id, from, { mode: background ? 'match' : 'settle', timeoutMs: waitMs, quietMs: waitMs, idleMs: WRITE_IDLE_MS, until }, signal) : 'settled'
      const output = await this.outputSince(id, from, background)
      if (background && !signal?.aborted && state !== 'matched' && state !== 'exited' && state !== 'cancelled') {
        const timeoutMs = secondsParam(params, 'timeout', 0, TERMINAL_BACKGROUND_TIMEOUT_MAX_MS)
        const job = this.watchBackground({ id, from, command: action === 'write' ? stringParam(params, 'text') : stringParam(params, 'keys'), until, timeoutMs: timeoutMs || TERMINAL_BACKGROUND_TIMEOUT_MS, timeoutAsked: timeoutMs > 0, owner: this.ownerKey(), startedAt, cwd: stream.info.cwd, matchOnly: true })
        return this.result(action, output.info ?? stream.info, output, { state: 'background', jobId: job.id, hint: pick('已登记交互式后台等待；命中 --until、终端退出或指定超时后会通知并唤醒你，不要 sleep 或轮询。停止用 keys ctrl+c；普通 write / keys 不会取消等待', 'Interactive background wait registered. A match, terminal exit or timeout will notify and wake you; do not sleep or poll. Stop with keys ctrl+c. Ordinary write / keys will not cancel the wait.') })
      }
      return this.result(action, output.info ?? stream.info, output, { state: signal?.aborted ? 'cancelled' : state, ...(!background && data.includes('\r') && !backgroundJobs.has(id) ? { hint: pick('本次只短暂收集输出，没有登记完成通知；给交互式程序派长任务时加 --background --until <完成标记的整行正则>', 'Only a short output sample was collected; no completion notification was registered. For long interactive tasks, use --background --until <whole-line completion regex>.') } : {}) })
    })
  }

  private async start(params: Record<string, unknown>, signal?: AbortSignal): Promise<CapabilityCommandResult> {
    const stream = this.open(params)
    const id = stream.info.id
    lastUsed.set(this.ownerKey(), id)
    return this.withAnnounce(id, 'start', async () => {
      await this.waitReady(id, signal)
      this.ensureOpen(id)
      const latest = this.host.stream(id)
      const text = latest ? await this.host.render(latest.buffer, latest.info.cols) : ''
      return this.result('start', latest?.info ?? stream.info, { text, truncated: false, cursor: latest?.total ?? 0 }, {})
    })
  }

  private stop(params: Record<string, unknown>): CapabilityCommandResult {
    const stream = this.target(params)
    if (!agentTerminals.has(stream.info.id)) {
      throw new CapabilityCommandError('terminal_not_agent_opened', '这个终端不是你开的，不能直接关闭；要停下里面的程序用 keys ctrl+c')
    }
    backgroundJobs.get(stream.info.id)?.abort()
    backgroundJobs.delete(stream.info.id)
    this.host.kill(stream.info.id)
    forgetTerminalAgentState(stream.info.id)
    return { summary: { kind: 'terminal', action: 'stop', id: stream.info.id, stopped: true } }
  }
}
