import { pick } from './ui-lang'
import { cleanModelCost, hasExecutablePrefix, readModelCost } from '../../resources/pi-extensions/model-catalog.mjs'

export { catalogKey, cleanModelCost, describeDiscoveredModels, hasExecutablePrefix, parseModelEntries, readModelCost } from '../../resources/pi-extensions/model-catalog.mjs'
export const PI_API_IDS = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
  'google-vertex',
  'azure-openai-responses',
  'mistral-conversations',
  'bedrock-converse-stream',
  'openai-codex-responses',
  'openrouter-images',
  'pi-messages'
] as const

export function sameBaseUrl(a: string, b: string): boolean {
  return a.trim().replace(/\/+$/, '').toLowerCase() === b.trim().replace(/\/+$/, '').toLowerCase()
}

export const CUSTOM_API_CHOICES = [
  { id: 'openai-completions', label: 'OpenAI Chat Completions' },
  { id: 'openai-responses', label: 'OpenAI Responses' },
  { id: 'anthropic-messages', label: 'Anthropic Messages' },
  { id: 'google-generative-ai', label: 'Google Generative AI' },
  { id: 'mistral-conversations', label: 'Mistral Conversations' }
] as const

export type CustomApiId = (typeof CUSTOM_API_CHOICES)[number]['id']

export interface CustomProviderModel {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  reasoning?: boolean
  input?: Array<'text' | 'image'>
  api?: CustomApiId
  baseUrl?: string
  thinkingLevelMap?: Record<string, string | null>
  cost?: ModelCost
}

export interface ModelCost {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export function isFreeModelId(id: string | undefined): boolean {
  return !!id && /[:/_-]free$/i.test(id.trim())
}

export function explicitFreeCost(raw: { id?: unknown; cost?: unknown }): ModelCost | undefined {
  const cost = readModelCost(raw.cost)
  if (!cost || cost.input > 0 || cost.output > 0) return undefined
  const id = typeof raw.id === 'string' ? raw.id : undefined
  if (isFreeModelId(id)) return { ...cost, input: 0, output: 0 }
  return undefined
}

const THINKING_LEVEL_KEYS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

function cleanThinkingLevelMap(value: unknown): Record<string, string | null> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string | null> = {}
  for (const key of THINKING_LEVEL_KEYS) {
    const v = (value as Record<string, unknown>)[key]
    if (v === null) out[key] = null
    else if (typeof v === 'string' && v.trim() && !hasExecutablePrefix(v)) out[key] = v
  }
  return Object.keys(out).length ? out : undefined
}

function isCustomApiId(value: unknown): value is CustomApiId {
  return CUSTOM_API_CHOICES.some((choice) => choice.id === value)
}

export interface CustomProviderView {
  id: string
  api: string
  baseUrl: string
  models: CustomProviderModel[]
  hasApiKey: boolean
}

export interface CustomProviderInput {
  id: string
  api: string
  baseUrl: string
  models: CustomProviderModel[]
  apiKey?: string
  confirmShrink?: boolean
}

export interface ModelsShrink {
  provider: string
  before: number
  after: number
}

export const CUSTOM_PROVIDER_PREFIX = 'yan-'

export function isYanProviderId(value: unknown): value is string {
  return typeof value === 'string' && /^yan-[a-z0-9][a-z0-9-]*$/.test(value)
}

export function validateBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return pick('Base URL 不能为空', 'Base URL is required')
  const raw = value.trim()
  if (hasExecutablePrefix(raw)) return pick('Base URL 不能以 ! 开头（可执行字符串不允许写盘）', 'Base URL cannot start with ! (executable strings are not written to disk)')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return pick('Base URL 不是合法地址', 'Base URL is not a valid address')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return pick('Base URL 只支持 http / https', 'Base URL must be http / https')
  if (url.username || url.password) return pick('Base URL 不要内嵌账号密码，请把密钥填在 API Key 栏', 'Base URL must not embed credentials; put the key in the API Key field')
  return null
}

export interface ValidateResult {
  ok: boolean
  errors: string[]
  value?: CustomProviderInput
}

