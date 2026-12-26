import builtinCatalog from '../../catalog/inkstone-plugins.json'

export const PLUGIN_CATALOG_URL = 'https://raw.githubusercontent.com/Yu-DaTouX/Inkstone/main/catalog/inkstone-plugins.json'
export const PLUGIN_CATALOG_SCHEMA = 1
export const COMMANDCODE_PROXY_PLUGIN = 'commandcode-proxy'
export const COMMANDCODE_PROXY_PROVIDER = 'yan-commandcode-proxy'

export type PluginCatalogKind = 'export' | 'mcp' | 'pet' | 'bundled' | 'link'
export type PluginCatalogLang = 'zh-CN' | 'en-US'

export interface PluginCatalogText {
  name?: string
  desc: string
  target?: string
  hint?: string
  // 安装前必须让人看到的风险，确认框里单独醒目显示
  risk?: string
}

export interface PluginCatalogEntry {
  id: string
  kind: PluginCatalogKind
  name: string
  version: string
  url: string
  category?: 'coding' | 'creative' | 'productivity' | 'proxy' | 'integration' | 'fun'
  tags?: string[]
  toolCount?: number
  skillCount?: number
  permissions?: string[]
  examples?: Partial<Record<PluginCatalogLang, string[]>>
  text: Partial<Record<PluginCatalogLang, PluginCatalogText>>
}

export interface PluginCatalogView {
  source: 'remote' | 'cache' | 'builtin'
  updatedAt: string
  fetchedAt: number | null
  verified?: boolean
  plugins: PluginCatalogEntry[]
}

const CODE_BACKED: Record<Exclude<PluginCatalogKind, 'link'>, readonly string[]> = {
  export: ['hermes-inkstone'],
  mcp: ['inkstone-minecraft'],
  pet: ['desktop-pet'],
  bundled: ['desktop-pet', 'comfyui', 'voice-input', 'commandcode-proxy']
}
const KINDS: readonly PluginCatalogKind[] = ['export', 'mcp', 'pet', 'bundled', 'link']
const LANGS: readonly PluginCatalogLang[] = ['zh-CN', 'en-US']
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const MAX_ENTRIES = 40

function shortText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/\s+/g, ' ').trim()
  return text ? Array.from(text).slice(0, max).join('') : undefined
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 400) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined
  } catch {
    return undefined
  }
}

function normalizeText(value: unknown): PluginCatalogText | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const desc = shortText(raw.desc, 400)
  if (!desc) return undefined
  const name = shortText(raw.name, 80)
  const target = shortText(raw.target, 400)
  const hint = shortText(raw.hint, 400)
  const risk = shortText(raw.risk, 200)
  return { desc, ...(name ? { name } : {}), ...(target ? { target } : {}), ...(hint ? { hint } : {}), ...(risk ? { risk } : {}) }
}

const CATEGORIES = new Set(['coding', 'creative', 'productivity', 'proxy', 'integration', 'fun'])

function shortList(value: unknown, maxItems: number, maxLen: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out = value.map((item) => shortText(item, maxLen)).filter((item): item is string => !!item).slice(0, maxItems)
  return out.length > 0 ? out : undefined
}

function normalizeEntry(value: unknown): PluginCatalogEntry | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const id = typeof raw.id === 'string' && ID.test(raw.id) ? raw.id : null
  const kind = KINDS.find((item) => item === raw.kind)
  if (!id || !kind) return null
  if (kind !== 'link' && !CODE_BACKED[kind].includes(id)) return null
  const name = shortText(raw.name, 80)
  const url = httpsUrl(raw.url)
  if (!name || !url) return null
  const texts = (raw.text && typeof raw.text === 'object' ? raw.text : {}) as Record<string, unknown>
  const text: PluginCatalogEntry['text'] = {}
  for (const lang of LANGS) {
    const normalized = normalizeText(texts[lang])
    if (normalized) text[lang] = normalized
  }
  if (!text['zh-CN'] && !text['en-US']) return null
  const category = typeof raw.category === 'string' && CATEGORIES.has(raw.category)
    ? raw.category as PluginCatalogEntry['category']
    : undefined
  const tags = shortList(raw.tags, 8, 32)
  const permissions = shortList(raw.permissions, 8, 80)
  const toolCount = typeof raw.toolCount === 'number' && Number.isFinite(raw.toolCount) && raw.toolCount >= 0 ? Math.floor(raw.toolCount) : undefined
  const skillCount = typeof raw.skillCount === 'number' && Number.isFinite(raw.skillCount) && raw.skillCount >= 0 ? Math.floor(raw.skillCount) : undefined
  const rawExamples = raw.examples && typeof raw.examples === 'object' ? raw.examples as Record<string, unknown> : undefined
  const examples: Partial<Record<PluginCatalogLang, string[]>> = {}
  if (rawExamples) {
    for (const lang of LANGS) {
      const list = shortList(rawExamples[lang], 4, 240)
      if (list) examples[lang] = list
    }
  }
  return {
    id, kind, name, version: shortText(raw.version, 40) ?? '', url, text,
    ...(category ? { category } : {}),
    ...(tags ? { tags } : {}),
    ...(permissions ? { permissions } : {}),
    ...(toolCount !== undefined ? { toolCount } : {}),
    ...(skillCount !== undefined ? { skillCount } : {}),
    ...(Object.keys(examples).length ? { examples } : {})
  }
}

export function normalizePluginCatalog(value: unknown): { updatedAt: string; plugins: PluginCatalogEntry[] } | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (raw.schema !== PLUGIN_CATALOG_SCHEMA || !Array.isArray(raw.plugins)) return null
  const seen = new Set<string>()
  const plugins: PluginCatalogEntry[] = []
  for (const item of raw.plugins.slice(0, MAX_ENTRIES)) {
    const entry = normalizeEntry(item)
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    plugins.push(entry)
  }
  return { updatedAt: shortText(raw.updatedAt, 40) ?? '', plugins }
}

const builtin = normalizePluginCatalog(builtinCatalog) ?? { updatedAt: '', plugins: [] }

export const BUILTIN_PLUGIN_CATALOG: PluginCatalogView = {
  source: 'builtin',
  updatedAt: builtin.updatedAt,
  fetchedAt: null,
  plugins: builtin.plugins
}

export function pluginText(entry: PluginCatalogEntry, lang: string): PluginCatalogText {
  const primary: PluginCatalogLang = lang === 'en-US' ? 'en-US' : 'zh-CN'
  const fallback: PluginCatalogLang = primary === 'en-US' ? 'zh-CN' : 'en-US'
  const text = entry.text[primary] ?? entry.text[fallback] ?? { desc: '' }
  if (text.risk) return text
  // 远端目录比本机旧、还没写风险时，用随包目录里同一插件的风险说明兜底
  const builtin = (builtinCatalog as { plugins?: unknown[] }).plugins?.map(normalizeEntry).find((item) => item?.id === entry.id)
  const risk = builtin ? (builtin.text[primary] ?? builtin.text[fallback])?.risk : undefined
  return risk ? { ...text, risk } : text
}
