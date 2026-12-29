import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { addParts, aggregateUsageSources, emptyParts, localDay, type TokenParts, type FileUsage, type UsageRange, type UsageStatsView } from '../shared/usage-stats'
import {
  canonicalUsagePath,
  defaultUsageSources,
  type UsageFileRef,
  type UsageSourceKind,
  type UsageSources
} from './usage-sources'
import { estimateCost, priceOf } from '../shared/model-pricing'
import { loadModelPricing } from './model-pricing'
import { atomicWriteFile } from './atomic-write'

const CACHE_VERSION = 7
const FINGERPRINT_BYTES = 4096

interface FileEntry {
  size: number
  offset: number
  usage: FileUsage
  sourceKind: UsageSourceKind
  mtimeMs?: number
  head?: string
  tail?: string
  forkedAt?: number
  provider?: string
  model?: string
}

export interface UsageReader {
  (range: UsageRange): Promise<UsageStatsView & { userName: string }>
}

export interface UsageScanState {
  forkedAt?: number
  provider?: string
  model?: string
}

function skipWs(buf: Buffer, i: number, end: number): number {
  while (i < end) {
    const c = buf[i]
    if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) break
    i += 1
  }
  return i
}

function readSimpleJsonString(buf: Buffer, i: number, end: number): { value: string; next: number } | null {
  if (i >= end || buf[i] !== 0x22) return null
  const start = i + 1
  let cur = start
  while (cur < end) {
    const c = buf[cur]
    if (c === 0x5c) return null // escaped string: let JSON.parse handle
    if (c === 0x22) return { value: buf.toString('ascii', start, cur), next: cur + 1 }
    if (c >= 0x80) return null
    cur += 1
  }
  return null
}

function skipSimpleJsonPrimitive(buf: Buffer, i: number, end: number): number {
  if (i >= end) return -1
  const c = buf[i]
  if (c === 0x22) {
    let cur = i + 1
    while (cur < end) {
      const ch = buf[cur]
      if (ch === 0x5c) {
        cur += 2
        continue
      }
      if (ch === 0x22) return cur + 1
      cur += 1
    }
    return -1
  }
  if (c === 0x7b || c === 0x5b) return -1 // nested object/array: fall back to JSON.parse
  let cur = i
  while (cur < end) {
    const ch = buf[cur]
    if (ch === 0x2c || ch === 0x7d || ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) break
    cur += 1
  }
  return cur > i ? cur : -1
}

// Fast-path skip for message lines whose role is neither 'user' nor 'assistant' (primarily large toolResult lines).
// Any non-standard structure falls back to JSON.parse for exact equivalence.
function isSkippableMessageLine(line: Buffer): boolean {
  if (line.length < 40) return false
  const end = Math.min(line.length, 512)
  let i = skipWs(line, 0, end)
  if (i >= end || line[i] !== 0x7b) return false
  i += 1
  let isMessage = false
  while (i < end) {
    i = skipWs(line, i, end)
    if (i >= end || line[i] === 0x7d) return false
    const key = readSimpleJsonString(line, i, end)
    if (!key) return false
    i = skipWs(line, key.next, end)
    if (i >= end || line[i] !== 0x3a) return false
    i = skipWs(line, i + 1, end)
    if (key.value === 'type') {
      const val = readSimpleJsonString(line, i, end)
      if (!val || val.value !== 'message') return false
      isMessage = true
      i = val.next
    } else if (key.value === 'message') {
      if (!isMessage || i >= end || line[i] !== 0x7b) return false
      i += 1
      while (i < end) {
        i = skipWs(line, i, end)
        if (i >= end || line[i] === 0x7d) return false
        const mkey = readSimpleJsonString(line, i, end)
        if (!mkey) return false
        i = skipWs(line, mkey.next, end)
        if (i >= end || line[i] !== 0x3a) return false
        i = skipWs(line, i + 1, end)
        if (mkey.value === 'role') {
          const role = readSimpleJsonString(line, i, end)
          if (!role) return false
          return role.value !== 'user' && role.value !== 'assistant'
        }
        i = skipSimpleJsonPrimitive(line, i, end)
        if (i < 0) return false
        i = skipWs(line, i, end)
        if (i >= end || line[i] !== 0x2c) return false
        i += 1
      }
      return false
    } else {
      i = skipSimpleJsonPrimitive(line, i, end)
      if (i < 0) return false
    }
    i = skipWs(line, i, end)
    if (i >= end || line[i] !== 0x2c) return false
    i += 1
  }
  return false
}

