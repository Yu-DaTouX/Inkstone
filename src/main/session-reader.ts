import { pick } from '../shared/ui-lang'
import { open, realpath, stat } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { sameFile, sameVersion } from './session-file-version'
import { beginLiteHandoff, clearLiteHandoff } from './session-entries-lite'
import { StringDecoder } from 'node:string_decoder'
import { deserialize, serialize } from 'node:v8'
import { entryMessage } from './normalize'
import { SessionItemProjector } from './session-items/projector'
import { contextFromEntry } from './compaction'
import type { ContextFrom, UIMessage } from '../shared/ipc'

const MAX_LINE_BYTES = 48 * 1024 * 1024
const BYTE_LINE_BUFFER_LIMIT = 8 * 1024 * 1024
const DEFERRED_IMAGE_LINE_BYTES = 256 * 1024

const MAX_TEXT = 64 * 1024

const PROJECTION_SLICE_MS = 8

export interface SessionCompactionInfo {
  entryId: string
  summary: string
  firstKeptEntryId?: string
  compactedAt?: number
  firstPostEntryId?: string
}

export interface ReadResult {
  messages: UIMessage[]
  total: number
  truncated: number
  bytes: number
  sessionId?: string
  sourceCwd?: string
  segments?: number
  missing?: number
  contextFrom?: ContextFrom
  compaction?: SessionCompactionInfo
}

function truncateDeep(v: unknown, depth = 0): { value: unknown; cut: number } {
  if (depth > 8) return { value: v, cut: 0 }

  if (typeof v === 'string') {
    if (v.length > MAX_TEXT) {
      const splitPair = (v.codePointAt(MAX_TEXT - 1) ?? 0) > 0xffff
      const head = v.slice(0, splitPair ? MAX_TEXT - 1 : MAX_TEXT)
      const originalBytes = Buffer.byteLength(v)
      const shownBytes = Buffer.byteLength(head)
      // V8 的切片会保留整段原文。只复制显示部分，非 ASCII 按 UTF-16 保留孤立代理项。
      const encoding = shownBytes === head.length ? 'latin1' : 'utf16le'
      const prefix = Buffer.from(head, encoding).toString(encoding)
      return {
        value: pick(`${prefix}\n\n[…已截断：原始 ${originalBytes} 字节，只显示前 ${shownBytes} 字节]`, `${prefix}\n\n[…truncated: original ${originalBytes} bytes, showing the first ${shownBytes} bytes]`),
        cut: 1
      }
    }
    return { value: v, cut: 0 }
  }

  if (Array.isArray(v)) {
    let cut = 0
    const out = v.map((x) => {
      const r = truncateDeep(x, depth + 1)
      cut += r.cut
      return r.value
    })
    return { value: out, cut }
  }

  if (v && typeof v === 'object') {
    if ((v as { type?: unknown }).type === 'image') return { value: v, cut: 0 }

    let cut = 0
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const r = truncateDeep(val, depth + 1)
      cut += r.cut
      out[k] = r.value
    }
    return { value: out, cut }
  }

  return { value: v, cut: 0 }
}


const LINE_HEAD_CHARS = 512
const LINE_TYPE_MARKERS = ['"type":"message"', '"type":"custom_message"', '"type":"branch_summary"']
const LINE_TYPE_OVERLAP = Math.max(...LINE_TYPE_MARKERS.map(marker => marker.length)) - 1

function hasMessageMarker(text: string): boolean {
  return LINE_TYPE_MARKERS.some(marker => text.includes(marker))
}

interface LinkedEntry {
  id?: string
  parentId?: string | null
  value?: unknown
  range?: { start: number; length: number }
  meta?: boolean
  contextFrom?: ContextFrom
  compaction?: SessionCompactionInfo
}

interface IndexedLine {
  id: string
  parentId: string | null
  start: number
  end: number
  content: boolean
  meta?: boolean
  role?: 'user' | 'assistant'
}

interface BranchIndex {
  version: BigIntStats
  at: number
  lines: IndexedLine[]
  total: number
  sessionId?: string
  sourceCwd?: string
}

// Only offsets and ancestry survive a read. Native branch switches need full
// text, even when the original preview was truncated or localized.
const branchIndexes = new Map<string, BranchIndex>()
const MAX_INDEX_LINES = 16_384
const PAGE_BYTES = 1024 * 1024
const PAGE_TURNS = 12
const PAGE_MESSAGES = 48

