import { isAutoCompactTokens } from '../../../../../shared/context-limits'

export const COMPACTION_LIMIT_STOPS = [250_000, 400_000, 600_000, 800_000] as const

export const formatCompactionLimit = (value: number): string => `${value / 1000}k`

export function snapCompactionLimit(value: number): number {
  return COMPACTION_LIMIT_STOPS.find((stop) => Math.abs(stop - value) <= 15_000) ?? value
}

export function parseCompactionLimit(input: string): number | null {
  const match = /^(\d+)\s*(k)?$/i.exec(input.trim())
  if (!match) return null
  const n = Number(match[1])
  const tokens = match[2] || n < 1000 ? n * 1000 : n
  return isAutoCompactTokens(tokens) ? tokens : null
}
