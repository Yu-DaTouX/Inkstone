import { addParts, emptyParts, type TokenParts, type UsageDayDetail, type UsageDayModel, type UsageRange } from '../../../../shared/usage-stats'

export type PeriodGrain = 'day' | 'week' | 'month'

export const PERIOD_COUNT: Record<PeriodGrain, number> = { day: 14, week: 12, month: 12 }

export interface UsagePeriod {
  key: string
  grain: PeriodGrain
  from: string
  to: string
  tokens: number
  cost: number
  messages: number
  activeDays: number
  parts: TokenParts
  models: Array<UsageDayModel & { key: string }>
  daily: Array<{ tokens: number; cost: number }>
}

function parseDay(date: string): Date {
  return new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))
}

function periodKey(date: string, grain: PeriodGrain): string {
  if (grain === 'day') return date
  if (grain === 'month') return date.slice(0, 7)
  const d = parseDay(date)
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Buckets the per-day details (oldest first) into the newest `count` days, Monday weeks or calendar months.
export function usagePeriods(days: readonly UsageDayDetail[], grain: PeriodGrain, count = PERIOD_COUNT[grain]): UsagePeriod[] {
  const order: string[] = []
  const map = new Map<string, UsagePeriod & { byModel: Map<string, UsageDayModel & { key: string }> }>()
  for (const day of days) {
    const key = periodKey(day.date, grain)
    let p = map.get(key)
    if (!p) {
      order.push(key)
      map.set(key, (p = { key, grain, from: day.date, to: day.date, tokens: 0, cost: 0, messages: 0, activeDays: 0, parts: emptyParts(), models: [], daily: [], byModel: new Map() }))
    }
    p.to = day.date
    p.daily.push({ tokens: day.tokens, cost: day.cost })
    p.tokens += day.tokens
    p.cost += day.cost
    p.messages += day.messages
    if (day.tokens > 0) p.activeDays++
    addParts(p.parts, day.parts)
    for (const [mk, m] of Object.entries(day.models)) {
      const hit = p.byModel.get(mk) ?? { key: mk, tokens: 0, cost: 0, source: m.source }
      hit.tokens += m.tokens
      hit.cost += m.cost
      if (m.parts) hit.parts = addParts(hit.parts ?? emptyParts(), m.parts)
      p.byModel.set(mk, hit)
    }
  }
  return order.slice(-count).map((key) => {
    const { byModel, ...p } = map.get(key)!
    return { ...p, models: [...byModel.values()].sort((a, b) => b.tokens - a.tokens) }
  })
}

// The newest week or month is still running: say so, and compare it with the same number of days before.
export function isPartial(p: UsagePeriod, latest: boolean): boolean {
  if (!latest || p.grain === 'day') return false
  if (p.grain === 'week') return p.daily.length < 7
  const d = parseDay(p.to)
  d.setDate(d.getDate() + 1)
  return d.getDate() !== 1
}

export function previousValue(previous: UsagePeriod | undefined, current: UsagePeriod, partial: boolean, pick: (day: { tokens: number; cost: number }) => number): number | undefined {
  if (!previous) return undefined
  // 范围开头可能从周中、月中截断，不能用这段尾巴代替上期或上期同期。
  if (previous.grain === 'week' && previous.from !== previous.key) return undefined
  if (previous.grain === 'month' && !previous.from.endsWith('-01')) return undefined
  const days = partial ? previous.daily.slice(0, current.daily.length) : previous.daily
  return days.reduce((sum, day) => sum + pick(day), 0)
}

export function changeRatio(current: number, previous: number | undefined): number | null {
  if (previous === undefined || !(previous > 0)) return null
  return current / previous - 1
}

const OVERVIEW_PERIODS: Record<PeriodGrain, number> = { day: 30, week: 12, month: 12 }
const RANGE_DAYS: Record<UsageRange, number> = { '7d': 7, '30d': 30, all: 0 }
// 范围太短时周、月只剩一两个点，干脆不给选
export const RANGE_GRAINS: Record<UsageRange, readonly PeriodGrain[]> = { '7d': ['day'], '30d': ['day', 'week'], all: ['day', 'week', 'month'] }

/** 曲线跟着顶部范围走：只取范围内的天，按日时点数等于天数 */
export function overviewPeriods(days: readonly UsageDayDetail[] | undefined, grain: PeriodGrain, range: UsageRange): UsagePeriod[] {
  if (!days?.length) return []
  const span = RANGE_DAYS[range]
  if (span) return usagePeriods(days.slice(-span), grain, grain === 'day' ? span : OVERVIEW_PERIODS[grain])
  // 开头没有用量的周、月不画，免得曲线大半是一条零线；至少留 4 个点。
  const all = usagePeriods(days, grain, OVERVIEW_PERIODS[grain])
  const first = all.findIndex((p) => p.tokens > 0)
  return first > 0 ? all.slice(Math.min(first, Math.max(0, all.length - 4))) : all
}
