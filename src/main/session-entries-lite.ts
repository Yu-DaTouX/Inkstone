import type { BigIntStats } from 'node:fs'
import { sameFile, sameVersion } from './session-file-version'
import { open, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { isTaskPlanCustomType } from '../shared/task-plan'

export type LiteEntry = Record<string, unknown>

interface IndexState {
  file: string
  version: BigIntStats
  offset: number
  headerHash: string
  head: Buffer
  headUsed: number
  rest: Buffer[] | false | null
  entries: LiteEntry[]
  handoffBudget?: number
}

const HEAD_CHARS = 400
const HEAD_BYTES = HEAD_CHARS * 4
const READ_CHUNK_BYTES = 2 * 1024 * 1024

function scanPiece(state: IndexState, bytes: Buffer): void {
  if (!bytes.length || state.rest === false) return
  if (state.rest === null) {
    const copied = bytes.copy(state.head, state.headUsed, 0, Math.min(bytes.length, state.head.length - state.headUsed))
    state.headUsed += copied
    if (state.headUsed < state.head.length) return
    state.rest = entryFromHead(state.head.toString('utf8', 0, state.headUsed).slice(0, HEAD_CHARS)) === undefined ? [] : false
    bytes = bytes.subarray(copied)
  }
  if (state.rest && bytes.length) {
    if (state.handoffBudget !== undefined && (state.handoffBudget -= bytes.length) < 0) {
      state.rest = false
      return
    }
    state.rest.push(Buffer.from(bytes))
  }
}

function finishLine(state: IndexState): void {
  const head = state.head.subarray(0, state.headUsed)
  const entry = liteEntryOf(state.rest && state.rest.length ? Buffer.concat([head, ...state.rest]).toString('utf8') : head.toString('utf8'))
  if (entry) state.entries.push(entry)
  state.headUsed = 0
  state.rest = null
}

function scanChunk(s: IndexState, bytes: Buffer): void {
  s.offset += bytes.length
  let start = 0
  for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
    scanPiece(s, bytes.subarray(start, end))
    if (s.handoffBudget !== undefined && (s.handoffBudget < 0 || s.entries.length >= 16_384)) {
      s.handoffBudget = -1
      return
    }
    finishLine(s)
    start = end + 1
  }
  scanPiece(s, bytes.subarray(start))
}

let handoff: { state: IndexState; expiry: ReturnType<typeof setTimeout> } | undefined

export function clearLiteHandoff(): void {
  if (handoff) clearTimeout(handoff.expiry)
  handoff = undefined
}

// 仅交接一次完整顺序读取。复用逐块解析器，保留未换行的尾部供下一次追加。
export function beginLiteHandoff(file: string, version: BigIntStats, ttl: number) {
  const state: IndexState = { file, version, offset: 0, headerHash: '', head: Buffer.allocUnsafe(HEAD_BYTES), headUsed: 0, rest: null, entries: [] }
  // 只限制投机交接的长行副本；正式索引仍按原语义完整解析。
  state.handoffBudget = 2 * 1024 * 1024
  const hash = createHash('sha256')
  return {
    append(bytes: Buffer) {
      if (state.handoffBudget! < 0) return
      if (state.offset < 4096) hash.update(bytes.subarray(0, 4096 - state.offset))
      scanChunk(state, bytes)
    },
    publish() {
      if (state.offset !== Number(version.size) || state.handoffBudget! < 0 || state.rest) return
      delete state.handoffBudget
      state.headerHash = hash.digest('hex')
      clearLiteHandoff()
      handoff = { state, expiry: setTimeout(clearLiteHandoff, Math.min(ttl, 5000)).unref() }
    }
  }
}

export class SessionEntriesLite {
  private state: IndexState | null = null
  private chain: Promise<unknown> = Promise.resolve()

  entries(file: string | undefined): Promise<LiteEntry[] | null> {
    if (!file) return Promise.resolve(null)
    const run = this.chain.then(() => this.update(file)).then((list) => (list ? [...list] : null))
    this.chain = run.catch(() => undefined)
    return run
  }

