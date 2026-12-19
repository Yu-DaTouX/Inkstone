// 同一家的几个凭据项（订阅/Key、国内/国际、套餐）在界面上合成一行。
// 只是界面分组：provider id、凭据槽位、pi 的 models.json 都不变。

export type BrandAxis = 'mode' | 'plan' | 'region'

export const BRAND_AXES: readonly BrandAxis[] = ['mode', 'plan', 'region']

export interface BrandVariant {
  id: string
  mode?: 'key' | 'sub'
  plan?: string
  region?: string
}

export interface ProviderBrand {
  id: string
  variants: readonly BrandVariant[]
  /** 粘贴的 Key 以这些前缀开头时能确定是哪一项 */
  prefixes?: ReadonlyArray<readonly [prefix: string, variant: string]>
}

type Pair = readonly [zh: string, en: string]

// 中英成对词表（同 defineLabels 的写法，按维度分组）
const TEXT = {
  brand: {
    xai: ['xAI（Grok）', 'xAI (Grok)'],
    openrouter: ['OpenRouter', 'OpenRouter'],
    kimi: ['Kimi', 'Kimi'],
    minimax: ['MiniMax', 'MiniMax'],
    zai: ['智谱 GLM 编程套餐', 'Z.AI GLM Coding Plan'],
    qwen: ['Qwen Token Plan', 'Qwen Token Plan'],
    xiaomi: ['Xiaomi MiMo', 'Xiaomi MiMo']
  },
  option: {
    key: ['API Key', 'API key'],
    sub: ['订阅登录', 'Subscription'],
    platform: ['开放平台', 'Open platform'],
    coding: ['Kimi For Coding', 'Kimi For Coding'],
    individual: ['个人', 'Individual'],
    team: ['团队', 'Team'],
    payg: ['按量付费', 'Pay as you go'],
    tokenplan: ['Token 套餐', 'Token Plan'],
    cn: ['国内', 'China'],
    global: ['国际', 'Global'],
    sgp: ['新加坡', 'Singapore'],
    ams: ['阿姆斯特丹', 'Amsterdam']
  },
  axis: {
    mode: ['连接方式', 'Connect with'],
    plan: ['套餐', 'Plan'],
    region: ['区域', 'Region']
  },
  wrongRegion: ['这个 Key 没通过检查。如果它是在{other}站申请的，切到「{other}」再保存一次。', 'This key didn’t pass the check. If you created it on the {other} site, switch to “{other}” and save it again.'] as Pair
} satisfies Record<string, Pair | Record<string, Pair>>

const at = (pair: Pair | undefined, lang: string): string | undefined => pair?.[lang === 'en-US' ? 1 : 0]

export const PROVIDER_BRANDS: readonly ProviderBrand[] = [
  { id: 'xai', variants: [{ id: 'xai-api', mode: 'key' }, { id: 'xai', mode: 'sub' }], prefixes: [['xai-', 'xai-api']] },
  { id: 'openrouter', variants: [{ id: 'openrouter-key', mode: 'key' }, { id: 'openrouter', mode: 'sub' }], prefixes: [['sk-or-', 'openrouter-key']] },
  {
    id: 'kimi',
    variants: [
      { id: 'moonshotai-cn', plan: 'platform', region: 'cn' },
      { id: 'moonshotai', plan: 'platform', region: 'global' },
      { id: 'kimi-coding', plan: 'coding' }
    ],
    prefixes: [['sk-kimi-', 'kimi-coding']]
  },
  { id: 'minimax', variants: [{ id: 'minimax-cn', region: 'cn' }, { id: 'minimax', region: 'global' }] },
  { id: 'zai', variants: [{ id: 'zai-coding-cn', region: 'cn' }, { id: 'zai', region: 'global' }] },
  {
    id: 'qwen',
    variants: [
      { id: 'qwen-token-plan-individual-cn', plan: 'individual', region: 'cn' },
      { id: 'qwen-token-plan-individual', plan: 'individual', region: 'global' },
      { id: 'qwen-token-plan-cn', plan: 'team', region: 'cn' },
      { id: 'qwen-token-plan', plan: 'team', region: 'global' }
    ]
  },
  {
    id: 'xiaomi',
    variants: [
      { id: 'xiaomi', plan: 'payg' },
      { id: 'xiaomi-token-plan-cn', plan: 'tokenplan', region: 'cn' },
      { id: 'xiaomi-token-plan-sgp', plan: 'tokenplan', region: 'sgp' },
      { id: 'xiaomi-token-plan-ams', plan: 'tokenplan', region: 'ams' }
    ]
  }
]

const BY_PROVIDER = new Map<string, ProviderBrand>(PROVIDER_BRANDS.flatMap((brand) => brand.variants.map((v) => [v.id, brand] as const)))

export function brandOf(providerId: string): ProviderBrand | undefined {
  return BY_PROVIDER.get(providerId)
}

export function variantOf(providerId: string): BrandVariant | undefined {
  return brandOf(providerId)?.variants.find((v) => v.id === providerId)
}

export function brandName(brand: ProviderBrand, lang: string): string {
  return at((TEXT.brand as Record<string, Pair>)[brand.id], lang) ?? brand.id
}

export function optionLabel(value: string, lang: string): string {
  return at((TEXT.option as Record<string, Pair>)[value], lang) ?? value
}

export function axisLabel(axis: BrandAxis, lang: string): string {
  return at(TEXT.axis[axis], lang) ?? axis
}

