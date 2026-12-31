import type { ProviderQuota } from '../shared/ipc'
import { blockedQuotaWindows, QUOTA_EARLY_RESET_MS, QUOTA_RESUME_MAX_ATTEMPTS, QUOTA_RESUME_POLL_MS, quotaClearlyFree, quotaHoldUntil, quotaWindowReset, RESET_GRACE_MS, type QuotaResumeWait } from '../shared/quota-resume'
import { isSafeSessionId } from './session-id'

export interface QuotaTarget {
  sessionId: string
  provider: string
  errorAt: number
}

interface Wait extends QuotaTarget {
  manual: boolean
  armedAt: number
  attempts: number
  resetAt?: number
  confirmed?: boolean
  next: number
  generation: number
  freeSince?: number
}

interface Ports {
  save(json: string): void
  publish(waits: QuotaResumeWait[]): void
  isArchived(sessionId: string): Promise<boolean>
  quota(provider: string): Promise<ProviderQuota>
  resume(target: QuotaTarget & { manual: boolean }, claim: () => boolean, pending: () => boolean, rejected: () => void): Promise<void>
  error(error: unknown): void
}

const STAGGER = 10_000
const FAILURE_WINDOW = 30 * 60_000
const time = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 8.64e15

function valid(target: QuotaTarget): boolean {
  return isSafeSessionId(target.sessionId) && typeof target.provider === 'string' && /^[a-z0-9_.:-]{1,160}$/i.test(target.provider) && time(target.errorAt)
}

function restore(json: string): Wait[] {
  try {
    const data = JSON.parse(json)
    if (data?.version !== 1 || !Array.isArray(data.waits)) return []
    return data.waits.filter((w: Wait) => w && valid(w) && typeof w.manual === 'boolean' && time(w.armedAt) &&
      (w.resetAt === undefined || time(w.resetAt)) && Number.isInteger(w.attempts) && w.attempts >= 0 && w.attempts < QUOTA_RESUME_MAX_ATTEMPTS)
      .map(({ sessionId, provider, errorAt, manual, armedAt, attempts, resetAt, confirmed }: Wait) => ({ sessionId, provider, errorAt, manual, armedAt, attempts, resetAt, confirmed: confirmed === true, next: 0, generation: 0 }))
  } catch { return [] }
}

export class QuotaResumes {
  private waits = new Map<string, Wait>()
  private sent = new Map<string, { at: number; attempts: number }>()
  private timer?: ReturnType<typeof setTimeout>
  private busy = false
  private submitting?: Wait
  private stopped = false
  private suspended = false
  private epoch = 0
  private lastStart = -Infinity
  private enabled = false

  constructor(private ports: Ports) {}

