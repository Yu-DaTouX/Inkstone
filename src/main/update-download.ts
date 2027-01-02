import { createHash } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'

// electron-updater 只下载改动部分时一段接一段地排队请求，每 100 段还停 1 秒，离 GitHub 远时大半时间花在等响应上。
// 这里先把同一个安装包拼好放进它的 pending 缓存：几条连接一起下、挨得近的小段并成一段、断了接着下。
// electron-updater 仍会自己核对 SHA-512 才采用，之后还有发布签名校验；这里任何一步不成就交回它原来的流程。

export interface BlockMap {
  version: string
  files: { name: string; offset: number; sizes: number[]; checksums: string[] }[]
}

export interface ByteRange { start: number; end: number }
export interface CopyRange extends ByteRange { from: number }
export interface DownloadPlan { copy: CopyRange[]; download: ByteRange[] }

export type RangeFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>

export interface UpdateDownloadInput {
  url: string
  version: string
  name: string
  size: number
  sha512: string
  admin?: boolean
  // 当前版本的 blockmap 地址；本机没有对应的缓存时才去下
  oldBlockMapUrl?: string
  cacheDir: string
  // 每个元素一条独立连接
  fetchers: readonly RangeFetch[]
  // 查出跳转后的真实地址；net.fetch 的 response.url 不可靠，没提供时才用它
  resolveUrl?: (url: string, signal: AbortSignal) => Promise<string>
  onProgress?: (percent: number) => void
  log?: (text: string) => void
  signal?: AbortSignal
  retryDelayMs?: number
  stallMs?: number
}

export interface UpdateDownloadResult {
  // 已放进 electron-updater 的缓存
  ready: boolean
  downloaded: number
  resumed: number
}

// 段间空隙不大于这个值就连空隙一起下：多下几 MB，少等一百多次响应
const MERGE_GAP = 64 * 1024
// 大段切开，几条连接才分得匀，断线时也只重下一小块
const SEGMENT = 4 * 1024 * 1024
const ATTEMPTS = 5
const STALL_MS = 30_000
const INSTALLER = 'installer.exe'
const BLOCKMAP = 'current.blockmap'
const PART = 'download.part'
const JOURNAL = 'download.part.json'

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function blockMapEnd(map: BlockMap | null | undefined): number | null {
  if (!map || typeof map !== 'object' || !Array.isArray(map.files) || map.files.length !== 1) return null
  const file = map.files[0]
  if (!file || !isCount(file.offset) || !Array.isArray(file.sizes) || !Array.isArray(file.checksums) || file.sizes.length !== file.checksums.length) return null
  let end = file.offset
  for (const size of file.sizes) {
    if (!isCount(size)) return null
    end += size
  }
  return end
}

export function fullPlan(size: number): DownloadPlan {
  return { copy: [], download: split([{ start: 0, end: size }]) }
}

function split(ranges: readonly ByteRange[]): ByteRange[] {
  const out: ByteRange[] = []
  for (const range of ranges) {
    for (let start = range.start; start < range.end; start += SEGMENT) out.push({ start, end: Math.min(range.end, start + SEGMENT) })
  }
  return out
}

// 返回 null：两份 blockmap 对不上，不能只下改动部分
export function differentialPlan(before: BlockMap, after: BlockMap, size: number): DownloadPlan | null {
  if (before.version !== after.version || blockMapEnd(before) === null || blockMapEnd(after) !== size || after.files[0].offset !== 0) return null
  const known = new Map<string, { at: number; size: number }>()
  const old = before.files[0]
  for (let i = 0, at = old.offset; i < old.sizes.length; at += old.sizes[i], i++) {
    if (!known.has(old.checksums[i])) known.set(old.checksums[i], { at, size: old.sizes[i] })
  }
  const next = after.files[0]
  const wanted: ByteRange[] = []
  const reused: CopyRange[] = []
  for (let i = 0, at = 0; i < next.sizes.length; at += next.sizes[i], i++) {
    const end = at + next.sizes[i]
    const hit = known.get(next.checksums[i])
    if (hit && hit.size === next.sizes[i]) {
      const last = reused.at(-1)
      if (last && last.end === at && last.from + (last.end - last.start) === hit.at) last.end = end
      else reused.push({ start: at, end, from: hit.at })
      continue
    }
    const last = wanted.at(-1)
    if (last && at - last.end <= MERGE_GAP) last.end = end
    else wanted.push({ start: at, end })
  }
  // 并进下载段的空隙不用再从旧包复制
  const copy: CopyRange[] = []
  let w = 0
  for (const range of reused) {
    let start = range.start
    while (w < wanted.length && wanted[w].end <= start) w++
    for (let k = w; k < wanted.length && wanted[k].start < range.end; k++) {
      if (wanted[k].start > start) copy.push({ start, end: wanted[k].start, from: range.from + start - range.start })
      start = Math.max(start, wanted[k].end)
    }
    if (start < range.end) copy.push({ start, end: range.end, from: range.from + start - range.start })
  }
  return { copy, download: split(wanted) }
}

