import { isCodexProvider, codexNumber } from '../shared/codex-provider'
import { pick } from '../shared/ui-lang'
import { net } from 'electron'
import { fetchCodexQuotaJson } from './codex-quota-network'
export { fetchCodexQuotaJson }
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { ProviderQuota, QuotaWindow } from '../shared/ipc'
import { readAuthEntry, resolveCodexAccountId } from './credentials'
import { resolveQuotaProviderSecret } from './quota-credentials'
import { commandCodeWindows, type CommandCodeCredits } from './quota-commandcode'
import { openCodeGoWindows } from './quota-opencode'
import { hostImageCredentials } from './image-credentials'
import { chatGptIdentity, claudeUsageWindows, codexUsageWindows, type CodexCredits, type CodexUsagePayload } from '../shared/account-quota'
import { quotaSamples } from './quota-samples'
import { claudeUsage } from './claude-usage'

const http = (input: string, init?: RequestInit): Promise<Response> =>
  net?.fetch ? net.fetch(input, init) : fetch(input, init)

async function claudeSubscriptionQuota(
  provider: string,
  accessToken: string,
  checkedAt: number,
  label: string,
  revoked: string
): Promise<ProviderQuota> {
  const windows = claudeUsageWindows(await claudeUsage(accessToken, revoked))
  if (!windows.length) return { provider, supported: true, error: pick('Claude 未返回额度窗口', 'Claude returned no quota windows'), checkedAt }
  const binding = [...windows].filter((window) => !window.informational).sort((a, b) => b.used / b.total - a.used / a.total)[0]
  return {
    provider, supported: true, windows, checkedAt,
    ...(binding ? {
      used: binding.used, total: binding.total, remaining: Math.max(0, binding.total - binding.used),
      currency: 'PERCENT', label
    } : {})
  }
}

