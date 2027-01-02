import { readdir, readFile, stat, open, mkdir, rename, rm, type FileHandle } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { sep } from 'node:path'
import { join, resolve } from 'node:path'
import type { ProjectRecord, SessionSummary } from '../shared/ipc'
import { PI_AGENT_DIR, YAN_DIR } from './paths'
import { decorateSessions, getSessionLayout, normalizeLayoutPath } from './session-layout'
import { countSessionMessages, forgetSessionMessageCounts } from './session-message-count'
import { parseSubagentNotice } from '../shared/subagent-notice'
import { parseSessionMessage } from '../shared/session-message'
import { ArtifactStore, readSessionId } from './artifacts'
import { backupCorruptOnce, readOptionalText } from './persisted-document'
import { atomicWriteFile } from './atomic-write'
import { sessionSkillsDir } from './capabilities/acquired-skills'
import { plainTitleText } from '../shared/title-text'
import { visibleTextOfBlock } from '../shared/thinking-narration'
import { pick } from '../shared/ui-lang'
import { isRestoredReadonly } from './restored-readonly'

function sessionsDirArg(): string | undefined {
  const hit = process.argv.find((arg) => arg.startsWith('--yan-sessions-dir='))
  return hit ? hit.slice('--yan-sessions-dir='.length).trim() || undefined : undefined
}

const SESSIONS_OVERRIDE = process.env.YAN_SESSIONS_DIR?.trim() || sessionsDirArg()

export const SESSIONS_DIR = SESSIONS_OVERRIDE || join(PI_AGENT_DIR, 'sessions')

export const SESSIONS_DIR_IS_OVERRIDE = !!SESSIONS_OVERRIDE

const HEAD_BYTES = 96 * 1024

