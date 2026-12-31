import { randomUUID } from 'node:crypto'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pick } from '../shared/ui-lang'
import {
  DEFAULT_INKSTONE_ROOT,
  INKSTONE_ROOT,
  IS_PORTABLE,
  LEGACY_MIGRATION_MARKER,
  LEGACY_MIGRATION_PROGRESS,
  LEGACY_PI_AGENT_DIR,
  hasExplicitDataDirOverride,
  readDataRootPointer,
  resolveLegacyMigrationTarget,
  writeDataRootPointer,
  type LegacyMigrationPlan
} from './paths'
import { rebaseDataRoot } from './data-rebase'
import { appLog, errorDetail } from './app-log'
import { rawFs, rawFsp } from './raw-fs'
import { lockDataRoot } from '../core/data-root-lock'

const { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statfsSync, writeFileSync } = rawFs
const { cp, lstat, readlink, readdir, stat, symlink } = rawFsp

const log = (text: string, level: 'info' | 'warn' | 'error' = 'info'): void => appLog(level, 'migration', text)

export interface LegacyMigrationProgress {
  phase: 'scan' | 'copy' | 'verify' | 'cleanup'
  files: number
  bytes: number
  totalFiles: number
  totalBytes: number
}

export interface LegacyMigrationResult {
  ok: boolean
  mode: LegacyMigrationPlan['mode']
  choice: LegacyMigrationChoice
  from: string
  to: string
  yanMovedInPlace?: boolean
  error?: string
  // Every legacy entry is still at the old location, so the app can safely run from there for now.
  legacyIntact?: boolean
  // Data that already sat in the new location before migrating; moved here instead of being overwritten.
  asideDir?: string
  // Sources that were copied but could not be removed afterwards (move mode); the copy in the new location is complete.
  leftovers?: string[]
}

// move：原位置不再保留数据（适合不单独使用 pi CLI 的用户）；copy：pi 的文件复制一份，原位置继续给 pi CLI 用
export type LegacyMigrationChoice = 'move' | 'copy'

export interface LegacyMigrationEstimate {
  piBytes: number
  piFiles: number
  yanBytes: number
  yanFiles: number
  sameVolume: boolean
  freeBytes: number | null
  // 选「复制」时比「迁移」多占的空间
  copyExtraBytes: number
}

const PI_TOP_UP_FILES = ['AGENTS.md', 'AGENTS.override.md', 'CLAUDE.md', 'SYSTEM.md', 'APPEND_SYSTEM.md']
const PI_TOP_UP_MARKER = '.inkstone-pi-topup.json'

const SKIP_TOP_LEVEL = new Set(['.runtime-writer', '.runtime-writer-guard'])
// Only copy real pi-agent files/dirs so unrelated third-party folders sitting in ~/.pi/agent are never duplicated.
const PI_AGENT_MIGRATE_ENTRIES = new Set([
  'auth.json',
  'settings.json',
  'models.json',
  'mcp.json',
  'trust.json',
  'sessions',
  'extensions',
  'prompts',
  'skills',
  'bin',
  'npm',
  ...PI_TOP_UP_FILES,
  'themes'
])
const MIN_FREE_MARGIN_BYTES = 512 * 1024 ** 2
const COPY_YAN_HEADROOM_BYTES = 1024 ** 3
const LOCKED_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RENAME_ATTEMPTS = 6
const LEGACY_LOCK_ATTEMPTS = 10

function sameVolume(a: string, b: string): boolean {
  const ra = parse(resolve(a)).root.toLowerCase()
  const rb = parse(resolve(b)).root.toLowerCase()
  return !!ra && ra === rb
}

function samePath(a: string, b: string): boolean {
  return resolve(a).toLowerCase() === resolve(b).toLowerCase()
}

function availableSpaceBytes(targetPath: string): number | null {
  let probe = resolve(targetPath)
  while (!existsSync(probe)) {
    const parent = dirname(probe)
    if (parent === probe) break
    probe = parent
  }
  try {
    const info = statfsSync(probe)
    const avail = Number(info.bavail) * Number(info.bsize)
    return Number.isFinite(avail) && avail >= 0 ? avail : null
  } catch {
    return null
  }
}

function isLocked(error: unknown): boolean {
  return LOCKED_CODES.has((error as NodeJS.ErrnoException | undefined)?.code ?? '')
}

