import { useEffect, useState } from 'react'
import type { MarketItem } from '../../../../shared/market'

const BRAND_RULES: ReadonlyArray<{ match: RegExp; site: string; tone: number }> = [
  { match: /\bchrome(?:-devtools)?\b/i, site: 'https://www.google.com/chrome/', tone: 0 },
  { match: /\bgmail\b/i, site: 'https://mail.google.com/', tone: 4 },
  { match: /\bgoogle[\s-]*calendar\b/i, site: 'https://calendar.google.com/', tone: 0 },
  { match: /\bgoogle[\s-]*drive\b|\bgdrive\b/i, site: 'https://drive.google.com/', tone: 1 },
  { match: /\bgoogle[\s-]*(?:docs|sheets|slides|workspace|cloud)\b/i, site: 'https://www.google.com/', tone: 0 },
  { match: /\bfeishu\b|\blark\b|飞书/i, site: 'https://www.feishu.cn/', tone: 0 },
  { match: /\bplaywright\b/i, site: 'https://playwright.dev/', tone: 1 },
  { match: /\bnotion\b/i, site: 'https://www.notion.so/', tone: 5 },
  { match: /\blinear\b/i, site: 'https://linear.app/', tone: 5 },
  { match: /\bfigma\b/i, site: 'https://www.figma.com/', tone: 4 },
  { match: /\bslack\b/i, site: 'https://slack.com/', tone: 2 },
  { match: /\bcanva\b/i, site: 'https://www.canva.com/', tone: 0 },
  { match: /\bairtable\b/i, site: 'https://www.airtable.com/', tone: 2 },
  { match: /\btodoist\b/i, site: 'https://todoist.com/', tone: 4 },
  { match: /\batlassian\b|\bjira\b|\bconfluence\b/i, site: 'https://www.atlassian.com/', tone: 0 },
  { match: /\bcontext7\b|\bupstash\b/i, site: 'https://context7.com/', tone: 1 },
  { match: /\bpostgres(?:ql)?\b/i, site: 'https://www.postgresql.org/', tone: 0 },
  { match: /\bsupabase\b/i, site: 'https://supabase.com/', tone: 1 },
  { match: /\bsqlite\b/i, site: 'https://www.sqlite.org/', tone: 0 },
  { match: /\bredis\b/i, site: 'https://redis.io/', tone: 4 },
  { match: /\bmongodb\b/i, site: 'https://www.mongodb.com/', tone: 1 },
  { match: /\bneon\b/i, site: 'https://neon.tech/', tone: 1 },
  { match: /\bdeepwiki\b/i, site: 'https://deepwiki.com/', tone: 5 },
  { match: /\bgitlab\b/i, site: 'https://gitlab.com/', tone: 2 },
  { match: /\bcloudflare\b/i, site: 'https://www.cloudflare.com/', tone: 2 },
  { match: /\bstripe\b/i, site: 'https://stripe.com/', tone: 5 },
  { match: /\bsentry\b/i, site: 'https://sentry.io/', tone: 4 },
  { match: /\bvercel\b/i, site: 'https://vercel.com/', tone: 5 },
  { match: /\banthropics?\b|\bclaude\b/i, site: 'https://www.anthropic.com/', tone: 2 },
  { match: /\bopenai\b|\bcodex\b/i, site: 'https://openai.com/', tone: 1 },
  { match: /\bmarkitdown\b|\bmicrosoft\b|\bazure\b/i, site: 'https://www.microsoft.com/', tone: 0 },
  { match: /\bcomfyui\b/i, site: 'https://www.comfy.org/', tone: 0 },
  { match: /\bminecraft\b|\bfabric\b/i, site: 'https://www.minecraft.net/', tone: 1 },
  { match: /\bobsidian\b/i, site: 'https://obsidian.md/', tone: 5 },
  { match: /\bdocker\b/i, site: 'https://www.docker.com/', tone: 0 },
  { match: /\bbrave\b/i, site: 'https://brave.com/', tone: 2 },
  { match: /\bfirecrawl\b/i, site: 'https://www.firecrawl.dev/', tone: 2 },
  { match: /\btavily\b/i, site: 'https://tavily.com/', tone: 0 },
  { match: /\bexa\b/i, site: 'https://exa.ai/', tone: 0 },
  { match: /\bcomposio\b/i, site: 'https://composio.dev/', tone: 5 },
  { match: /\bgithub\b/i, site: 'https://github.com/', tone: 5 },
  { match: /\bmodelcontextprotocol\b|\bsequential[\s-]*thinking\b|\bfilesystem\b|\bfetch\b|\bmemory\b/i, site: 'https://modelcontextprotocol.io/', tone: 5 }
]