const HOME = process.env.USERPROFILE || process.env.HOME || ''
function shortenPaths(s: string): string {
  let out = s
  const variants = [HOME, HOME.replace(/\\/g, '/')]
  for (const h of variants) {
    if (!h) continue
    const re = new RegExp(h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
    out = out.replace(re, '~')
  }
  return out
}

interface CacheEntry {
  mtimeMs: number
  size: number
  summary: SessionSummary
}

const cache = new Map<string, CacheEntry>()

const SUMMARY_CACHE_FILE = join(YAN_DIR, 'session-summaries.json')
const SUMMARY_CACHE_VERSION = 1
const SUMMARY_CACHE_MAX = 2000
const SUMMARY_CACHE_DELAY_MS = 1500
let summaryCacheLoad: Promise<void> | null = null
let summaryCacheLoadedLang: string | null = null
let summaryCacheDirty = false
let summaryCacheTimer: ReturnType<typeof setTimeout> | null = null

function summaryCacheLang(): string {
  return pick('zh', 'en')
}

function resetSummaryCacheIfLangChanged(): void {
  const lang = summaryCacheLang()
  if (summaryCacheLoadedLang && summaryCacheLoadedLang !== lang) {
    cache.clear()
    summaryCacheLoad = null
    summaryCacheDirty = false
    if (summaryCacheTimer) {
      clearTimeout(summaryCacheTimer)
      summaryCacheTimer = null
    }
    summaryCacheLoadedLang = null
  }
}

function cachedSummary(path: string, value: unknown): SessionSummary | null {
  if (!value || typeof value !== 'object') return null
  const summary = value as SessionSummary
  if (summary.path !== path || typeof summary.id !== 'string' || typeof summary.title !== 'string' || typeof summary.cwd !== 'string') return null
  if (typeof summary.messageCount !== 'number' || typeof summary.updatedAt !== 'number' || typeof summary.createdAt !== 'number') return null
  return summary
}

function loadSummaryCache(): Promise<void> {
  resetSummaryCacheIfLangChanged()
  summaryCacheLoad ??= (async () => {
    const lang = summaryCacheLang()
    summaryCacheLoadedLang = lang
    try {
      const doc = JSON.parse(await readFile(SUMMARY_CACHE_FILE, 'utf8')) as { version?: unknown; lang?: unknown; entries?: unknown }
      if (doc?.version !== SUMMARY_CACHE_VERSION || doc.lang !== lang || !Array.isArray(doc.entries)) return
      for (const item of doc.entries as Array<Record<string, unknown>>) {
        const path = item?.path
        if (typeof path !== 'string' || typeof item.mtimeMs !== 'number' || typeof item.size !== 'number' || cache.has(path)) continue
        const summary = cachedSummary(path, item.summary)
        if (summary) cache.set(path, { mtimeMs: item.mtimeMs, size: item.size, summary })
      }
    } catch {
    }
  })()
  return summaryCacheLoad
}

async function persistSummaryCache(): Promise<void> {
  if (!summaryCacheDirty) return
  const lang = summaryCacheLang()
  if (summaryCacheLoadedLang && summaryCacheLoadedLang !== lang) {
    resetSummaryCacheIfLangChanged()
    return
  }
  summaryCacheDirty = false
  const entries = [...cache]
    .sort((a, b) => b[1].mtimeMs - a[1].mtimeMs)
    .slice(0, SUMMARY_CACHE_MAX)
    .map(([path, entry]) => ({ path, mtimeMs: entry.mtimeMs, size: entry.size, summary: entry.summary }))
  try {
    await atomicWriteFile(SUMMARY_CACHE_FILE, JSON.stringify({ version: SUMMARY_CACHE_VERSION, lang, entries }))
  } catch {
    summaryCacheDirty = true
  }
}

function markSummaryCacheDirty(): void {
  summaryCacheDirty = true
  if (summaryCacheTimer || isRestoredReadonly()) return
  summaryCacheTimer = setTimeout(() => {
    summaryCacheTimer = null
    void persistSummaryCache()
  }, SUMMARY_CACHE_DELAY_MS)
  summaryCacheTimer.unref?.()
}

function decodeDirName(name: string): string | null {
  if (!name.startsWith('-') || !name.endsWith('-')) return null
  const inner = name.replace(/^-+|-+$/g, '')
  if (!inner) return null
  return inner.replace(/-/g, '\\')
}

function userMessageText(msg: unknown, plain = false): string | null {
  if (!msg || typeof msg !== 'object') return null
  const m = msg as { role?: string; content?: unknown }
  if (m.role !== 'user') return null

  let text = ''
  if (typeof m.content === 'string') {
    text = m.content
  } else if (Array.isArray(m.content)) {
    const parts: string[] = []
    for (const part of m.content) {
      if (part && typeof part === 'object' && (part as { type?: string }).type === 'text') {
        const value = String((part as { text?: unknown }).text ?? '').trim()
        if (value) parts.push(value)
      }
    }
    text = parts.join('\n')
  }

  const notice = parseSubagentNotice(text.trim())
  if (notice) return notice.headline.trim() || null
  const message = parseSessionMessage(text)
  if (message) text = message.body

  text = plain ? plainTitleText(text) : text.replace(/\s+/g, ' ').trim()
  if (!text) return null
  text = text.replace(/<[^>]{1,40}>/g, '').trim()
  if (!text) return null

  return text
}

const CLIPPED_USER_LINE = '"type":"message"'
const CLIPPED_USER_ROLE = '"message":{"role":"user"'
const CLIPPED_TEXT_PART = /"type":"text","text":("(?:[^"\\]|\\.)*")/g

function parseSessionLine(line: string): Record<string, unknown> | null {
  try {
    return JSON.parse(line) as Record<string, unknown>
  } catch {
    if (!line.startsWith(`{${CLIPPED_USER_LINE}`) || !line.includes(CLIPPED_USER_ROLE)) return null
    const content: { type: 'text'; text: string }[] = []
    for (const match of line.matchAll(CLIPPED_TEXT_PART)) {
      try {
        content.push({ type: 'text', text: JSON.parse(match[1]) as string })
      } catch { }
    }
    return content.length ? { type: 'message', message: { role: 'user', content } } : null
  }
}

function titleFromMessage(msg: unknown): string | null {
  let text = userMessageText(msg, true)
  if (!text) return null

  text = shortenPaths(text)

  return text.length > 34 ? `${text.slice(0, 34)}…` : text
}

