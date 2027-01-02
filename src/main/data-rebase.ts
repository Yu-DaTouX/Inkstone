import { createReadStream, existsSync, realpathSync } from 'node:fs'
import { lstat, readdir, readFile, rename } from 'node:fs/promises'
import { adoptLegacyDir, legacySessionKey } from './artifacts'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileUrl } from '../shared/file-url'
import { normalizeSubagentId } from '../shared/subagent-id'
import { pick } from '../shared/ui-lang'
import { atomicWriteFile } from './atomic-write'

export interface RebasePrefixPair {
  from: string
  to: string
}

export interface RebaseDataRootInput {
  oldRoots: {
    sessions?: string[]
    yan?: string[]
    piAgent?: string[]
  }
  newRoots: {
    sessions: string
    yan: string
    piAgent: string
  }
  cleanMachinePaths?: boolean
  checkInterruptedSessionTail?: boolean
}

function slash(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '')
}

function isWindowsPathOrUrl(value: string): boolean {
  return /^(?:[a-z]:\/|\/\/|file:\/\/\/[a-z]:\/)/i.test(value)
}

function normalizeMatchKey(value: string): string {
  const normalized = slash(value)
  return isWindowsPathOrUrl(normalized) ? normalized.toLowerCase() : normalized
}

function collectRealVariants(paths: readonly string[] | undefined): string[] {
  const out = new Set<string>()
  for (const raw of paths ?? []) {
    const trimmed = raw?.trim()
    if (!trimmed) continue
    out.add(resolve(trimmed))
    try {
      if (existsSync(trimmed)) out.add(realpathSync.native(trimmed))
    } catch {
    }
  }
  return [...out]
}

export function buildRebasePairs(input: RebaseDataRootInput): RebasePrefixPair[] {
  const rawPairs: RebasePrefixPair[] = []
  const addGroup = (fromList: readonly string[] | undefined, target: string): void => {
    const targetAbs = resolve(target)
    const targetUrl = fileUrl(targetAbs)
    for (const source of collectRealVariants(fromList)) {
      if (normalizeMatchKey(source) === normalizeMatchKey(targetAbs)) continue
      rawPairs.push({ from: source, to: targetAbs })
      rawPairs.push({ from: fileUrl(source), to: targetUrl })
    }
  }
  // Longer/more specific prefixes first (sessions & yan before piAgent)
  addGroup(input.oldRoots.sessions, input.newRoots.sessions)
  addGroup(input.oldRoots.yan, input.newRoots.yan)
  addGroup(input.oldRoots.piAgent, input.newRoots.piAgent)

  const dedup = new Map<string, RebasePrefixPair>()
  for (const pair of rawPairs) {
    const key = normalizeMatchKey(pair.from)
    if (!key || dedup.has(key)) continue
    dedup.set(key, pair)
  }
  return [...dedup.values()].sort((a, b) => normalizeMatchKey(b.from).length - normalizeMatchKey(a.from).length)
}

export function rebaseString(value: string, pairs: readonly RebasePrefixPair[]): string {
  if (!value || !pairs.length || /[\r\n\t\0]/.test(value)) return value
  const normalized = slash(value)
  const key = normalizeMatchKey(normalized)
  for (const pair of pairs) {
    const fromNorm = slash(pair.from)
    const fromKey = normalizeMatchKey(fromNorm)
    if (key === fromKey) return pair.to
    if (key.startsWith(`${fromKey}/`)) {
      const rest = normalized.slice(fromNorm.length + 1)
      if (pair.to.startsWith('file://')) return `${slash(pair.to)}/${rest}`
      const useBackslash = pair.to.includes('\\') || value.includes('\\')
      return useBackslash ? join(pair.to, ...rest.split('/')) : `${slash(pair.to)}/${rest}`
    }
  }
  return value
}

export function rebaseValue(value: unknown, pairs: readonly RebasePrefixPair[]): unknown {
  if (typeof value === 'string') return rebaseString(value, pairs)
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const updated = rebaseValue(item, pairs)
      if (updated !== item) changed = true
      return updated
    })
    return changed ? next : value
  }
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>
    let changed = false
    const next: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(source)) {
      const nk = rebaseString(k, pairs)
      const nv = rebaseValue(v, pairs)
      if (nk !== k || nv !== v) changed = true
      next[nk] = nv
    }
    return changed ? next : value
  }
  return value
}

function sanitizeCrossMachineDesktop(doc: Record<string, unknown>, newYanDir: string): Record<string, unknown> {
  const next: Record<string, unknown> = { ...doc }
  next.cwd = newYanDir
  next.recentCwds = []
  next.projects = []
  next.projectNames = {}
  next.guardAllowRoots = []
  delete next.cloneDir
  delete next.piBin
  if (next.voiceInput && typeof next.voiceInput === 'object' && !Array.isArray(next.voiceInput)) {
    const voice = { ...(next.voiceInput as Record<string, unknown>) }
    delete voice.binaryPath
    if (voice.model && typeof voice.model === 'object' && !Array.isArray(voice.model)) {
      const model = { ...(voice.model as Record<string, unknown>) }
      delete model.path
      voice.model = model
    }
    next.voiceInput = voice
  }
  return next
}

