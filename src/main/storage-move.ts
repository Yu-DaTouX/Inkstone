import { pick } from '../shared/ui-lang'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { rawFs, rawFsp } from './raw-fs'
import { setTimeout as delay } from 'node:timers/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  INKSTONE_ROOT,
  clearDataRootPointer,
  defaultInkstoneRoot,
  hasExplicitDataDirOverride,
  readDataRootPointer,
  writeDataRootPointer
} from './paths'
import { rebaseDataRoot } from './data-rebase'
import { RESTORE_INCOMPLETE_MARKER } from './restore-incomplete'
import { appLog, errorDetail } from './app-log'

const {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} = rawFs
const { cp, lstat, readdir, readlink, stat, statfs, symlink } = rawFsp

function controlDir(): string {
  const base = process.env.APPDATA?.trim() || join(homedir(), 'AppData', 'Roaming')
  return join(base, 'yan-desktop')
}
const PENDING_FILE = (): string => join(controlDir(), 'storage-move.json')
const RESULT_FILE = (): string => join(controlDir(), 'storage-move-result.json')
const LOCK_FILE = (): string => join(controlDir(), 'storage-move.lock')
const SWITCH_FILE = (): string => join(controlDir(), 'storage-move-switch.json')

const OWN_IMAGE = basename(process.execPath).toLowerCase()

export interface StorageMoveResult {
  ok: boolean
  at: number
  from: string
  to: string
  mode?: 'move' | 'attach'
  error?: string
  leftover?: string
}

export interface StorageInfo {
  agentDir: string
  realDir: string
  relocated: boolean
  movable: boolean
  pendingTarget?: string
  strandedBackup?: string
  oldCopy?: string
  lastResult?: StorageMoveResult
}

function defaultDataRoot(): string {
  return defaultInkstoneRoot(homedir())
}

function activeDataRoot(): string {
  if (!storageMovable()) return INKSTONE_ROOT
  return readDataRootPointer(controlDir()) ?? defaultDataRoot()
}

function runningImage(pid: number): string | null {
  if (process.platform !== 'win32') return null
  try {
    const row = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true
    })
    const image = /^"([^"]+)","\d+"/m.exec(row)?.[1]
    return image ? image.toLowerCase() : null
  } catch {
    return null
  }
}

function abandonedMoveLock(lock: string): boolean {
  let raw: string
  try {
    raw = readFileSync(lock, 'utf8').trim()
  } catch {
    return false
  }
  let ownerPid = Number.NaN
  let ownerImage: string | undefined
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { pid?: unknown; image?: unknown }
      ownerPid = typeof parsed.pid === 'number' ? parsed.pid : Number.NaN
      ownerImage = typeof parsed.image === 'string' ? parsed.image.toLowerCase() : undefined
    } catch {
      return true
    }
  } else {
    ownerPid = Number(raw)
  }
  if (!Number.isSafeInteger(ownerPid) || ownerPid <= 0) return true
  if (ownerPid === process.pid) return false
  try {
    process.kill(ownerPid, 0)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
  const actual = runningImage(ownerPid)
  const expected = ownerImage ?? OWN_IMAGE
  return actual !== null && actual !== expected
}

export function storageMovable(): boolean {
  if (process.env.PORTABLE_EXECUTABLE_DIR?.trim() || process.env.PORTABLE_EXECUTABLE_FILE?.trim()) return false
  if (hasExplicitDataDirOverride(process.env, process.argv)) return false
  if (process.env.YAN_USER_DATA?.trim() || process.argv.some((a) => a.startsWith('--yan-user-data='))) return false
  return true
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return undefined
  }
}

export interface StorageMoveProgress {
  phase: 'scan' | 'copy' | 'verify' | 'cleanup'
  files: number
  bytes: number
  totalFiles: number
  totalBytes: number
}

const SKIP_MOVE_NAMES = new Set(['.runtime-writer', '.runtime-writer-guard'])

function linkTarget(link: string, raw: string): string {
  return resolve(dirname(link), raw.replace(/^\\\\\?\\/, ''))
}