export async function readTitleSamples(path: string): Promise<string[]> {
  const fh = await open(path, 'r')
  try {
    const { size } = await fh.stat()
    const firstLen = Math.min(size, HEAD_BYTES)
    const firstBuf = Buffer.alloc(firstLen)
    if (firstLen) await fh.read(firstBuf, 0, firstLen, 0)

    let first: string | undefined
    const readUserLines = (text: string, reverse = false): string | undefined => {
      const lines = text.split('\n')
      const order = reverse ? [...lines].reverse() : lines
      for (const line of order) {
        if (!line.includes('"type":"message"')) continue
        const obj = parseSessionLine(line)
        if (obj?.type !== 'message') continue
        const value = userMessageText(obj.message)
        if (value) return value
      }
      return undefined
    }

    first = readUserLines(firstBuf.toString('utf8'))

    const tailStart = Math.max(0, size - HEAD_BYTES)
    const tailLen = size - tailStart
    const tailBuf = Buffer.alloc(tailLen)
    if (tailLen) await fh.read(tailBuf, 0, tailLen, tailStart)
    const last = readUserLines(tailBuf.toString('utf8'), true)

    const samples: string[] = []
    for (const value of [first, last]) {
      const sample = value?.replace(/\s+/g, ' ').trim().slice(0, 600)
      if (sample && !samples.includes(sample)) samples.push(sample)
    }
    return samples.slice(0, 2)
  } catch {
    return []
  } finally {
    await fh.close()
  }
}

async function readSummaryParts({ path, size }: SessionFile, onlyAt = false) {
  const fh = await open(path, 'r')
  try {
    // 多读一个字节识别目录扫描后发生的追加，避免把旧长度当成完整文件。
    let buf = Buffer.allocUnsafe(Math.min(HEAD_BYTES, size + 1))
    let { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    if (bytesRead > size && buf.length < HEAD_BYTES) {
      buf = Buffer.allocUnsafe(HEAD_BYTES)
      bytesRead = (await fh.read(buf, 0, buf.length, 0)).bytesRead
    }
    const lines = buf.toString('utf8', 0, bytesRead).split('\n')
    const complete = bytesRead === size && size < HEAD_BYTES

    let cwd: string | undefined
    let title: string | undefined
    let id: string | undefined
    let name: string | undefined
    let parentSession: string | undefined
    let createdAt = 0

    for (const line of lines) {
      if (!line.trim()) continue
      const obj = parseSessionLine(line)
      if (!obj) continue

      if (obj.type === 'session') {
        id = typeof obj.id === 'string' ? obj.id : undefined
        cwd = typeof obj.cwd === 'string' ? obj.cwd : undefined
        parentSession = typeof obj.parentSession === 'string' ? obj.parentSession : undefined
        const ts = Date.parse(String(obj.timestamp ?? ''))
        if (!Number.isNaN(ts)) createdAt = ts
      } else if (obj.type === 'session_info') {
        if (typeof obj.name === 'string' && obj.name.trim()) name = obj.name.trim()
      } else if (!title && obj.type === 'message') {
        title = titleFromMessage(obj.message) ?? undefined
      }
    }

    const activity = await readLastActivity(fh, size, onlyAt, complete ? buf.subarray(0, bytesRead) : undefined)
    return { head: { cwd, title, id, name, parentSession, createdAt }, activity, completeLines: complete && !onlyAt ? lines : undefined }
  } finally {
    await fh.close()
  }
}

async function readBranchOrigin(path: string, forkTs: number): Promise<string | undefined> {
  const CAP = 2 * 1024 * 1024
  const fh = await open(path, 'r')
  try {
    const { size } = await fh.stat()
    const len = Math.min(size, CAP)
    const buf = Buffer.alloc(len)
    await fh.read(buf, 0, len, 0)

    const lines = buf.toString('utf8').split('\n')
    let origin: string | undefined
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]
      if (!line.trim()) continue
      let obj: Record<string, unknown>
      try {
        obj = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      const ts = Date.parse(String(obj.timestamp ?? ''))
      if (forkTs && !Number.isNaN(ts) && ts >= forkTs) break
      if (obj.type === 'message') {
        const t = titleFromMessage(obj.message)
        if (t) origin = t
      }
    }
    return origin
  } catch {
    return undefined
  } finally {
    await fh.close()
  }
}

const MODEL_SCAN_BYTES = 4 * 1024 * 1024

