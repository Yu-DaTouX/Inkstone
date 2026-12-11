import { encodedSiteIcon } from '../search/site-icon'

export interface FaviconResponse {
  ok: boolean
  contentType: string
  body: Uint8Array
}

export type FaviconFetch = (url: string, signal: AbortSignal) => Promise<FaviconResponse>

export interface TabFaviconDeps {
  png(bytes: Uint8Array): Promise<string | null>
}

const MAX_BYTES = 256 * 1024
// The data URL rides along in every browser-state push, so keep the inline (ICO/SVG) form small.
const MAX_INLINE_BYTES = 64 * 1024
const MAX_CANDIDATES = 4
const CACHE_LIMIT = 128
const FETCH_TIMEOUT_MS = 8000

export function tabFaviconCandidates(declared: readonly string[], pageUrl: string): string[] {
  const out: string[] = []
  for (const raw of declared) {
    if (typeof raw !== 'string') continue
    if (/^data:image\//i.test(raw)) {
      out.push(raw)
      continue
    }
    try {
      const url = new URL(raw)
      if (url.protocol === 'http:' || url.protocol === 'https:') out.push(url.href)
    } catch {}
  }
  try {
    const page = new URL(pageUrl)
    if (page.protocol === 'http:' || page.protocol === 'https:') out.push(new URL('/favicon.ico', page.origin).href)
  } catch {}
  return [...new Set(out)].slice(0, MAX_CANDIDATES)
}

export function decodeImageDataUrl(url: string): FaviconResponse | null {
  const match = /^data:(image\/[\w.+-]+)((?:;[\w-]+=[^;,]*)*)(;base64)?,(.*)$/is.exec(url)
  if (!match) return null
  try {
    const body = match[3] ? Buffer.from(match[4], 'base64') : Buffer.from(decodeURIComponent(match[4]), 'utf8')
    return { ok: true, contentType: match[1].toLowerCase(), body }
  } catch {
    return null
  }
}

export async function faviconDataUrl(response: FaviconResponse, deps: TabFaviconDeps): Promise<string | null> {
  if (!response.ok || response.body.length === 0 || response.body.length > MAX_BYTES) return null
  if (/text\/|application\/(?:json|xml|javascript)/i.test(response.contentType)) return null
  const inline = response.body.length <= MAX_INLINE_BYTES ? encodedSiteIcon(response.body, response.contentType) : null
  return inline ?? await deps.png(response.body)
}

export function createTabFaviconLoader(deps: TabFaviconDeps): (candidates: readonly string[], fetch: FaviconFetch, signal?: AbortSignal) => Promise<string | null> {
  const cache = new Map<string, string>()
  const pending = new Map<string, Promise<string | null>>()

  const remember = (url: string, data: string): void => {
    cache.delete(url)
    cache.set(url, data)
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
  }

  const one = (url: string, fetch: FaviconFetch, signal: AbortSignal): Promise<string | null> => {
    const cached = cache.get(url)
    if (cached) {
      remember(url, cached)
      return Promise.resolve(cached)
    }
    const existing = pending.get(url)
    if (existing) return existing
    const request = (async () => {
      const inline = url.startsWith('data:') ? decodeImageDataUrl(url) : null
      const response = inline ?? (url.startsWith('data:') ? null : await fetch(url, AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)])))
      return response ? await faviconDataUrl(response, deps) : null
    })().then((data) => {
      if (data) remember(url, data)
      return data
    }, () => null).finally(() => pending.delete(url))
    pending.set(url, request)
    return request
  }

  return async (candidates, fetch, signal = new AbortController().signal) => {
    for (const url of candidates.slice(0, MAX_CANDIDATES)) {
      if (signal.aborted) return null
      const data = await one(url, fetch, signal)
      if (data) return data
    }
    return null
  }
}
