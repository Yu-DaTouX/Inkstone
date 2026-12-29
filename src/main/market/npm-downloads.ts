import { readBoundedStream } from '../net/response-body'

const API = 'https://api.npmjs.org/downloads/point/last-month/'
const TTL_MS = 6 * 60 * 60_000
const BULK = 100
const CONCURRENCY = 6
const NAME = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/

interface Lookup { cache: Map<string, { at: number; value: number | null }>; running: Map<string, Promise<void>> }
const lookups = new WeakMap<typeof fetch, Lookup>()

export function npmPackageOfCommand(command: string | undefined, args: readonly string[] | undefined): string | undefined {
  if (command !== 'npx') return undefined
  const spec = args?.find((arg) => !arg.startsWith('-'))
  const name = spec?.replace(/(?!^)@[^@/]*$/, '')
  return name && NAME.test(name) ? name : undefined
}

async function fetchCounts(names: string[], fetchImpl: typeof fetch): Promise<Map<string, number | null>> {
  const response = await fetchImpl(`${API}${names.join(',')}`, { signal: AbortSignal.timeout(10_000), redirect: 'error' })
  if (response.status === 404) return new Map(names.map((name) => [name, null]))
  if (!response.ok || !response.body) throw new Error(`npm HTTP ${response.status}`)
  const bytes = await readBoundedStream(response.body, 256 * 1024)
  if (!bytes) throw new Error('npm downloads response too large')
  const body = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
  return new Map(names.map((name) => {
    const entry = (names.length === 1 ? body : body[name]) as { downloads?: unknown } | null | undefined
    return [name, typeof entry?.downloads === 'number' ? entry.downloads : null]
  }))
}

/** 近 30 天下载量；到了 budgetMs 就先返回已有的，剩下的继续查完进缓存，下次搜索能用上。 */
export async function npmMonthlyDownloads(names: readonly string[], fetchImpl: typeof fetch, budgetMs = 3000): Promise<Map<string, number>> {
  let state = lookups.get(fetchImpl)
  if (!state) lookups.set(fetchImpl, state = { cache: new Map(), running: new Map() })
  const { cache, running } = state
  const wanted = [...new Set(names.filter((name) => NAME.test(name)))]
  const missing = wanted.filter((name) => !running.has(name) && Date.now() - (cache.get(name)?.at ?? -Infinity) > TTL_MS)
  // 批量接口不收带作用域的包，只能逐个查
  const plain = missing.filter((name) => !name.startsWith('@'))
  const batches = missing.filter((name) => name.startsWith('@')).map((name) => [name])
  for (let index = 0; index < plain.length; index += BULK) batches.unshift(plain.slice(index, index + BULK))
  const worker = async (): Promise<void> => {
    for (let batch = batches.shift(); batch; batch = batches.shift()) {
      const counts = await fetchCounts(batch, fetchImpl).catch(() => null)
      for (const name of batch) {
        if (counts) cache.set(name, { at: Date.now(), value: counts.get(name) ?? null })
      }
    }
  }
  if (batches.length) {
    const job = Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, worker)).then(() => {
      for (const name of missing) running.delete(name)
    })
    for (const name of missing) running.set(name, job)
  }
  const pending = new Set(wanted.flatMap((name) => running.get(name) ?? []))
  if (pending.size) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([Promise.all(pending), new Promise((done) => { timer = setTimeout(done, budgetMs) })])
    clearTimeout(timer)
  }
  return new Map(wanted.flatMap((name) => {
    const value = cache.get(name)?.value
    return typeof value === 'number' ? [[name, value] as const] : []
  }))
}
