import { createReadStream } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import type { MemoryEvidenceQuote, MemoryEvidenceRef, MemoryOrigin } from '../../shared/project-memory'
import { isMailedMessage, parseAgentMessage } from '../../shared/session-message'
import { nativeActiveBranch } from '../native-session-history'
import { usableText } from './memory-index'

export interface MemorySource {
  projectId?: string
  anchorId?: string
  sessionId: string
  cwd: string
  file: string
}

export interface MemoryRange { before: string | null; end: string }
export interface MemoryJob extends MemorySource {
  ranges: MemoryRange[]
  due: number
  attempts: number
  revision: string
  checkpoint?: string
}

export function cwdKey(cwd: string): string {
  const path = resolve(cwd)
  return process.platform === 'win32' ? path.toLowerCase() : path
}

export async function sourcePath(root: string, source: MemorySource): Promise<string | undefined> {
  try {
    const file = await realpath(resolve(root, source.file))
    const sub = relative(await realpath(root), file)
    if (isAbsolute(sub) || sub.startsWith('..') || !sub.endsWith('.jsonl')) return
    const handle = await open(file, 'r')
    try {
      const buf = Buffer.alloc(16384)
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0)
      const header = JSON.parse(buf.toString('utf8', 0, bytesRead).split('\n', 1)[0])
      // Moving a chat to another project rewrites only the header cwd; its entries remain the same evidence.
      if (header.type === 'session' && header.id === source.sessionId) return file
    } finally { await handle.close() }
  } catch { /* A trashed or incomplete session must never supply evidence. */ }
}

interface Entry extends Record<string, unknown> {
  id: string
  parentId: string | null
  type: string
  line?: string
  blocked?: boolean
  summary?: string
  firstKeptEntryId?: string
}

const notice = /^\s*(?:\[(?:砚宿主通知|Inkstone host notice|系统通知|System notice|循环恢复|模型错误恢复|中断恢复|额度换号|Auto-continue)|【(?:宿主提示|主会话追加)】|额度已恢复，请从上一轮|<[^>]*(?:notification|external-content|side-question|fork-directive))/i
const appendices = /<(?:read-files|modified-files|history-snapshot|current-files|user-messages|other-session-messages|user-language)>/i

function projectEntry(raw: Record<string, unknown>): Entry {
  const entry: Entry = { id: String(raw.id), parentId: typeof raw.parentId === 'string' ? raw.parentId : null, type: String(raw.type) }
  if (entry.type === 'compaction' && typeof raw.summary === 'string') {
    const summary = raw.summary.split(appendices, 1)[0].trim()
    if (usableText(summary) && !/\[external\]/i.test(summary)) entry.summary = summary.slice(0, 6000)
    if (typeof raw.firstKeptEntryId === 'string') entry.firstKeptEntryId = raw.firstKeptEntryId
    return entry
  }
  if (entry.type !== 'message') {
    entry.blocked = ['context_edit', 'branch_summary', 'custom_message'].includes(entry.type)
    return entry
  }
  const m = raw.message as Record<string, unknown> | undefined
  if (m?.role === 'toolResult') {
    const name = String(m.toolName ?? '')
    const action = (m.details as { action?: unknown } | undefined)?.action
    // A memory write or forget only confirms ids; reads, searches and errors can echo other chats' entries.
    const echo = name === 'memory' && (m.isError === true || (action !== 'write' && action !== 'forget'))
    entry.blocked = echo || /^(?:web_|mcp|browser|question)/i.test(name)
    if (/^[a-z_]{1,40}$/i.test(name) && !entry.blocked) entry.line = `tool: ${name} ${m.isError === true ? 'failed' : 'returned'}`
    return entry
  }
  if (!m || (m.role !== 'user' && m.role !== 'assistant')) return entry
  const content = m.content
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n') : ''
  if (m.role === 'assistant' && (m.stopReason === 'toolUse' || m.stopReason === 'error' || m.stopReason === 'aborted')) return entry
  if (m.role === 'user' && (parseAgentMessage(text) || isMailedMessage(text))) {
    entry.blocked = true
    return entry
  }
  if (!usableText(text) || notice.test(text)) entry.blocked = true
  else entry.line = `${m.role}: ${text.slice(0, 3000)}`
  return entry
}

const hash = (text: string): string => createHash('sha256').update(text).digest('hex')

export interface EvidenceRef { id: string; digest: string }

const MIN_QUOTE_CHARS = 4

export function normalizeQuote(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '')
}

