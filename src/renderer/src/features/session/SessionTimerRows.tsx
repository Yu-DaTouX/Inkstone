import { useEffect, useState, type JSX } from 'react'
import type { SessionTimer } from '../../../../shared/session-timer'
import { currentLang, useT } from '../../i18n'
import { uiText } from '../../i18n/ui-text'
import { hourCycleOption } from '../../lib/time-format'
import { useStore } from '../../state/store'
import { IconButton } from '../../ui'
import { Icon } from './Icon'
import './session-timers.css'

const MINUTE_MS = 60_000
const DAY_MINUTES = 1440

/** 平时半分钟走一格，最后两分钟一秒一格 */
function useCountdown(next: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const left = next - now
    if (left <= 0) return undefined
    const timer = setTimeout(() => setNow(Date.now()), left < 2 * MINUTE_MS ? 1_000 : 30_000)
    return () => clearTimeout(timer)
  }, [next, now])
  return now
}

function dueTime(at: number, now: number): string {
  const date = new Date(at)
  const clock = date.toLocaleTimeString(currentLang(), { hour: '2-digit', minute: '2-digit', ...hourCycleOption() })
  return date.toDateString() === new Date(now).toDateString() ? clock : `${date.toLocaleDateString(currentLang(), { month: 'short', day: 'numeric' })} ${clock}`
}

function TimerRing({ left }: { left: number }): JSX.Element {
  return (
    <span className="v3-timer__ring" aria-hidden>
      <svg className="v3-timer__arc" viewBox="0 0 28 28">
        <circle className="v3-timer__track" cx="14" cy="14" r="12.5" />
        <circle className="v3-timer__left" cx="14" cy="14" r="12.5" pathLength="100" strokeDasharray="100" strokeDashoffset={100 - left * 100} strokeLinecap={left > 0 ? 'round' : 'butt'} />
      </svg>
      <Icon name="clock" size={14} />
    </span>
  )
}

function TimerRow({ timer }: { timer: SessionTimer }): JSX.Element {
  // 时间文案读当前语言
  'use no memo'
  const t = useT()
  const now = useCountdown(timer.fireAt)
  const [busy, setBusy] = useState(false)
  const left = Math.max(0, timer.fireAt - now)
  const minutes = Math.ceil(left / MINUTE_MS)
  const span = minutes >= DAY_MINUTES ? t('timer.leftD', { d: Math.floor(minutes / DAY_MINUTES), h: Math.floor(minutes / 60) % 24 })
    : minutes >= 60 ? t('quota.resume.leftHM', { h: Math.floor(minutes / 60), m: minutes % 60 })
    : t('quota.resume.leftM', { m: minutes })
  const time = dueTime(timer.fireAt, now)
  const run = async (action: 'now' | 'cancel'): Promise<void> => {
    setBusy(true)
    const done = await window.yan.sessionTimer(action, timer.id).catch(() => false)
    if (!done) useStore.getState().notify('error', uiText('state.error.commandFailed'))
    setBusy(false)
  }
  return (
    <div className="v3-timer" data-testid="session-timer-row" data-held={timer.held}>
      <TimerRing left={timer.held ? 1 : left / Math.max(1, timer.fireAt - timer.createdAt)} />
      <div className="v3-timer__text">
        <div className="v3-timer__title" title={timer.held ? t(`timer.held.${timer.held}`, { time }) : undefined}>
          {timer.held ? t(`timer.held.${timer.held}`, { time }) : left > 0 ? t('timer.due', { time, left: span }) : t('timer.firing', { time })}
        </div>
        <div className="v3-timer__note" title={timer.note}>{timer.note}</div>
      </div>
      <div className="v3-timer__actions">
        <IconButton size="sm" isDisabled={busy} aria-label={t('timer.now')} tooltip={t('timer.now')} onPress={() => void run('now')} data-testid="session-timer-now"><Icon name="play" size={14} /></IconButton>
        <IconButton size="sm" isDisabled={busy} aria-label={t('timer.cancel')} tooltip={t('timer.cancel')} onPress={() => void run('cancel')} data-testid="session-timer-cancel"><Icon name="close" size={14} /></IconButton>
      </div>
    </div>
  )
}

/** 本会话设好的计时器，贴在最后一轮下面 */
export function SessionTimerRows({ sessionId }: { sessionId: string | null | undefined }): JSX.Element | null {
  const timers = useStore((s) => (sessionId ? s.sessionTimers?.[sessionId] : undefined))
  if (!timers?.length) return null
  return (
    <div className="v3-timers" data-testid="session-timers">
      {timers.map((timer) => <TimerRow key={timer.id} timer={timer} />)}
    </div>
  )
}
