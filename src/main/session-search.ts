import { readdir, stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { setImmediate as yieldToIo } from 'node:timers/promises'
import { join } from 'node:path'
import { SESSIONS_DIR } from './sessions'
import { createSearchTextCollector, matchText, queryTokens, searchPatterns } from '../shared/session-search-text'
import { buildSearchSignature, signatureMayMatch } from './session-search-signature'

export interface SessionSearchHit {
  path: string
  snippet: string
  matches: number
  updatedAt: number
}

export interface SessionSearchResult {
  hits: SessionSearchHit[]
  indexed: number
  total: number
}

const MAX_INDEX_BYTES = 16 * 1024 * 1024
const MAX_LINE_CHARS = 8 * 1024 * 1024

export async function readSessionSearchText(path: string, superseded?: () => boolean): Promise<string> {
  const collector = createSearchTextCollector()
  let pending = ''
  let skipping = false
  for await (const chunk of createReadStream(path, { encoding: 'utf8', highWaterMark: 64 * 1024 })) {
    if (superseded?.()) return ''
    const text = String(chunk)
    let offset = 0
    while (offset < text.length) {
      const end = text.indexOf('\n', offset)
      const part = text.slice(offset, end < 0 ? undefined : end)
      if (!skipping && pending.length + part.length <= MAX_LINE_CHARS) pending += part
      else { pending = ''; skipping = true }
      if (end < 0) break
      if (!skipping) collector.append(pending)
      pending = ''; skipping = false; offset = end + 1
    }
    await yieldToIo()
  }
  if (!skipping && pending) collector.append(pending)
  return collector.finish()
}

interface Entry {
  version: string
  mtimeMs: number
  bytes: number
  text: string
}

type SessionFile = { path: string; mtimeMs: number; size: number; version: string }
type MemoHit = { matches: number; snippet: string } | null

const index = new Map<string, Entry>()
let indexBytes = 0
let building: Promise<void> | null = null
let knownFiles: SessionFile[] = []
let livePaths = new Set<string>()

const MAX_SIGNATURE_BYTES = 24 * 1024 * 1024
const MEMO_QUERIES = 8
const signatures = new Map<string, { version: string; words: Uint32Array }>()
let signatureBytes = 0
const memos = new Map<string, { version: string; results: Map<string, MemoHit> }>()

// ctime 与 inode 一起比，同名替换、截断后恢复 mtime 的重写也会失效
const versionOf = (st: { mtimeMs: number; size: number; ctimeMs: number; ino: number }): string => `${st.mtimeMs}:${st.size}:${st.ctimeMs}:${st.ino}`

export async function listSessionFiles(): Promise<SessionFile[]> {
  const dirs = [SESSIONS_DIR]
  try {
    for (const entry of await readdir(SESSIONS_DIR, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(join(SESSIONS_DIR, entry.name))
    }
  } catch {
    return []
  }
  const perDir = await Promise.all(dirs.map(async (dir): Promise<SessionFile[]> => {
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      return []
    }
    const found = await Promise.all(names.map(async (name): Promise<SessionFile[]> => {
      if (!name.endsWith('.jsonl')) return []
      const path = join(dir, name)
      try {
        const st = await stat(path)
        return st.isFile() ? [{ path, mtimeMs: st.mtimeMs, size: st.size, version: versionOf(st) }] : []
      } catch {
        return []
      }
    }))
    return found.flat()
  }))
  return perDir.flat()
}

async function refreshIndex(): Promise<void> {
  knownFiles = await listSessionFiles()
  livePaths = new Set(knownFiles.map((file) => file.path))
  for (const path of index.keys()) if (!livePaths.has(path)) dropEntry(path)
  for (const path of signatures.keys()) if (!livePaths.has(path)) dropSignature(path)
  for (const path of memos.keys()) if (!livePaths.has(path)) memos.delete(path)
}

function dropSignature(path: string): void {
  const signature = signatures.get(path)
  if (!signature) return
  signatureBytes -= signature.words.byteLength
  signatures.delete(path)
}

function storeSignature(path: string, version: string, text: string): void {
  dropSignature(path)
  if (!livePaths.has(path)) return
  const words = buildSearchSignature(text)
  while (signatureBytes + words.byteLength > MAX_SIGNATURE_BYTES) {
    const oldest = signatures.keys().next()
    if (oldest.done) return
    dropSignature(oldest.value)
  }
  signatures.set(path, { version, words })
  signatureBytes += words.byteLength
}

function signatureExcludes(path: string, version: string, tokens: readonly string[]): boolean {
  const signature = signatures.get(path)
  if (!signature || signature.version !== version) return false
  signatures.delete(path)
  signatures.set(path, signature)
  return !signatureMayMatch(signature.words, tokens)
}

function memoOf(path: string, version: string): Map<string, MemoHit> {
  const memo = memos.get(path)
  if (memo?.version === version) return memo.results
  const results = new Map<string, MemoHit>()
  memos.set(path, { version, results })
  return results
}

function remember(results: Map<string, MemoHit>, key: string, hit: MemoHit): void {
  results.delete(key)
  results.set(key, hit)
  while (results.size > MEMO_QUERIES) results.delete(results.keys().next().value as string)
}

function dropEntry(path: string): void {
  const entry = index.get(path)
  if (!entry) return
  indexBytes -= entry.bytes
  index.delete(path)
}

function touchEntry(path: string): void {
  const entry = index.get(path)
  if (!entry) return
  index.delete(path)
  index.set(path, entry)
}

function evictionCandidate(visited: Set<string>, keep: string): string | null {
  let missing: string | null = null
  for (const path of index.keys()) {
    if (path === keep) continue
    if (visited.has(path)) return path
    if (!livePaths.has(path)) missing ??= path
  }
  return missing
}

function cacheText(path: string, file: SessionFile, text: string, visited: Set<string>): Entry {
  const entry: Entry = { version: file.version, mtimeMs: file.mtimeMs, bytes: Buffer.byteLength(text), text }
  if (!livePaths.has(path)) return entry
  if (entry.bytes <= MAX_INDEX_BYTES) {
    const previous = index.get(path)?.bytes ?? 0
    while (indexBytes - previous + entry.bytes > MAX_INDEX_BYTES) {
      const victim = evictionCandidate(visited, path)
      if (!victim) break
      dropEntry(victim)
    }
  }
  dropEntry(path)
  if (indexBytes + entry.bytes <= MAX_INDEX_BYTES) {
    index.set(path, entry)
    indexBytes += entry.bytes
  }
  return entry
}

function ensureIndex(): Promise<void> {
  if (!building) {
    building = refreshIndex().finally(() => {
      building = null
    })
  }
  return building
}

let warmed = false
export function warmSessionSearch(): void {
  if (warmed) return
  warmed = true
  setTimeout(() => void ensureIndex().catch(() => undefined), 4000).unref?.()
}

let scanning: Promise<unknown> = Promise.resolve()
let searchSerial = 0
const latestSearchOf = new Map<string, number>()

export function searchSessionText(query: string, limit = 30, requester?: string): Promise<SessionSearchResult> {
  const serial = ++searchSerial
  if (requester !== undefined) latestSearchOf.set(requester, serial)
  const superseded = (): boolean => requester !== undefined && latestSearchOf.get(requester) !== serial
  const run = scanning.then(() => searchNow(query, limit, superseded), () => searchNow(query, limit, superseded))
  scanning = run.catch(() => undefined)
  return run
}

async function searchNow(query: string, limit: number, superseded: () => boolean = () => false): Promise<SessionSearchResult> {
  const words = queryTokens(query)
  const tokens = searchPatterns(words)
  if (!tokens.length || superseded()) return { hits: [], indexed: index.size, total: knownFiles.length }
  await ensureIndex()
  const queryKey = words.join('\u0000')
  const hits: SessionSearchHit[] = []
  const visited = new Set<string>()
  let sinceYield = 0
  for (const file of knownFiles) {
    if (superseded()) return { hits: [], indexed: index.size, total: knownFiles.length }
    const path = file.path
    visited.add(path)
    const results = memoOf(path, file.version)
    let hit = results.get(queryKey)
    if (hit === undefined) {
      let entry = index.get(path)
      if (entry && entry.version === file.version) {
        touchEntry(path)
      } else if (signatureExcludes(path, file.version, words)) {
        entry = undefined
      } else {
        try {
          const text = await readSessionSearchText(path, superseded)
          if (superseded()) return { hits: [], indexed: index.size, total: knownFiles.length }
          entry = cacheText(path, file, text, visited)
          storeSignature(path, file.version, text)
          sinceYield = Number.POSITIVE_INFINITY
        } catch { dropEntry(path); dropSignature(path); continue }
      }
      const found = entry ? matchText(entry.text, tokens) : null
      hit = found ? { matches: Math.min(found.matches, 40), snippet: found.snippet } : null
      remember(results, queryKey, hit)
    }
    if (hit) hits.push({ path, snippet: hit.snippet, matches: hit.matches, updatedAt: file.mtimeMs })
    if (++sinceYield >= 32) {
      sinceYield = 0
      await yieldToIo()
    }
  }
  const now = Date.now()
  const score = (h: SessionSearchHit): number => h.matches + Math.max(0, 8 - (now - h.updatedAt) / (3 * 24 * 3600 * 1000))
  hits.sort((a, b) => score(b) - score(a))
  return { hits: hits.slice(0, Math.max(1, Math.min(100, limit))), indexed: index.size, total: knownFiles.length }
}