export function quoteDigest(userText: string): string {
  return hash(`user: ${userText.slice(0, 3000)}`)
}

export function isVerifiedRealUserText(raw: string): boolean {
  if (!raw || !raw.trim()) return false
  if (notice.test(raw)) return false
  if (parseAgentMessage(raw) || isMailedMessage(raw)) return false
  return usableText(raw)
}

export function quoteMatchesMessage(quote: string, messageText: string): boolean {
  const needle = normalizeQuote(quote)
  if (Array.from(needle).length < MIN_QUOTE_CHARS) return false
  const haystack = normalizeQuote(messageText)
  if (!haystack) return false
  if (haystack.includes(needle)) return true
  // 去掉所有标点空格后二次容错，避免模型抄原话漏一个逗号被误拒
  const compactNeedle = needle.replace(/[\p{P}\p{S}\s]+/gu, '')
  if (Array.from(compactNeedle).length < MIN_QUOTE_CHARS) return false
  const compactHaystack = haystack.replace(/[\p{P}\p{S}\s]+/gu, '')
  return compactHaystack.includes(compactNeedle)
}

export interface VerifiedUserQuote {
  entryId: string
  at: number
  digest: string
  quote: string
}

/** 核对模型提交的原话是否确出自当前会话真实用户的最近消息；防止伪造、外部内容注入或外部 Agent 冒充 */
export async function verifyUserQuoteInSession(
  file: string,
  quote: string,
  options: { leafId?: string | null; recentUserLimit?: number; liveUserMessages?: readonly { entryId?: string; text: string; at?: number }[] } = {}
): Promise<VerifiedUserQuote | null> {
  if (Array.from(normalizeQuote(quote)).length < MIN_QUOTE_CHARS) return null
  const recentLimit = Math.max(1, options.recentUserLimit ?? 3)
  const entries: Array<Entry & { at: number; rawUser?: string }> = []
  const seen = new Set<string>()
  const input = createReadStream(file, { encoding: 'utf8' })
  const reader = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of reader) {
      if (!line.trim()) continue
      let raw: Record<string, unknown>
      try { raw = JSON.parse(line) as Record<string, unknown> } catch { continue }
      if (raw.type === 'session' || typeof raw.id !== 'string' || seen.has(raw.id)) continue
      seen.add(raw.id)
      const projected = projectEntry(raw)
      const at = typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : NaN
      const rawUser = projected.line?.startsWith('user: ') ? projected.line.slice(6) : undefined
      entries.push({ ...projected, at: Number.isFinite(at) ? at : 0, rawUser })
    }
  } finally {
    reader.close()
    input.destroy()
  }

  const leaf = options.leafId && seen.has(options.leafId) ? options.leafId : entries.at(-1)?.id
  const branch = leaf ? (nativeActiveBranch(entries, leaf) as Array<Entry & { at: number; rawUser?: string }>) : entries
  const userEntries = branch.filter((item) => !item.blocked && typeof item.rawUser === 'string' && item.rawUser.trim().length > 0)
  const recent = userEntries.slice(-recentLimit).reverse()
  for (const candidate of recent) {
    if (quoteMatchesMessage(quote, candidate.rawUser!)) {
      return {
        entryId: candidate.id,
        at: candidate.at || Date.now(),
        digest: quoteDigest(candidate.rawUser!),
        quote: candidate.rawUser!.slice(0, 400)
      }
    }
  }
  // 极短竞态兜底：本轮刚发出的用户消息尚未完全落盘时，查宿主提供的内存态真实用户消息
  if (options.liveUserMessages?.length) {
    const recentLive = options.liveUserMessages.slice(-recentLimit).reverse()
    for (const msg of recentLive) {
      if (!isVerifiedRealUserText(msg.text)) continue
      if (quoteMatchesMessage(quote, msg.text)) {
        return {
          entryId: msg.entryId ?? '',
          at: msg.at ?? Date.now(),
          digest: quoteDigest(msg.text),
          quote: msg.text.slice(0, 400)
        }
      }
    }
  }
  return null
}