function linkShape(root: string, link: string, raw: string): string {
  const target = linkTarget(link, raw)
  const tail = relative(root, target)
  const inside = !isAbsolute(tail) && tail !== '..' && !tail.startsWith(`..${sep}`)
  return inside ? `in:${tail.toLowerCase()}` : `out:${target.toLowerCase()}`
}

async function recreateLinks(from: string, to: string): Promise<void> {
  const walk = async (d: string, depth: number): Promise<void> => {
    for (const ent of await readdir(d, { withFileTypes: true })) {
      if (depth <= 1 && SKIP_MOVE_NAMES.has(ent.name)) continue
      const p = join(d, ent.name)
      if (ent.isDirectory()) await walk(p, depth + 1)
      else if (ent.isSymbolicLink()) {
        const target = linkTarget(p, await readlink(p))
        const tail = relative(from, target)
        const inside = !isAbsolute(tail) && tail !== '..' && !tail.startsWith(`..${sep}`)
        const mapped = inside ? join(to, tail) : target
        const dest = join(to, relative(from, p))
        const isDir = await stat(target).then((info) => info.isDirectory(), () => false)
        try {
          await symlink(mapped, dest, process.platform === 'win32' ? (isDir ? 'junction' : 'file') : undefined)
        } catch (error) {
          throw new Error(pick(`无法在新目录重建链接 ${p}：${error instanceof Error ? error.message : String(error)}`, `Could not recreate link ${p} in the new folder: ${error instanceof Error ? error.message : String(error)}`))
        }
      }
    }
  }
  await walk(from, 0)
}

async function tally(
  dir: string,
  onProgress?: (files: number, bytes: number) => void
): Promise<{ files: number; bytes: number; latestMtime: number; content: string }> {
  const entries: Array<[string, string, string]> = []
  const hash = async (file: string): Promise<string> => {
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(file)) digest.update(chunk)
    return digest.digest('hex')
  }
  let files = 0
  let bytes = 0
  let latestMtime = 0
  const walk = async (d: string, depth: number): Promise<void> => {
    for (const ent of await readdir(d, { withFileTypes: true })) {
      if (depth <= 1 && SKIP_MOVE_NAMES.has(ent.name)) continue
      const p = join(d, ent.name)
      if (ent.isDirectory()) {
        entries.push([relative(dir, p), 'directory', ''])
        await walk(p, depth + 1)
      } else if (ent.isSymbolicLink()) {
        entries.push([relative(dir, p), 'link', linkShape(dir, p, await readlink(p))])
      } else if (ent.isFile()) {
        entries.push([relative(dir, p), 'file', await hash(p)])
        const info = await stat(p)
        files++
        bytes += info.size
        if (info.mtimeMs > latestMtime) latestMtime = info.mtimeMs
        onProgress?.(files, bytes)
      }
    }
  }
  await walk(dir, 0)
  return { files, bytes, latestMtime, content: JSON.stringify(entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) }
}

async function quickFingerprint(dir: string): Promise<{ files: number; bytes: number; latestMtime: number; shape: string }> {
  const rows: string[] = []
  let files = 0
  let bytes = 0
  let latestMtime = 0
  const walk = async (d: string, depth: number): Promise<void> => {
    for (const ent of await readdir(d, { withFileTypes: true })) {
      if (depth <= 1 && SKIP_MOVE_NAMES.has(ent.name)) continue
      const p = join(d, ent.name)
      if (ent.isDirectory()) {
        rows.push(`d:${relative(dir, p)}`)
        await walk(p, depth + 1)
      } else if (ent.isFile()) {
        const info = await stat(p)
        files++
        bytes += info.size
        if (info.mtimeMs > latestMtime) latestMtime = info.mtimeMs
        rows.push(`f:${relative(dir, p)}:${info.size}:${Math.trunc(info.mtimeMs)}`)
      }
    }
  }
  await walk(dir, 0)
  rows.sort()
  return { files, bytes, latestMtime, shape: createHash('sha256').update(rows.join('\n')).digest('hex') }
}

function isJunction(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink()
  } catch {
    return false
  }
}