  start(json: string, enabled: boolean): void {
    this.enabled = enabled
    const saved = restore(json)
    for (const w of saved) if (enabled || w.manual) this.waits.set(w.sessionId, w)
    if (saved.length) this.changed()
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.timer)
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) {
      this.submitting = undefined
      this.sent.clear()
      this.waits.clear()
      this.changed()
    }
  }

  snapshot(): QuotaResumeWait[] {
    return Array.from(this.waits.values(), ({ sessionId, armedAt, resetAt }) => ({ sessionId, armedAt, resetAt }))
  }

  view(id: string): QuotaResumeWait | undefined {
    const w = this.waits.get(id)
    return w && { sessionId: id, armedAt: w.armedAt, resetAt: w.resetAt }
  }

  exhausted(sessionId: string, provider: string, errorAt: number): void {
    this.arm({ sessionId, provider, errorAt })
  }

  arm(target: QuotaTarget, manual = false): boolean {
    if (this.stopped || (!manual && !this.enabled) || !valid(target)) return false
    const { sessionId, provider, errorAt } = target
    const current = this.waits.get(sessionId)
    if (current) return current.errorAt === errorAt && current.provider === provider
    const now = Date.now()
    for (const [id, sent] of this.sent) if (now - sent.at >= FAILURE_WINDOW) this.sent.delete(id)
    const attempts = manual ? 0 : this.sent.get(sessionId)?.attempts ?? 0
    if (attempts >= QUOTA_RESUME_MAX_ATTEMPTS) return false
    this.waits.set(sessionId, { sessionId, provider, errorAt, manual, armedAt: now, attempts, next: 0, generation: 0 })
    this.changed()
    return true
  }

  cancelArmed(id: string, armedAt: number): boolean {
    const wait = this.waits.get(id) ?? this.submitting
    if (wait?.sessionId !== id || wait.armedAt !== armedAt) return false
    this.cancel(id)
    return true
  }

  cancel(id: string): void {
    if (this.submitting?.sessionId === id) this.submitting = undefined
    this.sent.delete(id)
    if (this.waits.delete(id)) this.changed()
  }

  observe(id: string, provider: string | undefined, running: boolean): void {
    const wait = this.waits.get(id)
    if (this.submitting?.sessionId === id && (running || (provider && provider !== this.submitting.provider))) this.submitting = undefined
    if (wait && (running || (provider && provider !== wait.provider))) this.cancel(id)
  }

  suspend(): void {
    this.suspended = true
    this.epoch++
    clearTimeout(this.timer)
  }

  wake(): void {
    this.suspended = false
    this.epoch++
    for (const wait of this.waits.values()) {
      wait.next = 0
      wait.freeSince = undefined
    }
    this.schedule()
  }

  accountChanged(provider?: string): void {
    if (this.stopped || !provider) return
    if (this.submitting?.provider === provider) this.submitting = undefined
    let matched = false
    for (const w of this.waits.values()) {
      if (w.provider !== provider) continue
      w.confirmed = false
      w.resetAt = undefined
      w.freeSince = undefined
      w.next = 0
      w.generation++
      matched = true
    }
    if (matched) this.changed()
  }

  private persist(): void {
    const waits = Array.from(this.waits.values(), ({ next: _, generation: __, freeSince: ___, ...w }) => w)
    this.ports.save(JSON.stringify({ version: 1, waits }))
  }

  private changed(): void {
    try { this.persist() } catch (e) { this.ports.error(e) }
    this.ports.publish(this.snapshot())
    this.schedule()
  }

  private schedule(): void {
    clearTimeout(this.timer)
    if (this.busy || this.stopped || this.suspended || !this.waits.size) return
    const next = Math.min(...Array.from(this.waits.values(), w => w.next))
    this.timer = setTimeout(() => void this.tick(), Math.min(QUOTA_RESUME_POLL_MS, Math.max(0, next - Date.now())))
    this.timer.unref?.()
  }

  private async tick(): Promise<void> {
    this.busy = true
    try {
      const now = Date.now()
      for (const w of [...this.waits.values()]) {
        if (!this.current(w) || (w.next > now && w.next <= now + QUOTA_RESUME_POLL_MS)) continue
        w.next = now + QUOTA_RESUME_POLL_MS
        try { await this.check(w) } catch (e) { this.ports.error(e) }
      }
    } finally {
      this.busy = false
      this.schedule()
    }
  }

  private current(w: Wait): boolean {
    return !this.stopped && !this.suspended && this.waits.get(w.sessionId) === w
  }

  private async check(w: Wait): Promise<void> {
    const epoch = this.epoch
    const generation = w.generation
    const pending = () => this.current(w) && epoch === this.epoch && generation === w.generation
    // 归档可能先于换号失败回执；不能等额度恢复后才发现会话已归档。
    const archived = await this.ports.isArchived(w.sessionId)
    if (!pending()) return
    if (archived) return this.cancel(w.sessionId)
    const snapshot = await this.ports.quota(w.provider)
    if (!pending()) return
    const fresh = () => {
      const age = Date.now() - snapshot.checkedAt
      return time(snapshot.checkedAt) && age >= 0 && age < QUOTA_RESUME_POLL_MS
    }
    if (!fresh() || snapshot.provider !== w.provider) return
    if (!snapshot.supported) return this.cancel(w.sessionId)
    const windows = snapshot.windows?.filter(x => !x.informational && Number.isFinite(x.used) && x.total > 0)
    if (snapshot.error || snapshot.staleError || !windows?.length) return
    const now = Date.now()
    const blocked = blockedQuotaWindows(windows).length > 0
    const backoff = quotaHoldUntil([], w.armedAt, w.attempts)
    const suspectLag = !w.confirmed && snapshot.checkedAt < quotaHoldUntil([], w.errorAt, 0) &&
      (!w.resetAt || snapshot.checkedAt < w.resetAt)
    const previous = w.resetAt ?? backoff
    const reported = quotaWindowReset(windows, now, suspectLag)
    const confirmed = !!w.confirmed || (blocked && reported !== undefined)
    if (!quotaClearlyFree(windows)) w.freeSince = undefined
    else w.freeSince ??= now
    // 提前重置只试一次：若仍被拒，attempts 已大于 0，回到按原定时间等，避免把重试次数耗光。
    const early = confirmed && w.attempts === 0 && w.freeSince !== undefined && now - w.freeSince >= QUOTA_EARLY_RESET_MS
    const resetAt = reported ?? (early ? Math.min(previous, snapshot.checkedAt - RESET_GRACE_MS)
      : confirmed || suspectLag ? previous : Math.min(previous, backoff))
    if (w.resetAt !== resetAt || w.confirmed !== confirmed) {
      w.confirmed = confirmed
      w.resetAt = resetAt
      this.changed()
    }
    const readyAt = resetAt + RESET_GRACE_MS
    if (readyAt > now) {
      w.next = Math.min(now + QUOTA_RESUME_POLL_MS, readyAt)
      return
    }
    if (blocked || snapshot.checkedAt < readyAt) return
    const delay = STAGGER - (performance.now() - this.lastStart)
    if (delay > 0) {
      w.next = now + Math.ceil(delay)
      return
    }
    await this.ports.resume(w, () => {
      if (!pending() || !fresh() || Date.now() < readyAt) return false
      // 持久化消费和队列提交之间不能让出事件循环。
      this.waits.delete(w.sessionId)
      try { this.persist() } catch (e) {
        this.waits.set(w.sessionId, w)
        this.ports.error(e)
        return false
      }
      this.submitting = w
      this.lastStart = performance.now()
      this.sent.set(w.sessionId, { at: Date.now(), attempts: w.attempts + 1 })
      this.ports.publish(this.snapshot())
      return true
    }, pending, () => {
      if (this.submitting !== w || this.stopped || epoch !== this.epoch || this.waits.has(w.sessionId)) return
      const attempts = w.attempts + 1
      if (attempts >= QUOTA_RESUME_MAX_ATTEMPTS) return
      const armedAt = Date.now()
      this.waits.set(w.sessionId, { ...w, attempts, armedAt, confirmed: false, resetAt: quotaHoldUntil([], armedAt, attempts), next: 0 })
      this.changed()
    }).finally(() => {
      if (this.submitting === w) this.submitting = undefined
    })
  }
}
