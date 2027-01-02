import { randomUUID } from 'node:crypto'
import { TIMER_LATE_MAX_MS, TIMER_MAX_MS, TIMER_NOTE_MAX, TIMERS_PER_SESSION, type SessionTimer, type SessionTimerHold } from '../shared/session-timer'
import { isSafeSessionId } from './session-id'

/** sent 已送到；wait 会话或额度暂时不方便，不计次数；retry 出错，计次数；gone 会话没了 */
export type TimerDelivery = 'sent' | 'wait' | 'retry' | 'gone'

interface Ports {
  save(json: string): void
  publish(timers: SessionTimer[]): void
  /** 用户亲手停掉、还没再发言的会话 */
  isStopped(sessionId: string): boolean
  /** has：送出前再看一眼，用户可能刚取消 */
  deliver(sessionId: string, timers: readonly SessionTimer[], has: (id: string) => boolean): Promise<TimerDelivery>
  error(error: unknown): void
}

interface Entry extends SessionTimer {
  next: number
  attempts: number
  /** 用户点了「现在继续」，不再看停止标记和晚了多久 */
  forced?: boolean
}

const POLL_MS = 30_000
const RETRY_MS = 30_000
const STAGGER_MS = 5_000
const MAX_ATTEMPTS = 20
const HOLDS = new Set<SessionTimerHold>(['stopped', 'late', 'failed'])
const time = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 8.64e15

function restore(json: string): Entry[] {
  try {
    const data = JSON.parse(json)
    if (data?.version !== 1 || !Array.isArray(data.timers)) return []
    return data.timers
      .filter((t: SessionTimer) => t && typeof t.id === 'string' && /^tm-[0-9a-f]{8}$/.test(t.id) && isSafeSessionId(t.sessionId) &&
        typeof t.note === 'string' && !!t.note && t.note.length <= TIMER_NOTE_MAX && time(t.createdAt) && time(t.fireAt))
      .map(({ id, sessionId, note, createdAt, fireAt, held }: SessionTimer) => ({ id, sessionId, note, createdAt, fireAt, ...(held && HOLDS.has(held) ? { held } : {}), next: fireAt, attempts: 0 }))
  } catch { return [] }
}

const view = ({ id, sessionId, note, createdAt, fireAt, held }: Entry): SessionTimer => ({ id, sessionId, note, createdAt, fireAt, ...(held ? { held } : {}) })

/** 等的时候只有这里一个系统定时器，不占模型、终端或会话进程；存盘，砚重开后接着算 */
export class SessionTimers {
  private timers: Entry[] = []
  private handle?: ReturnType<typeof setTimeout>
  private busy = false
  private suspended = true
  private stopped = false
  private notBefore = -Infinity

  constructor(private ports: Ports) {}