/** 核对指定会话文件中某条 entryId 确为真实用户消息且匹配原话（用于第三步整理防伪造） */
export async function verifyEvidenceEntry(
  sessionsRoot: string,
  ref: { sessionId: string; file: string; entryId: string; quote: string }
): Promise<MemoryEvidenceRef | null> {
  if (!ref.entryId || Array.from(normalizeQuote(ref.quote)).length < MIN_QUOTE_CHARS) return null
  const file = await sourcePath(sessionsRoot, { sessionId: ref.sessionId, file: ref.file, cwd: '' })
  if (!file) return null
  const input = createReadStream(file, { encoding: 'utf8' })
  const reader = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of reader) {
      if (!line.trim()) continue
      let raw: Record<string, unknown>
      try { raw = JSON.parse(line) as Record<string, unknown> } catch { continue }
      if (raw.id !== ref.entryId) continue
      const projected = projectEntry(raw)
      if (projected.blocked || !projected.line?.startsWith('user: ')) return null
      const userText = projected.line.slice(6)
      if (!quoteMatchesMessage(ref.quote, userText)) return null
      const at = typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : NaN
      return {
        sessionId: ref.sessionId,
        file: ref.file,
        entryId: ref.entryId,
        at: Number.isFinite(at) ? at : 0,
        digest: quoteDigest(userText)
      }
    }
  } finally {
    reader.close()
    input.destroy()
  }
  return null
}

/** 按位置和校验值从原会话动态回读原话，不另存第二份转录本 */
export async function resolveEvidenceQuotes(sessionsRoot: string, refs: readonly MemoryEvidenceRef[]): Promise<MemoryEvidenceQuote[]> {
  if (!refs.length) return []
  const byFile = new Map<string, MemoryEvidenceRef[]>()
  for (const ref of refs) {
    const key = `${ref.sessionId}\u0000${ref.file}`
    const list = byFile.get(key)
    if (list) list.push(ref)
    else byFile.set(key, [ref])
  }
  const results: MemoryEvidenceQuote[] = []
  for (const group of byFile.values()) {
    const sample = group[0]
    const file = await sourcePath(sessionsRoot, { sessionId: sample.sessionId, file: sample.file, cwd: '' })
    if (!file) continue
    const wanted = new Map(group.map((ref) => [ref.entryId, ref]))
    let title: string | undefined
    const input = createReadStream(file, { encoding: 'utf8' })
    const reader = createInterface({ input, crlfDelay: Infinity })
    try {
      for await (const line of reader) {
        if (!line.trim()) continue
        let raw: Record<string, unknown>
        try { raw = JSON.parse(line) as Record<string, unknown> } catch { continue }
        if (raw.type === 'session_info' && usableText(raw.name)) title = raw.name.slice(0, 160)
        if (typeof raw.id !== 'string') continue
        const ref = wanted.get(raw.id)
        if (!ref) continue
        const projected = projectEntry(raw)
        if (!projected.blocked && projected.line?.startsWith('user: ') && hash(projected.line) === ref.digest) {
          results.push({
            sessionId: ref.sessionId,
            entryId: ref.entryId,
            at: ref.at,
            quote: projected.line.slice(6, 406),
            ...(title ? { sessionTitle: title } : {})
          })
        }
        wanted.delete(raw.id)
        if (wanted.size === 0 && title) break
      }
    } finally {
      reader.close()
      input.destroy()
    }
    if (title) {
      for (const item of results) {
        if (item.sessionId === sample.sessionId && !item.sessionTitle) item.sessionTitle = title
      }
    }
  }
  return results
}

