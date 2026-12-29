import { createHash } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SessionSearchHit, SessionSearchResult } from '../shared/ipc'
import { redactSecretText } from '../shared/redact-diagnostic'
import { firstMatchAt, queryTokens, snippetAround, visibleMessage, type VisibleMessage, type VisibleMessageRole } from '../shared/session-search-text'
import { buildYearRecap, type RecapMessage, type YearRecap } from '../shared/year-recap'
import { listSessionFiles, versionOf, type SessionFile } from './session-files'
import { indexTerms, matchExpression } from './session-index-terms'
import { indexMaterial, type IndexedMaterial } from './year-material'

const SCHEMA_VERSION = 3
// 消息行号 = 会话编号 × MESSAGES_PER_FILE + 会话内序号，命中后不必回表就知道属于哪个会话
const MESSAGES_PER_FILE = 2 ** 20
const FINGERPRINT_BYTES = 4096
const READ_CHUNK_BYTES = 1 << 20
const MAX_LINE_BYTES = 32 * 1024 * 1024
const TOOL_RESULT_PROBE_BYTES = 512
const MATCH_CAP_PER_TOKEN = 20
const MATCH_CAP = 40
const HIT_EXCERPT_MAX = 300
// 遮蔽在长串字母上是平方级耗时，所以只取命中处前后各一段；这段要装得下整份私钥，否则切掉开头就认不出来
const REDACT_REACH = 6000
const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26

interface FileRow {
  id: number
  path: string
  version: string
  mtime: number
  offset: number
  messages: number
  head: string
  tail: string
}

interface Scanned {
  version: string
  offset: number
  head: string
  tail: string
  messages: VisibleMessage[]
}

export interface SessionMessageSearchOptions {
  query: string
  limit?: number
  hitsPerFile?: number
  from?: 'user' | 'assistant' | 'agent'
  after?: number
  before?: number
  paths?: readonly string[]
  excludePaths?: readonly string[]
  boostPaths?: readonly string[]
}

export interface SessionIndexedMessageHit {
  entryId: string
  role: VisibleMessageRole
  sender?: string
  at: number
  text: string
  excerpt: string
}

export interface SessionIndexedFileHit {
  path: string
  mtime: number
  score: number
  hits: SessionIndexedMessageHit[]
}

export interface SessionMessageSearchResult {
  widened: boolean
  tokens: string[]
  files: SessionIndexedFileHit[]
  indexed: number
}

export interface IndexedUserUtterance {
  path: string
  entryId: string
  at: number
  text: string
}

export type SessionIndexJob =
  | { kind: 'warm' }
  | { kind: 'search'; query: string; limit: number }
  | { kind: 'search-messages'; options: SessionMessageSearchOptions }
  | { kind: 'user-messages'; since: number; limit?: number }
  | { kind: 'recap' | 'material'; year: number }

export type YearIndexMaterial = IndexedMaterial & { paths: Record<number, string> }

export interface SessionIndex {
  refresh(): Promise<void>
  search(query: string, limit: number): Promise<SessionSearchResult>
  searchMessages(options: SessionMessageSearchOptions): Promise<SessionMessageSearchResult>
  userMessagesSince(since: number, limit?: number): Promise<IndexedUserUtterance[]>
  recap(year: number): Promise<YearRecap | null>
  material(year: number): Promise<YearIndexMaterial | null>
  close(): void
}

/** 先遮蔽再截片段：反过来会把密钥的前缀切掉，剩下的半截就遮不住了 */
function safeExcerpt(text: string, tokens: readonly string[]): string {
  const at = firstMatchAt(text, tokens)
  const from = Math.max(0, at - REDACT_REACH)
  const near = text.slice(from, at + REDACT_REACH)
  return snippetAround(redactSecretText(from > 0 ? near.replace(/^\S+/, '') : near), tokens, HIT_EXCERPT_MAX)
}

