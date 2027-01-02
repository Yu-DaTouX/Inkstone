import { CapabilityCommandError, type CapabilityCommandResult } from '../capability-server'
import { localMinute, parseTimerClock, parseTimerDelay, TIMER_MAX_MS, TIMER_MIN_MS, TIMER_NOTE_MAX, TIMERS_PER_SESSION, timerSpan, type SessionTimer } from '../../shared/session-timer'
import type { SessionTimers } from '../session-timers'
import { isSafeSessionId } from '../session-id'

const USAGE = 'Pass `after` ("30m", "4h5m") or `at` ("14:30", "2027-01-02 14:30") together with `note`.'
const bad = (message: string): never => { throw new CapabilityCommandError('bad_params', message) }
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

function fireTime(params: Record<string, unknown>, now: number): number {
  const [after, at] = [text(params.after), text(params.at)]
  if (!after === !at) return bad(after ? 'Use either `after` or `at`, not both.' : USAGE)
  const delay = after ? parseTimerDelay(after) : null
  const fireAt = after ? delay === null ? null : now + delay : parseTimerClock(at, now)
  if (fireAt === null) return bad(`Could not read that time. ${USAGE}`)
  if (fireAt - now < TIMER_MIN_MS) return bad(after ? 'The shortest timer is 1 minute. For less, just wait in the command itself.' : `${localMinute(fireAt)} is already past or under 1 minute away (now ${localMinute(now)}).`)
  if (fireAt - now > TIMER_MAX_MS) return bad('The longest timer is 30 days.')
  return fireAt
}

const view = (timer: SessionTimer, now: number): Record<string, unknown> => ({
  id: timer.id,
  at: localMinute(timer.fireAt),
  ...(timer.held ? { held: timer.held } : { in: timerSpan(timer.fireAt - now) }),
  note: timer.note
})

export function runTimerCommand(timers: SessionTimers | undefined, sessionId: string | undefined, command: string, params: Record<string, unknown>): CapabilityCommandResult {
  if (!timers || !isSafeSessionId(sessionId)) throw new CapabilityCommandError('timer_unavailable', 'Timers are not available in this environment.')
  const now = Date.now()
  if (command === 'timer.cancel') {
    const id = text(params.id)
    if (!id) return bad('Pass the timer `id`.')
    if (!timers.cancel(id, sessionId)) throw new CapabilityCommandError('timer_not_found', `No timer ${id} in this session. It may have fired or been cancelled.`)
    return { summary: { kind: 'timer-cancel', id } }
  }
  if (command === 'timer.set') {
    const note = text(params.note)
    if (!note) return bad(`\`note\` is required: what to do when it fires. ${USAGE}`)
    if (note.length > TIMER_NOTE_MAX) return bad(`\`note\` can be at most ${TIMER_NOTE_MAX} characters; put details in a file and name it.`)
    const timer = timers.add({ sessionId, note, fireAt: fireTime(params, now) })
    if (timer === 'full') throw new CapabilityCommandError('timer_limit', `This session already has ${TIMERS_PER_SESSION} timers. Cancel one first.`)
    return { summary: { kind: 'timer-set', ...view(timer, now) } }
  }
  const list = timers.list(sessionId).map((timer) => view(timer, now))
  return { data: { timers: list }, summary: { kind: 'timer-list', count: list.length, timers: list } }
}