export function validateCustomProvider(input: Partial<CustomProviderInput>): ValidateResult {
  const errors: string[] = []
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (!isYanProviderId(id)) {
    errors.push(pick(`Provider ID 必须形如 ${CUSTOM_PROVIDER_PREFIX}xxx（小写字母、数字、连字符）`, `Provider ID must look like ${CUSTOM_PROVIDER_PREFIX}xxx (lowercase letters, digits, hyphens)`))
  }
  const api = typeof input.api === 'string' ? input.api : ''
  if (!CUSTOM_API_CHOICES.some((choice) => choice.id === api)) {
    errors.push(pick('请选择一个受支持的协议', 'Choose a supported protocol'))
  }
  const urlError = validateBaseUrl(input.baseUrl)
  if (urlError) errors.push(urlError)

  const models = Array.isArray(input.models) ? input.models : []
  const cleaned: CustomProviderModel[] = []
  const seen = new Set<string>()
  for (const raw of models) {
    const modelId = typeof raw?.id === 'string' ? raw.id.trim() : ''
    if (!modelId) {
      errors.push(pick('模型 ID 不能为空', 'Model ID is required'))
      continue
    }
    if (hasExecutablePrefix(modelId)) {
      errors.push(pick(`模型 ID「${modelId}」不能以 ! 开头`, `Model ID "${modelId}" cannot start with !`))
      continue
    }
    if (seen.has(modelId)) {
      errors.push(pick(`模型 ID 重复：${modelId}`, `Duplicate model ID: ${modelId}`))
      continue
    }
    seen.add(modelId)
    const next: CustomProviderModel = { id: modelId }
    if (typeof raw.name === 'string' && raw.name.trim()) next.name = raw.name.trim()
    for (const key of ['contextWindow', 'maxTokens'] as const) {
      const value = raw[key]
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) next[key] = Math.round(value)
    }
    if (raw.reasoning === true) next.reasoning = true
    if (Array.isArray(raw.input)) {
      const kinds = raw.input.filter((kind): kind is 'text' | 'image' => kind === 'text' || kind === 'image')
      if (kinds.length) next.input = [...new Set(kinds)]
    }
    if (raw.api !== undefined) {
      if (isCustomApiId(raw.api)) next.api = raw.api
      else errors.push(pick(`模型「${modelId}」的协议不受支持`, `Protocol of model "${modelId}" is not supported`))
    }
    if (raw.baseUrl !== undefined) {
      const modelUrlError = validateBaseUrl(raw.baseUrl)
      if (modelUrlError) errors.push(pick(`模型「${modelId}」：${modelUrlError}`, `Model "${modelId}": ${modelUrlError}`))
      else next.baseUrl = String(raw.baseUrl).trim()
    }
    if (next.reasoning) {
      const map = cleanThinkingLevelMap(raw.thinkingLevelMap)
      if (map) next.thinkingLevelMap = map
    }
    const cost = cleanModelCost(raw.cost)
    if (cost) next.cost = cost
    cleaned.push(next)
  }
  if (!cleaned.length) errors.push(pick('至少要有一个模型', 'At least one model is required'))
  if (typeof input.apiKey === 'string' && hasExecutablePrefix(input.apiKey)) {
    errors.push(pick('API Key 不能是 ! 开头的可执行字符串', 'API key cannot be an executable string starting with !'))
  }

  if (errors.length) return { ok: false, errors }
  const value: CustomProviderInput = { id, api, baseUrl: String(input.baseUrl).trim(), models: cleaned }
  if (typeof input.apiKey === 'string' && input.apiKey.trim()) value.apiKey = input.apiKey.trim()
  return { ok: true, errors: [], value }
}

type Json = Record<string, unknown>

function readModel(m: Json): CustomProviderModel {
  const model: CustomProviderModel = { id: typeof m.id === 'string' ? m.id : '' }
  if (typeof m.name === 'string') model.name = m.name
  if (typeof m.contextWindow === 'number') model.contextWindow = m.contextWindow
  if (typeof m.maxTokens === 'number') model.maxTokens = m.maxTokens
  if (m.reasoning === true) model.reasoning = true
  if (Array.isArray(m.input)) {
    model.input = m.input.filter((k): k is 'text' | 'image' => k === 'text' || k === 'image')
  }
  if (isCustomApiId(m.api)) model.api = m.api
  if (typeof m.baseUrl === 'string' && m.baseUrl) model.baseUrl = m.baseUrl
  const map = m.reasoning === true ? cleanThinkingLevelMap(m.thinkingLevelMap) : undefined
  if (map) model.thinkingLevelMap = map
  const cost = cleanModelCost(m.cost)
  if (cost) model.cost = cost
  return model
}

