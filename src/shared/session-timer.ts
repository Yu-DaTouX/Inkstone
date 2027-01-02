import { HOST_NOTICE_BOUNDARY, TIMER_NOTICE_HEAD } from './host-notice-text'

export type SessionTimerHold = 'stopped' | 'late' | 'failed'

export interface SessionTimer {
  id: string
  sessionId: string
  note: string
  createdAt: number
  fireAt: number
  /** 到点了但没有自动继续的原因，等用户决定 */
  held?: SessionTimerHold
}

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

export const TIMER_MIN_MS = MINUTE
export const TIMER_MAX_MS = 30 * DAY
export const TIMER_NOTE_MAX = 2_000
export const TIMERS_PER_SESSION = 5
/** 砚没开着或电脑在休眠时错过的，超过这么久就不自动开工 */
export const TIMER_LATE_MAX_MS = 12 * 60 * MINUTE

const UNIT: Record<string, number> = { d: DAY, h: 60 * MINUTE, m: MINUTE, s: 1_000 }

/** 「4h 5m」「90s」「1.5h」；写不对返回 null */
export function parseTimerDelay(value: string): number | null {
  const text = value.trim().toLowerCase().replace(/(\d)\s*(?:days?|hours?|hrs?|minutes?|mins?|seconds?|secs?)\b/g, (match, digit: string) => digit + match.slice(1).trim()[0])
  if (!/^(?:\d+(?:\.\d+)?\s*[dhms]\s*)+$/.test(text)) return null
  let total = 0
  for (const [, amount, unit] of text.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/g)) total += Number(amount) * UNIT[unit]
  return Number.isFinite(total) ? Math.round(total) : null
}

/** 「14:30」取下一次到这个点；「2027-01-02 14:30」按本机时间，带时区的照时区算 */
export function parseTimerClock(value: string, now: number): number | null {
  const text = value.trim()
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text)
  if (clock) {
    const [hour, minute, second] = [Number(clock[1]), Number(clock[2]), Number(clock[3] ?? 0)]
    if (hour > 23 || minute > 59 || second > 59) return null
    const at = new Date(now)
    at.setHours(hour, minute, second, 0)
    if (at.getTime() <= now) at.setDate(at.getDate() + 1)
    return at.getTime()
  }
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}/.test(text)) return null
  const at = Date.parse(text.replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T').replace(/T(\d):/, 'T0$1:'))
  return Number.isFinite(at) ? at : null
}

export function localMinute(at: number): string {
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function timerSpan(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / MINUTE))
  const [days, hours, rest] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60]
  return [days && `${days}d`, hours && `${hours}h`, (rest || (!days && !hours)) && `${rest}m`].filter(Boolean).join(' ')
}

const LATE_NOTE_MS = 2 * MINUTE

/** 同一会话一起到点的合成一条，只唤醒一次 */
export function buildTimerNotice(timers: readonly SessionTimer[], now: number): string {
  return [
    TIMER_NOTICE_HEAD,
    `现在：${localMinute(now)}`,
    ...timers.flatMap((timer) => [
      `计时器 ${timer.id}：定在 ${localMinute(timer.fireAt)}${now - timer.fireAt > LATE_NOTE_MS ? `，晚了 ${timerSpan(now - timer.fireAt)}` : ''}`,
      `备忘：${JSON.stringify(timer.note)}`
    ]),
    '备忘是你设计时器时写给自己的。先看情况有没有变，再接着做；还要再等就重新设一个计时器。',
    HOST_NOTICE_BOUNDARY
  ].join('\n')
}