const iconCache = new Map<string, string | null>()
const inflight = new Map<string, Promise<string | null>>()

function hashTone(text: string): number {
  let h = 0
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
  return Math.abs(h) % 6
}

export function resolveBrandIconTarget(item: MarketItem): { siteUrl: string | null; tone: number; isInkstoneNative: boolean } {
  const id = item.id.toLowerCase()
  if (id === 'official:voice-input' || id === 'official:hermes-inkstone') {
    return { siteUrl: null, tone: 0, isInkstoneNative: true }
  }
  const cleanId = item.id.replace(/^[a-z-]+:/i, '')
  const haystack = `${cleanId} ${item.name} ${item.publisher ?? ''} ${item.tags.join(' ')}`
  for (const rule of BRAND_RULES) {
    if (rule.match.test(haystack)) {
      return { siteUrl: rule.site, tone: rule.tone, isInkstoneNative: false }
    }
  }
  if (item.url) {
    try {
      const parsed = new URL(item.url)
      if (parsed.protocol === 'https:') {
        // 如果是独立产品官网（非 github.com / npmjs.com 托管页），直接取该产品站点图标
        const host = parsed.hostname.toLowerCase()
        if (host !== 'github.com' && host !== 'www.npmjs.com' && host !== 'npmjs.com') {
          return { siteUrl: `${parsed.origin}/`, tone: hashTone(host), isInkstoneNative: false }
        }
        if (host === 'github.com') {
          return { siteUrl: 'https://github.com/', tone: hashTone(item.name), isInkstoneNative: false }
        }
        if (host === 'www.npmjs.com' || host === 'npmjs.com') {
          return { siteUrl: 'https://www.npmjs.com/', tone: 4, isInkstoneNative: false }
        }
      }
    } catch {}
  }
  if (item.kind === 'pi-package') return { siteUrl: 'https://www.npmjs.com/', tone: 4, isInkstoneNative: false }
  if (item.kind === 'mcp') return { siteUrl: 'https://modelcontextprotocol.io/', tone: 5, isInkstoneNative: false }
  return { siteUrl: null, tone: hashTone(item.name), isInkstoneNative: false }
}

async function fetchBrandIcon(siteUrl: string): Promise<string | null> {
  if (iconCache.has(siteUrl)) return iconCache.get(siteUrl) ?? null
  const existing = inflight.get(siteUrl)
  if (existing) return existing
  const task = window.yan.searchOps
    .siteIcon(siteUrl)
    .then((dataUrl) => {
      const result = typeof dataUrl === 'string' && dataUrl.startsWith('data:image/') ? dataUrl : null
      iconCache.set(siteUrl, result)
      return result
    })
    .catch(() => {
      iconCache.set(siteUrl, null)
      return null
    })
    .finally(() => {
      inflight.delete(siteUrl)
    })
  inflight.set(siteUrl, task)
  return task
}

export function useMarketBrandIcon(item: MarketItem): { src: string | null; tone: number; isInkstoneNative: boolean } {
  const { siteUrl, tone, isInkstoneNative } = resolveBrandIconTarget(item)
  const [src, setSrc] = useState<string | null>(() => (siteUrl ? (iconCache.get(siteUrl) ?? null) : null))

  useEffect(() => {
    if (!siteUrl) {
      setSrc(null)
      return
    }
    if (iconCache.has(siteUrl)) {
      setSrc(iconCache.get(siteUrl) ?? null)
      return
    }
    let alive = true
    void fetchBrandIcon(siteUrl).then((resolved) => {
      if (alive) setSrc(resolved)
    })
    return () => { alive = false }
  }, [siteUrl])

  return { src, tone, isInkstoneNative }
}