// Positions are scoped to a particular in-memory index, never to a path
// alone. A stale cursor cannot cross a rewrite, append or branch switch.
interface PageCursor {
  version: string
  leafId: string
  before: string
}

export interface SessionPage extends ReadResult {
  page: { first: number; count: number; bytesRead: number; previous?: PageCursor }
}

function pageRole(value: unknown): IndexedLine['role'] {
  const message = value as { role?: unknown; content?: unknown; provider?: unknown; yanWebSearch?: unknown } | undefined
  if (!message || (message.role !== 'user' && message.role !== 'assistant')) return undefined
  if (message.provider === 'antigravity' || message.yanWebSearch) return undefined
  if (typeof message.content !== 'string' && !(Array.isArray(message.content) && message.content.every(
    block => block?.type === 'text' || block?.type === 'thinking'
  ))) return undefined
  return message.role
}

// Only proven one-entry/one-message turns are independently projectable.
// Tool results, images, compactions, ambiguous ancestry and oversized turns
// deliberately fall back to the normal projector, never an incomplete page.
export async function readIndexedSessionPage(path: string, cursor?: PageCursor, leafId?: string): Promise<SessionPage | null> {
  const index = branchIndexes.get(path)
  if (!index || Date.now() - index.at >= snapshotTtlMs()) return null
  const leaf = leafId ?? cursor?.leafId ?? index.lines.findLast(line => !line.meta)?.id
  if (!leaf) return null
  const version = versionKey(path, index.version, 0)
  if (cursor && (cursor.version !== version || cursor.leafId !== leaf)) return null
  const byId = new Map(index.lines.map(line => [line.id, line]))
  if (byId.size !== index.lines.length) return null
  const branch: IndexedLine[] = []
  let end = Number(index.version.size)
  for (let id: string | null = leaf; id !== null;) {
    const line = byId.get(id)
    if (!line || line.end > end || line.start >= line.end) return null
    if (line.content) {
      if (!line.role) return null
      branch.push(line)
    }
    end = line.start
    id = line.parentId
  }
  branch.reverse()
  const until = cursor ? branch.findIndex(line => line.id === cursor.before) : branch.length
  if (until <= 0 || (cursor && branch[until].role !== 'user')) return null
  let first = until, bytesRead = 0, turns = 0
  for (let i = until - 1; i >= 0 && until - i <= PAGE_MESSAGES; i--) {
    const line = branch[i]
    // Bounding the whole span also caps I/O for sparse branches.
    const bytes = branch[until - 1].end - line.start
    if (bytes > PAGE_BYTES) break
    if (line.role !== 'user' && i !== 0) continue
    first = i
    bytesRead = bytes
    if (++turns === PAGE_TURNS) break
  }
  if (first === until) return null
  let fh
  try {
    fh = await open(path, 'r')
    if (!sameVersion(index.version, await fh.stat({ bigint: true }))) return null
    const bytes = Buffer.allocUnsafe(bytesRead)
    const start = branch[first].start
    for (let offset = 0; offset < bytesRead;) {
      const result = await fh.read(bytes, offset, bytesRead - offset, start + offset)
      if (!result.bytesRead) return null
      offset += result.bytesRead
    }
    if (!sameVersion(index.version, await fh.stat({ bigint: true })) ||
        !sameVersion(index.version, await stat(path, { bigint: true })) || branchIndexes.get(path) !== index) return null
    const projector = new SessionItemProjector(undefined, first)
    let truncated = 0
    for (const line of branch.slice(first, until)) {
      const entry = JSON.parse(bytes.toString('utf8', line.start - start, line.end - start))
      if (entry.id !== line.id || entry.parentId !== line.parentId || pageRole(entry.message) !== line.role) return null
      const result = truncateDeep(entry.message)
      truncated += result.cut
      projector.appendPersisted(result.value, line.id)
    }
    const messages = projector.uiMessages()
    if (messages.length !== until - first) return null
    return {
      messages, total: index.total, truncated, bytes: Number(index.version.size),
      ...(index.sessionId ? { sessionId: index.sessionId } : {}),
      ...(index.sourceCwd ? { sourceCwd: index.sourceCwd } : {}),
      page: { first, count: branch.length, bytesRead,
        ...(first ? { previous: { version, leafId: leaf, before: branch[first].id } } : {}) }
    }
  } catch { return null }
  finally { await fh?.close().catch(() => undefined) }
}