export function readCustomProviders(modelsJson: unknown): CustomProviderView[] {
  const providers = (modelsJson as Json | undefined)?.providers
  if (!providers || typeof providers !== 'object') return []
  const out: CustomProviderView[] = []
  for (const [id, raw] of Object.entries(providers as Json)) {
    if (!isYanProviderId(id)) continue
    const entry = (raw ?? {}) as Json
    const models = Array.isArray(entry.models) ? entry.models : []
    out.push({
      id,
      api: typeof entry.api === 'string' ? entry.api : '',
      baseUrl: typeof entry.baseUrl === 'string' ? entry.baseUrl : '',
      models: models
        .filter((m): m is Json => !!m && typeof m === 'object')
        .map(readModel)
        .filter((m) => m.id),
      hasApiKey: typeof entry.apiKey === 'string' && entry.apiKey.length > 0
    })
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

export function mergeCustomProviders(
  modelsJson: unknown,
  updates: CustomProviderInput[],
  removals: string[] = []
): { next: Json; changed: boolean } {
  const base: Json = modelsJson && typeof modelsJson === 'object' ? { ...(modelsJson as Json) } : {}
  const providers: Json = base.providers && typeof base.providers === 'object' ? { ...(base.providers as Json) } : {}
  let changed = false

  for (const id of removals) {
    if (!isYanProviderId(id)) continue
    if (id in providers) {
      delete providers[id]
      changed = true
    }
  }

  for (const update of updates) {
    if (!isYanProviderId(update.id)) continue
    const previous = (providers[update.id] ?? {}) as Json
    const entry: Json = { ...previous, api: update.api, baseUrl: update.baseUrl }
    const previousModels = Array.isArray(previous.models) ? (previous.models as unknown[]).filter((m): m is Json => !!m && typeof m === 'object') : []
    entry.models = update.models.map((model) => {
      const prior = previousModels.find((item) => item.id === model.id)
      if (!prior) return model
      const merged: Json = { ...prior }
      // 只清界面读得出、用户能看到的字段；手写的其他值界面没显示过，不能当成被清空
      for (const key of Object.keys(readModel(prior))) if (!(key in model)) delete merged[key]
      return { ...merged, ...model }
    })
    const sameHost = typeof previous.baseUrl === 'string' && sameBaseUrl(previous.baseUrl, update.baseUrl)
    if (update.apiKey) entry.apiKey = update.apiKey
    else if (typeof previous.apiKey === 'string' && sameHost) entry.apiKey = previous.apiKey
    else delete entry.apiKey
    providers[update.id] = entry
    changed = true
  }

  if (!changed) return { next: base, changed: false }
  base.providers = providers
  return { next: base, changed: true }
}

function providerModelCounts(json: unknown): Map<string, number> {
  const counts = new Map<string, number>()
  const providers = json && typeof json === 'object' ? (json as Json).providers : undefined
  if (!providers || typeof providers !== 'object') return counts
  for (const [id, entry] of Object.entries(providers as Json)) {
    const models = entry && typeof entry === 'object' ? (entry as Json).models : undefined
    counts.set(id, Array.isArray(models) ? models.length : 0)
  }
  return counts
}

export function modelsWriteRisk(before: unknown, next: unknown, removals: readonly string[] = []): { dropped: string[]; shrink: ModelsShrink[] } {
  const prior = providerModelCounts(before)
  const after = providerModelCounts(next)
  const dropped: string[] = []
  const shrink: ModelsShrink[] = []
  for (const [id, count] of prior) {
    if (!after.has(id)) {
      if (!removals.includes(id)) dropped.push(id)
      continue
    }
    const now = after.get(id) ?? 0
    if (count >= 3 && now * 2 <= count) shrink.push({ provider: id, before: count, after: now })
  }
  return { dropped, shrink }
}

export type CustomProviderTestMode = 'endpoint' | 'billable'

export interface CustomProviderTestResult {
  ok: boolean
  mode: CustomProviderTestMode
  ms: number
  message: string
  text?: string
}

export interface DiscoveredModel {
  id: string
  name?: string
  contextWindow?: number
  endpoints?: string[]
  reasoning?: boolean
  image?: boolean
}

export interface PiCatalogEntry {
  provider: string
  api: string
  reasoning: boolean
  input?: Array<'text' | 'image'>
  contextWindow?: number
  maxTokens?: number
  thinkingLevelMap?: Record<string, string | null>
  cost?: ModelCost
}

export type PiModelCatalog = Record<string, PiCatalogEntry>

export interface LocalModelServer {
  kind: 'ollama' | 'lmstudio' | 'openai' | 'sdwebui'
  purpose: 'chat' | 'image'
  name: string
  baseUrl: string
  models: string[]
  suggestedId?: string
  running: boolean
  installDir?: string
}

export interface LocalLauncherModelView {
  id: string
  name?: string
  command: string
  contextWindow?: number
  maxTokens?: number
  reasoning?: boolean
  input?: Array<'text' | 'image'>
}

export interface LocalLauncherView {
  provider: string
  name: string
  baseUrl: string
  command: string
  stopCommand: string
  idleUnload: boolean
  models: LocalLauncherModelView[]
}

export interface LocalLauncherInput {
  command?: string
  stopCommand?: string
  idleUnload?: boolean
  modelId?: string
  modelCommand?: string
}

export interface LocalModelInput {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  reasoning?: boolean
  input?: Array<'text' | 'image'>
  command?: string
}

export interface LocalLauncherSaveResult {
  launchers: LocalLauncherView[]
  warning?: string
}

export interface LocalLauncherDetectResult {
  ok: boolean
  command?: string
  models?: DiscoveredModel[]
  message: string
}

export interface CustomProviderDiscoverResult {
  ok: boolean
  models: string[]
  entries?: CustomProviderModel[]
  message: string
}

export interface CustomProviderSyncResult {
  ok: boolean
  added: string[]
  message: string
}

// 自动/一键同步只追加端点新出现的模型：中转站的列表常时多时少，删除或覆盖会丢掉用户手填和调过的条目。
export function newDiscoveredModels(current: readonly CustomProviderModel[], discovered: readonly CustomProviderModel[]): CustomProviderModel[] {
  const seen = new Set(current.map((model) => model.id.trim()))
  const out: CustomProviderModel[] = []
  for (const model of discovered) {
    const id = typeof model?.id === 'string' ? model.id.trim() : ''
    if (!id || seen.has(id) || hasExecutablePrefix(id)) continue
    seen.add(id)
    out.push({ ...model, id })
  }
  return out
}
