export type UsageRange = 'all' | '30d' | '7d'

// Tokens: i uncached input, o output (includes r), cr/cw cache read/write, r reasoning.
// USD: ci/co/ccr/ccw cost of each part, sv saved by cache reads versus list input price.
export interface TokenParts {
  i: number
  o: number
  cr: number
  cw: number
  r: number
  sv: number
  ci: number
  co: number
  ccr: number
  ccw: number
}

const PART_KEYS = ['i', 'o', 'cr', 'cw', 'r', 'sv', 'ci', 'co', 'ccr', 'ccw'] as const

export function emptyParts(): TokenParts {
  return { i: 0, o: 0, cr: 0, cw: 0, r: 0, sv: 0, ci: 0, co: 0, ccr: 0, ccw: 0 }
}

export function addParts(into: TokenParts, from: Partial<TokenParts> | undefined): TokenParts {
  if (!from) return into
  for (const key of PART_KEYS) into[key] += from[key] ?? 0
  return into
}

export interface UsageDayModel {
  tokens: number
  cost: number
  source: string
  parts?: TokenParts
}

export interface UsageDayDetail {
  date: string
  tokens: number
  cost: number
  messages: number
  // Main sessions whose last active day is this one; summing from a start date counts the sessions active since then.
  sessions: number
  parts: TokenParts
  models: Record<string, UsageDayModel>
}

export function cacheHitRate(parts: TokenParts | undefined): number | null {
  if (!parts) return null
  const prompt = parts.i + parts.cr + parts.cw
  return prompt > 0 ? parts.cr / prompt : null
}

export interface UsageDay {
  m: number
  t: number
  c?: number
  h: Record<string, number>
  models: Record<string, number>
  modelCost?: Record<string, number>
  k?: TokenParts
  mk?: Record<string, TokenParts>
}

export type FileUsage = Record<string, UsageDay>

export interface UsageModelShare {
  key: string
  tokens: number
  cost: number
  sources: string[]
  parts?: TokenParts
}

export function usageModelId(key: string): string {
  return key.slice(key.lastIndexOf('/') + 1).toLowerCase()
}

export interface UsageTokenBreakdown {
  main: number
  subagents: number
}

export interface UsageStatsView {
  range: UsageRange
  sessions: number
  messages: number
  tokens: number
  tokenBreakdown: UsageTokenBreakdown
  cost: number
  costBreakdown: UsageTokenBreakdown
  activeDays: number
  peakHour: number | null
  hours?: number[]
  models: UsageModelShare[]
  parts?: TokenParts
  days?: UsageDayDetail[]
  heat: Array<{ date: string; tokens: number; cost?: number; messages?: number }>
  at: number
}

export const HEAT_WEEKS = 53

export function localDay(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function rangeStart(range: UsageRange, now: number): string | null {
  if (range === 'all') return null
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - (range === '30d' ? 29 : 6))
  return localDay(d.getTime())
}

