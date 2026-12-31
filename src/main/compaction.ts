import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { PI_AGENT_DIR } from './paths'
import { autoCompactAt } from '../shared/context-limits'
import type { CompactionInfo, CompactionReason, CompactionRun, CompactionStatus, ContextFrom, UIMessage } from '../shared/ipc'

const DEFAULTS = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 }

interface PartialCompaction {
  enabled?: unknown
  reserveTokens?: unknown
  keepRecentTokens?: unknown
}

function pick(v: unknown, base: typeof DEFAULTS): typeof DEFAULTS {
  const o = (v && typeof v === 'object' ? v : {}) as PartialCompaction
  const num = (x: unknown, d: number): number =>
    typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.round(x) : d
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : base.enabled,
    reserveTokens: num(o.reserveTokens, base.reserveTokens),
    keepRecentTokens: num(o.keepRecentTokens, base.keepRecentTokens)
  }
}

async function readJson(p: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(p, 'utf8'))
  } catch {
    return null
  }
}

export interface ProjectTrustMatch {
  key: string
  trusted: boolean
  // cwd 比命中的条目深几层，0 表示条目就是 cwd 本身
  distance: number
}

export function explicitProjectTrustMatch(trustRaw: unknown, cwd: string): ProjectTrustMatch | null {
  if (!trustRaw || typeof trustRaw !== 'object' || Array.isArray(trustRaw)) return null
  const table = trustRaw as Record<string, unknown>
  const norm = (p: string): string => p.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase()
  let cur = norm(cwd)
  for (let distance = 0; ; distance += 1) {
    for (const [key, value] of Object.entries(table)) {
      if (norm(key) === cur) return { key, trusted: value === true, distance }
    }
    const idx = cur.lastIndexOf('/')
    if (idx <= 0) return null
    cur = cur.slice(0, idx)
  }
}

// 同一目录可能有原路径和真实路径（符号链接、联接）两种写法：取离目录最近的那条，一样近时取不信任
export function closestProjectTrustMatch<T extends { trusted: boolean; distance: number }>(matches: readonly (T | null)[]): T | null {
  let best: T | null = null
  for (const match of matches) {
    if (!match) continue
    if (!best || match.distance < best.distance || (match.distance === best.distance && !match.trusted)) best = match
  }
  return best
}

export function explicitProjectTrust(trustRaw: unknown, cwd: string, realCwd?: string): boolean | null {
  const matches = [explicitProjectTrustMatch(trustRaw, cwd)]
  if (realCwd && realCwd !== cwd) matches.push(explicitProjectTrustMatch(trustRaw, realCwd))
  return closestProjectTrustMatch(matches)?.trusted ?? null
}

export function projectTrustedFrom(trustRaw: unknown, cwd: string, defaultTrust?: unknown, realCwd?: string): boolean {
  return explicitProjectTrust(trustRaw, cwd, realCwd) ?? defaultTrust === 'always'
}

export async function compactionInfo(cwd: string, contextWindow: number, inkstoneCap?: number): Promise<CompactionInfo> {
  const userFile = join(PI_AGENT_DIR, 'settings.json')
  const projFile = join(cwd, '.pi', 'settings.json')
  const trustFile = join(PI_AGENT_DIR, 'trust.json')

  const [userRaw, projRaw, trustRaw, realCwd] = await Promise.all([
    readJson(userFile),
    readJson(projFile),
    readJson(trustFile),
    realpath(cwd).catch(() => cwd)
  ])
  const fromUser = pick((userRaw as { compaction?: unknown })?.compaction, DEFAULTS)

  const projCompaction = (projRaw as { compaction?: unknown } | null)?.compaction
  const hasProjCompaction =
    !!projCompaction && typeof projCompaction === 'object' && Object.keys(projCompaction).length > 0
  const trusted = hasProjCompaction ? projectTrustedFrom(trustRaw, cwd, (userRaw as { defaultProjectTrust?: unknown } | null)?.defaultProjectTrust, realCwd) : false
  const honored = hasProjCompaction && trusted

  const effective = honored ? pick(projCompaction, fromUser) : fromUser

  const win = Number.isFinite(contextWindow) && contextWindow > 0 ? Math.round(contextWindow) : 0
  const native = Math.max(0, win - effective.reserveTokens)
  const capped = inkstoneCap && effective.enabled ? autoCompactAt(inkstoneCap, win) : undefined
  const byInkstone = capped !== undefined && capped < native
  const threshold = byInkstone ? capped : native

  const info: CompactionInfo = {
    enabled: effective.enabled,
    reserveTokens: effective.reserveTokens,
    keepRecentTokens: effective.keepRecentTokens,
    contextWindow: win,
    threshold,
    custom: JSON.stringify(effective) !== JSON.stringify(DEFAULTS),
    scope: honored ? 'project' : 'global',
    ...(byInkstone ? { cappedByInkstone: true } : {})
  }
  if (hasProjCompaction && !trusted) info.projectIgnored = true
  return info
}