export function legacyMigrationDone(roots: readonly string[]): boolean {
  return roots.some((root) => {
    const marker = join(root, LEGACY_MIGRATION_MARKER)
    if (!existsSync(marker)) return false
    if (!existsSync(join(root, LEGACY_MIGRATION_PROGRESS))) return true
    // Older builds could leave a marker behind after rolling the data back.
    try { return JSON.parse(rawFs.readFileSync(marker, 'utf8'))?.version === 2 } catch { return false }
  })
}

// Users migrated before these entries joined the whitelist: copy only what is missing, once. The marker keeps a file the user later deletes from coming back.
export async function topUpPiFiles(from: string, targetPi: string, doneFile: string): Promise<number> {
  if (existsSync(doneFile) || !existsSync(targetPi)) return 0
  let copied = 0
  for (const name of [...PI_TOP_UP_FILES, 'themes']) {
    const source = join(from, name)
    const dest = join(targetPi, name)
    let info
    try { info = await lstat(source) } catch (error) {
      if (entryMissing(error)) continue
      throw error
    }
    if (await lstat(dest).then(() => true, (error) => { if (entryMissing(error)) return false; throw error })) continue
    if (info.isFile()) await rawFsp.copyFile(source, dest, rawFs.constants.COPYFILE_EXCL)
    else if (info.isDirectory() && name === 'themes') await cp(source, dest, { recursive: true, force: false, errorOnExist: true })
    else continue
    copied += 1
  }
  writeLegacyRecord(doneFile, { version: 1, copied, at: Date.now() })
  return copied
}

export async function topUpLegacyPiFiles(): Promise<void> {
  if (IS_PORTABLE || hasExplicitDataDirOverride() || !existsSync(join(INKSTONE_ROOT, LEGACY_MIGRATION_MARKER))) return
  try {
    const copied = await topUpPiFiles(LEGACY_PI_AGENT_DIR, join(INKSTONE_ROOT, 'pi-agent'), join(INKSTONE_ROOT, PI_TOP_UP_MARKER))
    if (copied) log(`legacy top-up copied=${copied}`)
  } catch (error) {
    log(`legacy top-up failed\n${errorDetail(error)}`, 'warn')
  }
}

export function pendingLegacyPiMigration(): LegacyMigrationPlan | null {
  if (IS_PORTABLE || hasExplicitDataDirOverride()) return null
  const plan = resolveLegacyMigrationTarget(LEGACY_PI_AGENT_DIR, DEFAULT_INKSTONE_ROOT)
  if (!plan) return null
  // Only the marker proves a verified migration: a failed move used to open the empty new folder,
  // which wrote yan/desktop.json there and hid the old data on every later start.
  if (legacyMigrationDone([INKSTONE_ROOT, plan.targetRoot])) return null
  const pointer = readDataRootPointer()
  if (pointer && !samePath(pointer, plan.targetRoot)) return null
  return plan
}

interface Totals {
  files: number
  bytes: number
}

interface NestedLink {
  entry: string
  target: string | null
}

async function countFiles(path: string, skipTopLevel?: ReadonlySet<string>, links?: NestedLink[]): Promise<Totals> {
  let files = 0
  let bytes = 0
  const walk = async (current: string, depth: number): Promise<void> => {
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (depth === 0 && skipTopLevel?.has(entry.name)) continue
      const full = join(current, entry.name)
      try {
        const info = await lstat(full)
        if (info.isSymbolicLink()) {
          if (links) links.push({ entry: relative(path, full), target: await readlink(full).catch(() => null) })
          continue
        }
        if (info.isDirectory()) await walk(full, depth + 1)
        else if (info.isFile()) {
          files++
          bytes += info.size
        }
      } catch {
      }
    }
  }
  try {
    const info = await lstat(path)
    if (info.isFile()) return { files: 1, bytes: info.size }
    if (!info.isDirectory()) return { files: 0, bytes: 0 }
  } catch {
    return { files: 0, bytes: 0 }
  }
  await walk(path, 0)
  return { files, bytes }
}

interface Source extends Totals {
  name: string
  path: string
  // Real location to read from; differs from path when the entry is a junction/symlink.
  src: string
  linked: boolean
  links: NestedLink[]
}

