import type { QuotaWindow } from './ipc'
import { WINDOW_DURATION, windowUsedPct } from './quota-forecast'
import { pick } from './ui-lang'

export type AccountQuotaSource = 'yan' | 'codex-cli' | 'claude-code' | 'gemini-cli'

export type AccountQuotaStatus = 'ok' | 'limited' | 'expired' | 'error'

export type ResetCreditKind = 'fable' | 'session' | 'weekly' | 'full'

export interface ResetCreditGroup {
  count: number
  nextId?: string
  nextExpiresAt?: number
  kind?: ResetCreditKind
  clears?: string[]
}

export interface ResetCredits extends ResetCreditGroup {
  groups?: ResetCreditGroup[]
}

export type ResetCreditOutcome = 'reset' | 'nothingToReset' | 'noCredit' | 'alreadyRedeemed'

export interface ResetCreditResult {
  ok: boolean
  outcome?: ResetCreditOutcome
  error?: string
}

export interface AccountQuotaCard {
  instance?: string
  sessionIds?: string[]
  key: string
  source: AccountQuotaSource
  provider: string
  name: string
  label?: string
  email?: string
  plan?: string
  active?: boolean
  switchable?: boolean
  alsoIn?: AccountQuotaSource[]
  status: AccountQuotaStatus
  refreshable?: boolean
  hint?: string
  error?: string
  windows: QuotaWindow[]
  balance?: { label: string; amount: number | null; currency: string }
  resetCredits?: ResetCredits
  staleError?: string
  checkedAt: number
}

export interface AccountQuotaReport {
  cards: AccountQuotaCard[]
  checkedAt: number
  credentialProblem?: boolean
}

export interface CodexAccountView {
  instance?: string
  key: string
  email?: string
  plan?: string
  label?: string
  active: boolean
}

export const CLAUDE_OAUTH_HEADERS: Readonly<Record<string, string>> = {
  'anthropic-beta': 'oauth-2025-04-20',
  Accept: 'application/json',
  'User-Agent': 'claude-cli/2.1.322 (external, cli)'
}

export function accountCardTitle(card: Pick<AccountQuotaCard, 'label' | 'email' | 'name'>): string {
  return card.label || card.email || card.name
}

const emailLocal = (email: string): string => email.split('@')[0] || email

// 去掉邮箱域名；同组里另有不同邮箱的同名前缀时保留完整邮箱，免得两个号看起来一样
export function accountCardShortName(card: Pick<AccountQuotaCard, 'label' | 'email' | 'name'>, siblings: readonly Pick<AccountQuotaCard, 'email'>[] = []): string {
  if (card.label) return card.label
  if (!card.email) return card.name
  const local = emailLocal(card.email).toLowerCase()
  const clash = siblings.some((other) => other.email && other.email.toLowerCase() !== card.email!.toLowerCase() && emailLocal(other.email).toLowerCase() === local)
  return clash ? card.email : emailLocal(card.email)
}

export function accountPlanLabel(plan?: string): string {
  if (!plan) return ''
  return plan
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])(\d)/gi, '$1 $2')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => (/^\d+x$/i.test(word) ? word.toLowerCase() : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()))
    .join(' ')
}

// 卡片固定顺序：使用中、还能用、已用完；同档保持原顺序
export function orderAccountCardsByState<T extends Pick<AccountQuotaCard, 'active' | 'status'>>(cards: readonly T[]): T[] {
  const rank = (card: T): number => (card.active ? 0 : card.status === 'limited' ? 2 : 1)
  return cards.map((card, index) => ({ card, index })).sort((a, b) => rank(a.card) - rank(b.card) || a.index - b.index).map((entry) => entry.card)
}

// 已用完的号要等所有满额窗口都重置才能再用，取其中最晚的重置时间
export function accountRecoverAt(card: Pick<AccountQuotaCard, 'windows'>, now: number): number | undefined {
  const blocking = card.windows.filter((window) => !window.informational && (window.exceeded || (windowUsedPct(window) ?? 0) >= 100))
  if (!blocking.length || blocking.some((window) => window.resetAt === undefined || window.resetAt <= now)) return undefined
  return Math.max(...blocking.map((window) => window.resetAt!))
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined
}

