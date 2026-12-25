import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { formatRunTrace, RunTraceSpan, type RunTraceRecord, type TraceMark, type TraceWaypoint } from '../shared/run-trace'
import { YAN_DIR } from './paths'

const MAX_IN_MEMORY = 80
const MAX_RETURNED = 12

const ring: RunTraceRecord[] = []

function traceFilePath(baseDir = YAN_DIR): string {
  return join(baseDir, 'run-trace.jsonl')
}

export function newTraceSpan(now: Date = new Date()): RunTraceSpan {
  return new RunTraceSpan(`rt_${randomBytes(4).toString('hex')}`, now)
}

export function recordRunTrace(record: RunTraceRecord, baseDir = YAN_DIR): RunTraceRecord {
  ring.push(record)
  if (ring.length > MAX_IN_MEMORY) ring.splice(0, ring.length - MAX_IN_MEMORY)
  try {
    const file = traceFilePath(baseDir)
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8')
  } catch {
    // 诊断足迹写入失败绝不影响主流程
  }
  return record
}

export function recordQuickTrace(
  waypoints: readonly [TraceWaypoint, TraceMark?][],
  outcome: TraceMark,
  now: Date = new Date(),
  baseDir = YAN_DIR
): RunTraceRecord {
  const span = newTraceSpan(now)
  for (const [wp, mark] of waypoints) span.visit(wp, mark)
  return recordRunTrace(span.finish(outcome), baseDir)
}

export function recentRunTraces(limit = MAX_RETURNED, baseDir = YAN_DIR): RunTraceRecord[] {
  if (ring.length > 0) return ring.slice(-limit)
  const file = traceFilePath(baseDir)
  if (!existsSync(file)) return []
  try {
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-limit)
    const parsed: RunTraceRecord[] = []
    for (const line of lines) {
      const item = JSON.parse(line) as RunTraceRecord
      if (item && typeof item.minute === 'string' && typeof item.id === 'string' && Array.isArray(item.steps)) {
        parsed.push(item)
      }
    }
    return parsed
  } catch {
    return []
  }
}

export function recentRunTraceLines(limit = MAX_RETURNED, baseDir = YAN_DIR): string[] {
  return recentRunTraces(limit, baseDir).map(formatRunTrace)
}
