import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { QuotaWindow } from '../shared/ipc'
import { WINDOW_DURATION } from '../shared/quota-forecast'
import { subscriptions, subscriptionSchedule, type Subscription, type SubscriptionSchedule } from '../shared/subscription-schedule'
import { atomicWriteFile } from './atomic-write'

interface ScheduleHost {
  dir: string
  load: () => Promise<SubscriptionSchedule | undefined>
  signedIn: (provider: Subscription) => Promise<boolean>
  windows: (provider: Subscription) => Promise<QuotaWindow[] | undefined>
  notify: (provider: Subscription) => void
  send: (model: string, signal: AbortSignal) => Promise<unknown>
}

const minute = 60_000
interface Watch { nextCheck: number; resetAt?: number }

export function dailyRequests(host: ScheduleHost) {
  const controller = new AbortController()
  const { signal } = controller
  const busy = new Set<Subscription>()
  const watches = new Map<Subscription, Watch>()
  const pad = (n: number): string => String(n).padStart(2, '0')

  async function claimDay(provider: Subscription, day: string): Promise<boolean> {
    const file = join(host.dir, `daily-request-${provider}.txt`)
    const last = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return ''
    })
    if (last === day || signal.aborted) return false
    await atomicWriteFile(file, day, { durable: true })
    return true
  }

  async function checkReset(provider: Subscription, watch: Watch, now: number) {
    // 只认运行期间观察到的未来截止时间，不推算离线期间的窗口。
    const due = watch.resetAt !== undefined && watch.resetAt <= now
    watch.nextCheck = due ? now + minute : Math.min(now + 5 * minute, watch.resetAt ?? Infinity)
    const windows = await host.windows(provider)
    const current = windows?.find(w => w.durationMs === WINDOW_DURATION.fiveHour && !w.estimated && !w.informational)
    if (!current || !windows || signal.aborted) return
    const reset = current.resetAt
    if (reset !== undefined && (!Number.isFinite(reset) || reset <= now)) return
    const previous = watch.resetAt
    watch.resetAt = reset
    watch.nextCheck = Math.min(now + 5 * minute, reset ?? Infinity)
    if (!due || previous === undefined || now - previous > 5 * minute) return
    // 额度接口可能在边界后仍返回旧用量；已有新用量时也无需再发 ping。
    if (reset === undefined && current.used !== 0) {
      watch.resetAt = previous
      watch.nextCheck = now + minute
      return
    }
    const blocked = windows.some(w => !w.informational && (w.exceeded || w.used >= w.total))
    return { renew: current.used === 0 && !blocked }
  }

  async function run(provider: Subscription, schedule: SubscriptionSchedule, now: number, day: string, time: string) {
    if (busy.has(provider) || signal.aborted) return
    const row = schedule[provider]
    const daily = row.enabled && row.time === time
    if (!row.notifyReset && !row.autoRenew) watches.delete(provider)
    else if (!watches.has(provider)) watches.set(provider, { nextCheck: now })
    const watch = watches.get(provider)
    const check = watch && watch.nextCheck <= now
    if (!daily && !check) return
    busy.add(provider)
    try {
      if (!await host.signedIn(provider)) {
        watches.delete(provider)
        return
      }
      const reset = check ? await checkReset(provider, watch, now).catch(() => undefined) : undefined
      if (signal.aborted) return
      const latest = subscriptionSchedule(await host.load())[provider]
      if (reset && latest.notifyReset) {
        try { host.notify(provider) } catch { console.warn(`[daily-request] ${provider} notification failed`) }
      }
      const sendDaily = daily && latest.enabled && latest.time === time && await claimDay(provider, day)
      if (!sendDaily && !(reset?.renew && latest.autoRenew)) return
      if (signal.aborted || !await host.signedIn(provider) || signal.aborted) return
      // 两个触发条件同一分钟只发一次；发送前已消耗本次触发，超时不重试。
      if (watch) watch.nextCheck = now + minute
      await host.send(`${provider}/${latest.model}`, signal)
    } catch {
      if (!signal.aborted) console.warn(`[daily-request] ${provider} failed`)
    } finally {
      busy.delete(provider)
    }
  }

  async function tick(now: Date): Promise<void> {
    const schedule = subscriptionSchedule(await host.load())
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`
    await Promise.all(subscriptions.map(provider => run(provider, schedule, now.getTime(), day, time)))
  }

  function start(): () => void {
    let timer: NodeJS.Timeout
    const poll = (): void => {
      const now = new Date()
      timer = setTimeout(poll, minute - now.getTime() % minute)
      void tick(now).catch(() => console.warn('[daily-request] settings unavailable'))
    }
    poll()
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }
  return { start, tick }
}
