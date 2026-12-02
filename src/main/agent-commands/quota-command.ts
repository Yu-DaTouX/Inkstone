import type { CapabilityCommandResult } from '../capability-server'
import type { ProviderQuota, QuotaWindow } from '../../shared/ipc'
import type { AccountQuotaCard, AccountQuotaReport, ResetCredits } from '../../shared/account-quota'

export interface QuotaCommandDeps {
  accounts(): Promise<AccountQuotaReport>
  provider(id: string): Promise<ProviderQuota>
  now?: () => number
}

interface WindowView {
  label: string
  usedPct: number | null
  used: number
  total: number
  exceeded?: boolean
  resetAt?: string
  resetIn?: string
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function duration(ms: number): string {
  if (ms <= 0) return '0m'
  const minutes = Math.round(ms / 60_000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  return [days ? `${days}d` : '', hours ? `${hours}h` : '', !days && (mins || !hours) ? `${mins}m` : ''].join('')
}

function localTime(at: number): string {
  const d = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function windowView(window: QuotaWindow, now: number): WindowView {
  return {
    label: window.label,
    usedPct: window.total > 0 ? round1((window.used / window.total) * 100) : null,
    used: window.used,
    total: window.total,
    ...(window.exceeded ? { exceeded: true } : {}),
    ...(window.resetAt ? { resetAt: localTime(window.resetAt), resetIn: duration(window.resetAt - now) } : {})
  }
}

function creditsView(credits: ResetCredits | undefined, now: number): Record<string, unknown> | undefined {
  if (!credits?.count) return undefined
  return {
    count: credits.count,
    ...(credits.kind ? { kind: credits.kind } : {}),
    ...(credits.nextExpiresAt ? { nextExpiresAt: localTime(credits.nextExpiresAt), expiresIn: duration(credits.nextExpiresAt - now) } : {})
  }
}

function cardView(card: AccountQuotaCard, now: number): Record<string, unknown> {
  const credits = creditsView(card.resetCredits, now)
  return {
    provider: card.provider,
    account: card.label || card.email || card.name,
    ...(card.plan ? { plan: card.plan } : {}),
    ...(card.active ? { active: true } : {}),
    status: card.status,
    ...(card.error ? { error: card.error } : {}),
    ...(card.staleError ? { staleError: card.staleError } : {}),
    windows: card.windows.map((w) => windowView(w, now)),
    ...(card.balance ? { balance: card.balance } : {}),
    ...(credits ? { resetCredits: credits } : {}),
    checkedAt: localTime(card.checkedAt)
  }
}

function matches(card: AccountQuotaCard, wanted: string): boolean {
  const provider = card.provider.toLowerCase()
  return provider === wanted || provider.includes(wanted) || card.key.toLowerCase().includes(wanted)
}

export async function runQuotaCommand(deps: QuotaCommandDeps, params: Record<string, unknown>): Promise<CapabilityCommandResult> {
  const now = (deps.now ?? Date.now)()
  const wanted = typeof params.provider === 'string' ? params.provider.trim().toLowerCase() : ''
  const report = await deps.accounts()
  let cards = report.cards.map((card) => ({ card, view: cardView(card, now) }))
  if (wanted) cards = cards.filter(({ card }) => matches(card, wanted))
  const accounts = cards.map(({ view }) => view)
  if (wanted && accounts.length === 0) {
    const quota = await deps.provider(wanted)
    const windows = (quota.windows ?? []).map((w) => windowView(w, now))
    accounts.push({
      provider: quota.provider,
      supported: quota.supported,
      ...(quota.error ? { error: quota.error } : {}),
      windows,
      ...(quota.remaining !== undefined ? { remaining: quota.remaining, total: quota.total, used: quota.used, currency: quota.currency } : {}),
      checkedAt: localTime(quota.checkedAt)
    })
  }
  const lines = accounts.map((a) => {
    const windows = (a.windows as WindowView[]).map((w) => `${w.label} ${w.usedPct ?? '?'}%${w.resetIn ? ` (resets in ${w.resetIn})` : ''}`).join(', ')
    const credits = a.resetCredits as { count: number } | undefined
    return `${a.provider} ${a.account ?? ''}${a.active ? ' [active]' : ''}: ${a.error ? `error ${a.error}` : windows || 'no windows'}${credits ? `; reset cards ${credits.count}` : ''}`
  })
  return {
    data: { accounts, checkedAt: localTime(report.checkedAt), ...(report.credentialProblem ? { credentialProblem: true } : {}) },
    summary: {
      kind: 'quota',
      action: 'show',
      count: accounts.length,
      lines,
      ...(report.credentialProblem ? { credentialProblem: true } : {})
    }
  }
}
