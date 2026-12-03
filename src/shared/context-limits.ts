export const AUTO_COMPACT_STEPS = [100_000, 250_000, 300_000, 400_000, 600_000, 800_000] as const
export const DEFAULT_AUTO_COMPACT_TOKENS = 400_000
export const AUTO_COMPACT_RANGE = { min: 100_000, max: 800_000, step: 1000 } as const

export const AUTO_COMPACT_WINDOW_RATIO = 0.9

export function autoCompactAt(setting: number, contextWindow: number): number {
  return contextWindow > 0 ? Math.min(setting, Math.floor(contextWindow * AUTO_COMPACT_WINDOW_RATIO)) : setting
}

export function isAutoCompactTokens(value: unknown): value is number {
  const { min, max, step } = AUTO_COMPACT_RANGE
  return typeof value === 'number' && value >= min && value <= max && value % step === 0
}

export function normalizeAutoCompactTokens(value: unknown): number | undefined {
  return isAutoCompactTokens(value) && value !== DEFAULT_AUTO_COMPACT_TOKENS ? value : undefined
}