function indexedSpans(index: BranchIndex, leaf: string | null): { start: number; end: number }[] | undefined {
  if (leaf === null) return []
  const parents = new Map(index.lines.map(line => [line.id, line.parentId]))
  if (!parents.has(leaf)) return undefined
  const path = new Set<string>()
  for (let id: string | null | undefined = leaf; id && !path.has(id); id = parents.get(id)) path.add(id)
  const spans: { start: number; end: number }[] = []
  let length = 0
  for (const line of index.lines) {
    if (!line.content || !path.has(line.id)) continue
    const last = spans.at(-1)
    if (last && last.end === line.start) last.end = line.end
    else spans.push({ start: line.start, end: line.end })
    length += line.end - line.start
  }
  return spans.length <= 256 && length < Number(index.version.size) * 0.8 ? spans : undefined
}

const META_ENTRY = /^\{"type":"(session_info|label)"/

function linkOf(entry: { id?: unknown; parentId?: unknown; type?: unknown }): LinkedEntry {
  return {
    ...(typeof entry.id === 'string' && entry.id ? { id: entry.id } : {}),
    ...(entry.parentId === null || typeof entry.parentId === 'string' ? { parentId: entry.parentId } : {}),
    ...(entry.type === 'session_info' || entry.type === 'label' ? { meta: true } : {})
  }
}

function linkOfHead(head: string): LinkedEntry {
  const id = /"id":"([^"]+)"/.exec(head)?.[1]
  const parent = /"parentId":(null|"([^"]*)")/.exec(head)
  return {
    ...(id ? { id } : {}),
    ...(parent ? { parentId: parent[1] === 'null' ? null : parent[2] } : {}),
    ...(META_ENTRY.test(head) ? { meta: true } : {})
  }
}

function linkOfRecordLine(rawLine: string, head: string): LinkedEntry {
  if (head.startsWith('{"type":"custom","customType":')) {
    const tail = /,"id":"([^"\\]+)","parentId":(null|"([^"\\]*)"),"timestamp":"[^"\\]+"\}\r?$/.exec(rawLine.slice(-LINE_HEAD_CHARS))
    if (tail) return { id: tail[1], parentId: tail[2] === 'null' ? null : tail[3] }
    try { return linkOf(JSON.parse(rawLine)) } catch { }
  }
  return linkOfHead(head)
}

function leafPath(entries: readonly LinkedEntry[], linked = true, leafId?: string): LinkedEntry[] {
  const leaf = leafId === undefined
    ? entries.findLast((entry) => !entry.meta) ?? entries.at(-1)
    : entries.findLast((entry) => entry.id === leafId)
  if (!linked || !leaf?.id) return [...entries]
  const parents = new Map<string, string | null | undefined>()
  for (const entry of entries) if (entry.id) parents.set(entry.id, entry.parentId)
  const onPath = new Set<string>()
  for (let id: string | null | undefined = leaf.id; id && !onPath.has(id); id = parents.get(id)) onPath.add(id)
  return entries.filter((entry) => entry.id !== undefined && onPath.has(entry.id))
}

export function leafBranch(entries: readonly LinkedEntry[], linked = true): LinkedEntry[] {
  return leafPath(entries, linked).filter((entry) => entry.value !== undefined)
}

type ReadOptions = { localizeImage?: (mimeType: string, data: string) => string; fullText?: boolean; leafId?: string | null }
const inFlight = new Map<string, Promise<ReadResult | null>>()
const localizers = new WeakMap<NonNullable<ReadOptions['localizeImage']>, number>()
let localizerSeq = 0

const MAX_SNAPSHOTS = 2
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024
const DEFAULT_SNAPSHOT_TTL_MS = 30_000
const LARGE_READ_HANDOFF_MS = 5_000
const LARGE_READ_HANDOFF_BYTES = 8 * 1024 * 1024

export function clearSessionReaderCaches(): void {
  clearLiteHandoff()
  for (const key of [...snapshots.keys()]) dropSnapshot(key)
  clearLargeReadHandoff()
  branchIndexes.clear()
}