// A tool write points at the active leaf, not necessarily the user message. Follow parents, not file order.
export async function memoryOrigin(file: string, entryId: string | null): Promise<MemoryOrigin> {
  const origin: MemoryOrigin = { file }
  if (!entryId) return origin
  const input = createReadStream(file, { encoding: 'utf8' })
  const reader = createInterface({ input, crlfDelay: Infinity })
  const entries = new Map<string, { parentId: string | null; user: boolean; excerpt?: string }>()
  let firstKept: string | undefined
  try {
    for await (const line of reader) {
      if (!line.trim()) continue
      const raw = JSON.parse(line)
      if (raw.type === 'session_info' && usableText(raw.name)) origin.sessionTitle = raw.name.slice(0, 160)
      if (raw.type === 'session' || typeof raw.id !== 'string') continue
      if (entries.has(raw.id)) throw new Error('Ambiguous source')
      if (raw.id === entryId && raw.type === 'compaction') {
        if (typeof raw.firstKeptEntryId !== 'string') return origin
        firstKept = raw.firstKeptEntryId
      }
      const user = raw.type === 'message' && raw.message?.role === 'user'
      const excerpt = user ? projectEntry(raw).line?.slice(6, 406) : undefined
      entries.set(raw.id, { parentId: raw.parentId, user, excerpt })
    }
  } finally { reader.close(); input.destroy() }
  let id: string | null = entryId
  while (id) {
    const entry = entries.get(id)
    if (!entry) break
    // A compaction is appended after the retained tail, which is not its source.
    if (firstKept !== undefined) {
      if (id === firstKept) firstKept = undefined
    } else if (entry.user) return entry.excerpt ? { ...origin, entryId: id, excerpt: entry.excerpt } : origin
    entries.delete(id)
    id = entry.parentId
  }
  return origin
}

// Resolve only the short user statements actually selected during extraction. Never store a second transcript.
export async function userEvidence(file: string, refs: EvidenceRef[]) {
  const lines: { entryId: string; quote: string }[] = []
  const input = createReadStream(file, { encoding: 'utf8' })
  const reader = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of reader) {
      if (!line.trim()) continue
      const raw = JSON.parse(line)
      const ref = refs.find(r => r.id === raw.id)
      if (!ref) continue
      const text = projectEntry(raw).line
      if (text?.startsWith('user: ') && hash(text) === ref.digest) lines.push({ entryId: ref.id, quote: text.slice(6) })
      if (lines.length >= refs.length) break
    }
  } finally { reader.close(); input.destroy() }
  return lines
}

// A compaction may be kept only when every entry it condenses came from turns the user started with memory on.
export async function projectHistory(file: string, job: MemoryJob) {
  const entries: Entry[] = []
  const seen = new Set<string>()
  const input = createReadStream(file, { encoding: 'utf8' })
  const reader = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of reader) {
      if (!line.trim()) continue
      let raw
      // pi may be appending the next line right now; only entries up to the job's end matter.
      try { raw = JSON.parse(line) } catch { continue }
      if (raw.type === 'session') {
        if (raw.id !== job.sessionId) throw new Error('Session changed')
        continue
      }
      if (typeof raw.id !== 'string' || seen.has(raw.id)) throw new Error('Ambiguous history')
      seen.add(raw.id)
      entries.push(projectEntry(raw))
    }
  } finally { reader.close(); input.destroy() }
  const branch = nativeActiveBranch(entries, job.ranges.at(-1)!.end) as Entry[]
  if (!branch.length || branch[0].parentId !== null) throw new Error('Incomplete ancestry')
  const index = new Map(branch.map((e, i) => [e.id, i]))
  const authorized = new Set<string>()
  for (const range of job.ranges) {
    const start = range.before === null ? -1 : index.get(range.before)
    const end = index.get(range.end)
    if (start === undefined || end === undefined || end < start) throw new Error('Branch changed')
    for (let i = start + 1; i <= end; i++) authorized.add(branch[i].id)
  }
  // A compaction is cumulative, not a delta. Never trim an unauthorized prefix out of a generated sentence.
  const checkpoint = job.checkpoint ? branch.find(e => e.id === job.checkpoint && e.type === 'compaction') : undefined
  const cut = checkpoint?.firstKeptEntryId ? index.get(checkpoint.firstKeptEntryId) : undefined
  const eligible = checkpoint?.summary && cut !== undefined && branch.slice(0, index.get(checkpoint.id)!).every(e =>
    !e.blocked && (authorized.has(e.id) || !['message', 'compaction'].includes(e.type)))
  return { checkpoint: eligible ? checkpoint?.summary : undefined }
}
