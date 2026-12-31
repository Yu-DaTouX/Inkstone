import type { AuthProviderInfo, ModelInfo } from '../../../../../shared/ipc'
import { resolveLegacyChoice } from '../../../../../shared/codex-provider'
import { cleanModelCost, type ModelCost } from '../../../../../shared/custom-provider'
import { modelKey, type ModelChoice } from '../../../../../shared/model-selection'

export type ServiceState = 'ready' | 'loginable' | 'missing' | 'unknown'

export function entryState(info: AuthProviderInfo): ServiceState {
  if (info.status === 'ready') return 'ready'
  if (info.status === 'unknown') return 'unknown'
  return info.inAppLogin ? 'loginable' : 'missing'
}

export function canRemoveCredential(info: AuthProviderInfo | undefined): boolean {
  return !!info && info.status === 'ready' && info.source !== 'env'
}

export function credentialFromEnv(info: AuthProviderInfo | undefined): boolean {
  return !!info && info.status === 'ready' && info.source === 'env'
}

// 将旧 openai-codex 记录按当前默认账号展开并去重，避免新旧键并存。
export function resolveLegacyChoices(
  choices: readonly ModelChoice[],
  models: readonly Pick<ModelInfo, 'provider' | 'accountDefault'>[]
): ModelChoice[] {
  const indexByKey = new Map<string, number>()
  const out: ModelChoice[] = []
  for (const choice of choices) {
    const resolved = resolveLegacyChoice(choice, models)
    const key = modelKey(resolved)
    const existing = indexByKey.get(key)
    if (existing !== undefined) {
      if (!out[existing].name && resolved.name) out[existing] = { ...out[existing], name: resolved.name }
      continue
    }
    indexByKey.set(key, out.length)
    out.push(resolved)
  }
  return out
}

export function isFavorite(favorites: readonly ModelChoice[], model: Pick<ModelChoice, 'provider' | 'id'>): boolean {
  const key = modelKey(model)
  return favorites.some((m) => modelKey(m) === key)
}

export function toggleFavorite(
  favorites: readonly ModelChoice[],
  model: Pick<ModelChoice, 'provider' | 'id' | 'name'>
): ModelChoice[] {
  const key = modelKey(model)
  if (favorites.some((m) => modelKey(m) === key)) {
    return favorites.filter((m) => modelKey(m) !== key)
  }
  return [...favorites, { provider: model.provider, id: model.id, ...(model.name ? { name: model.name } : {}) }]
}

export function isHidden(hidden: readonly ModelChoice[], model: Pick<ModelChoice, 'provider' | 'id'>): boolean {
  const key = modelKey(model)
  return hidden.some((m) => modelKey(m) === key)
}

export function withHidden(
  hidden: readonly ModelChoice[],
  models: readonly Pick<ModelChoice, 'provider' | 'id' | 'name'>[],
  hide: boolean
): ModelChoice[] {
  const keys = new Set(models.map(modelKey))
  const rest = hidden.filter((m) => !keys.has(modelKey(m)))
  if (!hide) return rest
  return [...rest, ...models.map((m) => ({ provider: m.provider, id: m.id, ...(m.name ? { name: m.name } : {}) }))]
}

export function mergeDiscoveredModels<T extends { id: string }>(
  current: T[],
  discovered: T[],
  merge: (latest: T, found: T) => T
): T[] {
  const byId = new Map(discovered.map((entry) => [entry.id, entry]))
  const kept = current
    .filter((entry) => entry.id.trim())
    .map((entry) => {
      const found = byId.get(entry.id.trim())
      return found ? merge(entry, found) : entry
    })
  const ids = new Set(kept.map((entry) => entry.id.trim()))
  return [...kept, ...discovered.filter((entry) => !ids.has(entry.id))]
}

export function modelCostOf(model: Pick<ModelInfo, 'id'> & { cost?: unknown }): ModelCost | undefined {
  return cleanModelCost(model.cost)
}

export function priceLabel(cost: ModelCost | undefined): string {
  if (!cost) return ''
  const fmt = (value: number): string => `$${Math.round(value * 100) / 100}`
  return `${fmt(cost.input)} / ${fmt(cost.output)}`
}

export { sortByProviderThenNewest } from '../../../../../shared/model-selection'