export function aggregateUsageSources(
  sources: { main: FileUsage[]; subagents: FileUsage[] },
  range: UsageRange,
  now = Date.now()
): UsageStatsView {
  const from = rangeStart(range, now)
  const inRange = (day: string): boolean => from === null || day >= from
  let sessions = 0
  let messages = 0
  let tokensMain = 0
  let tokensSubagents = 0
  let costMain = 0
  let costSubagents = 0
  const days = new Set<string>()
  const hours = new Array<number>(24).fill(0)
  const models = new Map<string, UsageModelShare>()
  const perDay = new Map<string, number>()
  const perDayCost = new Map<string, number>()
  const perDayMessages = new Map<string, number>()
  const parts = emptyParts()
  const details = new Map<string, UsageDayDetail>()
  const detailOf = (date: string): UsageDayDetail => {
    let hit = details.get(date)
    if (!hit) details.set(date, (hit = { date, tokens: 0, cost: 0, messages: 0, sessions: 0, parts: emptyParts(), models: {} }))
    return hit
  }
  const modelEntry = (source: string): UsageModelShare => {
    const key = usageModelId(source)
    const hit = models.get(key) ?? { key, tokens: 0, cost: 0, sources: [] }
    if (!hit.sources.includes(source)) hit.sources.push(source)
    models.set(key, hit)
    return hit
  }

  const collect = (files: FileUsage[], isMain: boolean): void => {
    for (const file of files) {
      let touched = false
      let lastActive = ''
      for (const [day, u] of Object.entries(file)) {
        if (isMain && (u.m > 0 || u.t > 0) && day > lastActive) lastActive = day
        perDay.set(day, (perDay.get(day) ?? 0) + u.t)
        if (u.c) perDayCost.set(day, (perDayCost.get(day) ?? 0) + u.c)
        if (isMain && u.m > 0) perDayMessages.set(day, (perDayMessages.get(day) ?? 0) + u.m)
        const detail = detailOf(day)
        detail.tokens += u.t
        detail.cost += u.c ?? 0
        if (isMain) detail.messages += u.m
        addParts(detail.parts, u.k)
        for (const [source, n] of Object.entries(u.models)) {
          const key = usageModelId(source)
          const m = (detail.models[key] ??= { tokens: 0, cost: 0, source })
          m.tokens += n
          m.cost += u.modelCost?.[source] ?? 0
          if (u.mk?.[source]) m.parts = addParts(m.parts ?? emptyParts(), u.mk[source])
        }
        if (!inRange(day)) continue
        if (isMain) {
          if (u.m > 0 || u.t > 0) {
            touched = true
            days.add(day)
          }
          messages += u.m
          tokensMain += u.t
          costMain += u.c ?? 0
          for (const [h, n] of Object.entries(u.h)) {
            const i = Number(h)
            if (i >= 0 && i < 24) hours[i] += n
          }
        } else {
          tokensSubagents += u.t
          costSubagents += u.c ?? 0
        }
        for (const [key, n] of Object.entries(u.models)) modelEntry(key).tokens += n
        for (const [key, c] of Object.entries(u.modelCost ?? {})) modelEntry(key).cost += c
        addParts(parts, u.k)
        for (const [key, k] of Object.entries(u.mk ?? {})) {
          const entry = modelEntry(key)
          entry.parts = addParts(entry.parts ?? emptyParts(), k)
        }
      }
      if (touched) sessions++
      if (lastActive) detailOf(lastActive).sessions++
    }
  }
  collect(sources.main, true)
  collect(sources.subagents, false)
  const tokens = tokensMain + tokensSubagents

  const peak = Math.max(...hours)
  const heat: UsageStatsView['heat'] = []
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const start = new Date(today)
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - (HEAT_WEEKS - 1) * 7)
  for (const d = new Date(start); d.getTime() <= today.getTime(); d.setDate(d.getDate() + 1)) {
    const date = localDay(d.getTime())
    heat.push({ date, tokens: perDay.get(date) ?? 0, cost: perDayCost.get(date) ?? 0, messages: perDayMessages.get(date) ?? 0 })
  }
  const dayDetails = heat.map((day) => details.get(day.date) ?? { date: day.date, tokens: 0, cost: 0, messages: 0, sessions: 0, parts: emptyParts(), models: {} })

  return {
    range,
    sessions,
    messages,
    tokens,
    tokenBreakdown: { main: tokensMain, subagents: tokensSubagents },
    cost: costMain + costSubagents,
    costBreakdown: { main: costMain, subagents: costSubagents },
    activeDays: days.size,
    peakHour: peak > 0 ? hours.indexOf(peak) : null,
    hours,
    models: [...models.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 8).map((model) => ({ ...model, sources: model.sources.sort() })),
    parts,
    days: dayDetails,
    heat,
    at: now
  }
}

export function tokenBreakdownOf(stats: Pick<UsageStatsView, 'tokens' | 'tokenBreakdown'>): UsageTokenBreakdown {
  const breakdown = stats.tokenBreakdown
  if (breakdown && Number.isFinite(breakdown.main) && Number.isFinite(breakdown.subagents)) return breakdown
  return { main: stats.tokens, subagents: 0 }
}