  load(json: string): void {
    this.timers = restore(json)
    if (this.timers.length) this.ports.publish(this.snapshot())
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.handle)
  }

  suspend(): void {
    this.suspended = true
    clearTimeout(this.handle)
  }

  wake(): void {
    this.suspended = false
    this.schedule()
  }

  snapshot(): SessionTimer[] {
    return [...this.timers].sort((a, b) => a.fireAt - b.fireAt).map(view)
  }

  list(sessionId: string): SessionTimer[] {
    return this.snapshot().filter((timer) => timer.sessionId === sessionId)
  }

  /** 还会自动唤醒会话的 */
  waiting(sessionId: string): boolean {
    return this.timers.some((timer) => timer.sessionId === sessionId && !timer.held)
  }

  waitingWithin(ms: number): boolean {
    return this.timers.some((timer) => !timer.held && timer.fireAt - Date.now() <= ms)
  }

  add(input: { sessionId: string; note: string; fireAt: number }): SessionTimer | 'full' {
    if (this.timers.filter((timer) => timer.sessionId === input.sessionId).length >= TIMERS_PER_SESSION) return 'full'
    const now = Date.now()
    const fireAt = Math.min(input.fireAt, now + TIMER_MAX_MS)
    const entry: Entry = { id: `tm-${randomUUID().slice(0, 8)}`, ...input, fireAt, createdAt: now, next: fireAt, attempts: 0 }
    this.timers.push(entry)
    // 存不下就当没设成，否则模型以为会被叫醒
    try { this.persist() } catch (error) {
      this.timers = this.timers.filter((timer) => timer !== entry)
      throw error
    }
    this.ports.publish(this.snapshot())
    this.schedule()
    return view(entry)
  }

  cancel(id: string, sessionId?: string): boolean {
    return this.remove((timer) => timer.id === id && (sessionId === undefined || timer.sessionId === sessionId))
  }

  cancelSession(sessionId: string): void {
    this.remove((timer) => timer.sessionId === sessionId)
  }

  fireNow(id: string): boolean {
    const entry = this.timers.find((timer) => timer.id === id)
    if (!entry) return false
    Object.assign(entry, { held: undefined, forced: true, next: 0, attempts: 0 })
    this.notBefore = -Infinity
    this.changed()
    return true
  }

  private remove(match: (timer: Entry) => boolean): boolean {
    const rest = this.timers.filter((timer) => !match(timer))
    if (rest.length === this.timers.length) return false
    this.timers = rest
    this.changed()
    return true
  }

  private persist(): void {
    this.ports.save(JSON.stringify({ version: 1, timers: this.timers.map(view) }))
  }

  private changed(): void {
    try { this.persist() } catch (error) { this.ports.error(error) }
    this.ports.publish(this.snapshot())
    this.schedule()
  }

  private schedule(): void {
    clearTimeout(this.handle)
    if (this.busy || this.stopped || this.suspended || !this.timers.length) return
    const now = Date.now()
    const next = Math.max(this.notBefore, Math.min(...this.timers.map((timer) => (timer.held && timer.held !== 'stopped' ? Infinity : timer.next))))
    // 系统时间会被改、电脑会睡着，不信一次睡到点
    this.handle = setTimeout(() => void this.tick(), Math.min(POLL_MS, Math.max(0, next - now)))
    this.handle.unref?.()
  }

  private async tick(): Promise<void> {
    this.busy = true
    try {
      await this.round()
    } catch (error) {
      this.ports.error(error)
    } finally {
      this.busy = false
      this.schedule()
    }
  }

  private async round(): Promise<void> {
    const now = Date.now()
    if (now < this.notBefore) return
    let held = false
    const hold = (timer: Entry, reason: SessionTimerHold | undefined): void => {
      if (timer.held === reason) return
      timer.held = reason
      held = true
    }
    const due = this.timers.filter((timer) => (timer.forced || timer.fireAt <= now) && timer.next <= now && timer.held !== 'late' && timer.held !== 'failed')
    for (const timer of due) {
      if (timer.forced) continue
      if (now - timer.fireAt > TIMER_LATE_MAX_MS) hold(timer, 'late')
      else if (this.ports.isStopped(timer.sessionId)) {
        hold(timer, 'stopped')
        timer.next = now + RETRY_MS
      } else hold(timer, undefined)
    }
    if (held) this.changed()
    const first = due.filter((timer) => !timer.held).sort((a, b) => a.fireAt - b.fireAt)[0]
    if (!first) return
    const batch = due.filter((timer) => !timer.held && timer.sessionId === first.sessionId)
    const result = await this.ports.deliver(first.sessionId, batch.map(view), (id) => this.timers.some((timer) => timer.id === id)).catch((error): TimerDelivery => {
      this.ports.error(error)
      return 'retry'
    })
    if (this.stopped) return
    if (result === 'sent' || result === 'gone') {
      const ids = new Set(batch.map((timer) => timer.id))
      // 几个会话同时到点时隔开几秒，不一起开工
      if (result === 'sent') this.notBefore = Date.now() + STAGGER_MS
      this.remove((timer) => ids.has(timer.id))
      return
    }
    let failed = false
    for (const timer of batch) {
      timer.next = Date.now() + RETRY_MS
      if (result === 'wait' || ++timer.attempts < MAX_ATTEMPTS) continue
      timer.held = 'failed'
      timer.forced = false
      failed = true
    }
    if (failed) this.changed()
  }
}