async function readRebaseFile(file: string): Promise<{ raw: string; mode: number } | null> {
  try {
    const info = await lstat(file)
    if (!info.isFile()) return null
    return { raw: await readFile(file, 'utf8'), mode: info.mode & 0o777 }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function replaceRebasedFile(file: string, content: string | AsyncIterable<string>, mode: number): Promise<void> {
  // For a renamed session the destination may be the only copy; never move it aside.
  return atomicWriteFile(file, content, { mode, durable: true, syncDir: true, strictReplace: true })
}

async function rewriteJsonFile(
  file: string,
  pairs: readonly RebasePrefixPair[],
  transform?: (doc: Record<string, unknown>) => Record<string, unknown>
): Promise<boolean> {
  const existing = await readRebaseFile(file)
  if (!existing) return false
  const { raw, mode } = existing
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    return false
  }
  let updated = rebaseValue(parsed, pairs)
  if (transform && updated && typeof updated === 'object' && !Array.isArray(updated)) {
    updated = transform(updated as Record<string, unknown>)
  }
  const serialized = `${JSON.stringify(updated, null, 2)}\n`
  if (serialized === raw || JSON.stringify(updated) === JSON.stringify(parsed)) return false
  await replaceRebasedFile(file, serialized, mode)
  return true
}

function rebaseNeedles(pairs: readonly RebasePrefixPair[]): string[] {
  const out = new Set<string>()
  for (const pair of pairs) {
    const parts = slash(pair.from).split('/').filter(Boolean)
    const leaf = parts.at(-1)?.toLowerCase()
    if (leaf && leaf.length >= 2) out.add(leaf)
  }
  return [...out]
}

// Match the restore reader's per-record budget, not a whole-session size limit.
const MAX_SESSION_RECORD_BYTES = 64 * 1024 * 1024

async function* sessionBlocks(file: string): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const decode = (block: Buffer): string => {
    try {
      return decoder.decode(block)
    } catch {
      throw new Error(pick('会话含有无效的 UTF-8，已保留原件：', 'Invalid UTF-8 in session; original retained: ') + file)
    }
  }
  let parts: Buffer[] = []
  let size = 0
  // Each block ends on LF, so split UTF-8 sequences and CRLFs stay intact.
  // Only the first record in a chunk can span more than one chunk.
  for await (const chunk of createReadStream(file, { highWaterMark: 256 * 1024 })) {
    const first = chunk.indexOf(10)
    if (size + (first < 0 ? chunk.length : first) > MAX_SESSION_RECORD_BYTES) {
      throw new Error(pick('会话单条记录超过 64 MiB，请检查文件后重试：', 'Session record exceeds 64 MiB; check this file and retry: ') + file)
    }
    if (first < 0) {
      parts.push(chunk)
      size += chunk.length
      continue
    }
    const end = chunk.lastIndexOf(10) + 1
    const block = chunk.subarray(0, end)
    yield decode(parts.length ? Buffer.concat([...parts, block]) : block)
    size = chunk.length - end
    parts = size ? [chunk.subarray(end)] : []
  }
  if (size) yield decode(Buffer.concat(parts))
}

async function rewriteJsonlFile(file: string, pairs: readonly RebasePrefixPair[], needles: readonly string[], checkInterruptedTail: boolean): Promise<boolean> {
  const original = await lstat(file)
  if (!original.isFile()) return false
  const matches = (text: string): boolean => {
    if (!needles.length) return true
    const lower = text.toLowerCase()
    return needles.some((needle) => lower.includes(needle))
  }
  function rewrite(raw: string): string {
    const checkTail = checkInterruptedTail && !raw.endsWith('\n')
    if (!checkTail && !matches(raw)) return raw
    return raw.replace(/[^\n]+/g, (line) => {
      if (!line.trim() || (!checkTail && !matches(line))) return line
      const bom = line.startsWith('\uFEFF') ? '\uFEFF' : ''
      let parsed: unknown
      try {
        parsed = JSON.parse(line.slice(bom.length))
      } catch {
        if (!checkTail) return line
        throw new Error(pick('续迁发现会话末尾不完整，已保留原件：', 'Cannot resume migration: the session ends with an incomplete record and was left untouched: ') + file)
      }
      const updated = rebaseValue(parsed, pairs)
      return updated === parsed ? line : bom + JSON.stringify(updated) + (line.endsWith('\r') ? '\r' : '')
    })
  }

  // Avoid a temporary copy for unchanged sessions. Restart only after the first
  // actual edit, then validate the source again before allowing atomic rename.
  async function* output(): AsyncGenerator<string> {
    for await (const raw of sessionBlocks(file)) yield rewrite(raw)
    const after = await lstat(file)
    if (original.dev !== after.dev || original.ino !== after.ino || original.size !== after.size || original.mtimeMs !== after.mtimeMs || original.ctimeMs !== after.ctimeMs) {
      throw new Error(pick('迁移期间会话发生变化，请关闭正在使用的会话后重试：', 'Session changed during migration; close the session and retry: ') + file)
    }
  }
  let changed = false
  for await (const raw of sessionBlocks(file)) {
    if (rewrite(raw) !== raw) {
      changed = true
      break
    }
  }
  if (changed) await replaceRebasedFile(file, output(), original.mode & 0o777)
  return changed
}

