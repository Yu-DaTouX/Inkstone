export interface ModelChoice { provider: string; id: string; name?: string }

export function modelKey(model: Pick<ModelChoice, 'provider' | 'id'>): string {
  return JSON.stringify([model.provider, model.id])
}

function newestFirst(a: Pick<ModelChoice, 'provider' | 'id' | 'name'>, b: Pick<ModelChoice, 'provider' | 'id' | 'name'>): number {
  const family = (m: Pick<ModelChoice, 'id'>): string => m.id.match(/^[a-z]+/i)?.[0] ?? m.id
  const group = a.provider.localeCompare(b.provider) || family(a).localeCompare(family(b))
  if (group) return group
  const version = (m: Pick<ModelChoice, 'id'>): number[] =>
    (m.id.match(/\d+(?:[.-]\d+)*/)?.[0] ?? '').split(/[.-]/).map(Number)
  const av = version(a)
  const bv = version(b)
  for (let i = 0; i < Math.max(av.length, bv.length); i++) {
    const difference = (bv[i] ?? 0) - (av[i] ?? 0)
    if (difference) return difference
  }
  return (
    (a.name || a.id).localeCompare(b.name || b.id, undefined, { numeric: true }) ||
    modelKey(a).localeCompare(modelKey(b))
  )
}

function providerRank(provider: string, order: readonly string[]): number {
  const i = order.indexOf(provider)
  return i < 0 ? order.length : i
}

export function sortByProviderThenNewest<T extends ModelChoice>(models: readonly T[], providerOrder: readonly string[]): T[] {
  return [...models].sort(
    (a, b) =>
      providerRank(a.provider, providerOrder) - providerRank(b.provider, providerOrder) || newestFirst(a, b)
  )
}

export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${String(Math.round(tokens / 100_000) / 10)}M`;
  return `${Math.round(tokens / 1000)}K`;
}

export function cleanModelChoice(value: unknown): ModelChoice | undefined {
  if (!value || typeof value !== 'object') return undefined
  const m = value as Partial<ModelChoice>
  if (typeof m.provider !== 'string' || typeof m.id !== 'string' || !m.provider.trim() || !m.id.trim()
    || m.provider.length > 256 || m.id.length > 512 || /[\u0000-\u001f]/.test(m.provider + m.id)) return undefined
  if (m.provider === 'unknown' || m.id === 'unknown') return undefined
  return { provider: m.provider, id: m.id, ...(typeof m.name === 'string' ? { name: m.name.slice(0, 256) } : {}) }
}

export function cleanModelFavorites(value: unknown): ModelChoice[] {
  return cleanModelChoices(value, 256)
}

export function cleanModelHidden(value: unknown): ModelChoice[] {
  return cleanModelChoices(value, 4096)
}

function cleanModelChoices(value: unknown, max: number): ModelChoice[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.map(cleanModelChoice).filter((m): m is ModelChoice => {
    if (!m || seen.has(modelKey(m))) return false
    seen.add(modelKey(m)); return true
  }).slice(0, max)
}

export function cleanProviderOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 200))].slice(0, 128)
}
