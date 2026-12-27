import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { QuotaWindow } from '../shared/ipc'
import { WINDOW_DURATION } from '../shared/quota-forecast'
import { subscriptions, subscriptionSchedule, type Subscription, type SubscriptionSchedule } from '../shared/subscription-schedule'
import { atomicWriteFile } from './atomic-write'

interface ScheduleHost {
  dir: string
  load: () => Promise<SubscriptionSchedule | undefined>
  // account 不传表示跟随当前账号
  signedIn: (provider: Subscription, account?: string) => Promise<boolean>
  activeAccount: (provider: Subscription) => Promise<string | undefined>
  windows: (provider: Subscription, account?: string) => Promise<QuotaWindow[] | undefined>
  notify: (provider: Subscription, account?: string) => void | Promise<void>
  send: (model: string, signal: AbortSignal, account?: string) => Promise<unknown>
}

const minute = 60_000
interface Watch { nextCheck: number; resetAt?: number; owner?: string }
interface Target { id: string; provider: Subscription; account?: string }

const targetsOf = (provider: Subscription, accounts: string[]): Target[] =>
  accounts.length ? accounts.map(account => ({ id: `${provider}|${account}`, provider, account })) : [{ id: provider, provider }]

export function dailyRequests(host: ScheduleHost) {
  const controller = new AbortController()
  const { signal } = controller
  const busy = new Set<string>()
  const watches = new Map<string, Watch>()
  const pad = (n: number): string => String(n).padStart(2, '0')

  async function claimDay({ provider, account }: Target, day: string): Promise<boolean> {
    const suffix = account ? `-${createHash('sha256').update(account).digest('hex').slice(0, 16)}` : ''
    const file = join(host.dir, `daily-request-${provider}${suffix}.txt`)
    const last = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return ''
    })
    if (last === day || signal.aborted) return false
    await atomicWriteFile(file, day, { durable: true })
    return true
  }

  async function checkReset({ provider, account }: Target, watch: Watch, now: number) {
    // 只认运行期间观察到的未来截止时间，不推算离线期间的窗口。
    const due = watch.resetAt !== undefined && watch.resetAt <= now
    const late = due && now - watch.resetAt! > 5 * minute
    watch.nextCheck = due ? now + (late ? 5 : 1) * minute : Math.min(now + 5 * minute, watch.resetAt ?? Infinity)
    const windows = await host.windows(provider, account)
    const current = windows?.find(w => w.durationMs === WINDOW_DURATION.fiveHour && !w.estimated && !w.informational)
    if (!current || !windows || signal.aborted) return
    const reset = current.resetAt
    if (reset !== undefined && (!Number.isFinite(reset) || reset <= now)) return
    const previous = watch.resetAt
    watch.resetAt = reset
    watch.nextCheck = Math.min(now + 5 * minute, reset ?? Infinity)
    if (!due || late) return
    // 额度接口可能在边界后仍返回旧用量；已有新用量时也无需再发 ping。
    if (reset === undefined && current.used !== 0) {
      watch.resetAt = previous
      watch.nextCheck = now + minute
      return
    }
    const blocked = windows.some(w => !w.informational && (w.exceeded || w.used >= w.total))
    return { renew: current.used === 0 && !blocked }
  }

  async function run(target: Target, schedule: SubscriptionSchedule, now: number, day: string, time: string) {
    const { id, provider, account } = target
    if (busy.has(id) || signal.aborted) return
    const row = schedule[provider]
    const daily = row.enabled && row.time === time
    if (!row.notifyReset && !row.autoRenew) watches.delete(id)
    else if (!watches.has(id)) watches.set(id, { nextCheck: now })
    const watch = watches.get(id)
    const check = watch && watch.nextCheck <= now
    if (!daily && !check) return
    busy.add(id)
    try {
      if (!await host.signedIn(provider, account)) {
        watches.delete(id)
        return
      }
      const owner = async () => account ?? await host.activeAccount(provider).catch(() => undefined)
      let reset: { renew: boolean } | undefined
      if (check) {
        const key = await owner()
        if (!key || watch.owner !== key) {
          watch.resetAt = undefined
          watch.owner = key
        }
        if (key) reset = await checkReset(target, watch, now).catch(() => undefined)
        else watch.nextCheck = now + minute
      }
      if (signal.aborted) return
      const latest = subscriptionSchedule(await host.load())[provider]
      if (!targetsOf(provider, latest.accounts).some(item => item.id === id)) return
      if (check && watch.owner && watch.owner !== await owner()) {
        watches.delete(id)
        reset = undefined
      }
      if (signal.aborted) return
      if (reset && latest.notifyReset) {
        try { await host.notify(provider, account) } catch { console.warn(`[daily-request] ${provider} notification failed`) }
      }
      const sendDaily = daily && latest.enabled && latest.time === time && await claimDay(target, day)
      if (!sendDaily && !(reset?.renew && latest.autoRenew)) return
      if (signal.aborted || !await host.signedIn(provider, account) || signal.aborted) return
      if ((!sendDaily && watch?.owner !== await owner()) || signal.aborted) return
      // 两个触发条件同一分钟只发一次；发送前已消耗本次触发，超时不重试。
      if (watch) watch.nextCheck = now + minute
      await host.send(`${provider}/${latest.model}`, signal, account)
    } catch {
      if (!signal.aborted) console.warn(`[daily-request] ${provider} failed`)
    } finally {
      busy.delete(id)
    }
  }

  async function tick(now: Date): Promise<void> {
    const schedule = subscriptionSchedule(await host.load())
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`
    const targets = subscriptions.flatMap(provider => targetsOf(provider, schedule[provider].accounts))
    for (const id of watches.keys()) if (!targets.some(target => target.id === id)) watches.delete(id)
    await Promise.all(targets.map(target => run(target, schedule, now.getTime(), day, time)))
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