  private async update(file: string): Promise<LiteEntry[] | null> {
    let fh
    try {
      const version = await stat(file, { bigint: true })
      const size = Number(version.size)
      if (!version.isFile() || !Number.isSafeInteger(size)) return null
      let s = this.state?.file === file ? this.state : null
      if (s && sameVersion(s.version, version)) return s.entries
      if (handoff?.state.file === file && sameVersion(handoff.state.version, version)) {
        this.state = handoff.state
        clearLiteHandoff()
        return this.state.entries
      }

      fh = await open(file, 'r')
      const head = Buffer.alloc(Math.min(size, 4096))
      const { bytesRead } = await fh.read(head, 0, head.length, 0)
      const headerHash = createHash('sha256').update(head.subarray(0, bytesRead)).digest('hex')
      if (!s || !sameFile(s.version, version) || size <= s.offset || s.headerHash !== headerHash) {
        s = { file, version, offset: 0, headerHash, head: Buffer.allocUnsafe(HEAD_BYTES), headUsed: 0, rest: null, entries: [] }
      }
      const buf = Buffer.allocUnsafe(Math.min(size - s.offset, READ_CHUNK_BYTES))
      while (s.offset < size) {
        const want = Math.min(buf.length, size - s.offset)
        const r = await fh.read(buf, 0, want, s.offset)
        if (r.bytesRead <= 0) throw new Error('Session changed')
        scanChunk(s, buf.subarray(0, r.bytesRead))
      }
      const after = await fh.stat({ bigint: true })
      if (!sameFile(version, after) || after.size < version.size || (after.size === version.size && !sameVersion(version, after))) {
        this.state = null
        return null
      }
      s.version = version
      this.state = s
      return s.entries
    } catch {
      this.state = null
      return null
    } finally {
      await fh?.close().catch(() => undefined)
    }
  }
}

function entryType(head: string): string | undefined {
  return /^\{"type":"([A-Za-z_]+)"/.exec(head)?.[1]
}

function entryFromHead(head: string, type = entryType(head)): LiteEntry | null | undefined {
  if (type === 'message') {
    const role = /"message":\{"role":"([A-Za-z]+)"/.exec(head)?.[1]
    const id = /^\{"type":"message","id":"([^"]+)"/.exec(head)?.[1]
    return role ? { type, ...(id ? { id } : {}), message: { role } } : undefined
  }
  if (type === 'custom') {
    const customType = /^\{"type":"custom",(?:"id":"[^"\\]*",)?"customType":"([^"\\]+)"/.exec(head)?.[1]
    return customType && !isTaskPlanCustomType(customType) ? null : undefined
  }
  if (type === 'compaction' || type === 'branch_summary' || type === 'usage') return undefined
  return null
}

export function liteEntryOf(rawLine: string): LiteEntry | null {
  const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
  if (!line) return null
  const head = line.slice(0, HEAD_CHARS)
  const type = entryType(head)
  const fromHead = entryFromHead(head, type)
  if (fromHead !== undefined) return fromHead
  if (type === 'custom') {
    try {
      const entry = JSON.parse(line) as LiteEntry
      return isTaskPlanCustomType(entry?.customType) ? entry : null
    } catch {
      return null
    }
  }
  if (type === 'compaction' || type === 'branch_summary' || type === 'usage') {
    try {
      const e = JSON.parse(line) as { id?: unknown; usage?: unknown }
      return { type, ...(typeof e.id === 'string' ? { id: e.id } : {}), ...(e.usage && typeof e.usage === 'object' ? { usage: e.usage } : {}) }
    } catch {
      return null
    }
  }
  if (type === 'message') {
    try {
      const e = JSON.parse(line) as { id?: unknown; message?: { role?: unknown } }
      return { type: 'message', ...(typeof e.id === 'string' ? { id: e.id } : {}), message: { role: e.message?.role } }
    } catch {
      return null
    }
  }
  return null
}
