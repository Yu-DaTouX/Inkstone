import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseLiveUsdRates, type LiveUsdRates } from '../shared/currency'
import { atomicWriteFileSync } from './atomic-write'
import { YAN_DIR } from './paths'

// 欧洲央行每个工作日公布的参考汇率，经 Frankfurter 转成以美元为基准；不要密钥，只有用户选了非美元货币才会去取
export const RATES_SOURCE_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=CNY,EUR,JPY,HKD,GBP'
const FRESH_MS = 12 * 3600_000
const RETRY_MS = 30 * 60_000
const TIMEOUT_MS = 8000

type Fetcher = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>

interface Cached extends LiveUsdRates {
  fetchedAt: number
}

export interface RatesServiceOptions {
  file?: string
  fetch: Fetcher
  now?: () => number
}

export function createRatesService(options: RatesServiceOptions): { get(): Promise<LiveUsdRates | null> } {
  const file = options.file ?? join(YAN_DIR, 'usage-rates.json')
  const now = options.now ?? Date.now
  let cache: Cached | null | undefined
  let failedAt = 0
  let inflight: Promise<void> | null = null

  const load = (): Cached | null => {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { fetchedAt?: unknown }
      const parsed = parseLiveUsdRates(raw)
      return parsed && typeof raw.fetchedAt === 'number' ? { ...parsed, fetchedAt: raw.fetchedAt } : null
    } catch {
      return null
    }
  }

  const refresh = async (): Promise<void> => {
    try {
      const response = await options.fetch(RATES_SOURCE_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) })
      const parsed = response.ok ? parseLiveUsdRates(await response.json()) : null
      if (!parsed) throw new Error('bad rates response')
      cache = { ...parsed, fetchedAt: now() }
      try {
        atomicWriteFileSync(file, JSON.stringify(cache))
      } catch {
      }
    } catch {
      failedAt = now()
    }
  }

  return {
    async get() {
      if (cache === undefined) cache = load()
      const stale = !cache || now() - cache.fetchedAt > FRESH_MS
      if (stale && !inflight && now() - failedAt > RETRY_MS) inflight = refresh().finally(() => { inflight = null })
      // 已有旧汇率时先用旧的，后台刷新；第一次还没有就等这一次
      if (!cache && inflight) await inflight
      return cache ? { date: cache.date, rates: cache.rates } : null
    }
  }
}