function openDatabase(file: string): DatabaseSync {
  const db = new DatabaseSync(file)
  try {
    db.exec('pragma busy_timeout = 5000; pragma journal_mode = wal; pragma synchronous = normal; pragma secure_delete = on')
    const version = (db.prepare('pragma user_version').get() as { user_version: number }).user_version
    if (version !== SCHEMA_VERSION) {
      db.exec(`
        begin immediate;
        drop table if exists file;
        drop table if exists message;
        drop table if exists term;
        create table file(id integer primary key, path text not null unique, version text not null, mtime real not null, offset integer not null, messages integer not null, head text not null, tail text not null);
        create table message(id integer primary key, entry_id text not null default '', role text not null, sender text not null default '', at integer not null, text text not null);
        create virtual table term using fts5(body, content='', contentless_delete=1, tokenize='ascii');
        pragma user_version = ${SCHEMA_VERSION};
        commit;
      `)
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function isDamaged(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | null)?.errcode
  return typeof code === 'number' && [SQLITE_CORRUPT, SQLITE_NOTADB].includes(code & 0xff)
}

async function fingerprint(handle: FileHandle, start: number, end: number): Promise<string> {
  const buffer = Buffer.alloc(Math.max(0, end - start))
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
  return createHash('sha1').update(buffer.subarray(0, bytesRead)).digest('base64')
}

const headOf = (handle: FileHandle, offset: number): Promise<string> => fingerprint(handle, 0, Math.min(FINGERPRINT_BYTES, offset))
const tailOf = (handle: FileHandle, offset: number): Promise<string> => fingerprint(handle, Math.max(0, offset - FINGERPRINT_BYTES), offset)

function messageOf(line: Buffer): VisibleMessage | null {
  // 工具结果占会话文件的大头，又从不进索引，先按行首跳过以省去整行解析
  if (line.subarray(0, TOOL_RESULT_PROBE_BYTES).includes('"message":{"role":"toolResult"')) return null
  return line.includes('"message"') ? visibleMessage(line.toString('utf8')) : null
}

function isCompleteEntry(line: Buffer): boolean {
  try {
    JSON.parse(line.toString('utf8'))
    return true
  } catch {
    return false
  }
}

async function scanFile(handle: FileHandle, from: number, listed: string): Promise<Scanned> {
  const messages: VisibleMessage[] = []
  const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES)
  let parts: Buffer[] = []
  let partsBytes = 0
  let position = from
  let offset = from
  const take = (line: Buffer): void => {
    const message = messageOf(line)
    if (message) messages.push(message)
  }
  const hold = (part: Buffer): void => {
    partsBytes += part.length
    if (partsBytes <= MAX_LINE_BYTES) parts.push(Buffer.from(part))
    else parts = []
  }
  for (;;) {
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, position)
    if (!bytesRead) break
    const view = chunk.subarray(0, bytesRead)
    let start = 0
    for (let end = view.indexOf(10); end >= 0; end = view.indexOf(10, start)) {
      const part = view.subarray(start, end)
      if (!partsBytes) take(part)
      else {
        hold(part)
        if (partsBytes <= MAX_LINE_BYTES) take(Buffer.concat(parts))
        parts = []
        partsBytes = 0
      }
      start = end + 1
      offset = position + start
    }
    if (start < bytesRead) hold(view.subarray(start))
    position += bytesRead
  }
  // 末行没有换行符时，只有已经写完整才收下；写到一半的留给下次
  if (partsBytes && partsBytes <= MAX_LINE_BYTES) {
    const last = Buffer.concat(parts)
    if (isCompleteEntry(last)) {
      take(last)
      offset = position
    }
  }
  const st = await handle.stat()
  return {
    version: st.size === position ? versionOf(st) : listed,
    offset,
    head: await headOf(handle, offset),
    tail: await tailOf(handle, offset),
    messages
  }
}

async function grewByAppend(handle: FileHandle, row: FileRow, size: number): Promise<boolean> {
  return size > row.offset && row.offset > 0 && (await headOf(handle, row.offset)) === row.head && (await tailOf(handle, row.offset)) === row.tail
}

export function runSessionIndexJob(index: SessionIndex, job: SessionIndexJob): Promise<unknown> {
  if (job.kind === 'search') return index.search(job.query, job.limit)
  if (job.kind === 'search-messages') return index.searchMessages(job.options)
  if (job.kind === 'user-messages') return index.userMessagesSince(job.since, job.limit)
  if (job.kind === 'material') return index.material(job.year)
  return job.kind === 'recap' ? index.recap(job.year) : index.refresh()
}

