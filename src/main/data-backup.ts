import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, statfsSync } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { AutoBackupEntry, BackupChange, BackupPartId, BackupPartUsage, BackupProgress, BackupSummary, BackupTooLarge } from '../shared/data-backup'
import { CREDENTIAL_BUNDLE_FILE, encryptCredentialBundle, exportCurrentCredentials } from './backup-credentials'
import { backupBindings, BINDINGS_PATH } from './backup-bindings'
import { isSafeSessionId } from './session-id'

interface Entry {
  path: string
  size: number
  sha256: string
}

interface Source {
  path: string
  source: string
  size: number
  mtime: number
}

export interface BackupManifest {
  format: 'inkstone-backup'
  version: 1 | 2 | 3
  createdAt: string
  files: Entry[]
  sources?: { sessions: string; yan: string; piAgent?: string }
  hasCredentials?: boolean
  skipped?: BackupPartUsage[]
  changed?: BackupChange[]
  changedTotal?: number
}

export interface BackupLimits {
  maxFiles: number
  maxBytes: number
}

export type BackupProgressCallback = (progress: Omit<BackupProgress, 'action'>) => void

export interface BackupOptions {
  piAgent?: string
  credentialPassphrase?: string
  readVault?: (file: string) => Promise<string | null>
  skipParts?: readonly BackupPartId[]
  autoSkipLarge?: boolean
  coreOnly?: boolean
  limits?: Partial<BackupLimits>
  signal?: AbortSignal
  onProgress?: BackupProgressCallback
}

export class BackupTooLargeError extends Error {
  readonly info: BackupTooLarge
  constructor(info: BackupTooLarge) {
    super('Backup exceeds limit')
    this.name = 'BackupTooLargeError'
    this.info = info
  }
}

export class BackupAbortedError extends Error {
  constructor() {
    super('Backup aborted')
    this.name = 'BackupAbortedError'
  }
}

const MAX_FILES = 50_000
const MAX_BYTES = 10 * 1024 ** 3
const MAX_METADATA_BYTES = 16 * 1024 * 1024
const COPY_ATTEMPTS = 3
const CHANGED_LISTED = 20
const PART_IDS: readonly BackupPartId[] = ['sessions', 'attachments', 'artifacts', 'session-quotes', 'checkpoints', 'subagents']
const BACKUP_FREE_SPACE_MARGIN_BYTES = 256 * 1024 ** 2

function freeSpaceBytes(dir: string): number | null {
  try {
    const info = statfsSync(dir)
    const avail = Number(info.bavail) * Number(info.bsize)
    return Number.isFinite(avail) && avail >= 0 ? avail : null
  } catch {
    return null
  }
}

const YAN_V2_ROOT_FILES = ['session-chains.json', 'session-layout.json', 'manual-titles.json', 'titles.json']
const YAN_V3_ROOT_FILES = ['mcp-servers.json', 'local-models.json', 'usage-stats.json']
const YAN_V3_DIRS = ['skills', 'plugins', 'checkpoints', 'subagents', 'workflows', 'task-plans', 'sources', 'managed-packages', 'memory', 'remote-projects']
const PI_V3_ROOT_FILES = ['models.json', 'mcp.json', 'trust.json', 'AGENTS.md']
const PROFILE_EXTRAS = ['yan/agent-profiles.json', 'yan/agent-profiles-applied.json', 'pi-agent/APPEND_SYSTEM.md']
const PROFILE_FILES = [...PROFILE_EXTRAS, 'pi-agent/settings.json']
const CANDIDATES = 'yan/memory/candidates.json'
const EXTENSION_FILES = new Set([CANDIDATES, BINDINGS_PATH, ...PROFILE_EXTRAS])
const PI_V3_DIRS = ['prompts', 'extensions', 'skills']

// 更新前自动备份只留体积小、升级迁移会改写的核心文件；会话及随会话增长的旁路数据动辄数 GiB，整份复制必然超限并打断更新
// 记忆目录不再存放大体积压缩摘要，仅含习惯与待确认候选，纳入核心备份
const BULK_PATH = /^(?:sessions\/|yan\/(?:attachments|artifacts|session-quotes|checkpoints|subagents|sources|workflows)\/)/

export function isCoreBackupPath(path: string): boolean {
  return !BULK_PATH.test(path) && path !== CREDENTIAL_BUNDLE_FILE && path !== BINDINGS_PATH
}