async function sourceOf(path: string, skipTopLevel?: ReadonlySet<string>): Promise<Source | null> {
  let info
  try {
    info = lstatSync(path)
  } catch {
    return null
  }
  let src = path
  const linked = info.isSymbolicLink()
  if (linked) {
    try {
      src = realpathSync.native(path)
    } catch (error) {
      log(`legacy skip dangling link ${path}\n${errorDetail(error)}`, 'warn')
      return null
    }
  }
  const links: NestedLink[] = []
  return { name: basename(path), path, src, linked, links, ...(await countFiles(src, skipTopLevel, links)) }
}

async function piSourcesOf(from: string): Promise<Source[]> {
  const out: Source[] = []
  for (const name of PI_AGENT_MIGRATE_ENTRIES) {
    const source = await sourceOf(join(from, name))
    if (source) out.push(source)
  }
  return out
}

function entryMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

function pathWithin(root: string, path: string): string | undefined {
  const tail = relative(root, path)
  return isAbsolute(tail) || tail === '..' || tail.startsWith(`..${sep}`) ? undefined : tail
}

type LinkTargetMap = (path: string) => string

function legacyDestination(root: string, name: string): string {
  return name === 'yan' ? join(root, 'yan') : join(root, 'pi-agent', name)
}

function legacyLinkTargetMap(from: string, to: string, entries: readonly string[]): LinkTargetMap {
  const moved = new Set(entries)
  return (path) => {
    const [name, ...tail] = pathWithin(from, path)?.split(sep) ?? []
    return moved.has(name) ? join(legacyDestination(to, name), ...tail) : path
  }
}

function mappedLinkTarget(src: string, dst: string, path: string, mapTarget: LinkTargetMap): string {
  const tail = pathWithin(src, path)
  return tail === undefined ? mapTarget(path) : join(dst, tail)
}

function canRenameSource(source: Source, dst: string, mapTarget: LinkTargetMap): boolean {
  return !source.linked && source.links.every(({ entry, target }) => {
    if (target === null) return false
    const oldTarget = resolve(dirname(join(source.src, entry)), target)
    const afterRename = resolve(dirname(join(dst, entry)), target)
    return samePath(afterRename, mappedLinkTarget(source.src, dst, oldTarget, mapTarget))
  })
}

async function copyNestedLink(src: string, dst: string, mapTarget: LinkTargetMap): Promise<void> {
  const original = await readlink(src)
  const resolved = mapTarget(resolve(dirname(src), original))
  const statIfPresent = (path: string) => stat(path).catch((error) => { if (!entryMissing(error)) throw error })
  const directory = (await statIfPresent(src) ?? await statIfPresent(resolved))?.isDirectory()
  // On Windows a directory junction can be recreated without symlink privileges.
  const type = directory ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file'
  const target = isAbsolute(original) || type === 'junction' ? resolved : relative(dirname(dst), resolved) || '.'
  const current = await lstat(dst).catch((error) => { if (!entryMissing(error)) throw error })
  if (current?.isSymbolicLink() && await readlink(dst) === target) return
  if (current) throw new Error(pick(`无法迁移联接，目标位置已存在：${dst}`, `Cannot move link: destination already exists: ${dst}`))
  await symlink(target, dst, type)
}

async function copyEntry(src: string, dst: string, onFile: (size: number) => void, mapTarget: LinkTargetMap, skipTopLevel?: ReadonlySet<string>): Promise<void> {
  const info = await lstat(src)
  mkdirSync(dirname(dst), { recursive: true })
  if (info.isFile()) {
    await cp(src, dst, { force: true, preserveTimestamps: true })
    onFile(info.size)
    return
  }
  await cp(src, dst, {
    recursive: true,
    preserveTimestamps: true,
    force: true,
    filter: async (item) => {
      if (skipTopLevel?.has(basename(item)) && samePath(dirname(item), src)) return false
      const itemInfo = await lstat(item)
      if (itemInfo.isSymbolicLink()) {
        await copyNestedLink(item, join(dst, relative(src, item)), (path) => mappedLinkTarget(src, dst, path, mapTarget))
        return false
      }
      if (itemInfo.isFile()) onFile(itemInfo.size)
      return true
    }
  })
}

// Antivirus scanners, indexers and an old instance that is still exiting hold folders briefly; give them a few seconds.
async function renameWithRetry(src: string, dst: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(src, dst)
      return
    } catch (error) {
      if (!isLocked(error) || attempt >= RENAME_ATTEMPTS) throw error
      log(`legacy rename busy attempt=${attempt} ${src}\n${errorDetail(error)}`, 'warn')
      await delay(500 * attempt)
    }
  }
}

