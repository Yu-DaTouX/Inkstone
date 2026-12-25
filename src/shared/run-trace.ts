export const TRACE_WAYPOINTS = [
  'boot',
  'proxy',
  'remote-handshake',
  'pi-spawn',
  'pi-rpc',
  'turn',
  'vision-strip',
  'tool',
  'mcp',
  'skill',
  'subagent',
  'approval',
  'compact',
  'provider',
  'sync',
  'relay'
] as const

export type TraceWaypoint = (typeof TRACE_WAYPOINTS)[number]

// 诚实回执：默认 '?'，拿到明确完成回执才升 '✓'；一旦降级只降不升（✓ -> ? -> !）
export type TraceMark = '✓' | '?' | '!'

const WAYPOINT_SET: ReadonlySet<string> = new Set(TRACE_WAYPOINTS)

const MARK_RANK: Record<TraceMark, number> = {
  '✓': 2,
  '?': 1,
  '!': 0
}

export interface TraceStep {
  waypoint: TraceWaypoint
  mark?: TraceMark
}

export interface RunTraceRecord {
  minute: string
  id: string
  steps: TraceStep[]
  outcome: TraceMark
}

export function isTraceWaypoint(value: string): value is TraceWaypoint {
  return WAYPOINT_SET.has(value)
}

export function mergeTraceMark(current: TraceMark | undefined, next: TraceMark): TraceMark {
  if (!current) return next
  return MARK_RANK[next] < MARK_RANK[current] ? next : current
}

export function minuteStamp(date: Date = new Date()): string {
  return `${date.toISOString().slice(0, 16)}Z`
}

export function formatRunTrace(record: RunTraceRecord): string {
  const chain = record.steps
    .map((step) => (step.mark && step.mark !== '✓' ? `${step.waypoint}${step.mark}` : step.waypoint))
    .join('>')
  return `${record.minute}  ${record.id}  ${chain || 'boot'} ${record.outcome}`
}

export function formatTraceSection(records: readonly RunTraceRecord[]): string {
  if (!records.length) return ''
  return ['--- run-trace (sanitized) ---', ...records.map(formatRunTrace)].join('\n')
}

export class RunTraceSpan {
  private readonly steps: TraceStep[] = []
  private outcome: TraceMark = '?'
  private readonly minute: string
  readonly id: string

  constructor(id: string, startedAt: Date = new Date()) {
    this.id = /^rt_[a-z0-9]{4,16}$/i.test(id) ? id : 'rt_00000000'
    this.minute = minuteStamp(startedAt)
  }

  // 词表外的地点 fail-closed 丢弃，防止任意业务/路径字符串混入足迹
  visit(waypoint: string, mark?: TraceMark): boolean {
    if (!isTraceWaypoint(waypoint)) return false
    const last = this.steps.at(-1)
    if (last && last.waypoint === waypoint) {
      if (mark) last.mark = mergeTraceMark(last.mark, mark)
      return true
    }
    this.steps.push(mark ? { waypoint, mark } : { waypoint })
    return true
  }

  finish(outcome: TraceMark): RunTraceRecord {
    const hasFailure = this.steps.some((step) => step.mark === '!')
    const hasUnknown = this.steps.some((step) => step.mark === '?')
    let finalMark: TraceMark = outcome
    if (hasFailure) finalMark = '!'
    else if (hasUnknown && finalMark === '✓') finalMark = '?'
    this.outcome = finalMark
    return {
      minute: this.minute,
      id: this.id,
      steps: this.steps.map((step) => ({ ...step })),
      outcome: this.outcome
    }
  }
}