async function readLastActivity(fh: FileHandle, size: number, onlyAt: boolean, complete?: Buffer): Promise<{ at?: number; reply?: SessionSummary['lastReply']; model?: string }> {
  const TAIL = 64 * 1024
  try {
    if (size <= 0) return {}
    let end = size
    // A tool result may span hundreds of chunks. Keep slices until its
    // boundary is known instead of copying the growing suffix on every read.
    const carry: Buffer[] = []
    let carryBytes = 0
    const lineLimit = 8 * 1024 * 1024
    let at: number | undefined
    let reply: SessionSummary['lastReply']
    let model: string | undefined
    while (end > 0 && (at === undefined || (!onlyAt && (!reply || (!model && size - end < MODEL_SCAN_BYTES))))) {
      const begin = complete ? 0 : Math.max(0, end - TAIL)
      const buf = complete ?? Buffer.alloc(end - begin)
      let right = complete ? complete.length : (await fh.read(buf, 0, buf.length, begin)).bytesRead
      if (right === 0) break
      while (right >= 0) {
        const boundary = right ? buf.lastIndexOf(10, right - 1) : -1
        const part = buf.subarray(boundary + 1, right)
        right = boundary
        if (boundary < 0 && begin > 0) {
          carryBytes += part.length
          if (carryBytes <= lineLimit) carry.push(part)
          else carry.length = 0
          break
        }
        const totalBytes = part.length + carryBytes
        const bytes = totalBytes > lineLimit ? undefined : carryBytes
          ? Buffer.concat([part, ...carry.reverse()], totalBytes)
          : part
        carry.length = 0
        carryBytes = 0
        if (!bytes?.includes('"type":"message"')) continue
        const line = bytes.toString('utf8')
        if (line.length > lineLimit) continue
        try {
          const o = JSON.parse(line) as { id?: string; timestamp?: string; message?: { role?: string; timestamp?: number; provider?: string; model?: string; content?: Array<{ type?: string; text?: string }> | string } }
          const ts = Date.parse(String(o.timestamp ?? ''))
          if (at === undefined && !Number.isNaN(ts)) at = ts
          if (onlyAt && at !== undefined) break
          if (!model && o.message?.role === 'assistant' && typeof o.message.model === 'string' && o.message.model) {
            model = typeof o.message.provider === 'string' && o.message.provider ? `${o.message.provider}/${o.message.model}` : o.message.model
          }
          if (!reply && o.message?.role === 'assistant') {
            const content = o.message.content
            const body = typeof content === 'string' ? content : Array.isArray(content) ? content.map(visibleTextOfBlock).filter((text): text is string => !!text).join(' ') : ''
            const stamp = typeof o.message.timestamp === 'number' && Number.isFinite(o.message.timestamp) ? o.message.timestamp : !Number.isNaN(ts) ? ts : undefined
            if (body?.trim() && stamp && o.id) {
              const preview = body.replace(/\s+/g, ' ').trim().slice(0, 180)
              // Avoid retaining the full reply through a V8 substring in the summary cache.
              reply = { id: o.id, at: stamp, text: Buffer.from(preview, 'utf16le').toString('utf16le') }
            }
          }
          if (at !== undefined && reply && model) break
        } catch { }
      }
      end = begin
    }
    return { at, reply, model }
  } catch {
    return {}
  }
}

const LIST_READ_CONCURRENCY = 8

async function readSessionSummary(f: { path: string; mtimeMs: number; size: number }): Promise<SessionSummary | undefined> {
  try {
    const { head, activity, completeLines } = await readSummaryParts(f)
    const dirName = f.path.split(/[\\/]/).slice(-2, -1)[0] ?? ''
    const named = !!head.name
    const summary: SessionSummary = {
      id: head.id ?? f.path,
      path: f.path,
      cwd: head.cwd ?? decodeDirName(dirName) ?? '',
      title: head.name ?? head.title ?? pick('(无标题)', '(Untitled)'),
      named,
      parentSession: head.parentSession,
      lastActivityAt:
        activity.at ?? (head.createdAt || Math.round(f.mtimeMs)),
      lastReply: activity.reply,
      createdAt: head.createdAt || Math.round(f.mtimeMs),
      updatedAt: Math.round(f.mtimeMs),
      messageCount: await countSessionMessages(f.path, completeLines),
      model: activity.model
    }
    if (head.parentSession) {
      summary.branchOrigin = await readBranchOrigin(f.path, head.createdAt)
    }
    cache.set(f.path, { mtimeMs: f.mtimeMs, size: f.size, summary })
    markSummaryCacheDirty()
    return summary
  } catch {
    return undefined
  }
}

type SessionFile = { path: string; mtimeMs: number; size: number }