export function createSessionIndex(options: { sessionsDir: string; indexFile: string }): SessionIndex {
  let db: DatabaseSync | null = null
  let refreshing: Promise<void> | null = null
  let files = new Map<number, FileRow>()

  function database(): DatabaseSync {
    if (db) return db
    mkdirSync(dirname(options.indexFile), { recursive: true })
    try {
      db = openDatabase(options.indexFile)
    } catch (error) {
      if (!isDamaged(error)) throw error
      discard()
      db = openDatabase(options.indexFile)
    }
    return db
  }

  function close(): void {
    const current = db
    db = null
    current?.close()
  }

  function discard(): void {
    close()
    files = new Map()
    for (const suffix of ['', '-wal', '-shm']) rmSync(options.indexFile + suffix, { force: true })
  }

  async function rebuildIfDamaged<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      if (!isDamaged(error)) throw error
      discard()
      return run()
    }
  }

  function transact(run: (current: DatabaseSync) => void): void {
    const current = database()
    current.exec('begin immediate')
    try {
      run(current)
      current.exec('commit')
    } catch (error) {
      if (current.isTransaction) current.exec('rollback')
      throw error
    }
  }

  function removeMessages(current: DatabaseSync, id: number): void {
    const range = [id * MESSAGES_PER_FILE, (id + 1) * MESSAGES_PER_FILE - 1]
    current.prepare('delete from term where rowid in (select id from message where id between ? and ?)').run(...range)
    current.prepare('delete from message where id between ? and ?').run(...range)
  }

  function store(file: SessionFile, known: FileRow | undefined, appended: boolean, scanned: Scanned): void {
    transact((current) => {
      // 读文件期间另一个砚进程可能已经更新过这一行，以先写入的为准
      const now = current.prepare('select version from file where path = ?').get(file.path) as { version: string } | undefined
      if (now?.version !== known?.version) return
      if (known && !appended) removeMessages(current, known.id)
      let sequence = known && appended ? known.messages : 0
      const values = [scanned.version, file.mtimeMs, scanned.offset, Math.min(MESSAGES_PER_FILE, sequence + scanned.messages.length), scanned.head, scanned.tail] as const
      const id = known
        ? (current.prepare('update file set version = ?, mtime = ?, offset = ?, messages = ?, head = ?, tail = ? where id = ?').run(...values, known.id), known.id)
        : Number(current.prepare('insert into file(version, mtime, offset, messages, head, tail, path) values (?, ?, ?, ?, ?, ?, ?)').run(...values, file.path).lastInsertRowid)
      const addMessage = current.prepare('insert into message(id, entry_id, role, sender, at, text) values (?, ?, ?, ?, ?, ?)')
      const addTerms = current.prepare('insert into term(rowid, body) values (?, ?)')
      for (const message of scanned.messages) {
        if (sequence >= MESSAGES_PER_FILE) break
        const rowid = id * MESSAGES_PER_FILE + sequence++
        addMessage.run(rowid, message.entryId, message.role, message.sender ?? '', message.at, message.text)
        addTerms.run(rowid, indexTerms(message.text))
      }
    })
  }

  async function update(file: SessionFile, known: FileRow | undefined): Promise<void> {
    let handle: FileHandle
    try {
      handle = await open(file.path, 'r')
    } catch {
      return
    }
    try {
      const appended = !!known && (await grewByAppend(handle, known, file.size))
      store(file, known, appended, await scanFile(handle, appended ? known.offset : 0, file.version))
    } finally {
      await handle.close()
    }
  }

  function forget(rows: readonly FileRow[]): void {
    transact((current) => {
      for (const row of rows) {
        removeMessages(current, row.id)
        current.prepare('delete from file where id = ?').run(row.id)
      }
    })
  }

  const readRows = (): FileRow[] => database().prepare('select * from file').all() as unknown as FileRow[]

  async function refreshNow(): Promise<void> {
    const listed = await listSessionFiles(options.sessionsDir)
    const known = new Map(readRows().map((row) => [row.path, row]))
    const live = new Set(listed.map((file) => file.path))
    const gone = [...known.values()].filter((row) => !live.has(row.path))
    if (gone.length) forget(gone)
    const changed = listed.filter((file) => known.get(file.path)?.version !== file.version).sort((a, b) => b.mtimeMs - a.mtimeMs)
    for (const file of changed) await update(file, known.get(file.path))
    files = new Map(readRows().map((row) => [row.id, row]))
  }

  function refresh(): Promise<void> {
    refreshing ??= rebuildIfDamaged(refreshNow).finally(() => {
      refreshing = null
    })
    return refreshing
  }

  function find(tokens: readonly string[], limit: number): SessionSearchHit[] {
    const current = database()
    const matching = current.prepare(`select rowid / ${MESSAGES_PER_FILE} as file, count(*) as count, min(rowid) as first from term where term match ? group by 1`)
    let merged: Map<number, { matches: number; first: number }> | null = null
    for (const token of tokens) {
      const next = new Map<number, { matches: number; first: number }>()
      for (const row of matching.all(matchExpression(token)) as Array<{ file: number; count: number; first: number }>) {
        const before = merged?.get(row.file)
        if (merged && !before) continue
        next.set(row.file, {
          matches: Math.min(row.count, MATCH_CAP_PER_TOKEN) + (before?.matches ?? 0),
          first: Math.min(row.first, before?.first ?? row.first)
        })
      }
      merged = next
      if (!merged.size) return []
    }
    const now = Date.now()
    const ranked = [...(merged ?? [])].flatMap(([id, found]) => {
      const file = files.get(id)
      if (!file) return []
      const matches = Math.min(found.matches, MATCH_CAP)
      return [{ file, first: found.first, matches, score: matches + Math.max(0, 8 - (now - file.mtime) / (3 * 24 * 3600 * 1000)) }]
    })
    ranked.sort((a, b) => b.score - a.score)
    const context = current.prepare('select text from message where id between ? and ? order by id limit 2')
    return ranked.slice(0, Math.max(1, Math.min(100, limit))).map(({ file, first, matches }) => {
      const rows = context.all(first, (file.id + 1) * MESSAGES_PER_FILE - 1) as Array<{ text: string }>
      return { path: file.path, snippet: snippetAround(rows.map((row) => row.text).join('\n'), tokens), matches, updatedAt: file.mtime }
    })
  }

  const rangeOf = (year: number): [number, number] => [new Date(year, 0, 1).getTime(), new Date(year + 1, 0, 1).getTime()]

  function saidIn(year: number): RecapMessage[] {
    return database().prepare(`select at, text, id / ${MESSAGES_PER_FILE} as session from message where role = 'user' and at >= ? and at < ?`).all(...rangeOf(year)) as unknown as RecapMessage[]
  }

  function recapOf(year: number, messages = saidIn(year)): YearRecap | null {
    const replies = database().prepare("select count(*) as count from (select 1 from message where role = 'assistant' and at >= ? and at < ? group by at, substr(text, 1, 64))").get(...rangeOf(year)) as { count: number }
    return buildYearRecap({ year, messages, replies: replies.count })
  }

  function pathKey(path: string): string {
    return process.platform === 'win32' ? path.replace(/\\/g, '/').toLowerCase() : path
  }

  function findMessages(tokens: readonly string[], options: SessionMessageSearchOptions): SessionMessageSearchResult {
    const current = database()
    const allowSet = options.paths ? new Set(options.paths.map(pathKey)) : null
    const excludeSet = options.excludePaths ? new Set(options.excludePaths.map(pathKey)) : null
    const boostSet = options.boostPaths ? new Set(options.boostPaths.map(pathKey)) : null
    const limit = Math.max(1, Math.min(80, Math.floor(options.limit ?? 20)))
    const hitsPerFile = Math.max(1, Math.min(10, Math.floor(options.hitsPerFile ?? 3)))

    const collect = (mode: 'and' | 'or'): Map<number, { rowids: Map<number, number>; tokenCount: number; matches: number }> => {
      const matching = current.prepare('select rowid from term where term match ? limit 4000')
      const perToken = tokens.map((token) => {
        const byFile = new Map<number, number[]>()
        for (const row of matching.all(matchExpression(token)) as Array<{ rowid: number }>) {
          const fileId = Math.floor(row.rowid / MESSAGES_PER_FILE)
          const file = files.get(fileId)
          if (!file) continue
          const key = pathKey(file.path)
          if (allowSet && !allowSet.has(key)) continue
          if (excludeSet?.has(key)) continue
          const list = byFile.get(fileId)
          if (list) {
            if (list.length < MATCH_CAP_PER_TOKEN * 2) list.push(row.rowid)
          } else {
            byFile.set(fileId, [row.rowid])
          }
        }
        return byFile
      })

      const out = new Map<number, { rowids: Map<number, number>; tokenCount: number; matches: number }>()
      if (mode === 'and') {
        const [first, ...rest] = perToken
        for (const [fileId] of first) {
          if (rest.some((map) => !map.has(fileId))) continue
          const rowids = new Map<number, number>()
          let matches = 0
          for (const map of perToken) {
            const list = map.get(fileId)!
            matches += Math.min(list.length, MATCH_CAP_PER_TOKEN)
            for (const rowid of list) rowids.set(rowid, (rowids.get(rowid) ?? 0) + 1)
          }
          out.set(fileId, { rowids, tokenCount: tokens.length, matches })
        }
      } else {
        for (const map of perToken) {
          for (const [fileId, list] of map) {
            let entry = out.get(fileId)
            if (!entry) {
              entry = { rowids: new Map(), tokenCount: 0, matches: 0 }
              out.set(fileId, entry)
            }
            entry.tokenCount += 1
            entry.matches += Math.min(list.length, MATCH_CAP_PER_TOKEN)
            for (const rowid of list) entry.rowids.set(rowid, (entry.rowids.get(rowid) ?? 0) + 1)
          }
        }
      }
      return out
    }

    const fetchRow = current.prepare('select id, entry_id, role, sender, at, text from message where id = ?')
    const evaluate = (candidates: Map<number, { rowids: Map<number, number>; tokenCount: number; matches: number }>): SessionIndexedFileHit[] => {
      const now = Date.now()
      const scored: SessionIndexedFileHit[] = []
      for (const [fileId, bucket] of candidates) {
        const file = files.get(fileId)
        if (!file) continue
        const orderedRowIds = [...bucket.rowids.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]).slice(0, hitsPerFile * 6)
        const hits: SessionIndexedMessageHit[] = []
        const seen = new Set<string>()
        for (const [rowid] of orderedRowIds) {
          const row = fetchRow.get(rowid) as { id: number; entry_id: string; role: VisibleMessageRole; sender: string; at: number; text: string } | undefined
          if (!row) continue
          if (options.from && row.role !== options.from) continue
          if (typeof options.after === 'number' && Number.isFinite(options.after) && row.at < options.after) continue
          if (typeof options.before === 'number' && Number.isFinite(options.before) && row.at > options.before) continue
          const dedupeKey = `${row.role}\u0000${row.at}\u0000${row.text}`
          if (seen.has(dedupeKey)) continue
          seen.add(dedupeKey)
          hits.push({
            entryId: row.entry_id,
            role: row.role,
            ...(row.sender ? { sender: row.sender } : {}),
            at: row.at,
            text: row.text,
            excerpt: safeExcerpt(row.text, tokens)
          })
          if (hits.length >= hitsPerFile) break
        }
        if (!hits.length) continue
        const allSecondary = hits.every((hit) => hit.role === 'agent' || hit.role === 'notice')
        const boost = boostSet?.has(pathKey(file.path)) ? 12 : 0
        const penalty = allSecondary ? -6 : 0
        const recency = Math.max(0, 8 - (now - file.mtime) / (3 * 24 * 3600 * 1000))
        const score = bucket.tokenCount * 20 + Math.min(bucket.matches, MATCH_CAP) + recency + boost + penalty
        scored.push({ path: file.path, mtime: file.mtime, score, hits })
      }
      scored.sort((a, b) => b.score - a.score || b.mtime - a.mtime)
      return scored.slice(0, limit)
    }

    let widened = false
    let ranked = evaluate(collect('and'))
    if (!ranked.length && tokens.length > 1) {
      widened = true
      ranked = evaluate(collect('or'))
    }
    return { widened, tokens: [...tokens], files: ranked, indexed: files.size }
  }

  return {
    refresh,
    search: (query, limit) => rebuildIfDamaged(async () => {
      const tokens = queryTokens(query)
      if (!tokens.length) return { hits: [], indexed: files.size, total: files.size }
      await refresh()
      return { hits: find(tokens, limit), indexed: files.size, total: files.size }
    }),
    searchMessages: (options) => rebuildIfDamaged(async () => {
      const tokens = queryTokens(options.query)
      if (!tokens.length) return { widened: false, tokens: [], files: [], indexed: files.size }
      await refresh()
      return findMessages(tokens, options)
    }),
    userMessagesSince: (since, limit = 2000) => rebuildIfDamaged(async () => {
      await refresh()
      const safeLimit = Math.max(1, Math.min(5000, Math.floor(limit)))
      const rows = database()
        .prepare(`select entry_id, at, text, id / ${MESSAGES_PER_FILE} as fileId from message where role = 'user' and at >= ? order by at desc limit ?`)
        .all(since, safeLimit) as Array<{ entry_id: string; at: number; text: string; fileId: number }>
      const out: IndexedUserUtterance[] = []
      for (const row of rows) {
        const file = files.get(row.fileId)
        if (!file) continue
        out.push({ path: file.path, entryId: row.entry_id, at: row.at, text: row.text })
      }
      return out
    }),
    recap: (year) => rebuildIfDamaged(async () => {
      await refresh()
      return recapOf(year)
    }),
    material: (year) => rebuildIfDamaged(async () => {
      await refresh()
      const messages = saidIn(year)
      const recap = recapOf(year, messages)
      if (!recap) return null
      const indexed = indexMaterial(messages, recap)
      return { ...indexed, paths: Object.fromEntries(indexed.sessions.flatMap(({ id }) => (files.has(id) ? [[id, files.get(id)!.path]] : []))) }
    }),
    close
  }
}