const total = (ranges: readonly ByteRange[]): number => ranges.reduce((sum, range) => sum + range.end - range.start, 0)

class HttpError extends Error {
  constructor(readonly status: number) { super(`HTTP ${status}`) }
}
// 不带分段的整包响应：换多少条连接都一样，不重试
class NoRangeError extends Error {}

// 下好的安装包已经在 electron-updater 的缓存里（比如下完没装就重开了）
async function alreadyCached(pending: string, name: string, sha512: string): Promise<boolean> {
  try {
    const info = JSON.parse(await readFile(join(pending, 'update-info.json'), 'utf8')) as { fileName?: unknown; sha512?: unknown }
    return info.sha512 === sha512 && info.fileName === name && (await stat(join(pending, name))).isFile()
  } catch {
    return false
  }
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason)
  const stop = (): void => { clearTimeout(timer); reject(signal.reason) }
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, ms)
  signal.addEventListener('abort', stop, { once: true })
})

interface Journal { version: string; sha512: string; size: number; done: ByteRange[] }

async function readJournal(file: string): Promise<Journal | null> {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8')) as Journal
    return raw && typeof raw.version === 'string' && typeof raw.sha512 === 'string' && isCount(raw.size) && Array.isArray(raw.done) &&
      raw.done.every((range) => isCount(range?.start) && isCount(range?.end) && range.start < range.end && range.end <= raw.size) ? raw : null
  } catch {
    return null
  }
}

// 已经装上了那一版（或更新）：没下完的那份不会再用到
export async function dropStalePartialDownload(cacheDir: string, wanted: (version: string) => boolean): Promise<void> {
  const journal = await readJournal(join(cacheDir, JOURNAL))
  if (journal && wanted(journal.version)) return
  await rm(join(cacheDir, PART), { force: true })
  await rm(join(cacheDir, JOURNAL), { force: true })
}

async function fileSha512(file: string): Promise<string> {
  const hash = createHash('sha512')
  const handle = await open(file, 'r')
  try {
    for await (const chunk of handle.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024 })) hash.update(chunk as Buffer)
  } finally {
    await handle.close()
  }
  return hash.digest('base64')
}

async function copyRanges(from: string, to: FileHandle, ranges: readonly CopyRange[], signal: AbortSignal): Promise<void> {
  if (!ranges.length) return
  const source = await open(from, 'r')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  try {
    for (const range of ranges) {
      for (let at = range.start; at < range.end;) {
        signal.throwIfAborted()
        const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, range.end - at), range.from + at - range.start)
        if (bytesRead === 0) throw new Error('the cached installer is shorter than its blockmap')
        await writeAll(to, buffer.subarray(0, bytesRead), at)
        at += bytesRead
      }
    }
  } finally {
    await source.close()
  }
}

async function writeAll(file: FileHandle, chunk: Uint8Array, position: number): Promise<void> {
  for (let offset = 0; offset < chunk.length;) offset += (await file.write(chunk, offset, chunk.length - offset, position + offset)).bytesWritten
}