async function walkSessionFiles(dir: string, depth: number, strict = false): Promise<SessionFile[]> {
  if (depth > 3) return []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (strict && (depth !== 0 || (error as NodeJS.ErrnoException).code !== 'ENOENT')) throw error
    return []
  }
  const found = await Promise.all(entries.map(async (e): Promise<SessionFile[]> => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return walkSessionFiles(p, depth + 1, strict)
    if (!e.name.endsWith('.jsonl')) return []
    try {
      const s = await stat(p)
      return [{ path: p, mtimeMs: s.mtimeMs, size: s.size }]
    } catch (error) {
      if (strict) throw error
      return []
    }
  }))
  return found.flat()
}

let queuedSessionFileScan: Promise<SessionFile[]> | undefined

function scanSessionFiles(): Promise<SessionFile[]> {
  return queuedSessionFileScan ??= nextTurn().then(async () => {
    queuedSessionFileScan = undefined
    const [files] = await Promise.all([walkSessionFiles(SESSIONS_DIR, 0), loadSummaryCache()])
    const present = new Set(files.map((file) => file.path))
    for (const path of cache.keys()) {
      if (present.has(path)) continue
      cache.delete(path)
      markSummaryCacheDirty()
    }
    forgetSessionMessageCounts(present)
    return files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  })
}

export async function listSessions(limit = 200, projects?: ProjectRecord[]): Promise<SessionSummary[]> {
  if (!existsSync(SESSIONS_DIR)) return []
  const files = await scanSessionFiles()

  const picked = files.slice(0, limit)
  if (projects && files.length > limit) {
    const archived = new Set(
      (await getSessionLayout()).entries.flatMap((entry) => (entry.archivedAt && entry.sessionFile ? [normalizeLayoutPath(entry.sessionFile)] : []))
    )
    if (archived.size) picked.push(...files.slice(limit).filter((f) => archived.has(normalizeLayoutPath(f.path))))
  }

  const summaries = await readEach(picked, summaryOf)
  return projects ? decorateSessions(summaries, projects) : summaries
}

async function readEach<T>(files: readonly SessionFile[], read: (file: SessionFile) => Promise<T | undefined>): Promise<T[]> {
  const out: Array<T | undefined> = new Array(files.length)
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < files.length) {
      const index = cursor++
      out[index] = await read(files[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(LIST_READ_CONCURRENCY, files.length) }, () => worker()))
  return out.filter((item): item is T => item !== undefined)
}

// 列表、归档、远程端可能同时要同一份摘要；同一版本只读一次，失败后不留占位
const summaryReads = new Map<string, { key: string; read: Promise<SessionSummary | undefined> }>()

function summaryOf(f: SessionFile): Promise<SessionSummary | undefined> {
  const hit = cache.get(f.path)
  if (hit && hit.mtimeMs === f.mtimeMs && hit.size === f.size) return Promise.resolve(hit.summary)
  const key = `${f.mtimeMs}:${f.size}`
  const pending = summaryReads.get(f.path)
  if (pending?.key === key) return pending.read
  const read = readSessionSummary(f).finally(() => {
    if (summaryReads.get(f.path)?.read === read) summaryReads.delete(f.path)
  })
  summaryReads.set(f.path, { key, read })
  return read
}

export type SessionArchiveCandidate = Pick<SessionSummary, 'id' | 'path' | 'cwd' | 'title' | 'createdAt' | 'updatedAt' | 'lastActivityAt' | 'archivedAt' | 'pinned' | 'snoozedUntil' | 'projectId'>

const archiveReads = new Map<string, { mtimeMs: number; size: number; candidate: SessionArchiveCandidate }>()

async function archiveCandidateOf(f: SessionFile): Promise<SessionArchiveCandidate | undefined> {
  const hit = cache.get(f.path)
  if (hit && hit.mtimeMs === f.mtimeMs && hit.size === f.size) return hit.summary
  if (summaryReads.has(f.path)) return summaryOf(f)
  const known = archiveReads.get(f.path)
  if (known && known.mtimeMs === f.mtimeMs && known.size === f.size) return known.candidate
  try {
    const { head, activity } = await readSummaryParts(f, true)
    const createdAt = head.createdAt || Math.round(f.mtimeMs)
    const candidate: SessionArchiveCandidate = {
      id: head.id ?? f.path,
      path: f.path,
      cwd: head.cwd ?? decodeDirName(f.path.split(/[\\/]/).slice(-2, -1)[0] ?? '') ?? '',
      title: head.name ?? head.title ?? '',
      createdAt,
      updatedAt: Math.round(f.mtimeMs),
      lastActivityAt: activity.at ?? createdAt
    }
    archiveReads.set(f.path, { mtimeMs: f.mtimeMs, size: f.size, candidate })
    return candidate
  } catch {
    return undefined
  }
}