async function lockLegacyYan(dir: string): Promise<() => Promise<void>> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await lockDataRoot(dir)
    } catch (error) {
      if (attempt >= LEGACY_LOCK_ATTEMPTS) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(pick(`旧版砚可能仍在运行，旧数据目录正被占用：${dir}\n请在任务管理器中结束所有「砚」进程后重试。\n（${reason}）`, `An older Inkstone may still be running and holding the old data folder: ${dir}\nEnd every Inkstone process in Task Manager, then retry.\n(${reason})`))
      }
      log(`legacy yan lock busy attempt=${attempt}\n${errorDetail(error)}`, 'warn')
      await delay(1500)
    }
  }
}

function hasContent(path: string): boolean {
  try {
    const info = lstatSync(path)
    if (!info.isDirectory()) return true
    return readdirSync(path).some((name) => !SKIP_TOP_LEVEL.has(name))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

interface LegacyMigrationJournal {
  version: 1 | 2
  from: string
  choice: LegacyMigrationChoice
  startedAt: number
  entries?: string[]
  asideDir?: string
  asidePending?: string[]
}

function readJournal(plan: LegacyMigrationPlan): LegacyMigrationJournal | undefined {
  const path = join(plan.targetRoot, LEGACY_MIGRATION_PROGRESS)
  let text: string
  try {
    text = rawFs.readFileSync(path, 'utf8')
  } catch (error) {
    if (entryMissing(error) || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return undefined
    throw error
  }
  const record = JSON.parse(text) as Partial<LegacyMigrationJournal> | null
  if (!record || (record.version !== 1 && record.version !== 2) || typeof record.from !== 'string' || !samePath(record.from, plan.legacySource) ||
      (record.choice !== 'move' && record.choice !== 'copy') ||
      (record.version === 2 && (!Array.isArray(record.entries) || record.entries.some((name) => name !== 'yan' && !PI_AGENT_MIGRATE_ENTRIES.has(name)))) ||
      (record.asideDir !== undefined && (typeof record.asideDir !== 'string' || !samePath(dirname(record.asideDir), plan.targetRoot) || !basename(record.asideDir).startsWith('before-migration-'))) ||
      (record.asidePending !== undefined && (!record.asideDir || !Array.isArray(record.asidePending) || record.asidePending.some((name) => name !== 'pi-agent' && name !== 'yan')))) {
    throw new Error(pick(`迁移记录无效：${path}`, `Invalid migration journal: ${path}`))
  }
  return record as LegacyMigrationJournal
}

export function legacyMigrationResumeChoice(plan: LegacyMigrationPlan): LegacyMigrationChoice | undefined {
  try { return readJournal(plan)?.choice } catch { return undefined }
}

function writeLegacyRecord(path: string, value: object): void {
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    renameSync(temp, path)
  } finally {
    try { rmSync(temp, { force: true }) } catch { /* Don't mask the original write error. */ }
  }
}

// Record the backup location before the first rename, so an interruption doesn't orphan it.
async function setAsidePreexisting(to: string, journal: LegacyMigrationJournal, progressFile: string): Promise<void> {
  const aside = journal.asideDir
  if (!aside || !journal.asidePending?.length) return
  mkdirSync(aside, { recursive: true })
  for (const name of journal.asidePending) {
    if (existsSync(join(aside, name))) continue
    await renameWithRetry(join(to, name), join(aside, name))
    log(`legacy moved existing ${name} aside to ${aside}`, 'warn')
  }
  journal.asidePending = undefined
  writeLegacyRecord(progressFile, journal)
}

// Legacy data wins. Restore entries absent from the migrated state and merge sessions with their attachments.
async function restoreFromAside(aside: string, targetPi: string, targetYan: string): Promise<string[]> {
  const restored: string[] = []
  const asidePi = join(aside, 'pi-agent')
  let names: string[] = []
  try {
    names = lstatSync(asidePi).isDirectory() ? readdirSync(asidePi) : []
  } catch {
  }
  for (const name of names) {
    const src = join(asidePi, name)
    const dst = join(targetPi, name)
    if (name === 'sessions' && existsSync(dst)) {
      const count = await mergeAsideSessions(src, dst)
      if (count) restored.push(`pi-agent/sessions (${count} files)`)
    } else if (!existsSync(dst)) {
      await renameWithRetry(src, dst)
      restored.push(`pi-agent/${name}`)
    }
  }
  const asideYan = join(aside, 'yan')
  if (existsSync(asideYan)) {
    if (!hasContent(targetYan)) {
      rmSync(targetYan, { recursive: true, force: true })
      await renameWithRetry(asideYan, targetYan)
      restored.push('yan')
    } else {
      const count = await restoreAsideAttachments(join(asideYan, 'attachments'), join(targetYan, 'attachments'))
      if (count) restored.push(`yan/attachments (${count} files)`)
    }
  }
  return restored
}

async function restoreAsideAttachments(src: string, dst: string): Promise<number> {
  const entry = (path: string) => lstat(path).catch((error) => { if (!entryMissing(error)) throw error })
  if (!(await entry(src))?.isDirectory()) return 0
  const files = (await readdir(src, { withFileTypes: true })).filter((item) => item.isFile())
  if (files.length === 0) return 0
  const target = await entry(dst)
  if (target && !target.isDirectory()) throw new Error(pick(`附件目标不是普通目录：${dst}`, `The attachment destination is not a regular directory: ${dst}`))
  mkdirSync(dst, { recursive: true })
  let restored = 0
  for (const { name } of files) {
    const dest = join(dst, name)
    if (await entry(dest)) continue
    // Both paths are in the migration target; renaming leaves a complete file on either side if interrupted.
    await renameWithRetry(join(src, name), dest)
    restored++
  }
  return restored
}

async function mergeAsideSessions(asideSessions: string, targetSessions: string): Promise<number> {
  if (!existsSync(asideSessions)) return 0
  let restored = 0
  await cp(asideSessions, targetSessions, {
    recursive: true,
    preserveTimestamps: true,
    force: false,
    errorOnExist: false,
    filter: async (item) => {
      const info = await lstat(item).catch(() => null)
      if (!info || info.isSymbolicLink()) return false
      if (info.isFile()) {
        const dest = join(targetSessions, item.slice(asideSessions.length))
        if (existsSync(dest)) return false
        restored++
      }
      return true
    }
  })
  return restored
}

export async function estimateLegacyPiMigration(plan: LegacyMigrationPlan): Promise<LegacyMigrationEstimate> {
  const from = resolve(plan.legacySource)
  const to = resolve(plan.targetRoot)
  const sources = await piSourcesOf(from)
  const pi = sources.reduce((sum, source) => ({ files: sum.files + source.files, bytes: sum.bytes + source.bytes }), { files: 0, bytes: 0 })
  const yanSource = await sourceOf(join(from, 'yan'), SKIP_TOP_LEVEL)
  const yan = yanSource ?? { files: 0, bytes: 0 }
  const freeBytes = availableSpaceBytes(to)
  const same = sameVolume(from, to)
  const mapLinkTarget = legacyLinkTargetMap(from, to, [...sources.map((source) => source.name), 'yan'])
  const yanInPlace = !!yanSource && same && canRenameSource(yanSource, legacyDestination(to, 'yan'), mapLinkTarget) &&
    freeBytes !== null && freeBytes < pi.bytes + yan.bytes + COPY_YAN_HEADROOM_BYTES
  return {
    piBytes: pi.bytes,
    piFiles: pi.files,
    yanBytes: yan.bytes,
    yanFiles: yan.files,
    sameVolume: same,
    freeBytes,
    copyExtraBytes: pi.bytes + (yanInPlace ? 0 : yan.bytes)
  }
}

export async function runLegacyPiMigration(
  plan: LegacyMigrationPlan,
  onProgress?: (progress: LegacyMigrationProgress) => void,
  choice: LegacyMigrationChoice = 'copy'
): Promise<LegacyMigrationResult> {
  const from = resolve(plan.legacySource)
  const to = resolve(plan.targetRoot)
  const targetYan = join(to, 'yan')
  const targetPi = join(to, 'pi-agent')
  const legacyYan = join(from, 'yan')
  const progressFile = join(to, LEGACY_MIGRATION_PROGRESS)
  const renamed: Array<[string, string]> = []
  const progress: LegacyMigrationProgress = { phase: 'scan', files: 0, bytes: 0, totalFiles: 0, totalBytes: 0 }
  const report = (patch: Partial<LegacyMigrationProgress>): void => {
    Object.assign(progress, patch)
    onProgress?.({ ...progress })
  }
  const onFile = (size: number): void => {
    report({ files: progress.files + 1, bytes: progress.bytes + size })
  }

  let piSources: Source[] = []
  let yanSource: Source | null = null
  let yanMovedInPlace = false
  let asideDir: string | undefined
  let releaseLegacyLock: (() => Promise<void>) | undefined
  let originalEntries: string[] | undefined
  let rebaseStarted = false
  let step = 'read journal'
  const legacyIntact = (): boolean =>
    originalEntries?.includes('yan') === true && originalEntries.every((name) => existsSync(join(from, name)))
  const base = { mode: plan.mode, choice, from, to }

  try {
    let journal = readJournal(plan)
    choice = journal?.choice ?? choice
    base.choice = choice
    const move = choice === 'move'
    log(`legacy start mode=${plan.mode} choice=${choice} from=${from} to=${to}`)
    step = 'check-source'
    if (!existsSync(from) || !lstatSync(from).isDirectory()) {
      log(`legacy abort: source missing ${from}`, 'error')
      return { ...base, ok: false, legacyIntact: false, error: pick('旧数据目录不存在', 'Legacy data folder does not exist') }
    }
    step = 'scan'
    report({})
    piSources = await piSourcesOf(from)
    yanSource = await sourceOf(legacyYan, SKIP_TOP_LEVEL)
    const currentEntries = [...piSources.map((source) => source.name), ...(yanSource ? ['yan'] : [])]
    originalEntries = journal ? journal.entries : currentEntries
    asideDir = journal?.asideDir
    const checkInterruptedSessionTail = !!journal && !currentEntries.includes('sessions') && (journal.entries?.includes('sessions') ?? true)
    if (journal) {
      const missing = (originalEntries ?? ['yan']).find((name) => !currentEntries.includes(name) && !existsSync(legacyDestination(to, name)))
      if (missing) throw new Error(pick(`迁移记录中的 ${missing} 在新旧位置都找不到`, `Migration entry ${missing} is missing from both locations`))
      yanMovedInPlace = !yanSource && existsSync(targetYan)
    }
    const mapLinkTarget = legacyLinkTargetMap(from, to, originalEntries ?? [...PI_AGENT_MIGRATE_ENTRIES, 'yan'])
    const piTotals = piSources.reduce((sum, source) => ({ files: sum.files + source.files, bytes: sum.bytes + source.bytes }), { files: 0, bytes: 0 })
    const yanTotals = yanSource ?? { files: 0, bytes: 0 }

    const freeBytes = availableSpaceBytes(to)
    // yan/ is Inkstone-only, so it is renamed in place on the same drive when the user chose move or space is tight;
    // in copy mode pi-agent/ is still copied so the standalone pi CLI keeps working.
    const same = sameVolume(from, to)
    const targetWillBeClear = (dir: 'pi-agent' | 'yan', path: string): boolean =>
      !journal || journal.asidePending?.includes(dir) === true || !existsSync(path)
    const preferMoveYan =
      !!yanSource && same && targetWillBeClear('yan', targetYan) && canRenameSource(yanSource, targetYan, mapLinkTarget) &&
      (move || (freeBytes !== null && freeBytes < piTotals.bytes + yanTotals.bytes + COPY_YAN_HEADROOM_BYTES))
    const renamablePi = move && same ? piSources.filter((source) => {
      const dst = join(targetPi, source.name)
      return targetWillBeClear('pi-agent', dst) && canRenameSource(source, dst, mapLinkTarget)
    }) : []
    const renamePi = new Set(renamablePi)
    const renamedPiBytes = renamablePi.reduce((sum, source) => sum + source.bytes, 0)
    const requiredCopyBytes = piTotals.bytes - renamedPiBytes + (preferMoveYan ? 0 : yanTotals.bytes)
    log(`legacy plan pi=${piTotals.files}f/${piTotals.bytes}B linked=${piSources.filter((s) => s.linked).map((s) => s.name).join(',') || '-'} yan=${yanSource ? `${yanTotals.files}f/${yanTotals.bytes}B${yanSource.linked ? ' linked' : ''}` : 'none'} free=${freeBytes ?? '?'} sameVolume=${same} renamePi=${renamablePi.length} moveYan=${preferMoveYan}`)

    if (freeBytes !== null && requiredCopyBytes + MIN_FREE_MARGIN_BYTES > freeBytes) {
      const needGb = ((requiredCopyBytes + MIN_FREE_MARGIN_BYTES) / 1024 ** 3).toFixed(2)
      const availGb = (freeBytes / 1024 ** 3).toFixed(2)
      log(`legacy abort: not enough space need=${needGb}GB free=${availGb}GB`, 'error')
      return {
        ...base,
        ok: false,
        legacyIntact: legacyIntact(),
        ...(asideDir ? { asideDir } : {}),
        error: pick(
          `磁盘剩余空间不足，无法迁移旧数据（至少需要约 ${needGb} GB，当前可用 ${availGb} GB）。请清理空间后重试。`,
          `Not enough free disk space to migrate legacy data (need ~${needGb} GB, available ${availGb} GB). Free up disk space and retry.`
        )
      }
    }

    if (yanSource) {
      step = 'lock legacy yan'
      releaseLegacyLock = await lockLegacyYan(yanSource.src)
    }

    step = 'prepare-target'
    mkdirSync(to, { recursive: true })
    if (!journal) {
      const asidePending = ['pi-agent', 'yan'].filter((name) => hasContent(join(to, name)))
      asideDir = asidePending.length ? join(to, `before-migration-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}`) : undefined
      journal = { version: 2, from, choice, startedAt: Date.now(), entries: currentEntries, ...(asideDir ? { asideDir, asidePending } : {}) }
      writeLegacyRecord(progressFile, journal)
    }
    await setAsidePreexisting(to, journal, progressFile)
    mkdirSync(targetPi, { recursive: true })

    report({ phase: 'copy', totalFiles: piTotals.files + yanTotals.files, totalBytes: piTotals.bytes + yanTotals.bytes })
    const copied: Array<{ source: Source; dst: string; skip?: ReadonlySet<string> }> = []
    const toRemove: string[] = []

    for (const source of piSources) {
      const dst = join(targetPi, source.name)
      if (renamePi.has(source) && !existsSync(dst)) {
        step = `rename pi/${source.name}`
        try {
          await renameWithRetry(source.path, dst)
          renamed.push([source.path, dst])
          report({ files: progress.files + source.files, bytes: progress.bytes + source.bytes })
          log(`legacy renamed pi/${source.name}`)
          continue
        } catch (error) {
          if (!isLocked(error)) throw error
          log(`legacy rename pi/${source.name} still locked, copying instead\n${errorDetail(error)}`, 'warn')
        }
      }
      step = `copy pi/${source.name}`
      await copyEntry(source.src, dst, onFile, mapLinkTarget)
      copied.push({ source, dst })
      if (move && !source.linked) toRemove.push(source.path)
      log(`legacy copied pi/${source.name}${source.linked ? ` from link target ${source.src}` : ''}`)
    }

    if (yanSource) {
      if (preferMoveYan && !existsSync(targetYan)) {
        step = 'rename yan'
        try {
          await renameWithRetry(yanSource.path, targetYan)
          yanMovedInPlace = true
          renamed.push([yanSource.path, targetYan])
        } catch (error) {
          const free = availableSpaceBytes(to)
          if (!isLocked(error) || (free !== null && free < yanTotals.bytes + MIN_FREE_MARGIN_BYTES)) throw error
          log(`legacy rename yan still locked, copying instead\n${errorDetail(error)}`, 'warn')
        }
      }
      if (yanMovedInPlace) {
        for (const lockName of SKIP_TOP_LEVEL) rmSync(join(targetYan, lockName), { recursive: true, force: true })
        report({ files: progress.files + yanSource.files, bytes: progress.bytes + yanSource.bytes })
        log('legacy renamed yan')
      } else {
        step = 'copy yan'
        await copyEntry(yanSource.src, targetYan, onFile, mapLinkTarget, SKIP_TOP_LEVEL)
        copied.push({ source: yanSource, dst: targetYan, skip: SKIP_TOP_LEVEL })
        if (move && !yanSource.linked) toRemove.push(yanSource.path)
        log(`legacy copied yan${yanSource.linked ? ` from link target ${yanSource.src}` : ''}`)
      }
    } else {
      mkdirSync(targetYan, { recursive: true })
    }

    report({ phase: 'verify' })
    step = 'verify'
    for (const { source, dst, skip } of copied) {
      const got = await countFiles(dst, skip)
      if (got.files < source.files) {
        throw new Error(pick(`复制核对不一致：${source.name} 应有 ${source.files} 个文件，新位置只有 ${got.files} 个`, `Copy check failed: ${source.name} should have ${source.files} files but the new location has ${got.files}`))
      }
    }

    if (asideDir) {
      step = 'restore from aside'
      const restored = await restoreFromAside(asideDir, targetPi, targetYan)
      log(`legacy restored from aside: ${restored.join(', ') || 'nothing'}`)
    }

    step = 'rebase'
    // Once paths are rewritten, rolling a directory back could leave the old location pointing into the new one.
    rebaseStarted = true
    const oldAgents = new Set<string>([LEGACY_PI_AGENT_DIR, from])
    try {
      if (existsSync(LEGACY_PI_AGENT_DIR)) oldAgents.add(realpathSync.native(LEGACY_PI_AGENT_DIR))
    } catch {
    }
    const oldYans = [...oldAgents].map((dir) => join(dir, 'yan'))
    if (yanSource?.linked) oldYans.push(yanSource.src)
    const oldSessions = [...oldAgents].map((dir) => join(dir, 'sessions'))
    const linkedSessions = piSources.find((source) => source.name === 'sessions' && source.linked)
    if (linkedSessions) oldSessions.push(linkedSessions.src)
    await rebaseDataRoot({
      oldRoots: { sessions: oldSessions, yan: oldYans, piAgent: [...oldAgents] },
      newRoots: { sessions: join(targetPi, 'sessions'), yan: targetYan, piAgent: targetPi },
      checkInterruptedSessionTail
    })

    report({ phase: 'cleanup' })
    if (plan.mode === 'relocated') {
      step = 'write data-root pointer'
      writeDataRootPointer(to)
    }
    // Written last: its presence is what tells later starts that the data is complete in the new location.
    step = 'write marker'
    writeLegacyRecord(join(to, LEGACY_MIGRATION_MARKER), { version: 2, mode: plan.mode, choice, yanMovedInPlace, migratedFrom: from, legacyAgentDir: LEGACY_PI_AGENT_DIR, ...(asideDir ? { asideDir } : {}), at: Date.now() })
    try { writeLegacyRecord(join(to, PI_TOP_UP_MARKER), { version: 1, copied: 0, at: Date.now() }) } catch { /* A later start just tops up missing files. */ }
    // The committed destination remains authoritative even when housekeeping cannot remove the journal.
    try { rmSync(progressFile, { force: true }) } catch (error) {
      log(`legacy could not remove migration journal\n${errorDetail(error)}`, 'warn')
    }

    if (releaseLegacyLock && !yanMovedInPlace) await releaseLegacyLock().catch((error) => log(`legacy yan lock release failed\n${errorDetail(error)}`, 'warn'))
    releaseLegacyLock = undefined

    const leftovers: string[] = []
    for (const path of toRemove) {
      try {
        rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 })
      } catch (error) {
        leftovers.push(path)
        log(`legacy could not remove copied source ${path}; the copy is complete\n${errorDetail(error)}`, 'warn')
      }
    }
    log(`legacy done yanMovedInPlace=${yanMovedInPlace} files=${progress.files}${asideDir ? ` aside=${asideDir}` : ''}${leftovers.length ? ` leftovers=${leftovers.length}` : ''}`)
    return { ...base, ok: true, yanMovedInPlace, ...(asideDir ? { asideDir } : {}), ...(leftovers.length ? { leftovers } : {}) }
  } catch (error) {
    log(`legacy failed step=${step}\n${errorDetail(error)}`, 'error')
    for (const [src, dst] of rebaseStarted ? [] : renamed.reverse()) {
      try {
        if (existsSync(dst) && !existsSync(src)) await renameWithRetry(dst, src)
        log(`legacy rollback ${dst} -> ${src} ok`)
      } catch (rollbackError) {
        log(`legacy rollback ${dst} -> ${src} failed\n${errorDetail(rollbackError)}`, 'error')
      }
    }
    if (releaseLegacyLock) await releaseLegacyLock().catch(() => undefined)
    const intact = legacyIntact()
    log(`legacy state after failure legacyIntact=${intact} legacyYan=${existsSync(legacyYan)} targetYan=${existsSync(targetYan)} legacySessions=${existsSync(join(from, 'sessions'))} targetSessions=${existsSync(join(targetPi, 'sessions'))}`, 'error')
    return { ...base, ok: false, legacyIntact: intact, ...(asideDir ? { asideDir } : {}), error: error instanceof Error ? error.message : String(error) }
  }
}