function finite(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

export function openRouterKeyWindows(data: { limit?: number | null; limit_remaining?: number | null; limit_reset?: string | null } | undefined): QuotaWindow[] {
  const total = finite(data?.limit)
  const left = finite(data?.limit_remaining)
  if (total === undefined || total <= 0 || left === undefined) return []
  const reset = data?.limit_reset
  const label = reset === 'daily' ? pick('Key 每日限额', 'Key daily limit') : reset === 'weekly' ? pick('Key 每周限额', 'Key weekly limit') : reset === 'monthly' ? pick('Key 每月限额', 'Key monthly limit') : pick('Key 限额', 'Key limit')
  return [{ id: 'key-limit', label, used: Math.max(0, total - left), total }]
}

export function vercelTokenPassWindows(pass: { granted?: string | null; remaining?: string | null; resets_at?: string } | null | undefined): QuotaWindow[] {
  const total = finite(pass?.granted)
  const left = finite(pass?.remaining)
  if (total === undefined || total <= 0 || left === undefined) return []
  const resetAt = Date.parse(pass?.resets_at ?? '')
  return [{ id: 'token-pass', label: 'Token Pass', used: Math.max(0, total - left), total, ...(Number.isFinite(resetAt) ? { resetAt } : {}) }]
}

export async function providerQuota(rawProvider: string, monthlyBudget?: number, resolvedSecret?: string): Promise<ProviderQuota> {
  const provider = rawProvider.trim().toLowerCase()
  const checkedAt = Date.now()
  const fixture = process.env.YAN_PROBE && process.env.YAN_USER_DATA ? process.env.YAN_DEBUG_QUOTA_FIXTURE : undefined
  if (fixture) {
    try {
      const cards = JSON.parse(await readFile(fixture, 'utf8')) as Array<{ key?: unknown; provider?: unknown; windows?: unknown }>
      const card = cards.find((item) => item.key === `debug:${provider}` || item.provider === provider)
      if (card && Array.isArray(card.windows)) return { provider, supported: true, windows: card.windows as QuotaWindow[], checkedAt }
    } catch {
    }
  }
  if (provider === 'anthropic') {
    const entry = (await readAuthEntry('anthropic').catch(() => undefined)) as { type?: unknown; access?: unknown; expires?: unknown } | undefined
    if (entry?.type === 'oauth' && typeof entry.access === 'string') {
      if (Number(entry.expires) <= Date.now()) {
        return { provider, supported: true, error: pick('Claude 登录令牌已过期，下次用 Claude 模型对话时 pi 会自动刷新', 'Claude sign-in token expired. pi refreshes it the next time you chat with a Claude model'), checkedAt }
      }
      try {
        return await claudeSubscriptionQuota(provider, entry.access, checkedAt, pick('Claude 订阅', 'Claude subscription'), pick('Claude 登录已失效，请在设置里重新登录', 'Claude sign-in expired. Sign in again in settings'))
      } catch (e) {
        return { provider, supported: true, error: e instanceof Error ? e.message : String(e), checkedAt }
      }
    }
  }
  const isCodex = isCodexProvider(provider)
  const openai = provider === 'openai'
  const numbered = codexNumber(provider)
  const codexCredential = numbered
    ? await (await import('./image-credentials')).imageCredentialsFor(provider).codex().catch(() => undefined)
    : isCodex ? await hostImageCredentials.codex() : null
  // 只有明确查无此账号才终止等待；临时读取或刷新失败仍可重试。
  if (numbered && codexCredential === null) return { provider, supported: false, checkedAt }
  const key = isCodex ? codexCredential?.access : openai ? (process.env.OPENAI_ADMIN_KEY || await resolveQuotaProviderSecret(provider)) : (resolvedSecret ?? await resolveQuotaProviderSecret(provider))
  const moonshotHost = provider === 'moonshotai-cn' ? 'api.moonshot.cn' : provider === 'moonshotai' ? 'api.moonshot.ai' : ''
  const known = !!moonshotHost || provider === 'openrouter' || provider === 'vercel-ai-gateway' || provider === 'deepseek' || provider === 'commandcode' || provider === 'opencode-go' || isCodex || openai
  if (!key) return { provider, supported: known, error: openai ? pick('请设置 OPENAI_ADMIN_KEY 以查询组织费用', 'Set OPENAI_ADMIN_KEY to query organization costs') : pick('未找到该供应商的 API Key', 'No API key found for this provider'), checkedAt }
  if (provider === 'opencode') return { provider, supported: false, error: pick('Zen 余额暂不支持 API 查询，请在 OpenCode Console 查看。', 'Zen balance is not available through the API. Check OpenCode Console.'), checkedAt }
  try {
    if (provider === 'opencode-go') {
      const response = await http('https://opencode.ai/zen/go/v1/usage', {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000), redirect: 'error'
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const windows = openCodeGoWindows(await response.json())
      if (!windows.length) throw new Error(pick('OpenCode Go 未返回有效额度窗口', 'OpenCode Go returned no valid quota windows'))
      const binding = [...windows].sort((a, b) => b.used / b.total - a.used / a.total)[0]
      return {
        provider, supported: true, windows, checkedAt,
        used: binding.used, total: binding.total, remaining: Math.max(0, binding.total - binding.used),
        currency: 'PERCENT', label: 'OpenCode Go'
      }
    }
    if (isCodex) {
      const accountId = codexCredential?.accountId ?? await resolveCodexAccountId()
      if (!accountId) return { provider, supported: true, error: pick('凭证缺少 chatgpt-account-id，请重新登录 ChatGPT', 'Credential is missing chatgpt-account-id. Sign in to ChatGPT again'), checkedAt }
      const usage = await fetchCodexUsage(key, accountId)
      const windows: QuotaWindow[] = usage.windows
      if (windows.length === 0) return { provider, supported: true, error: pick('订阅未返回限速窗口', 'Subscription returned no rate limit windows'), checkedAt }
      const binding = [...windows].sort((a, b) => b.used / b.total - a.used / a.total)[0]
      const plan = usage.plan ? usage.plan.toUpperCase() : ''
      return {
        provider,
        supported: true,
        remaining: Math.max(0, binding.total - binding.used),
        used: binding.used,
        total: binding.total,
        currency: 'PERCENT',
        label: plan,
        windows,
        ...(usage.credits ? { balance: { label: pick('工作空间额度', 'Workspace credits'), amount: usage.credits.amount, currency: usage.credits.unlimited ? 'UNLIMITED' : 'CREDITS' } } : {}),
        checkedAt
      }
    }
    if (provider === 'openrouter') {
      // /credits 是账户余额；/key 是这把 Key 自己的花费上限。组织成员的普通 Key 查不了 /credits，只要有一个成功就展示
      const auth = { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000), redirect: 'error' as const }
      const [credits, limit] = await Promise.all([
        fetch('https://openrouter.ai/api/v1/credits', auth).then(async (r) => r.ok ? await r.json() as { data?: { total_credits?: number; total_usage?: number } } : Promise.reject(new Error(`HTTP ${r.status}`))).catch((e: unknown) => e as Error),
        fetch('https://openrouter.ai/api/v1/key', auth).then(async (r) => r.ok ? await r.json() as { data?: { limit?: number | null; limit_remaining?: number | null; limit_reset?: string | null } } : Promise.reject(new Error(`HTTP ${r.status}`))).catch((e: unknown) => e as Error)
      ])
      const windows = limit instanceof Error ? [] : openRouterKeyWindows(limit.data)
      if (credits instanceof Error) {
        if (!windows.length) throw credits
        const w = windows[0]
        return { provider, supported: true, windows, used: w.used, total: w.total, remaining: Math.max(0, w.total - w.used), currency: 'USD', checkedAt }
      }
      const total = Number(credits.data?.total_credits ?? 0), used = Number(credits.data?.total_usage ?? 0)
      const remaining = Math.max(0, total - used)
      return {
        provider, supported: true, total, used, remaining, currency: 'USD', checkedAt,
        ...(windows.length ? { windows, balance: { label: pick('余额', 'Balance'), amount: remaining, currency: 'USD' } } : {})
      }
    }
    if (provider === 'vercel-ai-gateway') {
      const r = await fetch('https://ai-gateway.vercel.sh/v1/credits', { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000), redirect: 'error' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const j = await r.json() as { balance?: string; token_pass?: { granted?: string | null; remaining?: string | null; resets_at?: string } | null }
      const amount = Number(j.balance)
      if (j.balance === undefined || !Number.isFinite(amount)) return { provider, supported: true, error: pick('余额接口未返回数据', 'Balance API returned no data'), checkedAt }
      const windows = vercelTokenPassWindows(j.token_pass)
      return {
        provider, supported: true, remaining: amount, currency: 'USD', checkedAt,
        ...(windows.length ? { windows, balance: { label: pick('余额', 'Balance'), amount, currency: 'USD' } } : {})
      }
    }
    if (openai) {
      const now = new Date()
      const start = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000)
      const r = await fetch(`https://api.openai.com/v1/organization/costs?start_time=${start}&limit=31`, {
        headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000), redirect: 'error'
      })
      if (!r.ok) {
        if (r.status === 401 || r.status === 403) throw new Error(pick('需要 OpenAI 组织 Admin Key（OPENAI_ADMIN_KEY），普通 API Key 或 ChatGPT 订阅无法查询', 'An OpenAI organization Admin Key (OPENAI_ADMIN_KEY) is required. Regular API keys and ChatGPT subscriptions cannot query this'))
        throw new Error(`HTTP ${r.status}`)
      }
      const j = await r.json() as { data?: Array<{ results?: Array<{ amount?: { value?: number; currency?: string } }> }> }
      const used = (j.data ?? []).flatMap((x) => x.results ?? []).reduce((sum, x) => sum + Number(x.amount?.value ?? 0), 0)
      const budget = Number(monthlyBudget || process.env.OPENAI_MONTHLY_BUDGET)
      const hasBudget = Number.isFinite(budget) && budget > 0
      return {
        provider, supported: true, used, total: hasBudget ? budget : undefined,
        remaining: hasBudget ? Math.max(0, budget - used) : undefined,
        currency: 'USD', label: hasBudget ? pick('本月预算剩余', 'Budget left this month') : pick('本月组织费用', 'Organization cost this month'), checkedAt
      }
    }
    if (provider === 'deepseek') {
      const r = await fetch('https://api.deepseek.com/user/balance', { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000), redirect: 'error' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const j = await r.json() as { is_available?: boolean; balance_infos?: Array<{ currency?: string; total_balance?: string }> }
      const infos = j.balance_infos ?? []
      const info = infos.find((x) => Number(x.total_balance) > 0) ?? infos[0]
      if (!info) return { provider, supported: true, error: pick('余额接口未返回数据', 'Balance API returned no data'), checkedAt }
      return { provider, supported: true, remaining: Number(info.total_balance ?? 0), currency: info.currency ?? 'USD', checkedAt }
    }
    if (moonshotHost) {
      // 国内站余额单位是人民币，国际站是美元；available_balance = 现金 + 代金券
      const r = await fetch(`https://${moonshotHost}/v1/users/me/balance`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000), redirect: 'error' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const j = await r.json() as { data?: { available_balance?: number } }
      const amount = Number(j.data?.available_balance)
      if (!Number.isFinite(amount)) return { provider, supported: true, error: pick('余额接口未返回数据', 'Balance API returned no data'), checkedAt }
      return { provider, supported: true, remaining: amount, currency: moonshotHost.endsWith('.cn') ? 'CNY' : 'USD', checkedAt }
    }
    if (provider === 'commandcode') {
      const cr = await fetch('https://api.commandcode.ai/alpha/billing/credits', {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000), redirect: 'error'
      })
      if (!cr.ok) throw new Error(`HTTP ${cr.status}`)
      const credits = await cr.json() as CommandCodeCredits
      const wl = credits.windowLimits ?? {}
      const periodEnd = await fetch('https://api.commandcode.ai/alpha/billing/subscriptions', {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000), redirect: 'error'
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((sub) => {
          const t = Date.parse((sub as { data?: { currentPeriodEnd?: string } } | null)?.data?.currentPeriodEnd ?? '')
          return Number.isFinite(t) ? t : undefined
        })
        .catch(() => undefined)
      const windows = commandCodeWindows(credits, periodEnd)

      if (windows.length === 0) {
        return { provider, supported: true, error: wl.limited === false ? pick('套餐未启用额度窗口', 'Plan has no quota windows enabled') : pick('未返回额度窗口', 'No quota windows returned'), checkedAt }
      }
      const binding = [...windows].sort(
        (a, b) => (a.total - a.used) / a.total - (b.total - b.used) / b.total
      )[0]
      const monthly = windows.find((w) => w.id === 'monthly')
      return {
        provider,
        supported: true,
        remaining: Math.max(0, (monthly ?? binding).total - (monthly ?? binding).used),
        used: monthly ? monthly.used : binding.used,
        total: (monthly ?? binding).total,
        currency: 'USD',
        label: monthly ? pick('本月已用', 'Used this month') : pick(`${binding.label}额度`, `${binding.label} quota`),
        windows,
        checkedAt
      }
    }
    return { provider, supported: false, error: pick('该供应商没有可用的公开余额 API', 'This provider has no public balance API'), checkedAt }
  } catch (e) {
    return { provider, supported: true, error: e instanceof Error ? e.message : String(e), checkedAt }
  }
}

const LAST_GOOD_MAX_AGE_MS = 24 * 60 * 60_000
const lastGood = new Map<string, ProviderQuota>()

function hasQuotaData(q: ProviderQuota): boolean {
  return !!q.windows?.length || q.remaining !== undefined || q.used !== undefined
}

async function lastGoodKey(provider: string, monthlyBudget?: number, resolvedSecret?: string): Promise<string> {
  if (codexNumber(provider)) return provider
  if (provider === 'openai-codex') {
    const entry = await readAuthEntry(provider).catch(() => undefined) as { access?: unknown; accountId?: unknown } | undefined
    const accountId = typeof entry?.accountId === 'string' ? entry.accountId : undefined
    return `${provider}|${chatGptIdentity(entry?.access, undefined, accountId).key ?? ''}`
  }
  if (provider === 'anthropic') {
    const entry = await readAuthEntry(provider).catch(() => undefined) as { type?: unknown; access?: unknown } | undefined
    const token = entry?.type === 'oauth' && typeof entry.access === 'string' ? entry.access : resolvedSecret
    const account = token ? createHash('sha256').update(token).digest('hex') : ''
    return `${provider}|${account}`
  }
  const credential = provider === 'openai' ? process.env.OPENAI_ADMIN_KEY || resolvedSecret : resolvedSecret
  const account = credential ? createHash('sha256').update(credential).digest('hex') : ''
  return provider === 'opencode-go' ? `${provider}|${account}` : `${provider}|${monthlyBudget ?? ''}|${account}`
}

export async function providerQuotaWithFallback(rawProvider: string, monthlyBudget?: number): Promise<ProviderQuota> {
  const provider = rawProvider.trim().toLowerCase()
  const secret = isCodexProvider(provider) ? undefined : await resolveQuotaProviderSecret(provider).catch(() => undefined)
  const fresh = await providerQuota(rawProvider, monthlyBudget, secret)
  const key = await lastGoodKey(provider, monthlyBudget, secret)
  if (fresh.windows?.length) fresh.windows = await quotaSamples.withForecasts(`provider|${key}`, fresh.windows, fresh.checkedAt)
  if (hasQuotaData(fresh)) {
    lastGood.set(key, fresh)
    return fresh
  }
  const prior = lastGood.get(key)
  if (!fresh.supported) lastGood.delete(key)
  if (!fresh.supported || !fresh.error || !prior || Date.now() - prior.checkedAt > LAST_GOOD_MAX_AGE_MS) return fresh
  return { ...prior, error: undefined, staleError: fresh.error }
}

export async function fetchCodexUsage(accessToken: string, accountId: string): Promise<{ plan?: string; windows: QuotaWindow[]; limited: boolean; credits?: CodexCredits }> {
  const usage = await fetchCodexQuotaJson('usage', {
    Authorization: `Bearer ${accessToken}`,
    'chatgpt-account-id': accountId,
    Accept: 'application/json',
    'User-Agent': 'codex_cli_rs/0.1.0'
  })
  return codexUsageWindows(usage as CodexUsagePayload)
}