// 自动归档只看 ID、路径、时间与布局标记：不计消息数、不取尾部回复与分支来源，也不写摘要缓存
export async function listSessionArchiveCandidates(projects: ProjectRecord[]): Promise<SessionArchiveCandidate[]> {
  if (!existsSync(SESSIONS_DIR)) return []
  const files = await scanSessionFiles()
  const present = new Set(files.map((file) => file.path))
  for (const path of archiveReads.keys()) if (!present.has(path)) archiveReads.delete(path)
  return decorateSessions(await readEach(files, archiveCandidateOf), projects)
}

const TRASH_DIR = join(YAN_DIR, 'trash', 'sessions')
export const ATTACHMENT_SESSION_DIRS = [SESSIONS_DIR, join(YAN_DIR, 'subagents', 'sessions'), TRASH_DIR]
const TRASH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const TRASH_PRUNE_INTERVAL_MS = 60 * 60 * 1000
const SKILLS_TRASH_NAME = /^(\d+)-[a-z0-9]+-\d+-skills-.+$/
const DELETED_MAX_TOKENS = 50
const deleted = new Map<string, { entries: Array<{ from: string; to: string }>; onRestore?: () => Promise<void> }>()
const restoredTokens = new Set<string>()
const restoringTokens = new Set<string>()
let trashPrunedAt = 0
let sessionPurged: ((sessionId: string, fileName?: string) => Promise<void>) | null = null
let systemTrash: ((path: string) => Promise<void>) | null = null

// 过期的已删会话交给系统回收站；未注入时（单测）直接删除
export function setSessionSystemTrash(trash: ((path: string) => Promise<void>) | null): void {
  systemTrash = trash
}

export function onSessionPurged(handler: (sessionId: string, fileName?: string) => Promise<void>): void {
  sessionPurged = handler
}

const PURGE_QUEUE_FILE = join(YAN_DIR, 'trash', 'session-purge-queue.json')
const PURGE_SWEEP_FIRST_MS = 60 * 1000
const PURGE_SWEEP_EVERY_MS = 30 * 60 * 1000
const PURGE_QUEUE_MAX = 5000

interface PurgeItem {
  sessionId: string
  fileName?: string
}

let purgeTail: Promise<unknown> = Promise.resolve()

function serialPurge<T>(job: () => Promise<T>): Promise<T> {
  const run = purgeTail.then(job, job)
  purgeTail = run.catch(() => undefined)
  return run
}

async function readPurgeQueue(): Promise<PurgeItem[]> {
  const text = await readOptionalText(PURGE_QUEUE_FILE)
  if (text === null) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  const items: PurgeItem[] = Array.isArray(parsed) ? parsed.filter((item) => typeof item?.sessionId === 'string' && item.sessionId &&
    (item.fileName === undefined || typeof item.fileName === 'string')) : []
  if (!Array.isArray(parsed) || items.length !== parsed.length) {
    await backupCorruptOnce(PURGE_QUEUE_FILE, text)
    await writePurgeQueue(items)
  }
  return items
}

async function writePurgeQueue(items: PurgeItem[]): Promise<void> {
  await atomicWriteFile(PURGE_QUEUE_FILE, JSON.stringify(items), { durable: true, strictReplace: true })
}

async function enqueuePurge(item: PurgeItem): Promise<void> {
  const queue = await readPurgeQueue()
  if (queue.some((entry) => entry.sessionId === item.sessionId && entry.fileName === item.fileName)) return
  if (queue.length >= PURGE_QUEUE_MAX) throw new RangeError(PURGE_QUEUE_FILE)
  await writePurgeQueue([...queue, item])
}

