import { isNetworkPath } from './network-path'
import { parseSimpleYaml } from './simple-yaml'

export const VISUAL_DATA_LANGS = ['yan-chart', 'yan-stats', 'yan-cards', 'yan-record', 'yan-flow', 'yan-steps'] as const
export type VisualDataLang = (typeof VISUAL_DATA_LANGS)[number]
export const VISUAL_BLOCK_LANGS = [...VISUAL_DATA_LANGS, 'mermaid', 'yan-widget'] as const
export type VisualBlockLang = (typeof VISUAL_BLOCK_LANGS)[number]

export const VISUAL_WIDGET_MAX_CHARS = 200_000
export const VISUAL_MERMAID_MAX_CHARS = 20_000

export interface VisualSource {
  label?: string
  url: string
}
export interface VisualLink {
  label: string
  url: string
}

export type ChartType = 'bar' | 'hbar' | 'stacked' | 'line' | 'area' | 'dumbbell' | 'diverging'
export interface ChartSlider {
  label: string
  min: number
  max: number
  initial: number
  totalLabel?: string
}
export interface ChartBlock {
  kind: 'chart'
  type: ChartType
  title: string
  subtitle?: string
  unit?: string
  max?: number
  labels: string[]
  series: Array<{ name: string; values: number[] }>
  slider?: ChartSlider
  stats?: Array<{ label: string; value: string; detail?: string }>
  source: string
  note?: string
  sources?: VisualSource[]
}
export type Trend = 'up' | 'down' | 'flat'
export interface StatsBlock {
  kind: 'stats'
  title?: string
  items: Array<{
    label: string
    value: string
    delta?: string
    trend?: Trend
    good?: 'up' | 'down'
    detail?: string
    spark?: number[]
    meter?: { value: number; max: number }
  }>
  source?: string
  sources?: VisualSource[]
}
export interface CardsBlock {
  kind: 'cards'
  title?: string
  layout: 'list' | 'grid'
  items: Array<{ title: string; icon?: string; badge?: string; recommended?: boolean; description?: string; meta?: string; image?: string; links?: VisualLink[] }>
  sources?: VisualSource[]
}
export interface RecordBlock {
  kind: 'record'
  title: string
  subtitle?: string
  badge?: string
  fields: Array<{ label: string; value: string; icon?: string }>
  links?: VisualLink[]
  note?: string
}
export type FlowTone = 'ok' | 'warn' | 'err' | 'info'
export interface FlowBlock {
  kind: 'flow'
  title?: string
  join: 'plus' | 'arrow'
  steps: Array<{ icon?: string; title: string; detail?: string }>
  result?: { tone: FlowTone; text: string }
  note?: string
  sources?: VisualSource[]
}
export interface StepsBlock {
  kind: 'steps'
  title?: string
  loop: boolean
  steps: Array<{ title: string; body: string; icon?: string }>
}
export type VisualBlock = ChartBlock | StatsBlock | CardsBlock | RecordBlock | FlowBlock | StepsBlock

export type VisualParse = { ok: true; block: VisualBlock } | { ok: false; error: string }

export function isVisualBlockLang(lang: string | undefined): lang is VisualBlockLang {
  return !!lang && (VISUAL_BLOCK_LANGS as readonly string[]).includes(lang)
}
export function isVisualDataLang(lang: string | undefined): lang is VisualDataLang {
  return !!lang && (VISUAL_DATA_LANGS as readonly string[]).includes(lang)
}

const LIMIT = { text: 200, long: 600, labels: 24, series: 4, stats: 4, items: 8, links: 4, steps: 6, sources: 6 }

class Invalid extends Error {}
const fail = (message: string): never => { throw new Invalid(message) }

