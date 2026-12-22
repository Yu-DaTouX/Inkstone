import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { subscriptions, subscriptionSchedule, type Subscription, type SubscriptionSchedule } from '../shared/subscription-schedule'
import { atomicWriteFile } from './atomic-write'

interface ScheduleHost {
  dir: string
  load: () => Promise<SubscriptionSchedule | undefined>
  signedIn: (provider: Subscription) => Promise<boolean>
  send: (model: string, signal: AbortSignal) => Promise<unknown>
}

export function dailyRequests(host: ScheduleHost) {
  const controller = new AbortController()
  const { signal } = controller
  const busy = new Set<Subscription>()
  const pad = (n: number): string => String(n).padStart(2, '0')

  async function run(provider: Subscription, model: string, day: string): Promise<void> {
    if (busy.has(provider)) return
    busy.add(provider)
    try {
      const file = join(host.dir, `daily-request-${provider}.txt`)
      const last = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return ''
      })
      if (last === day || signal.aborted || !await host.signedIn(provider)) return
      // 先记日期，避免超时、重启或夏令时回拨导致重复消耗额度。
      await atomicWriteFile(file, day, { durable: true })
      if (!signal.aborted) await host.send(`${provider}/${model}`, signal)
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
    await Promise.all(subscriptions.map((provider) => {
      const row = schedule[provider]
      return row.enabled && row.time === time ? run(provider, row.model, day) : undefined
    }))
  }

  function start(): () => void {
    let timer: NodeJS.Timeout
    const poll = (): void => {
      const now = new Date()
      timer = setTimeout(poll, 60_000 - now.getTime() % 60_000)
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