async function liveSessionIds(): Promise<Set<string>> {
  const files = await walkSessionFiles(SESSIONS_DIR, 0, true)
  const found = await readEach(files, async (file) => {
    const hit = cache.get(file.path)
    if (hit && hit.mtimeMs === file.mtimeMs && hit.size === file.size) return hit.summary.id
    return (await readSessionId(file.path, true)) ?? undefined
  })
  const ids = new Set(found)
  let trashed: string[] = []
  try {
    trashed = (await readdir(TRASH_DIR)).filter((name) => name.endsWith('.jsonl'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  for (const name of trashed) {
    const id = await readSessionId(join(TRASH_DIR, name), true)
    if (id) ids.add(id)
  }
  return ids
}

export function runSessionPurgeQueue(): Promise<number> {
  return serialPurge(async () => {
    const handler = sessionPurged
    if (!handler) return 0
    const queue = await readPurgeQueue()
    if (!queue.length) return 0
    const live = await liveSessionIds()
    const remaining: PurgeItem[] = []
    let purged = 0
    for (const item of queue) {
      if (live.has(item.sessionId)) continue
      try {
        await handler(item.sessionId, item.fileName)
        purged++
      } catch {
        remaining.push(item)
      }
    }
    await writePurgeQueue(remaining)
    return purged
  })
}

export function startSessionPurgeSweep(): () => void {
  const run = (): void => {
    void runSessionPurgeQueue().catch(() => undefined)
  }
  const first = setTimeout(run, PURGE_SWEEP_FIRST_MS).unref()
  const interval = setInterval(run, PURGE_SWEEP_EVERY_MS).unref()
  return () => {
    clearTimeout(first)
    clearInterval(interval)
  }
}

function comparablePath(value: string): string {
  const normalized = process.platform === 'win32' ? value.toLowerCase() : value
  return normalized.replace(/[\\/]$/, '')
}

function isUnderSessionsDir(realFile: string, realRoot = resolve(SESSIONS_DIR)): boolean {
  const file = comparablePath(realFile)
  const root = comparablePath(realRoot)
  return file === root || file.startsWith(`${root}${sep}`)
}

export async function isSessionFileInSessionsDir(path: string): Promise<boolean> {
  if (typeof path !== 'string' || !path.trim()) return false
  try {
    const [realFile, realRoot] = await Promise.all([realpath(resolve(path)), realpath(resolve(SESSIONS_DIR))])
    return isUnderSessionsDir(realFile, realRoot) && realFile.toLowerCase().endsWith('.jsonl')
  } catch {
    return false
  }
}

async function pruneTrash(): Promise<void> {
  if (Date.now() - trashPrunedAt < TRASH_PRUNE_INTERVAL_MS) return
  trashPrunedAt = Date.now()
  let entries
  try {
    entries = await readdir(TRASH_DIR, { withFileTypes: true })
  } catch {
    return
  }
  const now = Date.now()
  for (const entry of entries) {
    const target = join(TRASH_DIR, entry.name)
    try {
      const deletion = entry.isFile()
        ? /^(\d+)-[a-z0-9]+-\d+-.+\.jsonl(\.history\.txt)?$/.exec(entry.name)
        : entry.isDirectory() ? SKILLS_TRASH_NAME.exec(entry.name) : null
      if (!deletion) continue
      const deletedAt = Number(deletion[1])
      if (!Number.isSafeInteger(deletedAt) || deletedAt <= 0 || now - deletedAt <= TRASH_MAX_AGE_MS) continue
      const sessionId = entry.isFile() && entry.name.endsWith('.jsonl') ? await readSessionId(target, true) : null
      const remove = () => systemTrash ? systemTrash(target) : rm(target, { recursive: true, force: true })
      if (!sessionId) await remove()
      else await serialPurge(async () => {
        // 入队和移除之间不能让扫描器把仍在回收站的条目当成存活会话丢弃。
        await enqueuePurge({ sessionId, fileName: /^\d+-[a-z0-9]+-\d+-(.+\.jsonl)$/.exec(entry.name)?.[1] })
        await remove()
      })
    } catch {
    }
  }
}

export function historySnapshotPath(sessionFile: string): string {
  return `${sessionFile}.history.txt`
}

export async function sessionsToDelete(path: string): Promise<Array<{ path: string; sessionId?: string }>> {
  const target = resolve(path)
  const hit = cache.get(target)?.summary.id
  const id = hit ?? (await readSessionId(target)) ?? undefined
  return [{ path: target, ...(id ? { sessionId: id } : {}) }]
}

export async function deleteSession(path: string, protectedPath?: string, onRestore?: () => Promise<void>): Promise<string> {
  const resolved = resolve(path)
  const realFile = await realpath(resolved)
  const realRoot = await realpath(resolve(SESSIONS_DIR))
  if (!isUnderSessionsDir(realFile, realRoot)) {
    throw new Error(pick('只能删除会话目录下的文件', 'Only files in the sessions folder can be deleted'))
  }
  if (!realFile.toLowerCase().endsWith('.jsonl')) {
    throw new Error(pick('不是会话文件', 'Not a session file'))
  }
  const targets = await sessionsToDelete(realFile)
  const paths = targets.map((target) => target.path)
  const protectedFile = protectedPath
    ? await realpath(resolve(protectedPath)).catch(() => resolve(protectedPath))
    : undefined
  if (protectedFile && paths.some((file) => comparablePath(resolve(file)) === comparablePath(protectedFile))) {
    throw new Error(pick('不能删除当前正在使用的会话', 'Cannot delete the session in use'))
  }

  await mkdir(TRASH_DIR, { recursive: true })
  await pruneTrash()
  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const entries: Array<{ from: string; to: string }> = []
  const artifacts = new ArtifactStore(join(YAN_DIR, 'artifacts'))
  for (const source of paths) await artifacts.sessionDir(source).catch(() => undefined)
  const moving = [...paths, ...paths.map(historySnapshotPath).filter((file) => existsSync(file))]
  const skillDirs = targets
    .map((target) => {
      try {
        return target.sessionId ? sessionSkillsDir(YAN_DIR, target.sessionId) : ''
      } catch {
        return ''
      }
    })
    .filter((dir) => dir && existsSync(dir))
  try {
    for (const [index, source] of [...moving, ...skillDirs].entries()) {
      const name = index < moving.length ? source.split(/[\\/]/).pop() : `skills-${source.split(/[\\/]/).pop()}`
      const destination = join(TRASH_DIR, `${token}-${index}-${name}`)
      await rename(source, destination)
      if (cache.delete(source) || (source === realFile && resolved !== realFile && cache.delete(resolved))) markSummaryCacheDirty()
      entries.push({ from: source, to: destination })
    }
  } catch (error) {
    const failed: string[] = []
    for (const entry of entries.reverse()) {
      try {
        await rename(entry.to, entry.from)
      } catch {
        failed.push(entry.from)
      }
    }
    if (failed.length) {
      throw new Error(pick(`删除失败，回滚未完成：${failed.join(', ')}`, `Delete failed and rollback is incomplete: ${failed.join(', ')}`), { cause: error })
    }
    throw error
  }
  deleted.set(token, { entries, onRestore })
  if (deleted.size > DELETED_MAX_TOKENS) {
    const oldest = deleted.keys().next().value
    if (oldest) deleted.delete(oldest)
  }
  return token
}

export function restoreSessionStatus(token: string): 'pending' | 'restored' | 'restoring' | 'missing' {
  if (restoringTokens.has(token)) return 'restoring'
  if (deleted.has(token)) return 'pending'
  if (restoredTokens.has(token)) return 'restored'
  return 'missing'
}

export async function restoreSession(token: string): Promise<void> {
  if (restoringTokens.has(token)) throw new Error(pick('此删除已无法撤销', 'This deletion can no longer be undone'))
  const entry = deleted.get(token)
  if (!entry) throw new Error(pick('此删除已无法撤销', 'This deletion can no longer be undone'))
  restoringTokens.add(token)
  const restored: Array<{ from: string; to: string }> = []
  try {
    for (const item of entry.entries) {
      await mkdir(resolve(item.from, '..'), { recursive: true })
      await rename(item.to, item.from)
      restored.push(item)
    }
    await entry.onRestore?.()
    deleted.delete(token)
    restoredTokens.add(token)
    if (restoredTokens.size > DELETED_MAX_TOKENS) {
      const oldest = restoredTokens.values().next().value
      if (oldest) restoredTokens.delete(oldest)
    }
  } catch (error) {
    const stillDeleted = [...entry.entries]
    let rollbackFailures = 0
    for (const item of restored.reverse()) {
      try { await rename(item.from, item.to) }
      catch {
        stillDeleted.splice(stillDeleted.indexOf(item), 1)
        rollbackFailures += 1
      }
    }
    deleted.set(token, { ...entry, entries: stillDeleted })
    if (rollbackFailures) throw new Error(pick(`恢复失败且 ${rollbackFailures} 个已恢复条目未能回滚；这些条目保留在原处，其余条目仍可重试恢复。`, `Restore failed and ${rollbackFailures} restored item(s) could not be rolled back; they stay in place, and the rest can be retried.`), { cause: error })
    throw error
  } finally {
    restoringTokens.delete(token)
  }
}
