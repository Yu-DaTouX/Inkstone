import type { QuotaWindow } from './ipc'
import { classifyModelError, isQuotaBalanceText } from './model-errors'

export { QUOTA_RESUME_PROMPT } from './host-notice-text'

export interface QuotaResumeWait {
  sessionId: string
  armedAt: number
  resetAt?: number
}

export const QUOTA_RESUME_POLL_MS = 60_000

export const RESET_GRACE_MS = 5_000

export function isQuotaWaitError(errorText: unknown): boolean {
  const info = classifyModelError(errorText)
  if (info.kind !== 'quota' || info.quotaScope !== 'usage') return false
  return !isQuotaBalanceText(info.text)
}

export function isRateLimitError(errorText: unknown): boolean {
  const info = classifyModelError(errorText)
  return info.kind === 'quota' && info.quotaScope === 'rate'
}

export function blockedQuotaWindows(windows: readonly QuotaWindow[]): QuotaWindow[] {
  return windows.filter((w) => !w.informational && (w.exceeded || (w.total > 0 && w.used >= w.total)))
}

export interface QuotaResumeDecision {
  ready: boolean
  resetAt?: number
  nextCheckAt: number
}

export const QUOTA_RESUME_MAX_ATTEMPTS = 3

const BACKOFF_BASE_MS = 5 * 60_000

const BACKOFF_MAX_MS = 60 * 60_000

const NEAR_FULL_RATIO = 0.9

// 刚收到额度 429 时用量读数可能滞后：窗口读数未满也要等到重置时间，读不到重置时间则按失败次数指数退避
export function quotaHoldUntil(windows: readonly QuotaWindow[], now: number, failures: number): number {
  const exp = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, failures))
  const nearFull = windows
    .filter((w) => !w.informational && w.total > 0 && w.used / w.total >= NEAR_FULL_RATIO && typeof w.resetAt === 'number' && w.resetAt > now)
    .map((w) => w.resetAt as number)
  return nearFull.length ? Math.max(...nearFull) : now + exp
}

export function decideQuotaResume(windows: readonly QuotaWindow[], now: number, holdUntil?: number): QuotaResumeDecision {
  const blocked = blockedQuotaWindows(windows)
  const held = holdUntil !== undefined && holdUntil > now ? holdUntil : undefined
  if (!blocked.length && held === undefined) return { ready: true, nextCheckAt: now }
  const resets = blocked.map((w) => w.resetAt).filter((t): t is number => typeof t === 'number' && Number.isFinite(t))
  if (held !== undefined) resets.push(held)
  const resetAt = resets.length ? Math.max(...resets) : undefined
  const poll = now + QUOTA_RESUME_POLL_MS
  const aligned = resetAt !== undefined && resetAt > now ? resetAt + RESET_GRACE_MS : poll
  return { ready: false, resetAt, nextCheckAt: Math.min(poll, aligned) }
}