export interface CompactionState {
  running: CompactionRun | null
  last: CompactionRun | null
}

export const EMPTY_COMPACTION_STATE: CompactionState = { running: null, last: null }

const REASONS: readonly string[] = ['manual', 'threshold', 'overflow', 'idle']

function readReason(evt: Record<string, unknown>): {
  reason?: CompactionReason
  reasonRaw?: string
} {
  const raw = typeof evt.reason === 'string' ? evt.reason.trim() : ''
  if (!raw) return {}
  return REASONS.includes(raw)
    ? { reason: raw as CompactionReason }
    : { reasonRaw: raw }
}

function readError(evt: Record<string, unknown>): string | undefined {
  const direct = evt.errorMessage
  if (typeof direct === 'string' && direct.trim()) return direct.trim()
  const err = evt.error
  if (typeof err === 'string' && err.trim()) return err.trim()
  if (err && typeof err === 'object') {
    const m = (err as { message?: unknown }).message
    if (typeof m === 'string' && m.trim()) return m.trim()
  }
  return undefined
}

function readResult(evt: Record<string, unknown>): Pick<CompactionRun, 'beforeTokens' | 'afterTokens' | 'firstKeptEntryId' | 'awayMs'> {
  const r = evt.result
  if (!r || typeof r !== 'object') return {}
  const o = r as { tokensBefore?: unknown; estimatedTokensAfter?: unknown; firstKeptEntryId?: unknown; details?: { idleMs?: unknown } | null }
  const num = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined
  const before = num(o.tokensBefore)
  const after = num(o.estimatedTokensAfter)
  const away = num(o.details?.idleMs)
  const kept = typeof o.firstKeptEntryId === 'string' && o.firstKeptEntryId ? o.firstKeptEntryId : undefined
  return {
    ...(before !== undefined ? { beforeTokens: before } : {}),
    ...(after !== undefined ? { afterTokens: after } : {}),
    ...(kept ? { firstKeptEntryId: kept } : {}),
    ...(away !== undefined ? { awayMs: away } : {})
  }
}

export function contextFromRun(run: CompactionRun | null | undefined): ContextFrom | undefined {
  if (run?.status !== 'completed') return undefined
  const compactedAt = run.startedAt ?? run.endedAt
  if (!run.firstKeptEntryId && compactedAt === undefined) return undefined
  return {
    ...(run.firstKeptEntryId ? { firstKeptEntryId: run.firstKeptEntryId } : {}),
    ...(compactedAt !== undefined ? { compactedAt } : {})
  }
}

export function contextFromEntry(entry: unknown): ContextFrom | undefined {
  if (!entry || typeof entry !== 'object') return undefined
  const o = entry as { type?: unknown; firstKeptEntryId?: unknown; timestamp?: unknown }
  if (o.type !== 'compaction') return undefined
  const at = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : typeof o.timestamp === 'number' ? o.timestamp : NaN
  const kept = typeof o.firstKeptEntryId === 'string' && o.firstKeptEntryId ? o.firstKeptEntryId : undefined
  if (!kept && !Number.isFinite(at)) return undefined
  return { ...(kept ? { firstKeptEntryId: kept } : {}), ...(Number.isFinite(at) ? { compactedAt: at } : {}) }
}

export function measuredAfterCompaction(run: CompactionRun | null, messages: readonly UIMessage[]): CompactionRun | null {
  if (!run || run.status !== 'completed' || run.afterMeasured) return null
  const endedAt = run.endedAt ?? run.startedAt
  if (endedAt === undefined) return null
  for (const m of messages) {
    if (m.role !== 'assistant' || m.error || (m.timestamp ?? 0) < endedAt) continue
    const input = m.usage
      ? m.usage.input + m.usage.cacheRead + m.usage.cacheWrite
      : (m.antigravity?.context?.used ?? 0)
    if (!(input > 0)) continue
    return { ...run, afterTokens: input, afterMeasured: true }
  }
  return null
}

// pi only reports estimatedTokensAfter on compaction_end and does not persist it; reopening a
// compacted session before the next reply leaves getContextUsage at null. Recompute the same
// chars/4 estimate pi uses over its current context messages, for display only.
const PI_IMAGE_CHARS = 4800

function contentChars(content: unknown): number {
  if (typeof content === 'string') return content.length
  if (!Array.isArray(content)) return 0
  let chars = 0
  for (const block of content as { type?: unknown; text?: unknown }[]) {
    if (block?.type === 'text' && typeof block.text === 'string') chars += block.text.length
    else if (block?.type === 'image') chars += PI_IMAGE_CHARS
  }
  return chars
}