function snapshotTtlMs(): number {
  const raw = process.env.YAN_HISTORY_CACHE_TTL_MS
  const value = raw ? Number(raw) : NaN
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_SNAPSHOT_TTL_MS
}

interface Snapshot {
  path: string
  localizer: number
  result: ReadResult
  at: number
  expiry: ReturnType<typeof setTimeout>
}

const snapshots = new Map<string, Snapshot>()
let snapshotBytes = 0
let largeReadHandoff: { key: string; payload: Buffer; expiry: ReturnType<typeof setTimeout> } | undefined

function clearLargeReadHandoff(): void {
  if (largeReadHandoff) clearTimeout(largeReadHandoff.expiry)
  largeReadHandoff = undefined
}

function takeLargeReadHandoff(key: string): ReadResult | undefined {
  const handoff = largeReadHandoff
  if (handoff?.key !== key) return undefined
  clearLargeReadHandoff()
  return freezeSnapshot(deserialize(handoff.payload) as ReadResult)
}

function keepLargeReadHandoff(key: string, result: ReadResult, ttl: number): void {
  let remaining = LARGE_READ_HANDOFF_BYTES
  const fits = (value: unknown, depth = 0): boolean => {
    remaining -= typeof value === 'string' ? value.length * 2 + 16 : 16
    if (remaining < 0 || depth > 32) return false
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      for (const name in record) {
        if (!Object.hasOwn(record, name)) continue
        remaining -= name.length * 2
        if (!fits(record[name], depth + 1)) return false
      }
    }
    return true
  }
  if (!fits(result)) return
  try {
    const payload = serialize(result)
    if (payload.buffer.byteLength > LARGE_READ_HANDOFF_BYTES) return
    clearLargeReadHandoff()
    largeReadHandoff = { key, payload, expiry: setTimeout(clearLargeReadHandoff, Math.min(ttl, LARGE_READ_HANDOFF_MS)).unref() }
  } catch { }
}

function versionKey(path: string, version: BigIntStats, localizer: number): string {
  return JSON.stringify([path, String(version.dev), String(version.ino), String(version.size),
    String(version.mtimeNs), String(version.ctimeNs), localizer])
}

function dropSnapshot(key: string): void {
  const snapshot = snapshots.get(key)
  if (!snapshot) return
  clearTimeout(snapshot.expiry)
  snapshots.delete(key)
  snapshotBytes -= snapshot.result.bytes
}

function hitSnapshot(key: string): ReadResult | undefined {
  const snapshot = snapshots.get(key)
  if (!snapshot) return undefined
  if (Date.now() - snapshot.at > snapshotTtlMs()) {
    dropSnapshot(key)
    return undefined
  }
  snapshots.delete(key)
  snapshots.set(key, snapshot)
  return snapshot.result
}

// 超过快照上限的文件只有投影足够小时才留短暂交接，大多数情况下预读的结果会被丢掉，随后正式读取又整份重读。
export async function sessionSnapshotReusable(path: string): Promise<boolean> {
  if (!snapshotTtlMs()) return false
  try {
    const info = await stat(path)
    return info.isFile() && info.size <= MAX_SNAPSHOT_BYTES
  } catch {
    return false
  }
}

export function clearSessionReadCache(): void {
  clearLiteHandoff()
  branchIndexes.clear()
  for (const key of snapshots.keys()) dropSnapshot(key)
  clearLargeReadHandoff()
}

function keepSnapshot(key: string, path: string, localizer: number, result: ReadResult): void {
  const ttl = snapshotTtlMs()
  if (!ttl) return
  if (result.bytes > MAX_SNAPSHOT_BYTES) {
    keepLargeReadHandoff(key, result, ttl)
    return
  }
  for (const [cachedKey, snapshot] of snapshots) {
    if (snapshot.path === path && snapshot.localizer === localizer) dropSnapshot(cachedKey)
  }
  while (snapshots.size) {
    if (snapshots.size < MAX_SNAPSHOTS && snapshotBytes + result.bytes <= MAX_SNAPSHOT_BYTES) break
    const oldest = snapshots.keys().next()
    if (oldest.done) break
    dropSnapshot(oldest.value)
  }
  const expiry = setTimeout(() => dropSnapshot(key), Math.min(Math.ceil(ttl), 2_147_483_647)).unref()
  snapshots.set(key, { path, localizer, result, at: Date.now(), expiry })
  snapshotBytes += result.bytes
}

