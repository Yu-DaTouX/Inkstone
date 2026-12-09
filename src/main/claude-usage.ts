import { net } from 'electron'
import { CLAUDE_OAUTH_HEADERS } from '../shared/account-quota'
import { pick } from '../shared/ui-lang'

// 闲着时 5 分钟一查避开 oauth/usage 的 429；Claude 模型刚有运行时用量确实在变，放宽到 1 分钟一查
const CLAUDE_MIN_GAP_MS = 5 * 60_000
const CLAUDE_ACTIVE_GAP_MS = 60_000
const CLAUDE_PROVIDERS = new Set(['anthropic', 'claude-bridge'])
let claudeActivityAt = 0
const CLAUDE_BACKOFF_MS = 5 * 60_000
const claudeUsageCache = new Map<string, { at: number; usage: unknown }>()
const claudeCooldown = new Map<string, number>()
const claudeInflight = new Map<string, Promise<unknown>>()

function retryAfterMs(value: string | null): number {
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000
  const at = value ? Date.parse(value) : NaN
  return Number.isFinite(at) && at > Date.now() ? at - Date.now() : CLAUDE_BACKOFF_MS
}

export function forgetClaudeUsage(): void {
  claudeUsageCache.clear()
}

export function noteClaudeRuns(runs: readonly { model?: { provider: string } }[]): void {
  if (runs.some((run) => run.model && CLAUDE_PROVIDERS.has(run.model.provider))) claudeActivityAt = Date.now()
}

function cacheGap(cachedAt: number): number {
  return claudeActivityAt >= cachedAt ? CLAUDE_ACTIVE_GAP_MS : CLAUDE_MIN_GAP_MS
}

export function claudeUsage(accessToken: string, revoked = pick('登录已失效', 'Sign-in expired')): Promise<unknown> {
  const cached = claudeUsageCache.get(accessToken)
  if (cached && Date.now() - cached.at < cacheGap(cached.at)) return Promise.resolve(cached.usage)
  const pending = claudeInflight.get(accessToken)
  if (pending) return pending
  const request = fetchClaudeUsage(accessToken, revoked).finally(() => {
    if (claudeInflight.get(accessToken) === request) claudeInflight.delete(accessToken)
  })
  claudeInflight.set(accessToken, request)
  return request
}

async function fetchClaudeUsage(accessToken: string, revoked: string): Promise<unknown> {
  const now = Date.now()
  const until = claudeCooldown.get(accessToken) ?? 0
  if (until > now) throw new Error(pick(`查询太频繁，${Math.ceil((until - now) / 60_000)} 分钟后重试`, `Too many requests; retry in ${Math.ceil((until - now) / 60_000)} min`))
  const res = await net.fetch('https://api.anthropic.com/api/oauth/usage?cedar_ember=1', {
    headers: { Authorization: `Bearer ${accessToken}`, ...CLAUDE_OAUTH_HEADERS },
    signal: AbortSignal.timeout(10_000)
  })
  if (res.status === 429) {
    const wait = Math.min(30 * 60_000, Math.max(CLAUDE_MIN_GAP_MS, retryAfterMs(res.headers.get('retry-after'))))
    claudeCooldown.set(accessToken, Date.now() + wait)
    throw new Error(pick(`查询太频繁（HTTP 429），${Math.ceil(wait / 60_000)} 分钟后重试`, `Too many requests (HTTP 429); retry in ${Math.ceil(wait / 60_000)} min`))
  }
  if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? revoked : `HTTP ${res.status}`)
  const usage = await res.json()
  claudeCooldown.delete(accessToken)
  claudeUsageCache.set(accessToken, { at: Date.now(), usage })
  return usage
}