export function countLine(line: Buffer, usage: FileUsage, state: UsageScanState = {}): void {
  if (isSkippableMessageLine(line)) return
  let entry
  try {
    entry = JSON.parse(line.toString('utf8'))
  } catch {
    return
  }
  const ms = typeof entry?.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
  if (entry?.type === 'session') {
    state.forkedAt = typeof entry.parentSession === 'string' && entry.parentSession && Number.isFinite(ms) ? ms : undefined
    return
  }
  if (entry?.type === 'model_change' && typeof entry.provider === 'string' && typeof entry.modelId === 'string') {
    state.provider = entry.provider
    state.model = entry.modelId
    return
  }
  if (!Number.isFinite(ms) || ms < (state.forkedAt ?? -Infinity)) return
  const day = localDay(ms)
  if (entry?.type === 'compaction' || entry?.type === 'usage') {
    const provider = typeof entry.provider === 'string' ? entry.provider : state.provider
    const model = typeof entry.model === 'string' ? entry.model : state.model
    addSpend(usage, day, entry.usage, provider, model)
    return
  }
  if (entry?.type !== 'message') return
  const message = entry.message
  const role = message?.role
  if (role !== 'user' && role !== 'assistant') return
  const u = (usage[day] ??= { m: 0, t: 0, h: {}, models: {} })
  u.m++
  const hour = String(new Date(ms).getHours())
  u.h[hour] = (u.h[hour] ?? 0) + 1
  if (role !== 'assistant') return
  if (typeof message.provider === 'string' && message.provider && typeof message.model === 'string' && message.model) {
    state.provider = message.provider
    state.model = message.model
  }
  addSpend(usage, day, message.usage, message.provider, message.model)
}

function addSpend(usage: FileUsage, day: string, recorded: Record<string, unknown> | undefined, provider: unknown, model: unknown): void {
  const total = recorded?.totalTokens
  let tokens = typeof total === 'number' ? total : NaN
  if (!Number.isFinite(tokens)) {
    tokens = 0
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      const part = recorded?.[key]
      if (typeof part === 'number' && Number.isFinite(part) && part > 0) tokens += part
    }
  }
  if (!Number.isFinite(tokens) || tokens <= 0) return
  const u = (usage[day] ??= { m: 0, t: 0, h: {}, models: {} })
  u.t += tokens
  const spent = recordedCost(recorded as { cost?: { total?: unknown } } | undefined) || estimatedCost(model, recorded)
  if (spent) u.c = (u.c ?? 0) + spent
  const key = typeof provider === 'string' && provider && typeof model === 'string' && model
    ? `${provider}/${model}`
    : ''
  if (key) u.models[key] = (u.models[key] ?? 0) + tokens
  if (key && spent) (u.modelCost ??= {})[key] = (u.modelCost[key] ?? 0) + spent
  const parts = partsOf(recorded, model)
  if (parts) {
    u.k = addParts(u.k ?? emptyParts(), parts)
    if (key) (u.mk ??= {})[key] = addParts(u.mk[key] ?? emptyParts(), parts)
  }
}