function obj(value: unknown, where: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${where} 应为对象`)
  return value as Record<string, unknown>
}
function str(value: unknown, where: string, max = LIMIT.text): string {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value)
  if (typeof value !== 'string' || !value.trim()) fail(`${where} 应为非空文字`)
  const text = (value as string).trim()
  if (text.length > max) fail(`${where} 超过 ${max} 字`)
  return text
}
function optStr(value: unknown, where: string, max = LIMIT.text): string | undefined {
  return value === undefined || value === null || value === '' ? undefined : str(value, where, max)
}
function list(value: unknown, where: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value)) fail(`${where} 应为数组`)
  const items = value as unknown[]
  if (items.length < min || items.length > max) fail(`${where} 应有 ${min}–${max} 项`)
  return items
}
function optList(value: unknown, where: string, max: number): unknown[] | undefined {
  return value === undefined ? undefined : list(value, where, 0, max)
}
function num(value: unknown, where: string, { min = -Infinity }: { min?: number } = {}): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) fail(`${where} 应为${min === 0 ? '非负' : ''}数字`)
  return value as number
}

type UrlParts = { protocol: string; username: string; password: string; href: string }
const FULL_URL = (() => {
  try { return (new URL('http://a/') as unknown as UrlParts).protocol === 'http:' } catch { return false }
})()
const PLAIN_HTTP_URL = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?(?:[/?#][^\s]*)?$/i

export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null
  if (!FULL_URL) return PLAIN_HTTP_URL.test(value) ? value : null
  try {
    const url = new URL(value) as unknown as UrlParts
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : null
  } catch { return null }
}
function url(value: unknown, where: string): string {
  return safeHttpUrl(value) ?? fail(`${where} 不是有效的 http(s) 地址`)
}
function sources(value: unknown): VisualSource[] | undefined {
  return optList(value, 'sources', LIMIT.sources)?.map((raw, i) => {
    const item = obj(raw, `sources[${i}]`)
    return { url: url(item.url, `sources[${i}].url`), label: optStr(item.label, `sources[${i}].label`) }
  })
}
const ABSOLUTE_PATH = /^(?:[a-zA-Z]:[\\/]|\/(?!\/))/
function image(value: unknown, where: string): string | undefined {
  const text = optStr(value, where, 500)
  if (text === undefined) return undefined
  return safeHttpUrl(text) ?? (ABSOLUTE_PATH.test(text) && !isNetworkPath(text) ? text : fail(`${where} 应为 http(s) 地址或本地绝对路径`))
}
function links(value: unknown, where: string): VisualLink[] | undefined {
  return optList(value, where, LIMIT.links)?.map((raw, j) => {
    const link = obj(raw, `${where}[${j}]`)
    return { label: str(link.label, `${where}[${j}].label`, 40), url: url(link.url, `${where}[${j}].url`) }
  })
}

const CHART_TYPES: readonly ChartType[] = ['bar', 'hbar', 'stacked', 'line', 'area', 'dumbbell', 'diverging']
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
function chartAliases(data: Record<string, unknown>): Record<string, unknown> {
  const nested = isRecord(data.data) ? data.data : undefined
  const xAxis = isRecord(data.xAxis) ? data.xAxis : undefined
  const rawSeries = data.series ?? data.datasets ?? nested?.datasets
  const declared = Array.isArray(rawSeries) ? rawSeries.filter(isRecord) : []
  const rows = Array.isArray(data.data) && data.data.length > 0 && data.data.every(isRecord) ? data.data as Record<string, unknown>[] : undefined
  let labels = data.labels ?? data.categories ?? nested?.labels ?? xAxis?.data
  let series: unknown = Array.isArray(rawSeries)
    ? rawSeries.map((item) => isRecord(item) ? { ...item, name: item.name ?? item.label, values: item.values ?? item.data } : item)
    : rawSeries
  if (labels === undefined && rows) {
    const keys = Object.keys(rows[0])
    const xKey = [data.xKey, data.labelKey, data.categoryKey, xAxis?.dataKey].find((k): k is string => typeof k === 'string')
      ?? keys.find((k) => typeof rows[0][k] === 'string')
    if (xKey) {
      labels = rows.map((row) => row[xKey])
      const keyOf = (item: Record<string, unknown>) => [item.key, item.dataKey].find((k): k is string => typeof k === 'string')
      const picked = declared.length > 0 && declared.every((item) => keyOf(item))
        ? declared.map((item) => ({ key: keyOf(item)!, name: item.name ?? item.label ?? keyOf(item) }))
        : keys.filter((k) => k !== xKey && typeof rows[0][k] === 'number').map((k) => ({ key: k, name: k }))
      series = picked.map(({ key, name }) => ({ name, values: rows.map((row) => row[key]) }))
    }
  }
  return { ...data, labels, series }
}
function parseChartSlider(value: unknown, peak: number): ChartSlider {
  const data = obj(value, 'slider')
  const min = num(data.min, 'slider.min', { min: 0 })
  const max = num(data.max, 'slider.max')
  const initial = num(data.initial, 'slider.initial', { min: 1 })
  if (![min, max, initial].every(Number.isInteger) || max > 1000 || min >= max || initial < min || initial > max) {
    fail('slider 需要 0–1000 的整数范围，且正数 initial 须在范围内')
  }
  if (peak * (max / initial) > 1_000_000_000) fail('slider 最大档位的图表数值不能超过 10 亿')
  return { label: str(data.label, 'slider.label', 40), min, max, initial, totalLabel: optStr(data.totalLabel, 'slider.totalLabel', 40) }
}

function parseChart(input: Record<string, unknown>): ChartBlock {
  const data = chartAliases(input)
  const declared = data.type === undefined ? 'bar' : CHART_TYPES.includes(data.type as ChartType) ? data.type as ChartType : fail(`type 只能是 ${CHART_TYPES.join(' / ')}`)
  const rawSeries = Array.isArray(data.series) ? data.series : []
  const negative = rawSeries.length === 1 && Array.isArray((rawSeries[0] as { values?: unknown })?.values) && ((rawSeries[0] as { values: unknown[] }).values).some((v) => typeof v === 'number' && v < 0)
  const type: ChartType = negative && (declared === 'bar' || declared === 'hbar') ? 'diverging' : declared
  const labels = list(data.labels, 'labels', 1, LIMIT.labels).map((label, i) => str(label, `labels[${i}]`, 40))
  const min = type === 'diverging' ? -Infinity : 0
  const series = list(data.series, 'series', 1, LIMIT.series).map((raw, i) => {
    const item = obj(raw, `series[${i}]`)
    const values = list(item.values, `series[${i}].values`, labels.length, labels.length).map((value, j) => num(value, `series[${i}].values[${j}]`, { min }))
    return { name: str(item.name ?? `系列 ${i + 1}`, `series[${i}].name`, 40), values }
  })
  if (type === 'dumbbell' && series.length !== 2) fail('dumbbell 需要恰好两组数据（之前 / 之后）')
  if (type === 'diverging' && series.length !== 1) fail('diverging 只支持一组数据')
  const max = data.max === undefined ? undefined : typeof data.max === 'number' && Number.isFinite(data.max) && data.max > 0 ? data.max : fail('max 应为正数')
  const peak = type === 'stacked' ? Math.max(...labels.map((_, j) => series.reduce((sum, s) => sum + s.values[j], 0))) : Math.max(...series.flatMap((s) => s.values.map(Math.abs)))
  if (max !== undefined && peak > max) fail('有数值超过 max')
  let slider: ChartSlider | undefined
  if (data.slider !== undefined) {
    if ((type !== 'bar' && type !== 'hbar') || series.length !== 1 || max !== undefined || data.stats !== undefined) {
      fail('slider 仅用于单系列柱状图，不能与 max 或 stats 同时使用')
    }
    slider = parseChartSlider(data.slider, peak)
  }
  const stats = optList(data.stats, 'stats', LIMIT.stats)?.map((raw, i) => {
    const item = obj(raw, `stats[${i}]`)
    return { label: str(item.label, `stats[${i}].label`, 40), value: str(item.value, `stats[${i}].value`, 24), detail: optStr(item.detail, `stats[${i}].detail`, 60) }
  })
  return {
    kind: 'chart', type, labels, series, max, stats, ...(slider ? { slider } : {}),
    title: str(data.title, 'title'),
    subtitle: optStr(data.subtitle, 'subtitle'),
    unit: optStr(data.unit, 'unit', 12),
    source: str(data.source, 'source（数据来源，必填）'),
    note: optStr(data.note, 'note', LIMIT.long),
    sources: sources(data.sources)
  }
}

const TRENDS: readonly Trend[] = ['up', 'down', 'flat']
function parseStats(data: Record<string, unknown>): StatsBlock {
  const items = list(data.items, 'items', 1, 6).map((raw, i) => {
    const item = obj(raw, `items[${i}]`)
    const trend = item.trend === undefined ? undefined : TRENDS.includes(item.trend as Trend) ? item.trend as Trend : fail(`items[${i}].trend 只能是 up / down / flat`)
    const good: 'up' | 'down' | undefined = item.good === undefined ? undefined : item.good === 'up' || item.good === 'down' ? item.good : fail(`items[${i}].good 只能是 up / down`)
    const spark = item.spark === undefined ? undefined : list(item.spark, `items[${i}].spark`, 2, 60).map((v, j) => num(v, `items[${i}].spark[${j}]`))
    let meter: StatsBlock['items'][number]['meter']
    if (item.meter !== undefined) {
      const m = obj(item.meter, `items[${i}].meter`)
      const maxValue = num(m.max, `items[${i}].meter.max`, { min: 0 })
      if (maxValue <= 0) fail(`items[${i}].meter.max 应为正数`)
      meter = { value: Math.min(num(m.value, `items[${i}].meter.value`, { min: 0 }), maxValue), max: maxValue }
    }
    return {
      label: str(item.label, `items[${i}].label`, 40), value: str(item.value, `items[${i}].value`, 24),
      delta: optStr(item.delta, `items[${i}].delta`, 24), trend, good,
      detail: optStr(item.detail ?? item.hint ?? item.note ?? item.description ?? item.sub, `items[${i}].detail`, 80), spark, meter
    }
  })
  return { kind: 'stats', title: optStr(data.title, 'title'), items, source: optStr(data.source, 'source'), sources: sources(data.sources) }
}

function parseCards(data: Record<string, unknown>): CardsBlock {
  const layout = data.layout === undefined || data.layout === 'list' ? 'list' : data.layout === 'grid' ? 'grid' : fail('layout 只能是 list 或 grid')
  const items = list(data.items ?? data.cards, 'items', 1, LIMIT.items).map((raw, i) => {
    const item = obj(raw, `items[${i}]`)
    return {
      title: str(item.title, `items[${i}].title`, 80),
      icon: optStr(item.icon, `items[${i}].icon`, 32),
      badge: optStr(item.badge, `items[${i}].badge`, 24),
      recommended: item.recommended === true ? true : undefined,
      description: optStr(item.description ?? item.desc ?? item.caption ?? item.body ?? item.text ?? item.detail, `items[${i}].description`, LIMIT.long),
      meta: optStr(item.meta ?? item.value, `items[${i}].meta`),
      image: image(item.image, `items[${i}].image`),
      links: links(item.links, `items[${i}].links`)
    }
  })
  if (items.filter((item) => item.recommended).length > 1) fail('最多一个 recommended')
  return { kind: 'cards', title: optStr(data.title, 'title'), layout, items, sources: sources(data.sources) }
}

function parseRecord(data: Record<string, unknown>): RecordBlock {
  const fields = list(data.fields, 'fields', 1, 16).map((raw, i) => {
    const field = obj(raw, `fields[${i}]`)
    return { label: str(field.label, `fields[${i}].label`, 40), value: str(field.value, `fields[${i}].value`, 300), icon: optStr(field.icon, `fields[${i}].icon`, 32) }
  })
  return {
    kind: 'record', title: str(data.title, 'title', 80), subtitle: optStr(data.subtitle, 'subtitle'), badge: optStr(data.badge, 'badge', 24),
    fields, links: links(data.links, 'links'), note: optStr(data.note, 'note', LIMIT.long)
  }
}

const TONES: readonly FlowTone[] = ['ok', 'warn', 'err', 'info']
function parseFlow(data: Record<string, unknown>): FlowBlock {
  const steps = list(data.steps, 'steps', 1, LIMIT.steps).map((raw, i) => {
    const step = obj(raw, `steps[${i}]`)
    return { title: str(step.title, `steps[${i}].title`, 60), detail: optStr(step.detail, `steps[${i}].detail`, 120), icon: optStr(step.icon, `steps[${i}].icon`, 32) }
  })
  const join = data.join === undefined || data.join === 'arrow' ? 'arrow' : data.join === 'plus' ? 'plus' : fail('join 只能是 plus 或 arrow')
  let result: FlowBlock['result']
  if (data.result !== undefined) {
    const raw = obj(data.result, 'result')
    const tone = raw.tone === undefined ? 'info' : TONES.includes(raw.tone as FlowTone) ? raw.tone as FlowTone : fail('result.tone 只能是 ok / warn / err / info')
    result = { tone, text: str(raw.text, 'result.text', 120) }
  }
  return { kind: 'flow', title: optStr(data.title, 'title'), join, steps, result, note: optStr(data.note, 'note', LIMIT.long), sources: sources(data.sources) }
}

function parseSteps(data: Record<string, unknown>): StepsBlock {
  const steps = list(data.steps, 'steps', 2, 10).map((raw, i) => {
    const step = obj(raw, `steps[${i}]`)
    return { title: str(step.title, `steps[${i}].title`, 60), body: str(step.body, `steps[${i}].body`, 800), icon: optStr(step.icon, `steps[${i}].icon`, 32) }
  })
  return { kind: 'steps', title: optStr(data.title, 'title'), loop: data.loop === true, steps }
}

export function parseVisualBlock(lang: VisualDataLang, text: string, { yaml = true }: { yaml?: boolean } = {}): VisualParse {
  let data: unknown
  try { data = JSON.parse(text) } catch {
    const head = text.trimStart()[0]
    try {
      if (!yaml || head === '{' || head === '[') throw new Error('json')
      data = parseSimpleYaml(text)
      if (!data || typeof data !== 'object') throw new Error('yaml')
    } catch { return { ok: false, error: 'JSON 不完整或格式有误' } }
  }
  try {
    const listKey = lang === 'yan-record' ? 'fields' : lang === 'yan-flow' || lang === 'yan-steps' ? 'steps' : lang === 'yan-chart' ? undefined : 'items'
    const root = Array.isArray(data) && listKey ? { [listKey]: data } : obj(data, '整体')
    const block = lang === 'yan-chart' ? parseChart(root)
      : lang === 'yan-stats' ? parseStats(root)
      : lang === 'yan-cards' ? parseCards(root)
      : lang === 'yan-record' ? parseRecord(root)
      : lang === 'yan-flow' ? parseFlow(root)
      : parseSteps(root)
    return { ok: true, block }
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, error: error.message }
    throw error
  }
}

export function niceScale(maxValue: number, unit?: string): { max: number; ticks: number[] } {
  if (unit === '%' && maxValue <= 100 && maxValue > 50) return { max: 100, ticks: [0, 25, 50, 75, 100] }
  const raw = maxValue > 0 ? maxValue : 1
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = [0.2, 0.25, 0.5, 1, 2].map((f) => f * power).find((s) => raw / s <= 5) ?? 2 * power
  const max = Math.ceil(raw / step - 1e-9) * step
  const ticks: number[] = []
  for (let v = 0; v <= max + step / 2; v += step) ticks.push(Number(v.toPrecision(12)))
  return { max, ticks }
}
