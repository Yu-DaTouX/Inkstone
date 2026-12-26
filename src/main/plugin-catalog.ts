import { readBoundedStream } from './net/response-body'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { net } from 'electron'
import { YAN_DIR } from './paths'
import { atomicWriteFile } from './atomic-write'
import {
  BUILTIN_PLUGIN_CATALOG,
  PLUGIN_CATALOG_URL,
  normalizePluginCatalog,
  type PluginCatalogView
} from '../shared/plugin-catalog'
import { verifyCatalogSignature } from './market/catalog-signature'

const CACHE_FILE = join(YAN_DIR, 'plugin-catalog.json')
const FRESH_MS = 6 * 60 * 60_000
const FETCH_TIMEOUT_MS = 15_000
const MAX_BYTES = 256 * 1024

interface CachedCatalog {
  fetchedAt: number
  body: unknown
}

let memory: PluginCatalogView | null = null
let inflight: Promise<PluginCatalogView> | null = null

function catalogUrl(): string {
  const override = process.env.YAN_PLUGIN_CATALOG_URL
  return override && /^https?:\/\//.test(override) ? override : PLUGIN_CATALOG_URL
}

async function readCache(): Promise<PluginCatalogView | null> {
  try {
    const cached = JSON.parse(await readFile(CACHE_FILE, 'utf8')) as Partial<CachedCatalog>
    const catalog = normalizePluginCatalog(cached.body)
    if (!catalog || typeof cached.fetchedAt !== 'number') return null
    return { source: 'cache', updatedAt: catalog.updatedAt, fetchedAt: cached.fetchedAt, plugins: catalog.plugins }
  } catch {
    return null
  }
}

async function writeCache(body: unknown, fetchedAt: number): Promise<void> {
  await atomicWriteFile(CACHE_FILE, JSON.stringify({ fetchedAt, body }))
}

async function fetchRemote(request: typeof fetch): Promise<{ body: unknown; view: PluginCatalogView }> {
  const url = catalogUrl()
  const response = await request(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: 'application/json' },
    cache: 'no-store'
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  if (!response.body) throw new Error('empty response')
  const bytes = await readBoundedStream(response.body, MAX_BYTES)
  if (!bytes) throw new Error('catalog too large')
  const body = JSON.parse(bytes.toString('utf8')) as unknown
  const catalog = normalizePluginCatalog(body)
  if (!catalog) throw new Error('unsupported catalog schema')

  // 尝试拉取同级 .sig 文件做 Ed25519 验签：存在且无效时严格拒绝，404 则标记未签名以保持兼容
  let verified = false
  try {
    const sigRes = await request(`${url}.sig`, {
      signal: AbortSignal.timeout(5_000),
      headers: { accept: 'text/plain' },
      cache: 'no-store'
    })
    if (sigRes.ok && sigRes.body) {
      const sigBytes = await readBoundedStream(sigRes.body, 4096)
      if (!sigBytes) throw new Error('catalog signature too large')
      const check = verifyCatalogSignature({ bytes, updatedAt: catalog.updatedAt, signature: sigBytes.toString('utf8') })
      if (!check.ok) throw new Error(`catalog signature invalid: ${check.reason ?? 'mismatch'}`)
      verified = true
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('catalog signature')) throw error
  }

  const fetchedAt = Date.now()
  return { body, view: { source: 'remote', updatedAt: catalog.updatedAt, fetchedAt, verified, plugins: catalog.plugins } }
}

export function newerCatalog(view: PluginCatalogView): PluginCatalogView {
  return view.updatedAt >= BUILTIN_PLUGIN_CATALOG.updatedAt ? view : BUILTIN_PLUGIN_CATALOG
}

export async function loadPluginCatalog(refresh = false, request: typeof fetch = net.fetch.bind(net) as typeof fetch): Promise<PluginCatalogView> {
  if (!refresh && memory?.fetchedAt && Date.now() - memory.fetchedAt < FRESH_MS) return memory
  if (inflight) return inflight
  inflight = (async () => {
    const cached = await readCache()
    if (!refresh && cached?.fetchedAt && Date.now() - cached.fetchedAt < FRESH_MS) {
      memory = newerCatalog(cached)
      return memory
    }
    try {
      const remote = await fetchRemote(request)
      await writeCache(remote.body, remote.view.fetchedAt ?? Date.now()).catch(() => undefined)
      memory = newerCatalog(remote.view)
      return memory
    } catch (error) {
      console.warn('[plugin-catalog] 远程目录不可用，改用本地副本：', error instanceof Error ? error.message : String(error))
      const local = cached ?? memory
      return local && local.updatedAt >= BUILTIN_PLUGIN_CATALOG.updatedAt ? local : BUILTIN_PLUGIN_CATALOG
    }
  })().finally(() => {
    inflight = null
  })
  return inflight
}
