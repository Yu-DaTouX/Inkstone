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

/** 已确认用尽后，用量连续这么久都不接近用满，才当作服务商提前重置；单次偏低读数可能只是滞后 */
export const QUOTA_EARLY_RESET_MS = 10 * 60_000

export function quotaClearlyFree(windows: readonly QuotaWindow[]): boolean {
  return !blockedQuotaWindows(windows).length && windows.every(w => w.informational || w.used / w.total < NEAR_FULL_RATIO)
}

// 真正用尽的窗口必须全部恢复。报错初期的近满读数只是候选，先核验最早的一个。
export function quotaWindowReset(windows: readonly QuotaWindow[], now: number, suspectLag: boolean): number | undefined {
  const full = blockedQuotaWindows(windows)
  const candidates = full.length ? full : suspectLag
    ? windows.filter(w => !w.informational && w.total > 0 && w.used / w.total >= NEAR_FULL_RATIO)
    : []
  const resets = candidates.map(w => w.resetAt).filter((t): t is number => typeof t === 'number' && Number.isSafeInteger(t) && t > now && t < 8.64e15)
  if (resets.length) return full.length ? Math.max(...resets) : Math.min(...resets)
}

export function quotaHoldUntil(windows: readonly QuotaWindow[], now: number, failures: number): number {
  const exp = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, failures))
  return quotaWindowReset(windows, now, true) ?? now + exp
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
