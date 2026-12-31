import type { CompactionRun, CompactionStatus } from '../../../shared/ipc'
import type { TFunc } from '../i18n'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

export function idleReasonText(t: TFunc, awayMs: number | undefined): string {
  if (awayMs === undefined || awayMs < MINUTE) return t('ctx.reasonIdle')
  if (awayMs < HOUR) return t('ctx.reasonIdleMinutes', { n: String(Math.floor(awayMs / MINUTE)) })
  if (awayMs < 48 * HOUR) return t('ctx.reasonIdleHours', { n: String(Math.floor(awayMs / HOUR)) })
  return t('ctx.reasonIdleDays', { n: String(Math.floor(awayMs / (24 * HOUR))) })
}

export function compactionReasonText(t: TFunc, run: CompactionRun): string | null {
  if (run.triggeredBy === 'policy') {
    return run.policyStage === 'emergency' ? t('ctx.reasonEmergency') : t('ctx.reasonPolicy')
  }
  if (run.reason === 'manual') return t('ctx.reasonManual')
  if (run.reason === 'threshold') return t('ctx.reasonThreshold')
  if (run.reason === 'overflow') return t('ctx.reasonOverflow')
  if (run.reason === 'idle') return idleReasonText(t, run.awayMs)
  return run.reasonRaw ? run.reasonRaw : null
}

export function compactionStatusText(t: TFunc, status: CompactionStatus): string {
  if (status === 'completed') return t('ctx.statusCompleted')
  if (status === 'declined') return t('ctx.statusDeclined')
  if (status === 'failed') return t('ctx.statusFailed')
  if (status === 'cancelled') return t('ctx.statusCancelled')
  return t('ctx.statusRunning')
}

export function compactionSummary(t: TFunc, run: CompactionRun): string {
  const reason = compactionReasonText(t, run)
  const status = compactionStatusText(t, run.status)
  return reason ? `${reason} · ${status}` : status
}

export function compactionTone(run: CompactionRun): 'ok' | 'warn' | 'err' {
  if (run.status === 'completed') return 'ok'
  if (run.status === 'failed') return 'err'
  return 'warn'
}

export function compactionTokensText(run: CompactionRun): string | null {
  if (typeof run.beforeTokens !== 'number' || typeof run.afterTokens !== 'number') return null
  return `${formatTokens(run.beforeTokens)} → ${run.afterMeasured ? '' : '≈'}${formatTokens(run.afterTokens)}`
}

export function compactionReclaimPercent(run: CompactionRun): number | null {
  const { beforeTokens, afterTokens } = run
  if (typeof beforeTokens !== 'number' || typeof afterTokens !== 'number') return null
  if (!Number.isFinite(beforeTokens) || beforeTokens <= 0) return null
  if (!Number.isFinite(afterTokens) || afterTokens < 0) return null
  const saved = beforeTokens - afterTokens
  return Math.max(0, Math.min(100, Math.round((saved / beforeTokens) * 100)))
}

export function compactionReclaimText(t: TFunc, run: CompactionRun): string {
  const percent = compactionReclaimPercent(run)
  if (percent === null) return t('ctx.reclaimPending')
  return t(run.afterMeasured ? 'ctx.reclaimed' : 'ctx.reclaimedEstimate', { percent: String(percent) })
}

export function compactionGrowthText(
  t: TFunc,
  run: CompactionRun,
  currentTokens: number | undefined
): string | null {
  if (typeof run.afterTokens !== 'number' || !run.afterMeasured) return null
  if (typeof currentTokens !== 'number' || !Number.isFinite(currentTokens)) return null
  const growth = Math.round(currentTokens - run.afterTokens)
  if (growth <= 0) return null
  return t('ctx.growthAfter', { tokens: formatTokens(growth) })
}

const ERROR_PREFIX = /^(?:Compaction failed|Auto-compaction failed|Context overflow recovery failed):\s*/i

export function compactionErrorText(t: TFunc, error: string | undefined): string {
  const raw = (error ?? '').trim()
  const body = raw.replace(ERROR_PREFIX, '')
  if (/^Nothing to compact/i.test(body)) return t('ctx.err.nothing')
  if (/^Already compacted/i.test(body)) return t('ctx.err.already')
  if (/cancel/i.test(body)) return t('ctx.err.cancelled')
  if (/^No model/i.test(body)) return t('ctx.err.noModel')
  if (/recovery failed after one/i.test(body)) return t('ctx.err.overflow')
  return t('ctx.err.other')
}

export function compactionErrorTip(t: TFunc, error: string | undefined): string {
  const phrase = compactionErrorText(t, error)
  const raw = (error ?? '').trim()
  return phrase === t('ctx.err.other') && raw ? `${phrase}\n${raw}` : phrase
}

export function compactionRunningText(t: TFunc, run: CompactionRun | undefined): string {
  const reason = run ? compactionReasonText(t, run) : null
  return reason ? t('ctx.compactingReason', { reason }) : t('status.compacting')
}

export function compactionElapsedText(t: TFunc, run: CompactionRun | undefined, now = Date.now()): string | null {
  if (!run || (run.status !== 'running' && run.status !== 'completed')) return null
  const { startedAt, endedAt } = run
  const end = run.status === 'running' ? now : endedAt
  if (typeof startedAt !== 'number' || typeof end !== 'number') return null
  const ms = end - startedAt
  if (!Number.isFinite(ms) || ms < 0) return null
  if (ms < 1000) return run.status === 'completed' ? t('ctx.compactedUnderSecond') : null
  return t(run.status === 'completed' ? 'ctx.compactedElapsed' : 'ctx.compactingElapsed', { seconds: String(Math.floor(ms / 1000)) })
}

export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`
  return `${+(n / 1000).toFixed(1)}k`
}
