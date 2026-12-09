import { AUTO_COMPACT_RANGE, isAutoCompactTokens } from '../../../../../shared/context-limits'

export const COMPACTION_LIMIT_STOPS = [250_000, 400_000, 600_000, 800_000] as const

const MINOR_STEP = 50_000
const MINOR_SNAP = 8_000

export const COMPACTION_LIMIT_MINOR_STOPS: readonly number[] = Array.from(
  { length: Math.floor((AUTO_COMPACT_RANGE.max - AUTO_COMPACT_RANGE.min) / MINOR_STEP) + 1 },
  (_, i) => AUTO_COMPACT_RANGE.min + i * MINOR_STEP
).filter((stop) => !(COMPACTION_LIMIT_STOPS as readonly number[]).includes(stop))

export const formatCompactionLimit = (value: number): string => `${value / 1000}k`

export function snapCompactionLimit(value: number): number {
  const major = COMPACTION_LIMIT_STOPS.find((stop) => Math.abs(stop - value) <= 15_000)
  if (major !== undefined) return major
  const minor = Math.round(value / MINOR_STEP) * MINOR_STEP
  return Math.abs(minor - value) <= MINOR_SNAP && minor >= AUTO_COMPACT_RANGE.min ? minor : value
}

export function parseCompactionLimit(input: string): number | null {
  const match = /^(\d+)\s*(k)?$/i.exec(input.trim())
  if (!match) return null
  const n = Number(match[1])
  const tokens = match[2] || n < 1000 ? n * 1000 : n
  return isAutoCompactTokens(tokens) ? tokens : null
}