async function walkFiles(dir: string, predicate: (file: string) => boolean, out: string[] = []): Promise<string[]> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return out
    throw error
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await walkFiles(full, predicate, out)
    else if (entry.isFile() && predicate(full)) out.push(full)
  }
  return out
}

async function rebindLegacyArtifacts(input: RebaseDataRootInput, sessions: string[]): Promise<void> {
  if (!input.oldRoots.sessions?.length) return
  const root = join(input.newRoots.yan, 'artifacts')
  const info = await lstat(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!info?.isDirectory()) return
  const legacy = new Set((await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && /^[a-f0-9]{32}$/.test(entry.name))
    .map((entry) => entry.name))
  if (!legacy.size) return
  const sources = collectRealVariants(input.oldRoots.sessions)
  for (const session of sessions) {
    const suffix = relative(input.newRoots.sessions, session)
    const target = legacySessionKey(session)
    for (const source of sources) {
      const key = legacySessionKey(join(source, suffix))
      if (key === target || !legacy.has(key)) continue
      const dest = join(root, target)
      const taken = await lstat(dest).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      // 来回搬过的会话两边都有产物：合并，不覆盖
      if (taken) await adoptLegacyDir(join(root, key), dest)
      else await rename(join(root, key), dest)
      legacy.delete(key)
    }
    if (!legacy.size) return
  }
}

export async function rebaseDataRoot(input: RebaseDataRootInput): Promise<{ updatedFiles: number }> {
  const pairs = buildRebasePairs(input)
  let updatedFiles = 0

  const desktopFile = join(input.newRoots.yan, 'desktop.json')
  if (pairs.length || input.cleanMachinePaths) {
    if (
      await rewriteJsonFile(
        desktopFile,
        pairs,
        input.cleanMachinePaths ? (doc) => sanitizeCrossMachineDesktop(doc, input.newRoots.yan) : undefined
      )
    ) {
      updatedFiles++
    }
  }

  if (!pairs.length) return { updatedFiles }

  const jsonTargets = [
    join(input.newRoots.yan, 'session-chains.json'),
    join(input.newRoots.yan, 'session-layout.json'),
    join(input.newRoots.yan, 'mcp-servers.json'),
    join(input.newRoots.piAgent, 'mcp.json'),
    join(input.newRoots.piAgent, 'settings.json')
  ]
  for (const file of jsonTargets) {
    if (await rewriteJsonFile(file, pairs)) updatedFiles++
  }

  for (const file of await walkFiles(join(input.newRoots.yan, 'interaction-state'), (p) => p.endsWith('.json'))) {
    if (await rewriteJsonFile(file, pairs)) updatedFiles++
  }

  // 子代理记录存着补丁和另存产物的绝对路径，不改就再也合并不了。只动记录本身，不进产物目录
  const subagents = join(input.newRoots.yan, 'subagents')
  const names = await readdir(subagents).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  for (const name of names) {
    if (!name.endsWith('.json') || !normalizeSubagentId(name.slice(0, -5))) continue
    if (await rewriteJsonFile(join(subagents, name), pairs)) updatedFiles++
  }

  const sessions = await walkFiles(input.newRoots.sessions, (p) => p.endsWith('.jsonl'))
  await rebindLegacyArtifacts(input, sessions)
  for (const file of await walkFiles(join(input.newRoots.yan, 'artifacts'), (p) => p.endsWith('manifest.json'))) {
    if (await rewriteJsonFile(file, pairs)) updatedFiles++
  }

  const needles = rebaseNeedles(pairs)
  for (const file of sessions) {
    if (await rewriteJsonlFile(file, pairs, needles, input.checkInterruptedSessionTail === true)) updatedFiles++
  }

  // Ensure parent dir references for windows-mcp toml files remain valid if desktop was moved
  const mcpDir = dirname(join(input.newRoots.yan, 'mcp-servers.json'))
  if (isAbsolute(mcpDir)) {
    // Already rebased via pairs above
  }

  return { updatedFiles }
}
