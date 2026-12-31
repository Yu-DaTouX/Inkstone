export const CODEX = 'openai-codex'
const INSTANCE = /^openai-codex-([1-9]\d{0,5})-[a-f0-9]{24}$/

export function codexNumber(provider: unknown): number | undefined {
  return typeof provider === 'string' ? Number(INSTANCE.exec(provider)?.[1]) || undefined : undefined
}

export function isCodexProvider(provider: unknown): boolean {
  return provider === CODEX || codexNumber(provider) !== undefined
}

export function nativeProvider(provider: string): string {
  return isCodexProvider(provider) ? CODEX : provider
}

export function resolveLegacyChoice<T extends { provider: string }>(choice: T, models: readonly { provider: string; accountDefault?: boolean }[]): T {
  if (choice.provider !== CODEX) return choice
  const active = models.find((m) => m.accountDefault && codexNumber(m.provider))
  return active ? { ...choice, provider: active.provider } : choice
}

export function expandProviderOrder(order: readonly string[], models: readonly { provider: string }[]): string[] {
  const slots = new Set(models.map(model => model.provider).filter(codexNumber))
  if (!slots.size || !order.includes(CODEX)) return [...order]
  for (const id of order) slots.delete(id)
  return [...new Set(order.flatMap(id => id === CODEX ? [...slots] : [id]))]
}

export function nativeModelLabel(label: string): string {
  const slash = label.indexOf('/')
  return slash > 0 ? nativeProvider(label.slice(0, slash)) + label.slice(slash) : label
}