function freezeSnapshot<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeSnapshot(child)
    Object.freeze(value)
  }
  return value
}

export async function readSessionMessages(path: string, opts?: ReadOptions): Promise<ReadResult | null> {
  try {
    if (opts?.fullText || opts?.leafId !== undefined) return (await readStable(path, opts))?.result ?? null
    const canonical = await realpath(path)
    const version = await stat(path, { bigint: true })
    let localizer = 0
    if (opts?.localizeImage) {
      localizer = localizers.get(opts.localizeImage) ?? ++localizerSeq
      localizers.set(opts.localizeImage, localizer)
    }
    const identity = process.platform === 'win32' ? canonical.toLowerCase() : canonical
    const key = versionKey(identity, version, localizer)
    const cached = hitSnapshot(key) ?? takeLargeReadHandoff(key)
    if (cached) return cached
    const existing = inFlight.get(key)
    if (existing) return existing
    const task = readStable(path, opts).then(read => {
      if (!read) return null
      const result = freezeSnapshot(read.result)
      keepSnapshot(versionKey(identity, read.version, localizer), identity, localizer, result)
      return result
    })
    inFlight.set(key, task)
    try { return await task }
    finally { if (inFlight.get(key) === task) inFlight.delete(key) }
  } catch { return null }
}

async function readStable(path: string, opts?: ReadOptions): Promise<{ result: ReadResult; version: BigIntStats } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let fh
    try {
      fh = await open(path, 'r')
      const before = await fh.stat({ bigint: true })
      const size = Number(before.size)
      if (!before.isFile() || !Number.isSafeInteger(size)) return null
      const projector = new SessionItemProjector(opts?.localizeImage)
      const fullText = opts?.fullText || opts?.leafId !== undefined
      const deferImages = attempt === 0 && !fullText && !!opts?.localizeImage && size > MAX_SNAPSHOT_BYTES
      const ttl = snapshotTtlMs()
      let index = branchIndexes.get(path)
      if (index && (!sameVersion(before, index.version) || Date.now() - index.at >= ttl)) {
        branchIndexes.delete(path)
        index = undefined
      }
      const spans = !attempt && opts?.leafId !== undefined && index
        ? indexedSpans(index, opts.leafId) : undefined
      let lines: IndexedLine[] | undefined = ttl && !spans && size >= 1024 * 1024 ? [] : undefined
      let lineStart = 0, lineEnd = 0
      let total = 0, truncated = 0
      let sessionId: string | undefined, sourceCwd: string | undefined
      let parts: string[] = [], chars = 0, discarded = false, hasMessage = false, scanTail = '', lineHead = ''
      const entries: LinkedEntry[] = []
      let linked = true
      const piece = (text: string): void => {
        if (!text) return
        if (lineHead.length < LINE_HEAD_CHARS) lineHead += text.slice(0, LINE_HEAD_CHARS - lineHead.length)
        chars += text.length
        if (!hasMessage) {
          hasMessage = hasMessageMarker(text) || (scanTail !== '' && hasMessageMarker(scanTail + text.slice(0, LINE_TYPE_OVERLAP)))
          if (!hasMessage) {
            scanTail = text.length >= LINE_TYPE_OVERLAP
              ? text.slice(-LINE_TYPE_OVERLAP)
              : (scanTail + text).slice(-LINE_TYPE_OVERLAP)
          }
        }
        if (chars > MAX_LINE_BYTES) { discarded = true; parts = [] }
        if (!discarded) parts.push(text)
      }
      const link = (entry: LinkedEntry): void => {
        if (entry.parentId === undefined) linked = false
        if (lines) {
          if (!entry.id || entry.id.length > 128 || entry.parentId === undefined || (entry.parentId?.length ?? 0) > 128 || lines.length >= MAX_INDEX_LINES) {
            lines = undefined
          } else {
            lines.push({
              id: entry.id, parentId: entry.parentId, start: lineStart, end: Math.min(size, lineEnd + 1),
              content: entry.value !== undefined || !!entry.range || !!entry.contextFrom,
              meta: entry.meta, role: pageRole(entry.value)
            })
          }
        }
        entries.push(entry)
      }
      const flush = (rawLine: string, head = rawLine.slice(0, LINE_HEAD_CHARS), messageMarker = hasMessageMarker(rawLine), oversized = false): void => {
        const isHeader = head.startsWith('{"type":"session"')
        if (oversized) {
          lines = undefined
          if (messageMarker) truncated++
          if (!isHeader) link(linkOfHead(head))
        } else if (rawLine) {
          if ((!sessionId || !sourceCwd) && rawLine.includes('"type":"session"')) {
            try {
              const header = JSON.parse(rawLine) as { id?: unknown; cwd?: unknown }
              if (!sessionId && typeof header.id === 'string' && header.id) sessionId = header.id
              if (!sourceCwd && typeof header.cwd === 'string' && header.cwd.trim()) sourceCwd = header.cwd
            } catch { }
          }
          let compactionLinked: LinkedEntry | undefined
          if (rawLine.startsWith('{"type":"compaction"')) {
            try {
              const rawCompaction = JSON.parse(rawLine) as { id?: unknown; parentId?: unknown; type?: unknown; summary?: unknown; firstKeptEntryId?: unknown; timestamp?: unknown }
              const from = contextFromEntry(rawCompaction)
              const entryId = typeof rawCompaction.id === 'string' ? rawCompaction.id : ''
              const summary = typeof rawCompaction.summary === 'string' ? rawCompaction.summary : ''
              if (from || (entryId && summary)) {
                compactionLinked = { ...linkOf(rawCompaction), contextFrom: from ?? {} }
                if (entryId && summary) compactionLinked.compaction = { entryId, summary, ...from }
              }
            } catch { }
          }
          if (messageMarker) {
            let linkedEntry: LinkedEntry | undefined
            try {
              const entry = JSON.parse(rawLine) as { message?: unknown; id?: unknown; parentId?: unknown }
              linkedEntry = linkOf(entry)
              const message = entryMessage(entry)
              if (message) {
                const result = fullText ? { value: message, cut: 0 } : truncateDeep(message)
                const length = lineEnd - lineStart
                if (deferImages && length >= DEFERRED_IMAGE_LINE_BYTES && length <= BYTE_LINE_BUFFER_LIMIT && rawLine.includes('"type":"image"')) {
                  linkedEntry.range = { start: lineStart, length }
                } else linkedEntry.value = result.value
                truncated += result.cut; total++
              }
            } catch { }
            if (!isHeader) link(linkedEntry ?? linkOfHead(head))
          } else if (!isHeader) link(compactionLinked ?? linkOfRecordLine(rawLine, head))
        }
      }
      const buffer = Buffer.allocUnsafe(size >= 1024 * 1024 ? 256 * 1024 : 64 * 1024)
      let lineBuffer = Buffer.alloc(0)
      let lineBytes = 0
      let slowDecoder: StringDecoder | undefined
      const append = (bytes: Buffer): void => {
        if (!bytes.length) return
        if (slowDecoder) {
          piece(slowDecoder.write(bytes))
          return
        }
        const needed = lineBytes + bytes.length
        if (needed > BYTE_LINE_BUFFER_LIMIT) {
          slowDecoder = new StringDecoder('utf8')
          piece(slowDecoder.write(lineBuffer.subarray(0, lineBytes)))
          piece(slowDecoder.write(bytes))
          lineBytes = 0
          return
        }
        if (needed > lineBuffer.length) {
          const grown = Buffer.allocUnsafe(Math.min(BYTE_LINE_BUFFER_LIMIT, Math.max(needed, lineBuffer.length * 2, buffer.length)))
          lineBuffer.copy(grown, 0, 0, lineBytes)
          lineBuffer = grown
        }
        bytes.copy(lineBuffer, lineBytes)
        lineBytes = needed
      }
      const finish = (): void => {
        if (slowDecoder) {
          piece(slowDecoder.end())
          flush(parts.join(''), lineHead, hasMessage, discarded)
          slowDecoder = undefined
          parts = []; chars = 0; discarded = false; hasMessage = false; scanTail = ''; lineHead = ''
        } else {
          flush(lineBuffer.toString('utf8', 0, lineBytes))
          lineBytes = 0
        }
      }
      const lite = ttl && !fullText && !spans ? beginLiteHandoff(path, before, ttl) : undefined
      for (const span of spans ?? [{ start: 0, end: size }]) {
        lineStart = span.start
        let offset = span.start
        while (offset < span.end) {
          const { bytesRead } = await fh.read(buffer, 0, Math.min(buffer.length, span.end - offset), offset)
          if (!bytesRead) throw new Error('Session changed')
          offset += bytesRead
          const bytes = buffer.subarray(0, bytesRead)
          lite?.append(bytes)
          let start = 0
          for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
            lineEnd = offset - bytesRead + end
            if (lineBytes || slowDecoder) {
              append(bytes.subarray(start, end))
              finish()
            } else {
              flush(bytes.toString('utf8', start, end))
            }
            start = end + 1
            lineStart = lineEnd + 1
          }
          append(bytes.subarray(start))
        }
      }
      const after = await fh.stat({ bigint: true })
      const current = await stat(path, { bigint: true })
      if (!sameFile(before, after) || !sameFile(before, current) ||
          after.size < before.size || current.size < before.size ||
          (after.size === before.size && !sameVersion(before, after)) ||
          (current.size === before.size && !sameVersion(before, current))) continue
      lineEnd = size
      if (after.size === before.size && current.size === before.size) finish()
      const leafId = opts?.leafId
      if (spans && index) {
        if (!sameVersion(before, after) || !sameVersion(before, current)) continue
        total = index.total
        sessionId = index.sessionId
        sourceCwd = index.sourceCwd
      } else if (lines && sameVersion(before, after) && sameVersion(before, current)) {
        branchIndexes.delete(path)
        if (branchIndexes.size >= 2) branchIndexes.delete(branchIndexes.keys().next().value!)
        branchIndexes.set(path, { version: before, at: Date.now(), lines, total, sessionId, sourceCwd })
      }
      if (!spans && typeof leafId === 'string' && (!linked || !entries.some((entry) => entry.id === leafId))) return null
      const activePath = spans ? entries.slice() : leafId === null ? [] : leafPath(entries, linked, leafId)
      entries.length = 0
      // A sibling branch can have the last compaction in file order.
      const compactionIdx = activePath.findLastIndex((entry) => !!entry.contextFrom)
      const contextFrom = activePath[compactionIdx]?.contextFrom
      const picked = activePath[compactionIdx]?.compaction
      let compaction: SessionCompactionInfo | undefined
      if (picked) {
        const firstPostEntryId = activePath.slice(compactionIdx + 1).find((entry) => (entry.value !== undefined || entry.range) && entry.id)?.id
        compaction = { ...picked, ...(firstPostEntryId ? { firstPostEntryId } : {}) }
      }
      let sliceStart = performance.now()
      let reread = false
      for (const entry of activePath) {
        let value = entry.value
        if (entry.range) {
          const { start, length } = entry.range
          let read = 0
          while (read < length) {
            const { bytesRead } = await fh.read(lineBuffer, read, length - read, start + read)
            if (!bytesRead) throw new Error('Session changed')
            read += bytesRead
          }
          const message = entryMessage(JSON.parse(lineBuffer.toString('utf8', 0, length)))
          if (!message) throw new Error('Session changed')
          value = truncateDeep(message).value
          reread = true
        }
        if (value === undefined) continue
        projector.appendPersisted(value, entry.id)
        entry.value = undefined
        if (performance.now() - sliceStart > PROJECTION_SLICE_MS) {
          await new Promise<void>(resolve => setImmediate(resolve))
          sliceStart = performance.now()
        }
      }
      if (reread && (!sameVersion(after, await fh.stat({ bigint: true })) || !sameVersion(current, await stat(path, { bigint: true })))) continue
      if (lite && sameVersion(before, after) && sameVersion(before, current)) lite.publish()
      return { version: before, result: { messages: projector.uiMessages(), total, truncated, bytes: size,
        ...(sessionId ? { sessionId } : {}), ...(sourceCwd ? { sourceCwd } : {}), ...(contextFrom ? { contextFrom } : {}), ...(compaction ? { compaction } : {}) } }
    } catch { if (attempt === 0) continue; return null }
    finally { await fh?.close().catch(() => undefined) }
  }
  return null
}