// 刚写完的 exe 常被杀毒软件占住一会儿
async function renameWhenFree(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (attempt >= 20 || !['EBUSY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}

const unzip = promisify(gunzip)
const zip = promisify(gzip)

export async function downloadUpdateFile(input: UpdateDownloadInput): Promise<UpdateDownloadResult> {
  const log = input.log ?? (() => undefined)
  const controller = new AbortController()
  const signal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal
  const retryDelay = input.retryDelayMs ?? 500
  const stallMs = input.stallMs ?? STALL_MS
  const part = join(input.cacheDir, PART)
  const journalFile = join(input.cacheDir, JOURNAL)
  const pending = join(input.cacheDir, 'pending')
  const started = Date.now()
  let resolved = input.url

  const request = async (fetcher: RangeFetch, url: string, range: ByteRange | null, onChunk: (chunk: Uint8Array, at: number) => Promise<void>): Promise<string> => {
    const attempt = new AbortController()
    let timer = setTimeout(() => attempt.abort(new Error('the download stalled')), stallMs)
    try {
      const response = await fetcher(url, { headers: range ? { range: `bytes=${range.start}-${range.end - 1}` } : {}, signal: AbortSignal.any([signal, attempt.signal]) })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new HttpError(response.status)
      }
      if (range && (response.status !== 206 || !new RegExp(`^bytes ${range.start}-${range.end - 1}/${input.size}$`).test(response.headers.get('content-range') ?? ''))) {
        await response.body?.cancel().catch(() => undefined)
        throw new NoRangeError('the server did not return the requested range')
      }
      let at = range?.start ?? 0
      for (const reader = response.body!.getReader(); ;) {
        const { value, done } = await reader.read()
        if (done) break
        clearTimeout(timer)
        if (range && at + value.length > range.end) throw new Error('the server returned too much data')
        await onChunk(value, at)
        at += value.length
        timer = setTimeout(() => attempt.abort(new Error('the download stalled')), stallMs)
      }
      if (range && at !== range.end) throw new Error('the connection closed early')
      return response.url || url
    } catch (error) {
      throw signal.aborted ? signal.reason : attempt.signal.aborted ? attempt.signal.reason : error
    } finally {
      clearTimeout(timer)
    }
  }

  const locate = async (): Promise<string> =>
    input.resolveUrl ? await input.resolveUrl(input.url, AbortSignal.any([signal, AbortSignal.timeout(stallMs)])) : input.url

  const withRetry = async <T>(run: (attempt: number) => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await run(attempt)
      } catch (error) {
        if (signal.aborted || error instanceof NoRangeError || attempt + 1 >= ATTEMPTS || (error instanceof HttpError && error.status === 404)) throw error
        await sleep(retryDelay * 2 ** attempt, signal)
      }
    }
  }

  const fetchBlockMap = (url: string, fetcher: RangeFetch): Promise<BlockMap> => withRetry(async () => {
    const chunks: Uint8Array[] = []
    await request(fetcher, url, null, async (chunk) => { chunks.push(chunk) })
    return JSON.parse((await unzip(Buffer.concat(chunks))).toString('utf8')) as BlockMap
  })

  const cachedBlockMap = async (installerSize: number): Promise<BlockMap | null> => {
    try {
      const map = JSON.parse((await unzip(await readFile(join(input.cacheDir, BLOCKMAP)))).toString('utf8')) as BlockMap
      // 这份缓存在下载完就换成新版的，安装包要等装上才换；长度对不上说明它描述的是另一版
      return blockMapEnd(map) === installerSize ? map : null
    } catch {
      return null
    }
  }

  const fetchers = input.fetchers
  let after: BlockMap | null = null
  const planDifferential = async (): Promise<DownloadPlan | null> => {
    const installerSize = (await stat(join(input.cacheDir, INSTALLER)).catch(() => null))?.size
    const cached = installerSize === undefined ? null : await cachedBlockMap(installerSize)
    const [before, next] = await Promise.all([
      cached ?? (installerSize !== undefined && input.oldBlockMapUrl ? fetchBlockMap(input.oldBlockMapUrl, fetchers[1 % fetchers.length]).catch(() => null) : null),
      fetchBlockMap(`${input.url}.blockmap`, fetchers[0]).catch(() => null)
    ])
    after = next && blockMapEnd(next) === input.size ? next : null
    if (!before || !after || blockMapEnd(before) !== installerSize) return null
    return differentialPlan(before, after, input.size)
  }

  const assemble = async (plan: DownloadPlan): Promise<{ match: boolean; downloaded: number; resumed: number }> => {
    const saved = await readJournal(journalFile)
    const usable = saved && saved.sha512 === input.sha512 && saved.size === input.size && (await stat(part).catch(() => null))?.size === input.size
    const journal: Journal = { version: input.version, sha512: input.sha512, size: input.size, done: usable ? saved.done : [] }
    const isDone = (range: ByteRange): boolean => journal.done.some((done) => done.start <= range.start && done.end >= range.end)
    const queue = plan.download.filter((range) => !isDone(range))
    const grand = total(plan.download)
    const resumed = grand - total(queue)
    const file = await open(part, usable ? 'r+' : 'w+')
    try {
      await file.truncate(input.size)
      // 上次下好的段不能被旧包里的内容盖掉：两次的分段可能不同
      await copyRanges(join(input.cacheDir, INSTALLER), file, plan.copy.filter((range) => !isDone(range)), signal)
      let received = resumed
      let saving: Promise<void> = Promise.resolve()
      const record = (range: ByteRange): Promise<void> => {
        journal.done.push(range)
        const text = JSON.stringify(journal)
        saving = saving.then(async () => {
          // 先让数据落盘再记账，断电后不会把没写进去的段当成下好了
          await file.datasync()
          await writeFile(journalFile, text)
        })
        return saving
      }
      const report = (): void => input.onProgress?.(grand ? Math.min(100, received / grand * 100) : 100)
      report()
      let failure: unknown
      // 返回这条连接还能不能用；不能用时把段还回去，交给别的连接
      const worker = async (fetcher: RangeFetch): Promise<boolean> => {
        for (let range = queue.shift(); range; range = queue.shift()) {
          const current = range
          const ok = await withRetry(async (attempt) => {
            const before = received
            try {
              // 跳转后的地址带时效：失败过就从发布页地址重新跳转
              const url = attempt === 0 ? resolved : await locate()
              const landed = await request(fetcher, url, current, async (chunk, at) => {
                await writeAll(file, chunk, at)
                received += chunk.length
                report()
              })
              resolved = landed
            } catch (error) {
              received = before
              report()
              throw error
            }
          }).then(() => true, (error: unknown) => {
            if (signal.aborted || error instanceof NoRangeError) throw error
            failure = error
            return false
          })
          if (!ok) {
            queue.push(current)
            return false
          }
          await record(current)
        }
        return true
      }
      // 先问清跳转后的地址，其余请求就不用每次都绕一趟发布页
      if (queue.length > 1) await resolveTarget(fetchers[0], queue[0])
      for (let usable = [...fetchers]; queue.length;) {
        const alive = await Promise.all(usable.map((fetcher) => worker(fetcher).catch((error: unknown) => {
          controller.abort(error)
          throw error
        })))
        usable = usable.filter((_, index) => alive[index])
        if (!usable.length) throw failure
      }
      await saving
      await file.sync()
    } finally {
      await file.close()
    }
    return { match: await fileSha512(part) === input.sha512, downloaded: grand - resumed, resumed }
  }

  const resolveTarget = (fetcher: RangeFetch, range: ByteRange): Promise<void> => withRetry(async () => {
    resolved = input.resolveUrl ? await locate() : await request(fetcher, input.url, { start: range.start, end: range.start + 1 }, async () => undefined)
  })

  const clearPartial = async (): Promise<void> => {
    await rm(part, { force: true })
    await rm(journalFile, { force: true })
  }

  if (/[\\/]/.test(input.name)) throw new Error(`unexpected installer name: ${input.name}`)
  if (await alreadyCached(pending, input.name, input.sha512)) return { ready: true, downloaded: 0, resumed: 0 }
  await mkdir(input.cacheDir, { recursive: true })
  const differential = await planDifferential()
  const plans = differential ? [differential, fullPlan(input.size)] : [fullPlan(input.size)]
  let downloaded = 0
  for (const plan of plans) {
    const result = await assemble(plan)
    downloaded += result.downloaded
    const seconds = ((Date.now() - started) / 1000).toFixed(1)
    log(`download ${plan === differential ? 'changed-parts' : 'full'} size=${input.size} downloaded=${result.downloaded} resumed=${result.resumed} requests=${plan.download.length} connections=${fetchers.length} seconds=${seconds} sha512=${result.match ? 'ok' : 'mismatch'}`)
    if (!result.match) {
      await clearPartial()
      continue
    }
    const target = join(pending, input.name)
    // 里面可能还有上一个没装的版本
    await rm(pending, { recursive: true, force: true })
    await mkdir(pending, { recursive: true })
    await renameWhenFree(part, target)
    if (after) await writeFile(join(pending, BLOCKMAP), await zip(JSON.stringify(after)))
    await writeFile(join(pending, 'update-info.json'), JSON.stringify({ fileName: input.name, sha512: input.sha512, isAdminRightsRequired: input.admin === true }))
    await rm(journalFile, { force: true })
    return { ready: true, downloaded, resumed: result.resumed }
  }
  return { ready: false, downloaded, resumed: 0 }
}