function partOf(path: string): BackupPartId | null {
  if (path.startsWith('sessions/') || path === BINDINGS_PATH) return 'sessions'
  const match = /^yan\/(attachments|artifacts|session-quotes|checkpoints|subagents)\//.exec(path)
  return match ? (match[1] as BackupPartId) : null
}

const MANIFEST = 'manifest.json'
const EXTENSIONS = 'manifest.extensions.json'
// Released v3 readers require at least one entry. With no legacy data, expose only
// the extension manifest as an inert attachment, never a fabricated session or setting.
const EXTENSIONS_ONLY = 'yan/attachments/.inkstone-extensions.json'
export const AUTO_BACKUP_DIRNAME = 'auto-backups'
export const AUTO_BACKUP_MARKER = 'auto-backup.json'

function validSegments(path: string): boolean {
  if (!path || path.includes('\\')) return false
  return !path.split('/').some((p) => !p || p === '.' || p === '..' || /[<>:"|?*\x00-\x1f]/.test(p) || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p))
}

function allowed(path: string, version: 1 | 2 | 3): boolean {
  if (!validSegments(path) || path.endsWith('.tmp')) return false
  if (path === 'yan/desktop.json' || /^sessions\/.+\.jsonl$/.test(path) || /^yan\/interaction-state\/[a-f0-9]{64}\.json$/.test(path)) return true
  if (version >= 2) {
    if (YAN_V2_ROOT_FILES.some((name) => path === `yan/${name}`)) return true
    if (/^yan\/antigravity-sessions\/[^/]+\.json$/.test(path)) return true
    if (/^yan\/(attachments|artifacts|session-quotes)\/.+/.test(path)) return true
  }
  if (version >= 3) {
    if (EXTENSION_FILES.has(path) || path === 'pi-agent/settings.json' || path === CREDENTIAL_BUNDLE_FILE || /^yan\/memory\/[a-f0-9]{64}\.json$/.test(path)) return true
    if (YAN_V3_ROOT_FILES.some((name) => path === `yan/${name}`)) return true
    if (/^yan\/(skills|plugins|checkpoints|subagents|workflows|task-plans|sources|managed-packages)\/.+/.test(path) || /^yan\/remote-projects\/[a-f0-9]{64}\.json$/.test(path)) return true
    if (PI_V3_ROOT_FILES.some((name) => path === `pi-agent/${name}`)) return true
    if (/^pi-agent\/(prompts|extensions|skills)\/.+/.test(path)) return true
  }
  return false
}

export async function hashBackupFile(file: string, onHead?: (chunk: Buffer) => void): Promise<string> {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(file)) {
    if (onHead) {
      onHead(chunk)
      onHead = undefined
    }
    digest.update(chunk)
  }
  return digest.digest('hex')
}

function sessionHeaderId(chunk: Buffer): string | undefined {
  const end = chunk.indexOf(10)
  try {
    const header = JSON.parse(chunk.toString('utf8', 0, end < 0 ? chunk.length : end).trim())
    if (header?.type === 'session' && isSafeSessionId(header.id)) return header.id
  } catch { /* An incomplete or damaged header is not proof that a binding is unused. */ }
  return undefined
}

function metadataFile(path: string): boolean {
  return (
    /^yan\/(desktop\.json|(?:manual-)?titles\.json|session-(?:chains|layout)\.json|mcp-servers\.json|local-models\.json|usage-stats\.json|interaction-state\/[a-f0-9]{64}\.json|antigravity-sessions\/[^/]+\.json|artifacts\/[^/]+\/manifest\.json)$/.test(path) ||
    /^pi-agent\/(settings|models|mcp|trust)\.json$/.test(path) || path === 'pi-agent/AGENTS.md' || EXTENSION_FILES.has(path) ||
    /^yan\/remote-projects\/[a-f0-9]{64}\.json$/.test(path) ||
    path === CREDENTIAL_BUNDLE_FILE
  )
}

function missingFile(error: NodeJS.ErrnoException): null {
  if (error.code === 'ENOENT') return null
  throw error
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new BackupAbortedError()
}

async function scanMetadata(yan: string, piAgent: string, names: readonly string[], requireBindings = false): Promise<Source[]> {
  const files: Source[] = []
  for (const path of names) {
    const [top, name] = path.split('/')
    const source = join(top === 'yan' ? yan : piAgent, name)
    const info = await lstat(source).catch(missingFile)
    if (info) {
      if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Invalid backup metadata: ${path}`)
      if (info.size > MAX_METADATA_BYTES) throw new Error(`Backup metadata is too large: ${path}`)
      files.push({ path, source, size: info.size, mtime: info.mtimeMs })
    } else if (path === BINDINGS_PATH && (requireBindings || await lstat(source + '.initialized').catch(missingFile))) {
      throw new Error('Missing ChatGPT account bindings')
    }
  }
  return files
}

async function scan(sessions: string, yan: string, { piAgent, signal, coreOnly }: BackupOptions): Promise<Source[]> {
  const version: 2 | 3 = piAgent ? 3 : 2
  const files: Source[] = []
  const visit = async (source: string, path: string, depth: number): Promise<void> => {
    checkAborted(signal)
    // 只备份核心文件时不进这些目录：里面动辄几万个文件，逐个查一遍再全部丢掉，更新前要白等很久
    if (coreOnly && BULK_PATH.test(`${path}/`)) return
    if (depth > 20) throw new Error('Backup directory is too deep')
    let info
    try { info = await lstat(source) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e }
    if (info.isSymbolicLink()) throw new Error(`Backup does not follow links: ${path}`)
    if (info.isDirectory()) {
      for (const name of (await readdir(source)).sort()) {
        if (name === 'node_modules' || name === '.git') continue
        await visit(join(source, name), `${path}/${name}`, depth + 1)
      }
    } else if (info.isFile() && allowed(path, version)) {
      if (metadataFile(path) && info.size > MAX_METADATA_BYTES) throw new Error(`Backup metadata is too large: ${path}`)
      files.push({ path, source, size: info.size, mtime: info.mtimeMs })
    }
  }
  await visit(sessions, 'sessions', 0)
  await visit(join(yan, 'desktop.json'), 'yan/desktop.json', 0)
  await visit(join(yan, 'interaction-state'), 'yan/interaction-state', 0)
  for (const name of [...YAN_V2_ROOT_FILES, 'antigravity-sessions', 'attachments', 'artifacts', 'session-quotes']) {
    await visit(join(yan, name), `yan/${name}`, 0)
  }
  if (piAgent) {
    for (const name of [...YAN_V3_ROOT_FILES, ...YAN_V3_DIRS]) {
      await visit(join(yan, name), `yan/${name}`, 0)
    }
    for (const name of [...PI_V3_ROOT_FILES, ...PI_V3_DIRS]) {
      await visit(join(piAgent, name), `pi-agent/${name}`, 0)
    }
  }
  return files
}

export function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
}

function usageOf(files: readonly Source[]): { parts: BackupPartUsage[]; core: { files: number; bytes: number } } {
  const parts = new Map<BackupPartId, BackupPartUsage>(PART_IDS.map((part) => [part, { part, files: 0, bytes: 0 }]))
  const core = { files: 0, bytes: 0 }
  for (const file of files) {
    const part = partOf(file.path)
    const target = part ? parts.get(part)! : core
    target.files += 1
    target.bytes += file.size
  }
  return { parts: [...parts.values()].filter((item) => item.files > 0), core }
}

function withinLimits(files: number, bytes: number, limits: BackupLimits): boolean {
  return files <= limits.maxFiles && bytes <= limits.maxBytes
}

function suggestSkips(parts: readonly BackupPartUsage[], core: { files: number; bytes: number }, limits: BackupLimits, locked: ReadonlySet<BackupPartId> = new Set()): BackupPartId[] | null {
  const kept = new Map(parts.map((item) => [item.part, item]))
  const totals = (): { files: number; bytes: number } => ({
    files: core.files + [...kept.values()].reduce((sum, item) => sum + item.files, 0),
    bytes: core.bytes + [...kept.values()].reduce((sum, item) => sum + item.bytes, 0)
  })
  const skipped: BackupPartUsage[] = []
  for (let now = totals(); !withinLimits(now.files, now.bytes, limits); now = totals()) {
    const biggest = [...kept.values()].filter((item) => !locked.has(item.part)).sort((a, b) => (now.bytes > limits.maxBytes ? b.bytes - a.bytes : b.files - a.files))[0]
    if (!biggest) return null
    kept.delete(biggest.part)
    skipped.push(biggest)
  }
  for (const item of [...skipped].sort((a, b) => a.bytes - b.bytes)) {
    kept.set(item.part, item)
    const now = totals()
    if (withinLimits(now.files, now.bytes, limits)) skipped.splice(skipped.indexOf(item), 1)
    else kept.delete(item.part)
  }
  return skipped.map((item) => item.part)
}

async function copyStable(entry: Source, dest: string, signal?: AbortSignal): Promise<{ sha256: string; size: number; changed: boolean; sessionId?: string } | null> {
  for (let attempt = 1; ; attempt++) {
    checkAborted(signal)
    await rm(dest, { force: true })
    try {
      await copyFile(entry.source, dest, 1)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    checkAborted(signal)
    let sessionId: string | undefined
    const sha256 = await hashBackupFile(dest, entry.path.startsWith('sessions/') ? chunk => { sessionId = sessionHeaderId(chunk) } : undefined)
    const original = await hashBackupFile(entry.source).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (original === null) return null
    if (original === sha256 || attempt >= COPY_ATTEMPTS) return { sha256, size: (await stat(dest)).size, changed: original !== sha256, sessionId }
  }
}

// A profile switch spans multiple atomic writes. Validate the whole set after its
// last copy, independently of the time spent copying sessions or the other group.
async function copyMetadataGroup(
  root: string, yan: string, piAgent: string, names: readonly string[], signal?: AbortSignal,
  bindings?: { required: boolean; sessions?: ReadonlySet<string> }
): Promise<Entry[]> {
  let required = bindings?.required ?? false
  for (let attempt = 1; attempt <= COPY_ATTEMPTS; attempt++) {
    checkAborted(signal)
    const before = await scanMetadata(yan, piAgent, names, required)
    if (bindings && before.length) required = true
    const copies: Entry[] = []
    let rawBindingHash: string | undefined
    try {
      for (const entry of before) {
        checkAborted(signal)
        const dest = join(root, entry.path)
        await mkdir(dirname(dest), { recursive: true })
        if (entry.path === BINDINGS_PATH) {
          const raw = await readFile(entry.source)
          const text = backupBindings(raw.toString('utf8'), bindings?.sessions)
          await writeFile(dest, text, { flag: 'wx', mode: 0o600 })
          rawBindingHash = createHash('sha256').update(raw).digest('hex')
          copies.push({ path: entry.path, size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') })
        } else {
          await copyFile(entry.source, dest, 1)
          copies.push({ path: entry.path, size: (await stat(dest)).size, sha256: await hashBackupFile(dest) })
        }
      }
      const after = await scanMetadata(yan, piAgent, names, required)
      if (bindings && after.length) required = true
      let stable = before.length === after.length
      for (let i = 0; stable && i < after.length; i++) {
        const file = after[i]
        const expected = file.path === BINDINGS_PATH ? rawBindingHash : copies[i].sha256
        stable = file.path === before[i].path && file.size === before[i].size && file.mtime === before[i].mtime &&
          await hashBackupFile(file.source) === expected
      }
      if (stable) return copies
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    for (const entry of copies) await rm(join(root, entry.path), { force: true })
    if (attempt < COPY_ATTEMPTS) await delay(20 * attempt)
  }
  throw new Error(`Metadata changed during backup: ${names.join(', ')}`)
}

export async function createDataBackup(parent: string, sessions: string, yan: string, options: BackupOptions = {}): Promise<BackupSummary> {
  checkAborted(options.signal)
  const target = await realpath(parent)
  const roots = [sessions, yan, ...(options.piAgent ? [options.piAgent] : [])]
  for (const source of roots) {
    const actual = await realpath(source).catch(() => resolve(source))
    if (inside(actual, target)) throw new Error('Choose a folder outside the source data')
  }
  const limits: BackupLimits = { maxFiles: options.limits?.maxFiles ?? MAX_FILES, maxBytes: options.limits?.maxBytes ?? MAX_BYTES }
  const found = await scan(sessions, yan, options)
  const metadata = options.coreOnly || options.skipParts?.includes('sessions') ? PROFILE_FILES : [...PROFILE_FILES, BINDINGS_PATH]
  if (options.piAgent) found.push(...await scanMetadata(yan, options.piAgent, metadata))
  const usage = usageOf(found)
  let skipParts = new Set<BackupPartId>(options.skipParts ?? [])
  const plan = (): Source[] => found.filter((entry) => {
    if (options.coreOnly && !isCoreBackupPath(entry.path)) return false
    const part = partOf(entry.path)
    return !part || !skipParts.has(part)
  })
  let planned = plan()
  if (!withinLimits(planned.length, planned.reduce((sum, entry) => sum + entry.size, 0), limits)) {
    if (options.coreOnly) throw new Error(`Core backup limit exceeded (${limits.maxFiles} files / ${(limits.maxBytes / 1024 ** 3).toFixed(1)} GiB)`)
    const extra = suggestSkips(usage.parts.filter((item) => !skipParts.has(item.part)), usage.core, limits, options.autoSkipLarge ? new Set<BackupPartId>(['sessions']) : undefined)
    if (!extra) throw new Error('Backup limit exceeded (50,000 files / 10 GiB)')
    if (!options.autoSkipLarge) throw new BackupTooLargeError({ parts: usage.parts, suggested: [...skipParts, ...extra], maxFiles: limits.maxFiles, maxBytes: limits.maxBytes })
    skipParts = new Set([...skipParts, ...extra])
    planned = plan()
  }
  const bulk = planned.filter(entry => !metadata.includes(entry.path))
  let copiedSessions: Set<string> | undefined = options.piAgent ? new Set() : undefined
  const wantCredentials = typeof options.credentialPassphrase === 'string' && options.credentialPassphrase.length > 0
  if (!planned.length && !wantCredentials) throw new Error('No data to back up')
  const plannedBytes = planned.reduce((sum, item) => sum + item.size, 0)
  const freeBytes = freeSpaceBytes(target)
  if (freeBytes !== null && plannedBytes + BACKUP_FREE_SPACE_MARGIN_BYTES > freeBytes) {
    const needGb = ((plannedBytes + BACKUP_FREE_SPACE_MARGIN_BYTES) / 1024 ** 3).toFixed(2)
    const availGb = (freeBytes / 1024 ** 3).toFixed(2)
    throw new Error(`Not enough free disk space for backup (need ~${needGb} GB, available ${availGb} GB)`)
  }
  const skipped = usage.parts.filter((item) => skipParts.has(item.part))
  const createdAt = new Date().toISOString()
  const path = join(target, `Inkstone-backup-${createdAt.replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`)
  await mkdir(path, { recursive: false, mode: 0o700 })
  const files: Entry[] = []
  const changed: BackupChange[] = []
  let lastReport = 0
  let copiedBytes = 0
  const emitProgress = (phase: BackupProgress['phase'], done: number, total: number, bytesDone?: number, bytesTotal?: number, force = false): void => {
    if (!options.onProgress) return
    const now = Date.now()
    if (!force && now - lastReport < 120) return
    lastReport = now
    options.onProgress({ phase, done, total, ...(bytesDone !== undefined ? { bytesDone } : {}), ...(bytesTotal !== undefined ? { bytesTotal } : {}) })
  }
  emitProgress('copy', 0, planned.length, 0, plannedBytes, true)
  try {
    for (let i = 0; i < bulk.length; i++) {
      const entry = bulk[i]
      checkAborted(options.signal)
      const dest = join(path, ...entry.path.split('/'))
      await mkdir(dirname(dest), { recursive: true })
      const copied = await copyStable(entry, dest, options.signal)
      if (!copied) {
        await rm(dest, { force: true })
        changed.push({ path: entry.path, kind: 'removed' })
        continue
      }
      if (entry.path.startsWith('sessions/')) {
        if (copied.sessionId) copiedSessions?.add(copied.sessionId)
        else copiedSessions = undefined // Keep the ID-keyed map intact rather than drop a damaged session's binding.
      }
      if (copied.changed) changed.push({ path: entry.path, kind: 'modified' })
      files.push({ path: entry.path, size: copied.size, sha256: copied.sha256 })
      copiedBytes += copied.size
      emitProgress('copy', i + 1, planned.length, copiedBytes, plannedBytes, i + 1 === bulk.length)
    }

    let hasCredentials = false
    if (wantCredentials) {
      checkAborted(options.signal)
      const piDir = options.piAgent ?? dirname(sessions)
      const payload = await exportCurrentCredentials(piDir, yan, options.readVault)
      const encrypted = await encryptCredentialBundle(payload, options.credentialPassphrase!)
      const credDest = join(path, CREDENTIAL_BUNDLE_FILE)
      await writeFile(credDest, encrypted, { encoding: 'utf8', mode: 0o600 })
      const credSize = (await stat(credDest)).size
      const credSha = await hashBackupFile(credDest)
      files.push({ path: CREDENTIAL_BUNDLE_FILE, size: credSize, sha256: credSha })
      hasCredentials = true
    }

    checkAborted(options.signal)
    const copiedPaths = new Set(bulk.map((entry) => entry.path))
    // This scan only reports additions. Mandatory metadata checks run separately below.
    const now = await scan(sessions, yan, options).catch(() => [])
    checkAborted(options.signal)
    const added = now.filter((entry) => !copiedPaths.has(entry.path) && !skipParts.has(partOf(entry.path) as BackupPartId) && (!options.coreOnly || isCoreBackupPath(entry.path)))
    for (const entry of added) changed.push({ path: entry.path, kind: 'added' })
    if (options.piAgent) {
      const group = await copyMetadataGroup(path, yan, options.piAgent, PROFILE_FILES, options.signal)
      if (!options.coreOnly && !skipParts.has('sessions')) {
        group.push(...await copyMetadataGroup(path, yan, options.piAgent, [BINDINGS_PATH], options.signal, {
          required: planned.some(entry => entry.path === BINDINGS_PATH), sessions: copiedSessions
        }))
      }
      checkAborted(options.signal)
      files.push(...group)
      copiedBytes += group.reduce((sum, entry) => sum + entry.size, 0)
      const count = bulk.length + group.length
      if (!withinLimits(count, copiedBytes, limits)) throw new Error('Backup limit exceeded')
      if (group.length || bulk.length !== planned.length) emitProgress('copy', count, count, copiedBytes, copiedBytes, true)
    }
    checkAborted(options.signal)
    if (!files.length) throw new Error('No data to back up')
    const version: 2 | 3 = options.piAgent || hasCredentials ? 3 : 2
    const manifest: BackupManifest = {
      format: 'inkstone-backup',
      version,
      createdAt,
      files,
      sources: {
        sessions: resolve(sessions),
        yan: resolve(yan),
        ...(options.piAgent ? { piAgent: resolve(options.piAgent) } : {})
      },
      ...(hasCredentials ? { hasCredentials: true } : {}),
      ...(skipped.length ? { skipped } : {}),
      ...(changed.length ? { changed: changed.slice(0, CHANGED_LISTED), changedTotal: changed.length } : {})
    }
    await writeBackupManifest(path, manifest)
    return await verifyDataBackup(path, options.onProgress)
  } catch (e) {
    const removed = await rm(path, { recursive: true, force: true }).then(() => true, () => false)
    if (e instanceof BackupAbortedError) throw e
    throw new Error(`${e instanceof Error ? e.message : String(e)}${removed ? '' : `\nIncomplete backup retained: ${path}`}`)
  }
}

async function writeBackupManifest(root: string, manifest: BackupManifest): Promise<void> {
  const files = manifest.files.filter(entry => EXTENSION_FILES.has(entry.path))
  const core: BackupManifest & { extensions?: Entry } = { ...manifest }
  if (files.length) {
    core.files = manifest.files.filter(entry => !EXTENSION_FILES.has(entry.path))
    const path = core.files.length ? EXTENSIONS : EXTENSIONS_ONLY
    const text = JSON.stringify({ format: 'inkstone-backup-extensions', version: 1, files }, null, 2)
    core.extensions = { path, size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') }
    if (!core.files.length) core.files.push(core.extensions)
    const dest = join(root, path)
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, text, { flag: 'wx', mode: 0o600 })
  }
  await writeFile(join(root, MANIFEST), JSON.stringify(core, null, 2), { flag: 'wx', mode: 0o600 })
}

async function checkedPath(root: string, name: string): Promise<string> {
  let file = root
  for (const part of name.split('/')) {
    file = join(file, part)
    if ((await lstat(file)).isSymbolicLink()) throw new Error('Backup contains a link')
  }
  return file
}

async function readManifestFile(root: string, name: string): Promise<Buffer> {
  const file = await checkedPath(root, name)
  const info = await stat(file)
  if (!info.isFile() || info.size > MAX_METADATA_BYTES) throw new Error('Invalid backup manifest')
  return readFile(file)
}

async function readBackupManifest(path: string): Promise<BackupManifest> {
  const manifest = JSON.parse((await readManifestFile(path, MANIFEST)).toString('utf8')) as BackupManifest & { extensions?: Entry }
  if (!manifest || manifest.format !== 'inkstone-backup' || ![1, 2, 3].includes(manifest.version) || typeof manifest.createdAt !== 'string' || !Number.isFinite(Date.parse(manifest.createdAt)) || !Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > MAX_FILES) throw new Error('Invalid backup manifest')
  if (manifest.version >= 2 && (!manifest.sources || ![manifest.sources.sessions, manifest.sources.yan].every((source) => typeof source === 'string' && source.length > 0 && source.length <= 32768 && !/[\x00-\x1f]/.test(source)))) throw new Error('Invalid backup source paths')
  const ref = manifest.extensions
  const carrier = manifest.files.length === 1 && manifest.files[0]?.path === EXTENSIONS_ONLY
  if (ref === undefined) {
    // Before the split, only candidates.json had already shipped in the main manifest.
    if (carrier || manifest.files.some(entry => EXTENSION_FILES.has(entry?.path) && entry.path !== CANDIDATES) ||
      await lstat(join(path, EXTENSIONS)).catch(missingFile)) throw new Error('Missing backup extensions reference')
    return manifest
  }
  if (!ref || manifest.version !== 3 || ref.path !== (carrier ? EXTENSIONS_ONLY : EXTENSIONS) ||
    (carrier && (manifest.files[0].size !== ref.size || manifest.files[0].sha256 !== ref.sha256)) ||
    manifest.files.some(entry => EXTENSION_FILES.has(entry?.path))) throw new Error('Invalid backup extensions reference')
  const raw = await readManifestFile(path, ref.path)
  if (raw.length !== ref.size || createHash('sha256').update(raw).digest('hex') !== ref.sha256) throw new Error('Backup extensions checksum mismatch')
  const extra = JSON.parse(raw.toString('utf8'))
  if (extra?.format !== 'inkstone-backup-extensions' || extra.version !== 1 || !Array.isArray(extra.files) ||
    !extra.files.length || extra.files.length > EXTENSION_FILES.size || extra.files.some((entry: Entry) => !EXTENSION_FILES.has(entry?.path))) {
    throw new Error('Invalid backup extensions manifest')
  }
  manifest.files = carrier ? extra.files : manifest.files.concat(extra.files)
  if (manifest.files.length > MAX_FILES) throw new Error('Invalid backup manifest')
  delete manifest.extensions
  return manifest
}

export async function readDataBackup(root: string, onProgress?: BackupProgressCallback): Promise<{ summary: BackupSummary; manifest: BackupManifest }> {
  const path = await realpath(root)
  const manifest = await readBackupManifest(path)
  const totalFiles = manifest.files.length
  const totalBytes = manifest.files.reduce((sum, item) => sum + (typeof item?.size === 'number' && Number.isSafeInteger(item.size) && item.size >= 0 ? item.size : 0), 0)
  let lastReport = 0
  const emitVerify = (done: number, bytesDone: number, force = false): void => {
    if (!onProgress) return
    const now = Date.now()
    if (!force && now - lastReport < 120) return
    lastReport = now
    onProgress({ phase: 'verify', done, total: totalFiles, bytesDone, bytesTotal: totalBytes })
  }
  emitVerify(0, 0, true)
  let bytes = 0
  const seen = new Set<string>()
  for (let i = 0; i < manifest.files.length; i++) {
    const entry = manifest.files[i]
    if (!entry || typeof entry.path !== 'string' || !allowed(entry.path, manifest.version) || !Number.isSafeInteger(entry.size) || entry.size < 0 || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256) || seen.has(entry.path.toLowerCase())) throw new Error('Invalid backup entry')
    if (metadataFile(entry.path) && entry.size > MAX_METADATA_BYTES) throw new Error(`Backup metadata is too large: ${entry.path}`)
    seen.add(entry.path.toLowerCase())
    bytes += entry.size
    if (bytes > MAX_BYTES) throw new Error('Backup is too large')
    const file = await checkedPath(path, entry.path)
    const fileInfo = await stat(file)
    if (!fileInfo.isFile() || fileInfo.size !== entry.size || await hashBackupFile(file) !== entry.sha256) throw new Error(`Backup checksum mismatch: ${entry.path}`)
    if (entry.path === BINDINGS_PATH) {
      const text = await readFile(file, 'utf8')
      if (backupBindings(text) !== text) throw new Error('Invalid ChatGPT account bindings')
    }
    emitVerify(i + 1, bytes, i + 1 === totalFiles)
  }
  const skipped = (Array.isArray(manifest.skipped) ? manifest.skipped : []).filter((item): item is BackupPartUsage => !!item && PART_IDS.includes(item.part) && Number.isSafeInteger(item.files) && Number.isSafeInteger(item.bytes))
  const changed = (Array.isArray(manifest.changed) ? manifest.changed : []).filter((item): item is BackupChange => !!item && typeof item.path === 'string' && (item.kind === 'modified' || item.kind === 'removed' || item.kind === 'added')).slice(0, CHANGED_LISTED)
  const changedTotal = Number.isSafeInteger(manifest.changedTotal) ? Math.max(manifest.changedTotal as number, changed.length) : changed.length
  const hasCredentials = manifest.hasCredentials === true || seen.has(CREDENTIAL_BUNDLE_FILE)
  return {
    summary: {
      path,
      createdAt: manifest.createdAt,
      files: manifest.files.length,
      bytes,
      ...(hasCredentials ? { hasCredentials: true } : {}),
      ...(skipped.length ? { skipped } : {}),
      ...(changed.length ? { changed, changedTotal } : {})
    },
    manifest
  }
}

export async function verifyDataBackup(root: string, onProgress?: BackupProgressCallback): Promise<BackupSummary> {
  return (await readDataBackup(root, onProgress)).summary
}

export function autoBackupRoot(baseDir: string): string {
  return join(baseDir, AUTO_BACKUP_DIRNAME)
}

export async function listAutoBackups(roots: readonly string[]): Promise<AutoBackupEntry[]> {
  const seen = new Set<string>()
  const out: AutoBackupEntry[] = []
  for (const rawRoot of roots) {
    const dir = resolve(rawRoot)
    const key = dir.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const path = join(dir, entry.name)
      try {
        const manifest = await readBackupManifest(path)
        const markerRaw = await readFile(join(path, AUTO_BACKUP_MARKER), 'utf8').catch(() => null)
        const marker = markerRaw ? JSON.parse(markerRaw) as { partial?: unknown; scope?: unknown } : null
        const bytes = manifest.files.reduce((sum, item) => sum + (typeof item?.size === 'number' ? item.size : 0), 0)
        out.push({
          path,
          createdAt: manifest.createdAt,
          files: manifest.files.length,
          bytes,
          ...(marker?.partial === true || (Array.isArray(manifest.skipped) && manifest.skipped.length > 0) ? { partial: true } : {}),
          ...(manifest.hasCredentials ? { hasCredentials: true } : {}),
          ...(marker?.scope === 'core' ? { core: true } : {})
        })
      } catch {
      }
    }
  }
  return out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
}

async function pruneUpdateAutoBackups(root: string, keep: string): Promise<void> {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return
  }
  const norm = (value: string): string => (process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value))
  const keepPath = norm(keep)
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const path = join(root, entry.name)
    if (norm(path) === keepPath) continue
    const marker = await readFile(join(path, AUTO_BACKUP_MARKER), 'utf8').catch(() => null)
    if (marker === null) continue
    let ours = false
    try {
      ours = (JSON.parse(marker) as { format?: unknown } | null)?.format === 'inkstone-auto-backup'
    } catch {
      ours = false
    }
    if (!ours) continue
    await rm(path, { recursive: true, force: true }).catch(() => undefined)
  }
}

export interface UpdateAutoBackupOptions {
  limits?: BackupOptions['limits']
  signal?: AbortSignal
}

export async function createUpdateAutoBackup(
  input: { userData: string; sessions: string; yan: string; piAgent?: string; root?: string },
  options: UpdateAutoBackupOptions = {}
): Promise<BackupSummary> {
  const root = input.root ? resolve(input.root) : autoBackupRoot(input.userData)
  await mkdir(root, { recursive: true, mode: 0o700 })
  const summary = await createDataBackup(root, input.sessions, input.yan, {
    ...(input.piAgent ? { piAgent: input.piAgent } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
    coreOnly: true,
    signal: options.signal
  })
  try {
    await writeFile(
      join(summary.path, AUTO_BACKUP_MARKER),
      JSON.stringify({ format: 'inkstone-auto-backup', version: 1, createdAt: summary.createdAt, scope: 'core' }),
      { flag: 'wx', mode: 0o600 }
    )
  } catch (error) {
    await rm(summary.path, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
  await pruneUpdateAutoBackups(root, summary.path)
  return summary
}