export function decodeJwtClaims(token: unknown): Record<string, unknown> {
  if (typeof token !== 'string') return {}
  const part = token.split('.')[1]
  if (!part) return {}
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    return obj(JSON.parse(new TextDecoder().decode(bytes))) ?? {}
  } catch {
    return {}
  }
}

export interface ChatGptIdentity {
  key?: string
  accountId?: string
  userId?: string
  email?: string
  plan?: string
  expiresAt?: number
}

export function chatGptIdentity(accessToken: unknown, idToken?: unknown, fallbackAccountId?: string): ChatGptIdentity {
  const access = decodeJwtClaims(accessToken)
  const id = decodeJwtClaims(idToken)
  const authA = obj(access['https://api.openai.com/auth']) ?? {}
  const authI = obj(id['https://api.openai.com/auth']) ?? {}
  const profile = obj(access['https://api.openai.com/profile']) ?? {}
  const accountId = str(authA.chatgpt_account_id) ?? str(authI.chatgpt_account_id) ?? fallbackAccountId
  const email = str(profile.email) ?? str(id.email)
  const userId = str(authA.chatgpt_user_id) ?? str(authI.chatgpt_user_id) ?? str(authA.user_id) ?? str(authI.user_id)
  return {
    key: accountId ? `chatgpt:${accountId}:${userId ?? email?.toLowerCase() ?? ''}` : undefined,
    accountId,
    userId,
    email,
    plan: str(authA.chatgpt_plan_type) ?? str(authI.chatgpt_plan_type),
    expiresAt: typeof access.exp === 'number' ? access.exp * 1000 : undefined
  }
}

export function claudePlan(profile: unknown): string | undefined {
  const root = obj(profile) ?? {}
  const organization = obj(root.organization) ?? {}
  const account = obj(root.account) ?? {}
  const type = str(organization.organization_type)
  const multiple = /(\d+)x$/i.exec(str(organization.rate_limit_tier) ?? '')?.[1]
  if (type === 'claude_max' || (!type && account.has_claude_max === true)) return multiple ? `Max ${multiple}x` : 'Max'
  if (type === 'claude_pro' || (!type && account.has_claude_pro === true)) return 'Pro'
  if (type === 'claude_team') return 'Team'
  if (type === 'claude_enterprise') return 'Enterprise'
  return undefined
}

export function quotaWindowLabel(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return pick('额度', 'Quota')
  const hours = seconds / 3600
  if (hours < 24) return pick(`${Math.round(hours)} 小时`, `${Math.round(hours)} h`)
  const days = hours / 24
  if (days < 7) return pick(`${Math.round(days)} 天`, `${Math.round(days)} d`)
  if (days < 30) return pick(`${Math.round(days / 7)} 周`, `${Math.round(days / 7)} w`)
  return pick(`${Math.round(days / 30)} 个月`, `${Math.round(days / 30)} mo`)
}

interface CodexUsageWindow {
  used_percent?: number
  limit_window_seconds?: number
  reset_at?: number
}

export interface CodexUsagePayload {
  plan_type?: string
  rate_limit?: {
    allowed?: boolean
    limit_reached?: boolean
    primary_window?: CodexUsageWindow
    secondary_window?: CodexUsageWindow
  } | null
  credits?: {
    has_credits?: boolean
    unlimited?: boolean
    balance?: string | number | null
  } | null
}

export interface CodexCredits {
  unlimited: boolean
  amount: number | null
}

// 与 Codex CLI 一致：has_credits 为假时不显示；balance 是字符串数字
export function codexCredits(payload: CodexUsagePayload): CodexCredits | undefined {
  const c = payload?.credits
  if (!c || c.has_credits !== true) return undefined
  if (c.unlimited === true) return { unlimited: true, amount: 0 }
  if (c.balance === null) return { unlimited: false, amount: null }
  const amount = typeof c.balance === 'string' && !c.balance.trim() ? NaN : Number(c.balance)
  return Number.isFinite(amount) ? { unlimited: false, amount } : undefined
}