function partsOf(recorded: Record<string, unknown> | undefined, model: unknown): TokenParts | null {
  const n = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
  const i = n(recorded?.input)
  const o = n(recorded?.output)
  const cr = n(recorded?.cacheRead)
  const cw = n(recorded?.cacheWrite)
  if (!(i + o + cr + cw > 0)) return null
  const cost = recorded?.cost as Record<string, unknown> | undefined
  const price = typeof model === 'string' ? priceOf(model) : undefined
  const priced = (tokens: number, recordedCost: unknown, perMillion: number | undefined): number =>
    tokens > 0 ? n(recordedCost) || (tokens * (perMillion ?? 0)) / 1e6 : 0
  const ci = priced(i, cost?.input, price?.input)
  const co = priced(o, cost?.output, price?.output)
  const ccr = priced(cr, cost?.cacheRead, price?.cacheRead)
  const ccw = priced(cw, cost?.cacheWrite, price?.cacheWrite)
  const inPrice = i > 0 && ci > 0 ? (ci / i) * 1e6 : price?.input ?? 0
  const readPrice = cr > 0 && ccr > 0 ? (ccr / cr) * 1e6 : price?.cacheRead ?? inPrice
  const sv = inPrice > readPrice ? (cr * (inPrice - readPrice)) / 1e6 : 0
  return { i, o, cr, cw, r: Math.min(n(recorded?.reasoning), o), sv, ci, co, ccr, ccw }
}

function recordedCost(recorded: { cost?: { total?: unknown } } | undefined): number {
  const cost = recorded?.cost?.total
  return typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? cost : 0
}

function estimatedCost(model: unknown, recorded: Record<string, unknown> | undefined): number {
  if (typeof model !== 'string' || !model) return 0
  const part = (key: string): number => {
    const value = recorded?.[key]
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
  }
  const estimate = estimateCost(model, { input: part('input'), output: part('output'), cacheRead: part('cacheRead'), cacheWrite: part('cacheWrite') })
  return estimate && Number.isFinite(estimate) && estimate > 0 ? estimate : 0
}

function scan(path: string, offset: number, usage: FileUsage, state: UsageScanState): Promise<number> {
  return new Promise((resolve, reject) => {
    let pos = offset
    let rest: Buffer | null = null
    const stream = createReadStream(path, { start: offset, highWaterMark: 1 << 20 })
    stream.on('data', (chunk: Buffer | string) => {
      const buf: Buffer = rest ? Buffer.concat([rest, chunk as Buffer]) : (chunk as Buffer)
      let start = 0
      for (let nl = buf.indexOf(10, start); nl >= 0; nl = buf.indexOf(10, start)) {
        countLine(buf.subarray(start, nl), usage, state)
        pos += nl + 1 - start
        start = nl + 1
      }
      rest = start < buf.length ? Buffer.from(buf.subarray(start)) : null
    })
    stream.on('error', reject)
    stream.on('end', () => resolve(pos))
  })
}

async function fingerprint(path: string, start: number, end: number): Promise<string> {
  const length = Math.max(0, end - start)
  const buffer = Buffer.alloc(length)
  const handle = await open(path, 'r')
  try {
    let read = 0
    while (read < length) {
      const { bytesRead } = await handle.read(buffer, read, length - read, start + read)
      if (bytesRead === 0) break
      read += bytesRead
    }
    return createHash('sha1').update(buffer.subarray(0, read)).update(String(read)).digest('hex')
  } finally {
    await handle.close()
  }
}

async function stampFingerprints(path: string, entry: FileEntry): Promise<void> {
  entry.head = await fingerprint(path, 0, Math.min(FINGERPRINT_BYTES, entry.offset))
  entry.tail = await fingerprint(path, Math.max(0, entry.offset - FINGERPRINT_BYTES), entry.offset)
}

async function grewByAppend(path: string, entry: FileEntry, size: number): Promise<boolean> {
  if (!entry.head || !entry.tail || size < entry.offset) return false
  try {
    const head = await fingerprint(path, 0, Math.min(FINGERPRINT_BYTES, entry.offset))
    const tail = await fingerprint(path, Math.max(0, entry.offset - FINGERPRINT_BYTES), entry.offset)
    return head === entry.head && tail === entry.tail
  } catch {
    return false
  }
}