/** 「开放平台 · 国内」这样的区分词；不在任何品牌里时返回空串 */
export function variantLabel(providerId: string, lang: string): string {
  const variant = variantOf(providerId)
  if (!variant) return ''
  return BRAND_AXES.flatMap((axis) => (variant[axis] ? [optionLabel(variant[axis], lang)] : [])).join(' · ')
}

/** 选择器等只显示一个名字的地方：品牌名，带上能区分的套餐/区域（订阅/Key 共用一个凭据，不必区分） */
export function brandedName(providerId: string, lang: string): string | undefined {
  const brand = brandOf(providerId)
  const variant = variantOf(providerId)
  if (!brand || !variant) return undefined
  const parts = (['plan', 'region'] as const).flatMap((axis) => (variant[axis] ? [optionLabel(variant[axis], lang)] : []))
  const name = brandName(brand, lang)
  if (parts.length === 0) return name
  if (parts.length === 1 && parts[0].startsWith(name)) return parts[0]
  return lang === 'en-US' ? `${name} (${parts.join(' · ')})` : `${name}（${parts.join(' · ')}）`
}

export const defaultRegion = (lang: string): string => (lang === 'en-US' ? 'global' : 'cn')

/**
 * 默认选哪一项：已连上的优先，其次调用方点名的（如推荐列表里的那项），
 * 再按界面语言选国内/国际，最后取第一项。
 */
export function defaultVariant(
  brand: ProviderBrand,
  input: { lang: string; ready?: ReadonlySet<string>; prefer?: readonly string[] }
): BrandVariant {
  const ready = brand.variants.find((v) => input.ready?.has(v.id))
  if (ready) return ready
  for (const id of input.prefer ?? []) {
    const hit = brand.variants.find((v) => v.id === id)
    if (hit) return hit
  }
  const region = defaultRegion(input.lang)
  return brand.variants.find((v) => !v.region || v.region === region) ?? brand.variants[0]
}

export interface BrandAxisView {
  axis: BrandAxis
  value: string
  options: string[]
}

/** 当前这项要显示的分段：只列这项用得到的维度，选项按前面维度已选的值筛 */
export function axesOf(brand: ProviderBrand, current: BrandVariant): BrandAxisView[] {
  const out: BrandAxisView[] = []
  BRAND_AXES.forEach((axis, index) => {
    const value = current[axis]
    if (!value) return
    const earlier = BRAND_AXES.slice(0, index)
    const options: string[] = []
    for (const v of brand.variants) {
      const option = v[axis]
      if (option && !options.includes(option) && earlier.every((a) => v[a] === current[a])) options.push(option)
    }
    if (options.length > 1) out.push({ axis, value, options })
  })
  return out
}

/** 改一个维度后落到哪一项：前面的维度不变，后面的尽量保持原值，没有原值时按界面语言选区域 */
export function pickVariant(brand: ProviderBrand, current: BrandVariant, axis: BrandAxis, value: string, lang: string): BrandVariant {
  const index = BRAND_AXES.indexOf(axis)
  const earlier = BRAND_AXES.slice(0, index)
  const later = BRAND_AXES.slice(index + 1)
  const pool = brand.variants.filter((v) => v[axis] === value && earlier.every((a) => v[a] === current[a]))
  if (pool.length === 0) return current
  const wanted = (a: BrandAxis): string | undefined => current[a] ?? (a === 'region' ? defaultRegion(lang) : undefined)
  const score = (v: BrandVariant): number => later.filter((a) => v[a] !== undefined && v[a] === wanted(a)).length
  return pool.reduce((best, v) => (score(v) > score(best) ? v : best), pool[0])
}

/** 按 Key 前缀判断是哪一项；判断不了返回 undefined */
export function detectVariant(brand: ProviderBrand, key: string): string | undefined {
  const trimmed = key.trim()
  return brand.prefixes?.find(([prefix]) => trimmed.startsWith(prefix))?.[1]
}

/** Key 被拒时，同一家有别的区域可选就提示去试另一个区域 */
export function wrongRegionHint(providerId: string, lang: string): string | undefined {
  const brand = brandOf(providerId)
  const variant = variantOf(providerId)
  if (!brand || !variant?.region) return undefined
  const other = brand.variants.find((v) => v.region && v.region !== variant.region && v.plan === variant.plan)
  if (!other?.region) return undefined
  return (at(TEXT.wrongRegion, lang) ?? '').split('{other}').join(optionLabel(other.region, lang))
}

export interface ProviderEntry<T extends { id: string }> {
  /** 品牌 id，或不属于任何品牌时的 provider id */
  id: string
  brand?: ProviderBrand
  members: T[]
}

/** 按品牌把凭据项归成一行，位置取该品牌第一次出现的地方 */
export function groupByBrand<T extends { id: string }>(providers: readonly T[]): ProviderEntry<T>[] {
  const out: ProviderEntry<T>[] = []
  const byBrand = new Map<string, ProviderEntry<T>>()
  for (const p of providers) {
    const brand = brandOf(p.id)
    if (!brand) {
      out.push({ id: p.id, members: [p] })
      continue
    }
    const entry = byBrand.get(brand.id)
    if (entry) {
      entry.members.push(p)
      continue
    }
    const created: ProviderEntry<T> = { id: brand.id, brand, members: [p] }
    byBrand.set(brand.id, created)
    out.push(created)
  }
  return out
}

/** 推荐列表里写的是 provider id，换成它所在行的 id */
export function entryIdOf(providerId: string): string {
  return brandOf(providerId)?.id ?? providerId
}