const SYNC_FOLDER_NAMES: Array<[RegExp, string]> = [
  [/^onedrive( - .+)?$/i, 'OneDrive'],
  [/^dropbox( \(.+\))?$/i, 'Dropbox'],
  [/^google drive$|^我的云端硬盘$|^my drive$/i, 'Google Drive'],
  [/^icloud ?drive$|^iclouddrive$/i, 'iCloud Drive'],
  [/坚果云|^nutstore/i, '坚果云'],
  [/^百度网盘同步|^baidunetdisk.*sync/i, '百度网盘'],
  [/^syncthing$|^sync$/i, 'Syncthing']
]
const SYNC_FOLDER_MARKERS: Array<[string, string]> = [['.stfolder', 'Syncthing'], ['.dropbox', 'Dropbox'], ['.nutstore', '坚果云']]

export function syncFolderService(target: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const full = resolve(target)
  for (const key of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
    const root = env[key]
    if (!root) continue
    const rel = relative(resolve(root), full)
    if (!rel || (!rel.startsWith('..') && !isAbsolute(rel))) return 'OneDrive'
  }
  let dir = full
  for (;;) {
    const name = basename(dir)
    for (const [pattern, service] of SYNC_FOLDER_NAMES) if (pattern.test(name)) return service
    for (const [marker, service] of SYNC_FOLDER_MARKERS) if (existsSync(join(dir, marker))) return service
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

function isDriveRoot(path: string): boolean {
  const resolved = resolve(path)
  return dirname(resolved) === resolved
}

function incompleteRestoreReason(dir: string): string | undefined {
  const incompleteFile = join(dir, RESTORE_INCOMPLETE_MARKER)
  const deny = (): string => pick(
    '所选目录是未完成或状态不明的恢复副本，不能作为数据目录使用',
    'The selected folder is an incomplete or unverified restore copy and cannot be used as the data folder'
  )
  let markerStat
  try {
    markerStat = lstatSync(incompleteFile)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
    return deny()
  }
  if (!markerStat.isFile()) return deny()
  let marker: { format?: unknown; error?: unknown }
  try {
    marker = JSON.parse(readFileSync(incompleteFile, 'utf8')) as { format?: unknown; error?: unknown }
  } catch {
    return deny()
  }
  if (marker?.format !== 'inkstone-restore-incomplete') return deny()
  if (typeof marker.error === 'string' && marker.error.length > 0) return deny()
  // 只有开始标记而无明确 error 时，仅当 restored.json 可读且格式完整才视为已完成恢复
  try {
    const completed = JSON.parse(readFileSync(join(dir, 'restored.json'), 'utf8')) as { format?: unknown }
    if (completed?.format === 'inkstone-restored') return undefined
  } catch {
    // 缺失、残缺或读取失败一律拒绝启用
  }
  return deny()
}

export function looksLikeInkstoneDataRoot(dir: string): boolean {
  if (!existsSync(dir)) return false
  try {
    if (!lstatSync(dir).isDirectory()) return false
  } catch {
    return false
  }
  return (
    existsSync(join(dir, 'yan', 'desktop.json')) ||
    existsSync(join(dir, 'pi-agent', 'sessions')) ||
    existsSync(join(dir, 'pi-agent', 'settings.json'))
  )
}

export function checkTarget(from: string, to: string, options: { allowExistingInkstone?: boolean } = {}): string | undefined {
  if (/^[\\/]{2}/.test(to)) return pick('不能迁移到网络共享路径，请选本机磁盘上的文件夹', 'Cannot move to a network share. Choose a folder on a local disk')
  if (isDriveRoot(to)) return pick('不能直接选磁盘根目录，请在盘内新建一个文件夹', 'Cannot use a drive root directly. Create a subfolder on the drive')
  const rel = relative(from, to)
  if (!rel || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) return pick('不能迁移到原数据目录里面', 'Cannot move into the original data folder')
  const back = relative(to, from)
  if (!back || (back !== '..' && !back.startsWith(`..${sep}`) && !isAbsolute(back))) return pick('不能迁移到包含原数据目录的文件夹', 'Cannot move into a folder that contains the original data folder')
  try {
    if (existsSync(to) && readdirSync(to).length > 0) {
      if (options.allowExistingInkstone && looksLikeInkstoneDataRoot(to)) return incompleteRestoreReason(to)
      return targetNotEmpty(to)
    }
  } catch {
    return pick('无法读取目标文件夹（可能没有访问权限）', 'Cannot read the target folder (access may be denied)')
  }
  return undefined
}

function targetNotEmpty(to: string): string {
  return pick(`目标目录 ${to} 不是空文件夹，已有内容已保留。请另选一个空文件夹或新建一个。`, `The destination ${to} is not empty. Its existing contents were kept. Choose a different empty folder or create one.`)
}

function entry(path: string) {
  try {
    return lstatSync(path, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

function directoryId(path: string): string | undefined {
  const info = entry(path)
  if (info?.isDirectory() && !info.isSymbolicLink() && info.ino !== 0n) return `${info.dev}:${info.ino}`
  return undefined
}

function canonicalPath(path: string): string {
  if (entry(path)) return realpathSync.native(path)
  const parent = dirname(path)
  if (parent === path) return realpathSync.native(path)
  return join(canonicalPath(parent), basename(path))
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return !rel || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function overlaps(a: string, b: string): boolean {
  return inside(a, b) || inside(b, a)
}

const LOCKED_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])

function lockedSource(error: unknown, from: string): error is NodeJS.ErrnoException {
  const e = error as NodeJS.ErrnoException | undefined
  return !!e && LOCKED_CODES.has(e.code ?? '') && typeof e.path === 'string' && inside(from, resolve(e.path))
}

function lockedMessage(from: string, error: NodeJS.ErrnoException): string {
  return pick(
    `原数据目录正被其他程序占用（${error.code}），迁移已取消，数据仍在原位置：${from}\n请关闭仍在使用这个目录的程序（例如另一个砚、打开着该目录的终端或编辑器），然后重试。`,
    `The original data folder is in use by another program (${error.code}). The move was canceled and your data is still at: ${from}\nClose any program still using this folder (for example another Inkstone window, or a terminal or editor opened there), then try again.`
  )
}

const backupPrefix = (from: string): string => `${basename(from)}.迁移前备份-`
const SWITCH_BACKUP_SUFFIX = /^\d{13}-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function backupSuffix(from: string, name: string): string | undefined {
  const prefix = backupPrefix(from)
  return name.toLowerCase().startsWith(prefix.toLowerCase()) ? name.slice(prefix.length) : undefined
}

function backupPaths(from: string): string[] {
  const parent = dirname(from)
  if (!entry(parent)) return []
  return readdirSync(parent).sort().reverse().flatMap((name) => {
    const suffix = backupSuffix(from, name)
    if (!suffix || (!/^\d{13}$/.test(suffix) && !SWITCH_BACKUP_SUFFIX.test(suffix))) return []
    const path = join(parent, name)
    const info = entry(path)
    return info?.isDirectory() && !info.isSymbolicLink() ? [path] : []
  })
}

function findBackup(from: string, active?: string): string | undefined {
  try {
    return backupPaths(from).find((path) => !active || !overlaps(realpathSync.native(path), active))
  } catch {
    return undefined
  }
}

interface StorageSwitch {
  version: 1
  from: string
  parent: string
  to: string
  backup: string
  sourceId: string
  targetId: string
  digest: string
}

function switchBlocked(from: string, detail: string): Error {
  return new Error(pick(
    `无法确认数据迁移状态，已阻止启动。请保留原目录、迁移前备份和目标数据，不要覆盖或删除任何一份。\n原位置：${from}\n${detail}`,
    `Inkstone cannot verify the data move and will not start. Keep the original folder, backup and destination; do not overwrite or delete any copy.\nOriginal location: ${from}\n${detail}`
  ))
}

function validateTargetLocation(from: string, to: string): boolean {
  if (!isAbsolute(to) || /^[\\/]{2}/.test(to) || to !== resolve(to) || isDriveRoot(to)) return false
  const actual = canonicalPath(to)
  const original = existsSync(dirname(from)) ? join(realpathSync.native(dirname(from)), basename(from)) : resolve(from)
  const control = canonicalPath(resolve(controlDir()))
  return !relative(actual, to) && !overlaps(original, actual) && !overlaps(control, actual) &&
    !isBackupLocation(original, actual)
}

function isBackupLocation(from: string, to: string): boolean {
  const rel = relative(dirname(from), to)
  return rel.split(sep)[0].toLowerCase().startsWith(backupPrefix(from).toLowerCase())
}

const contentDigest = (content: string): string => createHash('sha256').update(content).digest('hex')

function expectSwitched(move: StorageSwitch): void {
  if (!entry(move.from)?.isSymbolicLink() || relative(realpathSync.native(move.from), move.to) ||
    directoryId(move.to) !== move.targetId || directoryId(move.backup) !== move.sourceId) {
    throw switchBlocked(move.from, `${move.backup}\n${move.to}\n${SWITCH_FILE()}`)
  }
}

async function recoverLegacySwitch(): Promise<StorageMoveResult> {
  const record = entry(SWITCH_FILE())?.isFile() ? readJson<Partial<StorageSwitch>>(SWITCH_FILE()) : undefined
  const from = typeof record?.from === 'string' ? record.from : defaultDataRoot()
  if (!record || record.version !== 1 || !isAbsolute(from) || record.parent !== realpathSync.native(dirname(from)) ||
    typeof record.backup !== 'string' || dirname(record.backup) !== dirname(from) ||
    !SWITCH_BACKUP_SUFFIX.test(backupSuffix(from, basename(record.backup)) ?? '') ||
    typeof record.to !== 'string' || !isAbsolute(record.to) ||
    typeof record.sourceId !== 'string' || typeof record.targetId !== 'string' || record.sourceId === record.targetId ||
    typeof record.digest !== 'string' || !/^[\da-f]{64}$/.test(record.digest)) {
    throw switchBlocked(from, SWITCH_FILE())
  }
  const move = record as StorageSwitch
  const fail = (): Error => switchBlocked(from, `${move.backup}\n${move.to}\n${SWITCH_FILE()}`)
  if (!entry(move.backup) && directoryId(from) === move.sourceId) {
    rmSync(SWITCH_FILE())
    return saveMoveResult(from, move.to, { ok: false, error: pick('迁移在切换前中断，仍使用原目录。目标副本已保留。', 'The move stopped before switching. The original folder is still in use, and the destination copy was kept.') })
  }
  const intactPaths = (): boolean => move.parent === realpathSync.native(dirname(from)) && validateTargetLocation(from, move.to) &&
    directoryId(move.backup) === move.sourceId && directoryId(move.to) === move.targetId
  if (!intactPaths()) throw fail()
  if (entry(from)) expectSwitched(move)
  const copies = await Promise.all([tally(move.backup), tally(move.to)])
  if (copies.some(({ content }) => contentDigest(content) !== move.digest) || !intactPaths()) throw fail()
  if (!entry(from)) symlinkSync(move.to, from, 'junction')
  expectSwitched(move)
  const result = saveMoveResult(from, move.to, { ok: true, leftover: move.backup })
  rmSync(SWITCH_FILE())
  return result
}

async function checkDiskSpace(from: string, to: string): Promise<string | undefined> {
  try {
    const need = await storageSize(from)
    let probe = to
    while (!existsSync(probe)) {
      const parent = dirname(probe)
      if (parent === probe) break
      probe = parent
    }
    const fsInfo = await statfs(probe)
    const free = Number(fsInfo.bavail) * Number(fsInfo.bsize)
    if (free < need * 1.1) {
      return pick(
        `目标磁盘空间不足：需要约 ${(need / 1024 ** 3).toFixed(1)} GB，可用 ${(free / 1024 ** 3).toFixed(1)} GB`,
        `Not enough disk space on the target: about ${(need / 1024 ** 3).toFixed(1)} GB needed, ${(free / 1024 ** 3).toFixed(1)} GB available`
      )
    }
  } catch {
  }
  return undefined
}

export function assertStorageStartupSafe(): void {
  if (!storageMovable()) return
  const active = activeDataRoot()
  if (entry(SWITCH_FILE())) throw switchBlocked(active, SWITCH_FILE())
  const info = entry(active)
  if (info?.isSymbolicLink()) {
    if (!existsSync(active) || !directoryId(realpathSync.native(active))) throw switchBlocked(active, active)
  } else if (info && !info.isDirectory()) {
    throw switchBlocked(active, active)
  }
}

function readPendingMove(): { target: string; mode?: 'attach' | 'move' } | undefined {
  const file = PENDING_FILE()
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  try {
    const pending = JSON.parse(text) as { target?: unknown; mode?: unknown }
    if (typeof pending?.target === 'string' && isAbsolute(pending.target) && !pending.target.includes('\0') &&
        (pending.mode === undefined || pending.mode === 'move' || pending.mode === 'attach')) {
      return { target: pending.target, mode: pending.mode }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  renameSync(file, `${file}.corrupt-${randomUUID()}`)
  return undefined
}

export function hasPendingStorageMove(): boolean {
  return storageMovable() && (!!entry(SWITCH_FILE()) || !!readPendingMove())
}

function saveMoveResult(from: string, to: string, result: Omit<StorageMoveResult, 'at' | 'from' | 'to'>): StorageMoveResult {
  const value: StorageMoveResult = { ...result, at: Date.now(), from, to }
  appLog(value.ok ? 'info' : 'error', 'storage-move', `result ${JSON.stringify(value)}`)
  try {
    mkdirSync(controlDir(), { recursive: true })
    writeFileSync(RESULT_FILE(), JSON.stringify(value, null, 2))
  } catch {
  }
  return value
}

export async function runPendingStorageMove(onProgress?: (progress: StorageMoveProgress) => void): Promise<StorageMoveResult | undefined> {
  if (!hasPendingStorageMove()) return undefined
  mkdirSync(controlDir(), { recursive: true })
  if (abandonedMoveLock(LOCK_FILE())) rmSync(LOCK_FILE(), { force: true })
  writeFileSync(LOCK_FILE(), JSON.stringify({ pid: process.pid, image: OWN_IMAGE }), { flag: 'wx' })
  try {
    if (entry(SWITCH_FILE())) return await recoverLegacySwitch()
    assertStorageStartupSafe()
    const pending = readPendingMove()
    if (!pending) return undefined
    const from = activeDataRoot()
    const to = resolve(pending.target)
    appLog('info', 'storage-move', `start mode=${pending.mode === 'attach' ? 'attach' : 'move'} from=${from} to=${to}`)
    rmSync(PENDING_FILE())
    return pending.mode === 'attach' ? await attachExistingRoot(from, to) : await copyAndSwitch(from, to, onProgress)
  } finally {
    rmSync(LOCK_FILE(), { force: true })
  }
}

async function attachExistingRoot(from: string, to: string): Promise<StorageMoveResult> {
  const incomplete = incompleteRestoreReason(to)
  if (incomplete) {
    return saveMoveResult(from, to, { ok: false, mode: 'attach', error: incomplete })
  }
  if (!looksLikeInkstoneDataRoot(to)) {
    return saveMoveResult(from, to, {
      ok: false,
      mode: 'attach',
      error: pick('所选目录不是有效的砚数据目录（缺少 yan/desktop.json 或 pi-agent/sessions）', 'The selected folder is not a valid Inkstone data folder (missing yan/desktop.json or pi-agent/sessions)')
    })
  }
  const defaultRoot = defaultDataRoot()
  if (resolve(to).toLowerCase() === resolve(defaultRoot).toLowerCase()) clearDataRootPointer(controlDir())
  else writeDataRootPointer(to, controlDir())
  return saveMoveResult(from, to, { ok: true, mode: 'attach' })
}

async function copyAndSwitch(from: string, to: string, onProgress?: (progress: StorageMoveProgress) => void): Promise<StorageMoveResult> {
  let copyStarted = false
  const write = (r: Omit<StorageMoveResult, 'at' | 'from' | 'to'>): StorageMoveResult => {
    const retained = !r.ok && copyStarted
      ? pick(` 目标目录 ${to} 的内容已保留；重试请选另一个空文件夹。`, ` Contents at ${to} were left in place. Choose a different empty folder to retry.`)
      : ''
    return saveMoveResult(from, to, { ...r, mode: 'move', ...(retained ? { error: `${r.error ?? ''}${retained}` } : {}) })
  }
  try {
    if (!existsSync(from) || !lstatSync(from).isDirectory()) {
      return write({ ok: false, error: pick('原数据目录不存在或不是普通目录', 'The original data folder is missing or is not a regular directory') })
    }
    const bad = checkTarget(from, to)
    if (bad) return write({ ok: false, error: bad })
    const badLocation = pick('无法确认目标是独立的普通文件夹，请另选位置', 'Cannot verify that the destination is a separate regular folder. Choose a different location.')
    if (!validateTargetLocation(from, to)) return write({ ok: false, error: badLocation })
    const noSpace = await checkDiskSpace(from, to)
    if (noSpace) return write({ ok: false, error: noSpace })

    const progress: StorageMoveProgress = { phase: 'scan', files: 0, bytes: 0, totalFiles: 0, totalBytes: 0 }
    const report = (patch: Partial<StorageMoveProgress>): void => {
      Object.assign(progress, patch)
      onProgress?.({ ...progress })
    }
    report({})
    const before = await tally(from)
    const beforeQuick = await quickFingerprint(from)
    report({ phase: 'copy', totalFiles: before.files, totalBytes: before.bytes })
    mkdirSync(to, { recursive: true })
    if (!validateTargetLocation(from, to)) return write({ ok: false, error: badLocation })
    if (readdirSync(to).length) return write({ ok: false, error: targetNotEmpty(to) })
    copyStarted = true
    for (const name of await readdir(from)) {
      if (SKIP_MOVE_NAMES.has(name)) continue
      const srcPath = join(from, name)
      const info = await lstat(srcPath).catch(() => null)
      if (!info || info.isSymbolicLink()) continue
      await cp(srcPath, join(to, name), {
        recursive: true,
        preserveTimestamps: true,
        errorOnExist: true,
        force: false,
        filter: async (source) => {
          const item = await lstat(source).catch(() => null)
          if (!item || item.isSymbolicLink()) return false
          if (SKIP_MOVE_NAMES.has(basename(source))) return false
          if (item.isFile()) report({ files: progress.files + 1, bytes: progress.bytes + item.size })
          return true
        }
      })
    }
    await recreateLinks(from, to)
    report({ phase: 'verify', files: 0, bytes: 0 })
    const [afterQuick, after] = await Promise.all([
      quickFingerprint(from),
      tally(to, (files, bytes) => report({ files, bytes }))
    ])
    if (afterQuick.shape !== beforeQuick.shape || afterQuick.files !== beforeQuick.files || afterQuick.bytes !== beforeQuick.bytes || afterQuick.latestMtime !== beforeQuick.latestMtime) {
      return write({ ok: false, error: pick('迁移期间原目录仍在被写入（可能还有别的砚在运行），未切换数据目录', 'The original data folder was still being written during the move (another Inkstone may be running). The data location was not switched.') })
    }
    if (after.content !== before.content) {
      return write({ ok: false, error: pick(`复制核对不一致（${before.files} → ${after.files} 个文件），未切换数据目录`, `Copy check mismatch (${before.files} → ${after.files} files). The data location was not switched.`) })
    }

    report({ phase: 'cleanup' })
    const hasSplitLayout = existsSync(join(to, 'yan')) || existsSync(join(to, 'pi-agent'))
    if (hasSplitLayout) {
      await rebaseDataRoot({
        oldRoots: {
          sessions: [join(from, 'pi-agent', 'sessions')],
          yan: [join(from, 'yan')],
          piAgent: [join(from, 'pi-agent')]
        },
        newRoots: {
          sessions: join(to, 'pi-agent', 'sessions'),
          yan: join(to, 'yan'),
          piAgent: join(to, 'pi-agent')
        }
      })
    }

    const defaultRoot = defaultDataRoot()
    if (resolve(to).toLowerCase() === resolve(defaultRoot).toLowerCase()) {
      clearDataRootPointer(controlDir())
    } else {
      writeDataRootPointer(to, controlDir())
    }

    // Rename old folder to backup only if on same parent isn't locked; otherwise keep old folder in place as leftover backup
    let leftover = from
    const backup = join(dirname(from), `${backupPrefix(from)}${Date.now()}-${randomUUID()}`)
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          renameSync(from, backup)
          leftover = backup
          break
        } catch (error) {
          appLog('warn', 'storage-move', `rename old folder to backup failed attempt=${attempt}\n${errorDetail(error)}`)
          if (!lockedSource(error, from) || attempt >= 2) break
          await delay(300)
        }
      }
    } catch {
    }
    return write({ ok: true, leftover })
  } catch (error) {
    appLog('error', 'storage-move', `copy-and-switch failed\n${errorDetail(error)}`)
    if (lockedSource(error, from)) return write({ ok: false, error: lockedMessage(from, error) })
    return write({ ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}

export function storageInfo(): StorageInfo {
  const agentDir = activeDataRoot()
  let realDir = agentDir
  try {
    realDir = realpathSync.native(agentDir)
  } catch {
  }
  const defaultRoot = defaultDataRoot()
  const relocated = isJunction(agentDir) || resolve(realDir).toLowerCase() !== resolve(defaultRoot).toLowerCase()
  const lastResult = readJson<StorageMoveResult>(RESULT_FILE())
  const candidateLeftover =
    lastResult?.ok && lastResult.leftover && existsSync(lastResult.leftover) && !overlaps(resolve(lastResult.leftover), resolve(realDir))
      ? resolve(lastResult.leftover)
      : undefined
  const oldCopy = candidateLeftover ?? (relocated && !entry(SWITCH_FILE()) && existsSync(agentDir) ? findBackup(defaultRoot, realDir) : undefined)
  return {
    agentDir,
    realDir,
    relocated,
    ...(existsSync(agentDir) ? {} : { strandedBackup: findBackup(defaultRoot) }),
    ...(oldCopy ? { oldCopy } : {}),
    movable: storageMovable(),
    pendingTarget: readPendingMove()?.target,
    lastResult
  }
}

export async function trashOldStorageCopy(path: string, trash: (path: string) => Promise<void>): Promise<{ ok: boolean; error?: string }> {
  const info = storageInfo()
  if (!info.oldCopy || !path || relative(info.oldCopy, resolve(path))) {
    return { ok: false, error: pick('这不是迁移前的旧数据目录', 'This is not the pre-move data folder') }
  }
  try {
    if (!directoryId(info.oldCopy) || overlaps(realpathSync.native(info.oldCopy), realpathSync.native(info.realDir))) {
      return { ok: false, error: pick('无法确认这是独立的旧数据目录，已拒绝处理', 'Cannot verify that this is a separate old data folder; refused') }
    }
    await trash(info.oldCopy)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function storageSize(dir: string): Promise<number> {
  let bytes = 0
  const walk = async (d: string): Promise<void> => {
    let ents
    try {
      ents = await readdir(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of ents) {
      const p = join(d, ent.name)
      if (ent.isDirectory()) await walk(p)
      else if (ent.isFile()) bytes += (await stat(p).catch(() => ({ size: 0 }))).size
    }
  }
  await walk(dir)
  return bytes
}

export async function scheduleStorageMove(
  target: string,
  options: { mode?: 'move' | 'attach' } = {}
): Promise<{ ok: boolean; error?: string }> {
  if (!storageMovable()) return { ok: false, error: pick('便携版或测试环境的数据位置由启动方式决定，不能在这里迁移', 'The data location of portable or test builds is set by how they start. It cannot be moved here') }
  const from = activeDataRoot()
  if (!target || !isAbsolute(target)) return { ok: false, error: pick('请选择一个完整的文件夹路径', 'Choose a full folder path') }
  const to = resolve(target)
  const mode = options.mode ?? (existsSync(to) && readdirSync(to).length > 0 && looksLikeInkstoneDataRoot(to) ? 'attach' : 'move')
  const bad = checkTarget(from, to, { allowExistingInkstone: mode === 'attach' })
  if (bad) return { ok: false, error: bad }
  if (mode === 'attach') {
    const incomplete = incompleteRestoreReason(to)
    if (incomplete) return { ok: false, error: incomplete }
    if (!looksLikeInkstoneDataRoot(to)) {
      return { ok: false, error: pick('所选目录不是有效的砚数据目录', 'The selected folder is not a valid Inkstone data folder') }
    }
  }
  if (mode === 'move') {
    const noSpace = await checkDiskSpace(from, to)
    if (noSpace) return { ok: false, error: noSpace }
  }
  mkdirSync(controlDir(), { recursive: true })
  writeFileSync(PENDING_FILE(), JSON.stringify({ target: to, mode, at: Date.now() }, null, 2))
  return { ok: true }
}

export function cancelStorageMove(): void {
  rmSync(PENDING_FILE(), { force: true })
}
