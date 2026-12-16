import { addParts, cacheHitRate, emptyParts, type UsageDayDetail } from '../../../../shared/usage-stats'

export interface ShareWindow {
  tokens: number
  cost: number
  savings: number
  sessions: number
  activeDays: number
  hitRate: number | null
  models: Array<{ key: string; source: string; tokens: number; cost: number }>
}

// 分享图自选起始日期：从每日明细里把这一天到今天的用量加起来。
export function shareWindow(days: readonly UsageDayDetail[], from: string): ShareWindow {
  const parts = emptyParts()
  const models = new Map<string, { key: string; source: string; tokens: number; cost: number }>()
  let tokens = 0
  let cost = 0
  let sessions = 0
  let activeDays = 0
  for (const day of days) {
    if (day.date < from) continue
    tokens += day.tokens
    cost += day.cost
    sessions += day.sessions
    if (day.messages > 0 || day.tokens > 0) activeDays++
    addParts(parts, day.parts)
    for (const [key, m] of Object.entries(day.models)) {
      const hit = models.get(key) ?? { key, source: m.source, tokens: 0, cost: 0 }
      hit.tokens += m.tokens
      hit.cost += m.cost
      models.set(key, hit)
    }
  }
  return {
    tokens,
    cost,
    savings: parts.sv,
    sessions,
    activeDays,
    hitRate: cacheHitRate(parts),
    models: [...models.values()].filter((m) => m.tokens > 0).sort((a, b) => b.tokens - a.tokens)
  }
}

// 可选的最早一天：第一笔用量那天；没有用量时就是明细的第一天。
export function earliestShareDay(days: readonly UsageDayDetail[]): string | null {
  return days.find((day) => day.tokens > 0)?.date ?? days[0]?.date ?? null
}