export function createUsageReader(sources: UsageSources = defaultUsageSources()): UsageReader {
  const cacheFile = sources.cacheFile
  let cache: Map<string, FileEntry> | null = null
  let building: Promise<void> | null = null

  async function loadCache(): Promise<Map<string, FileEntry>> {
    if (cache) return cache
    try {
      const raw = JSON.parse(await readFile(cacheFile, 'utf8')) as { version?: number; files?: Record<string, FileEntry> }
      cache = new Map(raw.version === CACHE_VERSION && raw.files ? Object.entries(raw.files) : [])
    } catch {
      cache = new Map()
    }
    return cache
  }

  async function saveCache(map: Map<string, FileEntry>): Promise<void> {
    try {
      await atomicWriteFile(cacheFile, JSON.stringify({ version: CACHE_VERSION, files: Object.fromEntries(map) }))
    } catch {
    }
  }

  async function collectRefs(): Promise<Array<{ ref: UsageFileRef; sourceKind: UsageSourceKind }>> {
    const [main, subagents] = await Promise.all([sources.listMain(), sources.listSubagents()])
    const tagged: Array<{ ref: UsageFileRef; sourceKind: UsageSourceKind }> = []
    const seen = new Set<string>()
    for (const [sourceKind, list] of [['main', main], ['subagent', subagents]] as const) {
      for (const ref of list) {
        const canonical = await canonicalUsagePath(ref.path)
        if (!canonical || seen.has(canonical)) continue
        seen.add(canonical)
        tagged.push({ ref: { path: canonical, size: ref.size, ...(ref.mtimeMs !== undefined ? { mtimeMs: ref.mtimeMs } : {}) }, sourceKind })
      }
    }
    return tagged
  }

  async function refresh(): Promise<void> {
    await loadModelPricing()
    const map = await loadCache()
    const tagged = await collectRefs()
    const alive = new Set(tagged.map((item) => item.ref.path))
    let changed = false
    for (const path of map.keys()) {
      if (!alive.has(path)) {
        map.delete(path)
        changed = true
      }
    }
    for (const { ref, sourceKind } of tagged) {
      const hit = map.get(ref.path)
      if (hit && hit.size === ref.size && (ref.mtimeMs === undefined || hit.mtimeMs === ref.mtimeMs || !hit.head)) {
        if (hit.sourceKind !== sourceKind || !hit.head || (ref.mtimeMs !== undefined && hit.mtimeMs !== ref.mtimeMs)) {
          hit.sourceKind = sourceKind
          hit.mtimeMs = ref.mtimeMs
          if (!hit.head) await stampFingerprints(ref.path, hit).catch(() => undefined)
          changed = true
        }
        if (hit.head || ref.mtimeMs === undefined) continue
      }
      const entry: FileEntry = hit && (await grewByAppend(ref.path, hit, ref.size)) ? hit : { size: 0, offset: 0, usage: {}, sourceKind }
      entry.sourceKind = sourceKind
      try {
        entry.offset = await scan(ref.path, entry.offset, entry.usage, entry)
        entry.size = ref.size
        entry.mtimeMs = ref.mtimeMs
        await stampFingerprints(ref.path, entry)
        map.set(ref.path, entry)
        changed = true
      } catch {
      }
    }
    if (changed) await saveCache(map)
  }

  return async function readUsageStats(range: UsageRange): Promise<UsageStatsView & { userName: string }> {
    if (!building) building = refresh().finally(() => { building = null })
    await building
    const main: FileUsage[] = []
    const subagents: FileUsage[] = []
    for (const entry of cache?.values() ?? []) {
      if (entry.sourceKind === 'subagent') subagents.push(entry.usage)
      else main.push(entry.usage)
    }
    let userName = ''
    try {
      userName = userInfo().username
    } catch {
    }
    return { ...aggregateUsageSources({ main, subagents }, range), userName }
  }
}

let defaultReader: UsageReader | null = null

export function readUsageStats(range: UsageRange): Promise<UsageStatsView & { userName: string }> {
  defaultReader ??= createUsageReader()
  return defaultReader(range)
}
