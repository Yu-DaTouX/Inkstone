import type { UIToolCall } from '../../../../shared/ipc'
import type { TurnSegment } from '../../../../shared/turns'
import { countedWorkCalls, latestFailures, toolCategory } from './tool-run-model'
import { stepState } from './tool-title'
import { isHistoryQuestionCall } from './question-receipt'
import { segmentSteps } from './turn-process'

export type StripKind = 'think' | 'tool' | 'sub' | 'wait' | 'fail'

export interface StripPart {
  kind: StripKind
  ms: number
}

interface StripEntry extends StripPart {
  recordedMs: number | null
  call?: UIToolCall
  approvalWait?: boolean
}

interface ProcessStrip {
  parts: StripPart[]
  entries: StripEntry[]
}

export const STRIP_MAX_PARTS = 48

const FLOOR_MS = 1000
const RANK: Record<StripKind, number> = { think: 0, tool: 1, sub: 2, wait: 3, fail: 4 }

function span(start: number | undefined, end: number | undefined): number {
  return start && end && end > start ? end - start : 0
}

function callKind(call: UIToolCall): StripKind {
  if (stepState(call) === 'failed') return 'fail'
  if (isHistoryQuestionCall(call)) return 'wait'
  return toolCategory(call) === 'agent' ? 'sub' : 'tool'
}

export interface ProcessOperation {
  messageId: string
  call: UIToolCall
  ms: number | null
}

function countedCalls(segments: readonly TurnSegment[]): Set<UIToolCall> {
  return new Set(countedWorkCalls(segments.flatMap((segment) => segment.tools)))
}

export function processOperations(segments: readonly TurnSegment[]): ProcessOperation[] {
  const counted = countedCalls(segments)
  return segments.flatMap((segment) => segment.tools.flatMap((call) => counted.has(call)
    ? [{ messageId: segment.sourceMessageId, call, ms: span(call.startedAt, call.endedAt) || null }]
    : []))
}

export function lastProcessFailure(operations: readonly ProcessOperation[]): ProcessOperation | undefined {
  const failed = latestFailures(operations.map(({ call }) => call))
  return operations.findLast(({ call }) => failed.has(call.id))
}

export function processStrip(process: readonly TurnSegment[], max = STRIP_MAX_PARTS): ProcessStrip {
  const entries: StripEntry[] = []
  const counted = countedCalls(process)
  for (const segment of process) {
    for (const step of segmentSteps(segment)) {
      if (step.kind === 'thinking') {
        const ms = step.thinking.ms ?? 0
        entries.push({ kind: 'think', ms: Math.max(FLOOR_MS, ms), recordedMs: ms || null })
      } else if (step.kind === 'tools') {
        for (const call of step.tools) {
          if (!counted.has(call)) continue
          const ran = span(call.startedAt, call.endedAt)
          const waited = call.approval ? Math.min(span(call.approval.askedAt, call.approval.at), ran || Infinity) : 0
          const separateWait = waited >= FLOOR_MS
          if (separateWait) entries.push({ kind: 'wait', ms: waited, recordedMs: waited, call, approvalWait: true })
          const ms = ran ? ran - (separateWait ? waited : 0) : null
          entries.push({ kind: callKind(call), ms: Math.max(FLOOR_MS, ms ?? 0), recordedMs: ms, call })
        }
      }
    }
  }
  return { entries, parts: compactStrip(entries, max) }
}

export function stripEntryAt({ entries, parts }: ProcessStrip, index: number, fraction: number): StripEntry | null {
  const part = parts[index]
  if (!part) return null
  let start = 0
  for (let i = 0; i < index; i++) start += parts[i].ms
  const end = start + part.ms
  const position = start + part.ms * Math.max(0, Math.min(fraction, 1))
  let cursor = 0
  let closest: StripEntry | null = null
  let distance = Infinity
  for (const entry of entries) {
    const from = cursor
    cursor += entry.ms
    if (from >= end) break
    if (cursor <= start || entry.kind !== part.kind) continue
    if (position >= from && position < cursor) return entry
    // Mixed bins take the highest-priority color; keep their hover target in that category.
    const gap = Math.max(from - position, position - cursor)
    if (gap < distance) {
      closest = entry
      distance = gap
    }
  }
  return closest
}

function joinSame(parts: readonly StripPart[]): StripPart[] {
  const joined: StripPart[] = []
  for (const part of parts) {
    const last = joined[joined.length - 1]
    if (last && last.kind === part.kind) last.ms += part.ms
    else joined.push({ kind: part.kind, ms: part.ms })
  }
  return joined
}

export function compactStrip(parts: readonly StripPart[], max = STRIP_MAX_PARTS): StripPart[] {
  const joined = joinSame(parts)
  if (joined.length <= max) return joined
  const total = joined.reduce((sum, part) => sum + part.ms, 0)
  const binMs = total / max
  const bins: StripPart[] = []
  let cursor = 0
  for (const part of joined) {
    const first = Math.min(max - 1, Math.floor(cursor / binMs))
    cursor += part.ms
    const last = Math.min(max - 1, Math.max(first, Math.ceil(cursor / binMs) - 1))
    for (let index = first; index <= last; index += 1) {
      const bin = bins[index]
      if (!bin) bins[index] = { kind: part.kind, ms: binMs }
      else if (RANK[part.kind] > RANK[bin.kind]) bin.kind = part.kind
    }
  }
  return joinSame(bins.filter(Boolean))
}
