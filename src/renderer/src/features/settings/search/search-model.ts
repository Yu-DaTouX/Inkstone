import type { SettingsSectionId } from '../types'

export interface SettingsSearchEntry {
  id: string
  section: SettingsSectionId
  tab?: string
  zh: string
  en: string
  keywords?: readonly string[]
  more?: boolean
  requires?: 'voice-plugin'
}

export interface SettingsRevealTarget {
  section: SettingsSectionId
  tab?: string
  id: string
  revision: number
}

const normalize = (value: string): string => value.toLowerCase().replace(/\s+/g, '')

interface SearchFields {
  zh: string
  en: string
  keywords: readonly string[]
}

const searchFields = new WeakMap<SettingsSearchEntry, SearchFields>()

function fieldsOf(entry: SettingsSearchEntry): SearchFields {
  const cached = searchFields.get(entry)
  if (cached) return cached
  const fields = { zh: normalize(entry.zh), en: normalize(entry.en), keywords: entry.keywords?.map(normalize) ?? [] }
  searchFields.set(entry, fields)
  return fields
}

function scoreOf(fields: SearchFields, needle: string, en: boolean): number {
  const label = en ? fields.en : fields.zh
  const other = en ? fields.zh : fields.en
  if (label.startsWith(needle)) return 5
  if (label.includes(needle)) return 4
  if (fields.keywords.some((word) => word.includes(needle))) return 3
  return other.includes(needle) ? 2 : 0
}

// 自然说法里的动词和虚词，整句搜不到时去掉再按词找；长的排前面，免得「怎么」先吃掉「怎么样」的一半
const STOP_WORDS = [
  '能不能', '怎么样', '在哪里', '怎么', '如何', '怎样', '我想', '我要', '想要', '帮我', '可以', '在哪', '哪里', '设置',
  '关掉', '关闭', '打开', '开启', '改成', '换成', '改为', '切换', '调整', '修改', '一下', '把', '的', '了', '吗', '呢'
].sort((a, b) => b.length - a.length)
const EN_STOP_WORDS = new Set(['how', 'to', 'do', 'i', 'can', 'turn', 'off', 'on', 'change', 'set', 'setting', 'settings', 'the', 'a', 'an', 'my', 'want', 'switch', 'make', 'into', 'enable', 'disable', 'where', 'is'])
const CJK = /^[\u3400-\u9fff]+$/

/** 把一句话拆成要找的词：去掉停用词，按空白和标点切开；长的中文词再切成两字一组，留作退一步的匹配 */
export function searchTerms(query: string): { terms: string[]; pieces: string[] } {
  let text = query.toLowerCase()
  for (const word of STOP_WORDS) text = text.split(word).join(' ')
  const terms = text
    .split(/[\s,，。.、;；:：!！?？/|]+/)
    .filter((word) => word && !EN_STOP_WORDS.has(word))
  const pieces = terms.flatMap((word) => (CJK.test(word) && word.length >= 4 ? Array.from({ length: Math.ceil(word.length / 2) }, (_, i) => word.slice(i * 2, i * 2 + 2)).filter((piece) => piece.length === 2) : [word]))
  return { terms, pieces }
}

function matchTerms(
  entries: readonly SettingsSearchEntry[],
  terms: readonly string[],
  en: boolean,
  sectionLabel: (section: SettingsSectionId) => string
): SettingsSearchEntry[] {
  const scored: Array<{ entry: SettingsSearchEntry; hits: number; score: number; index: number }> = []
  entries.forEach((entry, index) => {
    const fields = fieldsOf(entry)
    const section = normalize(sectionLabel(entry.section))
    let hits = 0
    let score = 0
    for (const term of terms) {
      const own = scoreOf(fields, term, en)
      const value = own > 0 ? own : section.includes(term) ? 1 : 0
      if (value > 0) hits++
      score += value
    }
    if (hits > 0) scored.push({ entry, hits, score, index })
  })
  return scored.sort((a, b) => b.hits - a.hits || b.score - a.score || a.index - b.index).map((item) => item.entry)
}

export function matchSettings(
  entries: readonly SettingsSearchEntry[],
  query: string,
  lang: string,
  sectionLabel: (section: SettingsSectionId) => string,
  limit = 30
): SettingsSearchEntry[] {
  const needle = normalize(query)
  if (!needle) return []
  const exact = matchWhole(entries, needle, lang, sectionLabel)
  if (exact.length) return exact.slice(0, limit)
  const { terms, pieces } = searchTerms(query)
  const en = lang === 'en-US'
  if (terms.length === 0) return []
  const byTerms = matchTerms(entries, terms.map(normalize), en, sectionLabel)
  if (byTerms.length) return byTerms.slice(0, limit)
  return pieces.length > terms.length ? matchTerms(entries, pieces.map(normalize), en, sectionLabel).slice(0, limit) : []
}

function matchWhole(
  entries: readonly SettingsSearchEntry[],
  needle: string,
  lang: string,
  sectionLabel: (section: SettingsSectionId) => string
): SettingsSearchEntry[] {
  const buckets: SettingsSearchEntry[][] = [[], [], [], [], []]
  const sections = new Map<SettingsSectionId, boolean>()
  const en = lang === 'en-US'
  for (const entry of entries) {
    const score = scoreOf(fieldsOf(entry), needle, en)
    if (score > 0) {
      buckets[5 - score].push(entry)
    } else {
      let matches = sections.get(entry.section)
      if (matches === undefined) {
        matches = normalize(sectionLabel(entry.section)).includes(needle)
        sections.set(entry.section, matches)
      }
      if (matches) buckets[4].push(entry)
    }
  }
  return buckets.flat()
}

let current: SettingsRevealTarget | null = null
let revision = 0
// Module-level so a remount after close/reopen does not replay the last reveal.
let handled = 0
const listeners = new Set<() => void>()

export function requestSettingReveal(entry: Pick<SettingsSearchEntry, 'section' | 'tab' | 'id'>): void {
  current = { section: entry.section, ...(entry.tab ? { tab: entry.tab } : {}), id: entry.id, revision: ++revision }
  for (const listener of listeners) listener()
}

export function subscribeSettingReveal(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getSettingReveal(): SettingsRevealTarget | null {
  return current
}

export function isSettingRevealPending(target: SettingsRevealTarget): boolean {
  return target.revision > handled
}

export function markSettingRevealHandled(target: SettingsRevealTarget): void {
  handled = Math.max(handled, target.revision)
}

export function settingSelector(id: string): string {
  return `[data-setting-id="${id.replace(/["\\]/g, '')}"]`
}
