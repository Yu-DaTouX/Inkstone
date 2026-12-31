import { modelKey, type ModelChoice } from '@shared/model-selection'
import type { RemoteModel } from '@shared/remote-protocol'

/** 按钮上放不下全名：去掉厂牌那个词，剩下的只有版本号时保留全名。和安卓端 shortName 一致 */
export function shortName(label: string): string {
  const full = label.trim()
  const cut = full.indexOf(' ')
  const rest = cut < 0 ? '' : full.slice(cut + 1).trim()
  return rest && !/^\d/.test(rest) ? rest : full
}

/** 面板里直接列出的几个：正在用的、收藏的、同一家的，不够再往后补。和安卓端 quickModels 一致 */
export function quickModels<T extends RemoteModel>(models: readonly T[], favorites: readonly ModelChoice[], current: T | null, limit = 4): T[] {
  const stars = new Set(favorites.map(modelKey))
  const now = current && modelKey(current)
  const order = [
    ...(current ? [models.find((m) => modelKey(m) === now) ?? current] : []),
    ...models.filter((m) => stars.has(modelKey(m))),
    ...models.filter((m) => m.provider === current?.provider),
    ...models
  ]
  return [...new Map(order.map((m) => [modelKey(m), m])).values()].slice(0, limit)
}

/** 超过 5 档分两行，一行挤不下英文名 */
export const levelRows = <T>(levels: readonly T[]): T[][] => {
  if (levels.length <= 5) return [[...levels]]
  const half = Math.ceil(levels.length / 2)
  return [levels.slice(0, half), levels.slice(half)]
}
