import { cacheHitRate, type TokenParts } from './usage-stats'

export interface TokenSavingsSummary {
  cacheReadTokens: number
  promptTokens: number
  hitRate: number | null
  savedUsd: number
  actualCostUsd: number
  listCostUsd: number
  costSavingsRatio: number | null
  hasSavings: boolean
}

export function computeTokenSavings(parts: TokenParts | undefined, actualCostUsd: number): TokenSavingsSummary {
  if (!parts) {
    return {
      cacheReadTokens: 0,
      promptTokens: 0,
      hitRate: null,
      savedUsd: 0,
      actualCostUsd: Math.max(0, actualCostUsd),
      listCostUsd: Math.max(0, actualCostUsd),
      costSavingsRatio: null,
      hasSavings: false
    }
  }
  const cacheReadTokens = Math.max(0, parts.cr)
  const promptTokens = Math.max(0, parts.i + parts.cr + parts.cw)
  const hitRate = cacheHitRate(parts)
  const savedUsd = Math.max(0, parts.sv)
  const safeCost = Math.max(0, actualCostUsd)
  const listCostUsd = safeCost + savedUsd
  const costSavingsRatio = listCostUsd > 0 && savedUsd > 0 ? savedUsd / listCostUsd : null
  return {
    cacheReadTokens,
    promptTokens,
    hitRate,
    savedUsd,
    actualCostUsd: safeCost,
    listCostUsd,
    costSavingsRatio,
    hasSavings: cacheReadTokens > 0 || savedUsd > 0
  }
}