export function codexUsageWindows(payload: CodexUsagePayload): { plan?: string; windows: QuotaWindow[]; limited: boolean; credits?: CodexCredits } {
  const rl = payload?.rate_limit
  const windows: QuotaWindow[] = []
  const add = (id: string, w?: CodexUsageWindow): void => {
    if (!w || !Number.isFinite(Number(w.used_percent))) return
    const seconds = Number(w.limit_window_seconds)
    const durationMs = Number.isFinite(seconds) && seconds > 0
      ? seconds * 1000
      : id === 'primary' ? WINDOW_DURATION.fiveHour : id === 'secondary' ? WINDOW_DURATION.week : undefined
    windows.push({
      id,
      label: id === 'primary' ? pick('五小时', '5 hours') : id === 'secondary' ? pick('本周', 'This week') : quotaWindowLabel(seconds),
      used: Number(w.used_percent),
      total: 100,
      resetAt: Number.isFinite(Number(w.reset_at)) ? Number(w.reset_at) * 1000 : undefined,
      exceeded: false,
      ...(durationMs ? { durationMs } : {})
    })
  }
  add('primary', rl?.primary_window)
  add('secondary', rl?.secondary_window)
  return {
    plan: typeof payload?.plan_type === 'string' && payload.plan_type ? payload.plan_type : undefined,
    windows,
    limited: !!rl && (rl.limit_reached === true || rl.allowed === false),
    credits: codexCredits(payload)
  }
}

const claudeWindowLabels = (): Record<string, string> => ({
  five_hour: pick('五小时', '5 hours'),
  seven_day: pick('本周', 'This week'),
  seven_day_opus: pick('本周 · Opus', 'This week · Opus'),
  seven_day_sonnet: pick('本周 · Sonnet', 'This week · Sonnet'),
  seven_day_overage_included: 'Fable',
  seven_day_oauth_apps: pick('本周 · 第三方应用', 'This week · Third-party apps'),
  extra_usage: pick('额外用量', 'Extra usage')
})

export function claudeUsageWindows(payload: unknown): QuotaWindow[] {
  const root = obj(payload) ?? {}
  const extra = obj(root.extra_usage)
  const allowsOverage = extra?.is_enabled === true && !(typeof extra.utilization === 'number' && extra.utilization >= 100)
  const windows: QuotaWindow[] = []
  for (const [key, value] of Object.entries(root)) {
    const w = obj(value)
    if (!w || typeof w.utilization !== 'number' || !Number.isFinite(w.utilization)) continue
    const resetAt = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : NaN
    const listed = key in claudeWindowLabels()
    const durationMs = key === 'five_hour' ? WINDOW_DURATION.fiveHour : key.startsWith('seven_day') ? WINDOW_DURATION.week : undefined
    windows.push({
      id: key,
      ...(listed ? {} : { informational: true }),
      label: claudeWindowLabels()[key] ?? pick(`其他限额 · ${key.replace(/_/g, ' ')}`, `Other limit · ${key.replace(/_/g, ' ')}`),
      used: w.utilization,
      total: 100,
      resetAt: Number.isFinite(resetAt) ? resetAt : undefined,
      exceeded: listed && w.utilization >= 100,
      ...(key === 'five_hour' && allowsOverage ? { allowsOverage: true } : {}),
      ...(durationMs ? { durationMs } : {})
    })
  }
  for (const raw of Array.isArray(root.limits) ? root.limits : []) {
    const limit = obj(raw)
    const model = str(obj(obj(limit?.scope)?.model)?.display_name)
    if (limit?.kind !== 'weekly_scoped' || !model || typeof limit.percent !== 'number' || !Number.isFinite(limit.percent)) continue
    const id = `weekly_scoped:${model}`
    if (windows.some((window) => window.id === id)) continue
    const resetAt = typeof limit.resets_at === 'string' ? Date.parse(limit.resets_at) : NaN
    windows.push({
      id,
      label: model,
      used: limit.percent,
      total: 100,
      resetAt: Number.isFinite(resetAt) ? resetAt : undefined,
      durationMs: WINDOW_DURATION.week,
      exceeded: limit.percent >= 100
    })
  }
  return windows
}

