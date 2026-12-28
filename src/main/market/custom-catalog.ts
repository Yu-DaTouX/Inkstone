import { readBoundedStream } from '../net/response-body'
import { assessPiPackageMeta } from '../../shared/pi-package-compat'
import type { MarketCategory, MarketCustomCatalogSource, MarketItem } from '../../shared/market'
import { pick } from '../../shared/ui-lang'

const FETCH_TIMEOUT_MS = 12_000
const MAX_BYTES = 256 * 1024
const MAX_ENTRIES = 60
const CATEGORIES = new Set<Exclude<MarketCategory, 'all'>>(['coding', 'creative', 'productivity', 'proxy', 'integration', 'fun'])

function shortText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/\s+/g, ' ').trim()
  return text ? Array.from(text).slice(0, max).join('') : undefined
}

function safeHttps(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 400) return undefined
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : undefined
  } catch {
    return undefined
  }
}

export function parseCustomCatalogBody(body: unknown, source: MarketCustomCatalogSource): MarketItem[] {
  if (!body || typeof body !== 'object') return []
  const raw = body as { plugins?: unknown; items?: unknown }
  const list = Array.isArray(raw.plugins) ? raw.plugins : Array.isArray(raw.items) ? raw.items : []
  const out: MarketItem[] = []
  const seen = new Set<string>()

  for (const item of list.slice(0, MAX_ENTRIES)) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const rawId = shortText(entry.id, 64)
    const name = shortText(entry.name, 80)
    const desc = shortText(entry.desc ?? entry.description, 400)
    if (!rawId || !name || !desc) continue
    const id = `custom:${source.id}:${rawId}`
    if (seen.has(id)) continue
    seen.add(id)

    const category = typeof entry.category === 'string' && CATEGORIES.has(entry.category as Exclude<MarketCategory, 'all'>)
      ? entry.category as Exclude<MarketCategory, 'all'>
      : 'productivity'
    const tags = Array.isArray(entry.tags)
      ? entry.tags.map((tag) => shortText(tag, 32)).filter((tag): tag is string => !!tag).slice(0, 8)
      : []
    const version = shortText(entry.version, 40) ?? ''
    const url = safeHttps(entry.url ?? entry.homepage)
    const publisher = shortText(entry.publisher, 80) ?? source.label
    const risk = shortText(entry.risk, 200)

    const npmSource = typeof entry.source === 'string' && /^(?:npm:|git:|https?:\/\/|ssh:\/\/)/.test(entry.source.trim())
      ? entry.source.trim()
      : undefined
    const mcp = entry.mcp && typeof entry.mcp === 'object' ? entry.mcp as Record<string, unknown> : null

    if (entry.kind === 'pi-package' && npmSource) {
      out.push({
        id,
        kind: 'pi-package',
        origin: 'custom-catalog',
        trust: 'community',
        category,
        name,
        version,
        desc,
        ...(risk ? { risk } : {}),
        publisher,
        ...(url ? { url } : {}),
        tags,
        compat: assessPiPackageMeta({ name, description: desc, keywords: tags }),
        installed: false,
        actionTarget: { type: 'pi-package', source: npmSource }
      })
      continue
    }

    if (entry.kind === 'mcp' && mcp) {
      const mcpName = shortText(mcp.name, 64) ?? rawId
      const mcpUrl = safeHttps(mcp.url)
      const mcpCmd = shortText(mcp.command, 200)
      const mcpArgs = Array.isArray(mcp.args) ? mcp.args.filter((v): v is string => typeof v === 'string' && v.length <= 240).slice(0, 32) : undefined
      if (mcpUrl || mcpCmd) {
        out.push({
          id,
          kind: 'mcp',
          origin: 'custom-catalog',
          trust: 'community',
          category,
          name,
          version,
          desc,
          ...(risk ? { risk } : {}),
          publisher,
          ...(url ? { url } : {}),
          tags,
          installed: false,
          actionTarget: {
            type: 'mcp',
            spec: {
              name: mcpName,
              transport: mcpUrl ? 'http' : 'stdio',
              ...(mcpUrl ? { url: mcpUrl } : {}),
              ...(mcpCmd ? { command: mcpCmd } : {}),
              ...(mcpArgs ? { args: mcpArgs } : {})
            }
          }
        })
        continue
      }
    }

    if (url) {
      out.push({
        id,
        kind: 'export',
        origin: 'custom-catalog',
        trust: 'community',
        category,
        name,
        version,
        desc,
        ...(risk ? { risk } : {}),
        publisher,
        url,
        tags,
        installed: false,
        actionTarget: { type: 'external-link', url }
      })
    }
  }

  return out
}

export async function fetchCustomCatalog(
  source: MarketCustomCatalogSource,
  request: typeof fetch = fetch
): Promise<{ items: MarketItem[]; error?: string }> {
  const safeUrl = safeHttps(source.url)
  if (!safeUrl) return { items: [], error: pick('只支持不含凭证的 HTTPS 目录地址', 'Only HTTPS catalog URLs without credentials are supported') }
  try {
    const response = await request(safeUrl, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'error',
      headers: { accept: 'application/json' },
      cache: 'no-store'
    })
    if (!response.ok) return { items: [], error: `HTTP ${response.status}` }
    if (!response.body) return { items: [], error: pick('目录响应为空', 'The catalog response is empty') }
    const bytes = await readBoundedStream(response.body, MAX_BYTES)
    if (!bytes) return { items: [], error: pick('目录文件过大（超过 256 KB）', 'The catalog file is too large (over 256 KB)') }
    const parsed = JSON.parse(bytes.toString('utf8')) as unknown
    return { items: parseCustomCatalogBody(parsed, source) }
  } catch (error) {
    return { items: [], error: error instanceof Error ? error.message : String(error) }
  }
}
