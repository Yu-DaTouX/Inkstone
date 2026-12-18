import { pick } from './ui-lang'
export const ERR_ABORTED = -3

export interface BrowserLoadFailure {
  code: number
  description: string
  url: string
  proxyReason?: string
}

const PROXY_FAILURE_CODES: Record<string, [number, string]> = {
  'connect-failed': [-102, 'ERR_CONNECTION_REFUSED'],
  'connect-timeout': [-118, 'ERR_CONNECTION_TIMED_OUT'],
  'upstream-timeout': [-118, 'ERR_CONNECTION_TIMED_OUT'],
  'upstream-unavailable': [-130, 'ERR_PROXY_CONNECTION_FAILED'],
  'upstream-failed': [-130, 'ERR_PROXY_CONNECTION_FAILED']
}

export function proxyLoadFailure(reason: string, url: string): BrowserLoadFailure {
  const [code, description] = PROXY_FAILURE_CODES[reason] ?? [-2, 'ERR_FAILED']
  return { code, description, url, proxyReason: reason }
}

export function shouldSurfaceLoadError(errorCode: number, isMainFrame: boolean): boolean {
  if (!isMainFrame) return false
  return errorCode !== ERR_ABORTED
}

export interface SearchEnginePreset {
  id: string
  name: string
  template: string
}

export const SEARCH_ENGINE_PRESETS: readonly SearchEnginePreset[] = [
  { id: 'bing', name: 'Bing', template: 'https://www.bing.com/search?q=%s' },
  { id: 'google', name: 'Google', template: 'https://www.google.com/search?q=%s' },
  { id: 'baidu', name: pick('百度', 'Baidu'), template: 'https://www.baidu.com/s?wd=%s' },
  { id: 'duckduckgo', name: 'DuckDuckGo', template: 'https://duckduckgo.com/?q=%s' }
]

export const DEFAULT_SEARCH_ENGINE = 'bing'
const SEARCH_TEMPLATE_MAX = 512

export function isSearchTemplate(value: string): boolean {
  if (value.length > SEARCH_TEMPLATE_MAX || !value.includes('%s')) return false
  try {
    const url = new URL(value.replace(/%s/g, 'q'))
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

export function normalizeSearchEngine(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed === DEFAULT_SEARCH_ENGINE) return undefined
  if (SEARCH_ENGINE_PRESETS.some((preset) => preset.id === trimmed)) return trimmed
  return isSearchTemplate(trimmed) ? trimmed : undefined
}

export const BROWSER_ZOOM_LEVELS: readonly number[] = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5]

export function normalizeBrowserZoom(value: unknown): number | undefined {
  return typeof value === 'number' && value !== 1 && BROWSER_ZOOM_LEVELS.includes(value) ? value : undefined
}

export function searchEnginePreset(setting: string | undefined): SearchEnginePreset | undefined {
  const id = setting || DEFAULT_SEARCH_ENGINE
  return SEARCH_ENGINE_PRESETS.find((preset) => preset.id === id)
}

export function searchTemplateFor(setting: string | undefined): string {
  const preset = searchEnginePreset(setting)
  if (preset) return preset.template
  return setting && isSearchTemplate(setting) ? setting : SEARCH_ENGINE_PRESETS[0].template
}

export function searchUrl(query: string, setting?: string): string {
  return searchTemplateFor(setting).replace(/%s/g, encodeURIComponent(query))
}

const LOCAL_ADDRESS = /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[\da-f:]+\])(?::\d+)?(?:[/?#]|$)/i
const HOST_ADDRESS = /^[^\s/?#]+\.[a-z\d-]{2,}\.?(?::\d+)?(?:[/?#]|$)/i

export function addressTarget(raw: string, searchEngine?: string): string {
  const value = raw.trim()
  if (!value) return ''
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value) || /^about:/i.test(value)) return value
  if (/\s/.test(value)) return searchUrl(value, searchEngine)
  if (LOCAL_ADDRESS.test(value)) return `http://${value}`
  if (HOST_ADDRESS.test(value)) return `https://${value}`
  return searchUrl(value, searchEngine)
}

export function isBlankAddress(url: string | undefined): boolean {
  return !url || url === 'about:blank'
}

export function addressField(shownUrl: string, memory: AddressMemory, tabId: string | null, typed: string | null) {
  return { draft: typed ?? addressShown(shownUrl, memory, tabId), dirty: typed !== null }
}

export interface RequestedAddress {
  tabId: string | null
  url: string
}

export interface AddressMemory {
  requested: RequestedAddress | null
  restored: RequestedAddress | null
}

export interface AddressView {
  loading: boolean
  shownUrl: string
  tabId: string | null
  failed: boolean
}

export function nextAddressMemory(memory: AddressMemory, view: AddressView): AddressMemory {
  if (view.loading) return { requested: view.shownUrl ? { tabId: view.tabId, url: view.shownUrl } : null, restored: null }
  const restored = view.shownUrl || view.failed || memory.restored?.tabId !== view.tabId ? null : memory.restored
  const requested = memory.requested
  if (!requested || requested.tabId !== view.tabId || view.failed) return { requested: null, restored }
  if (view.shownUrl) return { requested: view.shownUrl === requested.url ? requested : null, restored }
  return { requested: null, restored: requested }
}

export function addressShown(shownUrl: string, memory: AddressMemory, tabId: string | null): string {
  if (shownUrl) return shownUrl
  return memory.restored && memory.restored.tabId === tabId ? memory.restored.url : ''
}

export function failureUrl(validatedUrl: string | undefined | null, fallback: string): string {
  const value = (validatedUrl ?? '').trim()
  return value || fallback
}