export function codexResetCredits(payload: unknown, now: number): ResetCredits | undefined {
  const list = obj(payload)?.credits
  if (!Array.isArray(list)) return undefined
  const live = list
    .map((raw) => obj(raw))
    .flatMap((credit) => {
      const id = str(credit?.id)
      const expiresAt = typeof credit?.expires_at === 'string' ? Date.parse(credit.expires_at) : NaN
      if (!id || credit?.status !== 'available' || credit.reset_type !== 'codex_rate_limits' || !(expiresAt > now)) return []
      return [{ id, expiresAt }]
    })
    .sort((a, b) => a.expiresAt - b.expiresAt)
  return { count: live.length, ...(live[0] ? { nextId: live[0].id, nextExpiresAt: live[0].expiresAt } : {}) }
}

export function claudeResetCredits(block: unknown, now: number): ResetCredits | undefined {
  const root = obj(block)
  if (!root || root.eligible !== true) return undefined
  const grants = (Array.isArray(root.grants) ? root.grants : [])
    .map((raw) => obj(raw))
    .flatMap((grant) => {
      const id = str(grant?.id)
      const left = grant?.resets_left
      const endsAt = typeof grant?.ends_at === 'string' ? Date.parse(grant.ends_at) : undefined
      const startsAt = typeof grant?.starts_at === 'string' ? Date.parse(grant.starts_at) : undefined
      if (!id || !/^[a-z0-9_-]{1,40}$/.test(id) || typeof left !== 'number' || !Number.isInteger(left) || left <= 0) return []
      if (endsAt !== undefined && !(endsAt > now)) return []
      const clears = Array.isArray(grant?.clears) ? grant.clears.filter((value): value is string => typeof value === 'string') : []
      const kind: ResetCreditKind = grant?.gives_back_weekly === true ? 'fable'
        : grant?.type === 'session' || grant?.type === 'weekly' || grant?.type === 'full' ? grant.type
          : clears.length && clears.every((value) => value === 'five_hour') ? 'session'
            : clears.length && !clears.includes('five_hour') ? 'weekly' : 'full'
      const usable = grant?.paused !== true && grant?.usable_now === true
        && (startsAt === undefined || startsAt <= now)
        && (!Array.isArray(grant?.blocking) || grant.blocking.length === 0)
        && (root.cooldown_until == null || (typeof root.cooldown_until === 'string' && Date.parse(root.cooldown_until) <= now))
      return [{ id, left, endsAt, kind, clears, usable }]
    })
    .sort((a, b) => (a.endsAt ?? Infinity) - (b.endsAt ?? Infinity))
  const groups: ResetCreditGroup[] = []
  for (const kind of ['fable', 'session', 'weekly', 'full'] as const) {
    const held = grants.filter((grant) => grant.kind === kind)
    if (!held.length) continue
    const next = held.find((grant) => grant.usable && grant.id === root.next_grant_id) ?? held.find((grant) => grant.usable)
    groups.push({
      kind,
      count: held.reduce((sum, grant) => sum + grant.left, 0),
      ...(held[0].endsAt !== undefined ? { nextExpiresAt: held[0].endsAt } : {}),
      ...(next ? { nextId: next.id, clears: next.clears } : {})
    })
  }
  return { count: groups.reduce((sum, group) => sum + group.count, 0), groups }
}

export function mergeDuplicateCards(cards: AccountQuotaCard[]): AccountQuotaCard[] {
  const out: AccountQuotaCard[] = []
  const byKey = new Map<string, AccountQuotaCard>()
  for (const card of cards) {
    const kept = byKey.get(card.key)
    if (!kept) {
      const copy = { ...card }
      byKey.set(card.key, copy)
      out.push(copy)
      continue
    }
    if (kept.source !== card.source && !kept.alsoIn?.includes(card.source)) kept.alsoIn = [...(kept.alsoIn ?? []), card.source]
  }
  return out
}

export function orderAccountCardsForProvider(cards: readonly AccountQuotaCard[], provider: string): AccountQuotaCard[] {
  const want = provider.trim().toLowerCase()
  if (!want) return [...cards]
  const index = cards.findIndex((card) => card.provider.trim().toLowerCase() === want)
  if (index <= 0) return [...cards]
  return [cards[index], ...cards.slice(0, index), ...cards.slice(index + 1)]
}
