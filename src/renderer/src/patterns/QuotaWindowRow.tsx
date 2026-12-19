import { hourCycleOption } from '../lib/time-format'
import type { ReactElement } from 'react'
import { Badge, Meter, type ProgressTone } from '../ui'
import { currentLang, useT, type MessageKey, type TFunc } from '../i18n'
import type { QuotaWindow } from '../../../shared/ipc'
import { QUOTA_WARN_PCT, quotaTone } from '../../../shared/quota-tone'
import {
  windowAwaitingReset,
  windowSpan,
  windowUsedPct,
  type QuotaForecast
} from '../../../shared/quota-forecast'
import './quota-window.css'

export type QuotaWindowTone = 'ok' | 'ask' | 'fail' | 'stale'

const READ_NOW_MS = 60_000

const METER_TONE: Record<QuotaWindowTone, ProgressTone> = { ok: 'ink', ask: 'ask', fail: 'fail', stale: 'muted' }

export function quotaCountdown(t: TFunc, ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const d = Math.floor(total / 86400)
  const h = Math.floor((total % 86400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  if (d > 0) return t('quota.durDH', { d, h })
  if (h > 0) return t('quota.durHM', { h, m })
  return t('quota.durM', { m: Math.max(1, m) })
}

const clock = (at: number): string => new Date(at).toLocaleString(currentLang(), { ...hourCycleOption('h23') })

export function quotaReadAgo(t: TFunc, checkedAt: number, now: number, failed = false): string {
  if (now - checkedAt < READ_NOW_MS) return failed ? t('quota.lastDataNow') : t('quota.readNow')
  return t(failed ? 'quota.lastData' : 'quota.readAgo', { t: quotaCountdown(t, now - checkedAt) })
}

export function quotaResetLine(t: TFunc, window: QuotaWindow, now: number): { text: string; tip: string } {
  if (window.resetAt === undefined) return { text: '', tip: '' }
  const tip = t('quota.resetAtTip', { time: clock(window.resetAt) })
  if (window.resetAt <= now) return { text: t('quota.resetDue'), tip }
  if (window.id === 'monthly') {
    const date = new Date(window.resetAt)
    return { text: t('quota.resetOn', { d: `${date.getMonth() + 1}/${date.getDate()}` }), tip }
  }
  return { text: t('quota.resetIn', { t: quotaCountdown(t, window.resetAt - now) }), tip }
}

export function quotaForecastLine(
  t: TFunc,
  window: QuotaWindow,
  now: number
): { kind: QuotaForecast['kind'] | ''; text: string; tip: string } {
  const forecast = window.forecast
  if (!forecast || windowAwaitingReset(window, now)) return { kind: '', text: '', tip: '' }
  if (forecast.kind === 'sampling') {
    return { kind: forecast.kind, text: t('quota.fc.sampling', { t: quotaCountdown(t, forecast.needMs) }), tip: '' }
  }
  if (forecast.kind === 'uncertain') return { kind: forecast.kind, text: t('quota.fc.uncertain'), tip: t('quota.fc.uncertainTip') }
  const limitTip = forecast.limitedByFiveHour ? t('quota.fc.fiveHourTip') : ''
  const historyTip = forecast.basedOnMs ? t('quota.fc.historyTip', { t: quotaCountdown(t, forecast.basedOnMs) }) : ''
  if (forecast.kind === 'steady') {
    return { kind: forecast.kind, text: t(forecast.basedOnMs ? 'quota.fc.historyReset' : 'quota.fc.atReset', { pct: forecast.atResetPct }), tip: [historyTip, limitTip].filter(Boolean).join('\n') }
  }
  return {
    kind: forecast.kind,
    text: forecast.earliestAt && forecast.latestAt
      ? t('quota.fc.range', { min: quotaCountdown(t, forecast.earliestAt - now), max: quotaCountdown(t, forecast.latestAt - now) })
      : t('quota.fc.exhaust', { t: quotaCountdown(t, forecast.exhaustAt - now) }),
    tip: [historyTip || t('quota.fc.exhaustTip', { time: clock(forecast.exhaustAt) }), limitTip].filter(Boolean).join('\n')
  }
}

export function quotaShortLabel(t: TFunc, window: QuotaWindow): string {
  const { span, hours } = windowSpan(window)
  if (span === 'fiveHour') return '5h'
  if (span === 'day') return t('quota.win.dayShort')
  if (span === 'week') return t('quota.win.weekShort')
  if (span === 'month') return t('quota.win.monthShort')
  if (span === 'hours') return t('quota.win.hoursShort', { h: hours ?? 1 })
  return window.label
}

export function quotaPace(window: QuotaWindow, now: number): { pace: 'ahead' | 'on' | 'under'; timeLeftPct: number } | null {
  if (window.resetAt === undefined || !window.durationMs || window.durationMs <= 0 || window.resetAt <= now) return null
  const elapsed = Math.max(0, Math.min(1, (window.durationMs - (window.resetAt - now)) / window.durationMs))
  const gap = (windowUsedPct(window) ?? 0) - elapsed * 100
  return { pace: gap > 5 ? 'ahead' : gap < -5 ? 'under' : 'on', timeLeftPct: Math.round((1 - elapsed) * 100) }
}

export function quotaWindowName(t: TFunc, window: QuotaWindow): string {
  if (window.id.startsWith('weekly_scoped:') || window.id === 'seven_day_overage_included') return window.label
  const { span } = windowSpan(window)
  if (span === 'fiveHour') return t('quota.win.fiveHour')
  if (span === 'week') return t('quota.win.thisWeek')
  if (span === 'month') return t('quota.win.monthly')
  if (span === 'day') return t('quota.win.daily')
  return window.label
}

function quotaShortReset(t: TFunc, window: QuotaWindow, now: number): string {
  if (window.resetAt === undefined || window.resetAt <= now) return ''
  if (window.id === 'monthly') {
    const date = new Date(window.resetAt)
    return `${date.getMonth() + 1}/${date.getDate()}`
  }
  return quotaCountdown(t, window.resetAt - now)
}

export function quotaWindowTone(window: QuotaWindow, stale: boolean, now: number): QuotaWindowTone {
  if (stale || windowAwaitingReset(window, now)) return 'stale'
  if (window.informational) return 'ok'
  return quotaTone(windowUsedPct(window) ?? 0, window.exceeded)
}

// 额度页的颜色、进度条竖线和趋势箭头只回答一件事：照现在的速度，重置前会不会用完。
// 竖线是窗口已过去的时间；用量超过竖线 5 点以上为黄，已用满为红。没有窗口时长时退回按用量估计。
export function quotaMeterState(window: QuotaWindow, stale: boolean, now: number): { tone: QuotaWindowTone; pace: ReturnType<typeof quotaPace> } {
  if (stale || windowAwaitingReset(window, now)) return { tone: 'stale', pace: null }
  if (window.informational) return { tone: 'ok', pace: null }
  const used = windowUsedPct(window) ?? 0
  if (window.exceeded || Math.round(used) >= 100) return { tone: 'fail', pace: null }
  const pace = quotaPace(window, now)
  if (pace) return { tone: pace.pace === 'ahead' ? 'ask' : 'ok', pace }
  return { tone: used >= QUOTA_WARN_PCT ? 'ask' : 'ok', pace: null }
}

export function QuotaWindowRow({
  window,
  stale,
  now,
  testId,
  compact = false,
  detail = false
}: {
  window: QuotaWindow
  stale: boolean
  now: number
  testId?: string
  compact?: boolean
  detail?: boolean
}): ReactElement {
  'use no memo' // 时间文案读当前语言
  const t = useT()
  const awaiting = windowAwaitingReset(window, now)
  const greyed = stale || awaiting
  const pct = windowUsedPct(window) ?? 0
  const reset = quotaResetLine(t, window, now)
  const fullForecast = greyed ? null : quotaForecastLine(t, window, now)
  const forecast = compact && fullForecast?.kind !== 'exhaust' ? null : fullForecast
  const subText = [!awaiting ? reset.text : '', forecast?.text ?? ''].filter(Boolean)
  const showSub = subText.length > 0
  const tone = quotaWindowTone(window, stale, now)
  const used = Math.round(Math.min(100, Math.max(0, pct)))
  const pace = detail && !greyed ? quotaPace(window, now) : null
  if (detail) {
    const awaitingTone: QuotaWindowTone = tone === 'ok' && pace?.pace === 'ahead' ? 'ask' : tone
    const notes = [
      window.estimated ? t('quota.estimatedTip') : '',
      pace ? t(`quota.pace.${pace.pace}` as MessageKey) : '',
      forecast?.text ?? '',
      forecast?.tip ?? ''
    ].filter(Boolean)
    const short = awaiting ? '' : quotaShortReset(t, window, now)
    return (
      <div
        className="quota-win"
        data-detail="1"
        data-tone={awaitingTone}
        data-forecast={forecast?.kind || undefined}
        data-sampling={forecast?.kind === 'sampling' || window.estimated ? '1' : undefined}
        data-testid={testId}
        title={[reset.tip, ...notes].filter(Boolean).join(" · ") || undefined}
      >
        <span className="quota-win-label">{quotaWindowName(t, window)}</span>
        <div className="quota-win-bar">
          <Meter aria-label={window.label} value={awaiting ? 0 : used} minValue={0} maxValue={100} tone={METER_TONE[awaitingTone]} />
          {pace ? <span className="quota-win-tick" style={{ left: `${Math.min(99, Math.max(1, 100 - pace.timeLeftPct))}%` }} aria-hidden="true" /> : null}
        </div>
        <span className="quota-win-reset ui-meta-num" title={reset.tip || undefined}>{short}</span>
        <span className="quota-win-value ui-meta-num">{awaiting ? t('quota.resetDue') : t('quota.usedInline', { pct: used })}</span>
      </div>
    )
  }
  return (
    <div
      className="quota-win"
      data-tone={tone}
      data-forecast={forecast?.kind || undefined}
      data-compact={compact ? '1' : undefined}
      data-testid={testId}
      title={compact && subText.length > 0 ? subText.join(' · ') : undefined}
    >
      <div className="quota-win-top">
        <span className="quota-win-label">{window.label}</span>
        {window.estimated ? (
          <span title={t('quota.estimatedTip')}>
            <Badge>{t('quota.estimated')}</Badge>
          </span>
        ) : null}
        <span className="quota-win-value ui-meta-num" title={awaiting ? reset.tip : undefined}>
          {awaiting ? t('quota.resetDue') : t('quota.usedInline', { pct: used })}
        </span>
      </div>
      <div className="quota-win-bar">
        <Meter
          aria-label={window.label}
          value={awaiting ? 0 : used}
          minValue={0}
          maxValue={100}
          tone={METER_TONE[tone]}
        />
        {pace ? (
          <span
            className="quota-win-tick"
            style={{ left: `${Math.min(99, Math.max(1, 100 - pace.timeLeftPct))}%` }}
            title={t('quota.paceTip')}
            aria-hidden="true"
          />
        ) : null}
      </div>
      {showSub ? (
        <div className="quota-win-sub">
          {pace ? <span className="quota-win-pace" data-pace={pace.pace}>{t(`quota.pace.${pace.pace}` as MessageKey)}</span> : null}
          {!awaiting && reset.text ? <span title={reset.tip}>{reset.text}</span> : null}
          {forecast?.text ? (
            <span className="quota-win-forecast" data-testid={testId ? `${testId}-forecast` : undefined} title={forecast.tip || undefined}>
              {forecast.text}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