function piMessageChars(message: Record<string, unknown>): number {
  const len = (v: unknown): number => (typeof v === 'string' ? v.length : 0)
  switch (message.role) {
    case 'user':
    case 'custom':
    case 'toolResult':
      return contentChars(message.content)
    case 'assistant': {
      let chars = 0
      for (const block of Array.isArray(message.content) ? message.content as Record<string, unknown>[] : []) {
        if (block?.type === 'text') chars += len(block.text)
        else if (block?.type === 'thinking') chars += len(block.thinking)
        else if (block?.type === 'toolCall') chars += len(block.name) + (JSON.stringify(block.arguments ?? null)?.length ?? 0)
      }
      return chars
    }
    case 'bashExecution':
      return message.excludeFromContext ? 0 : len(message.command) + len(message.output)
    case 'branchSummary':
    case 'compactionSummary':
      return len(message.summary)
  }
  return 0
}

export function estimatePiTokens(messages: readonly Record<string, unknown>[]): number {
  return messages.reduce((sum, m) => sum + Math.ceil(piMessageChars(m) / 4), 0)
}

export function compactedContextEstimate(messages: unknown): number | undefined {
  if (!Array.isArray(messages)) return undefined
  const list = messages.filter((m): m is Record<string, unknown> => !!m && typeof m === 'object')
  if (!list.some((m) => m.role === 'compactionSummary')) return undefined
  return estimatePiTokens(list)
}

export function needsCompactedEstimate(tokens: number | null | undefined, last: CompactionRun | null | undefined): boolean {
  return tokens === null && !(last?.status === 'completed' && typeof last.afterTokens === 'number')
}

export function compactionStatusOf(evt: Record<string, unknown>): CompactionStatus {
  const s = typeof evt.status === 'string' ? evt.status : ''
  if (s === 'completed' || s === 'declined' || s === 'failed' || s === 'cancelled') return s
  if (evt.aborted === true) return 'cancelled'
  if (evt.result) return 'completed'
  return 'failed'
}

export function reduceCompaction(
  state: CompactionState,
  evt: Record<string, unknown>,
  now: number = Date.now()
): CompactionState | null {
  const type = String(evt.type ?? '')

  if (type === 'compaction_start') {
    const startedAt = evt.startedAt ?? evt.endedAt
    return {
      ...state,
      running: {
        status: 'running',
        ...readReason(evt),
        startedAt: typeof startedAt === 'number' ? startedAt : now
      }
    }
  }

  if (type !== 'compaction_end') return null

  const status = compactionStatusOf(evt)
  const fromEnd = readReason(evt)
  const reason = fromEnd.reason ?? state.running?.reason
  const reasonRaw = fromEnd.reasonRaw ?? (fromEnd.reason ? undefined : state.running?.reasonRaw)
  const endedAt = typeof evt.endedAt === 'number' ? evt.endedAt : now
  const error = readError(evt)

  const run: CompactionRun = {
    status,
    ...(reason ? { reason } : {}),
    ...(reasonRaw ? { reasonRaw } : {}),
    ...(state.running?.startedAt !== undefined ? { startedAt: state.running.startedAt } : {}),
    ...(state.running?.triggeredBy ? { triggeredBy: state.running.triggeredBy } : {}),
    ...(state.running?.policyStage ? { policyStage: state.running.policyStage } : {}),
    endedAt,
    ...(error ? { error } : {}),
    ...(typeof evt.entryId === 'string' && evt.entryId ? { entryId: evt.entryId } : {}),
    ...readResult(evt)
  }
  return { running: null, last: run }
}

export interface CompactionOrigin {
  manualRequests: number
  extensionRun: boolean
}

export const EMPTY_COMPACTION_ORIGIN: CompactionOrigin = { manualRequests: 0, extensionRun: false }

const NOTHING_TO_COMPACT = /Nothing to compact|Already compacted/i

export function attributeCompaction(
  origin: CompactionOrigin,
  evt: Record<string, unknown>
): { origin: CompactionOrigin; evt: Record<string, unknown> } {
  const type = evt.type
  if (evt.reason !== 'manual' || (type !== 'compaction_start' && type !== 'compaction_end')) return { origin, evt }
  const starting = type === 'compaction_start'
  const extensionRun = starting ? origin.manualRequests <= 0 : origin.extensionRun
  const next = { ...origin, extensionRun: starting ? extensionRun : false }
  if (!extensionRun) return { origin: next, evt }
  const error = typeof evt.errorMessage === 'string' ? evt.errorMessage : ''
  const declined = !starting && !evt.result && evt.aborted !== true && evt.status !== 'cancelled' && NOTHING_TO_COMPACT.test(error)
  return { origin: next, evt: { ...evt, reason: 'threshold', ...(declined ? { status: 'declined' } : {}) } }
}

export function clearStaleRunning(
  state: CompactionState,
  isCompacting: boolean
): CompactionState {
  if (isCompacting || state.running === null) return state
  return { ...state, running: null }
}
