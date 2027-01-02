import { createHash, randomUUID } from 'node:crypto'
import { appendFile, lstat, mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { atomicWriteFile } from './atomic-write'
import type { CheckpointChange, CheckpointKept } from '../shared/checkpoints'

// 被 Git 忽略的文件不进检查点，只能靠写文件工具前后各记的一笔来撤销。
// 记录放在检查点旁边，跟着检查点一起过期。

/** 内容的 sha256；null 是当时没有这个文件；UNKNOWN 是读不到或太大 */
export type FileState = string | null
export const UNKNOWN = '?'
/** 和检查点的单文件上限一致 */
const MAX_BYTES = 20 * 1024 * 1024

/** 用户自己在砚的编辑器里保存的，记账时当成一个单独的会话 */
export const USER_SESSION = 'user:editor'

export interface FileEdit {
  session: string
  at: number
  path: string
  before: FileState
  after: FileState
  /** 同时开始的几次写，彼此的先后对不上，合成一次看 */
  group?: string
  /** 这一笔是哪次回退写下的；撤销那次回退时反过来做 */
  restore?: string
  /** 改之前的内容在存档里的编号，用来和存档里的那一份比 */
  oid?: string | null
  /** 跑命令期间变的文件：命令从这时开始，到 at 结束。只知道动过，不知道内容 */
  from?: number
  /** 改之前能直接执行，重建时要还原 */
  exec?: true
}

export interface FileSide {
  exists: boolean
  bytes?: Buffer
  /** 读晚了，不能当成改之前的内容 */
  late?: boolean
}

export interface EditChange extends CheckpointChange {
  from: FileState
  to: FileState
  /** 重建出来的文件要不要能直接执行 */
  exec?: boolean
}

export interface EditPlan {
  changes: EditChange[]
  kept: CheckpointKept[]
}

export const NO_EDITS: EditPlan = { changes: [], kept: [] }

const queues = new Map<string, Promise<unknown>>()

function queued<T>(dir: string, task: () => Promise<T>): Promise<T> {
  const next = (queues.get(dir) ?? Promise.resolve()).catch(() => undefined).then(task)
  queues.set(dir, next)
  void next.finally(() => { if (queues.get(dir) === next) queues.delete(dir) }).catch(() => undefined)
  return next
}

const ledger = (dir: string): string => join(dir, 'edits.jsonl')
const blobPath = (dir: string, hash: string): string => join(dir, 'edits', hash)
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
export const gitOid = (bytes: Buffer): string => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
export const pathKey = (path: string): string => process.platform === 'win32' ? path.toLowerCase() : path

function stateOf(side: FileSide): FileState {
  if (!side.exists) return null
  return side.bytes && !side.late ? sha256(side.bytes) : UNKNOWN
}

export async function saveBlob(dir: string, bytes: Buffer): Promise<string> {
  const hash = sha256(bytes)
  if (await readBlob(dir, hash)) return hash
  await mkdir(join(dir, 'edits'), { recursive: true })
  // 写完整了再改成正式的名字：磁盘满、中途被关掉留下的半份不能当成存好了
  const temp = `${blobPath(dir, hash)}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
    await rename(temp, blobPath(dir, hash))
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
  return hash
}

async function readBlob(dir: string, hash: string): Promise<Buffer | null> {
  const bytes = await readFile(blobPath(dir, hash)).catch(() => null)
  return bytes && sha256(bytes) === hash ? bytes : null
}

// 换行放在前面：上一条没写完也不会连累这一条
const lines = (edits: readonly FileEdit[]): string => edits.map((edit) => `\n${JSON.stringify(edit)}`).join('')

async function append(dir: string, edits: FileEdit[]): Promise<void> {
  if (edits.length) await appendFile(ledger(dir), lines(edits), { mode: 0o600 })
}

async function readAll(dir: string): Promise<FileEdit[]> {
  const text = await readFile(ledger(dir), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  return text.split('\n').flatMap((line) => {
    try {
      const edit = JSON.parse(line) as FileEdit
      return typeof edit?.path === 'string' && typeof edit.session === 'string' && typeof edit.at === 'number' ? [edit] : []
    } catch {
      return []
    }
  })
}

export function readFileEdits(dir: string): Promise<FileEdit[]> {
  return queued(dir, () => readAll(dir))
}

/** 只有检查点存不到的文件才留改之前的内容，其余只记指纹 */
export function appendFileEdit(dir: string, edit: Omit<FileEdit, 'before' | 'after'>, before: FileSide, after: FileSide, unarchived: () => Promise<boolean>): Promise<void> {
  const from = stateOf(before)
  const to = stateOf(after)
  if (from === to && from !== UNKNOWN) return Promise.resolve()
  return queued(dir, async () => {
    if (before.bytes && from !== UNKNOWN && (await unarchived())) await saveBlob(dir, before.bytes)
    const oid = !before.exists ? null : before.bytes && from !== UNKNOWN ? gitOid(before.bytes) : undefined
    await append(dir, [{ ...edit, before: from, after: to, oid }])
  })
}

export function appendCommandEdits(dir: string, edit: Pick<FileEdit, 'session' | 'at' | 'from'>, paths: readonly string[]): Promise<void> {
  return queued(dir, () => append(dir, paths.map((path) => ({ ...edit, path, before: UNKNOWN, after: UNKNOWN }))))
}

export interface DiskFile {
  state: FileState
  bytes?: Buffer
  link?: boolean
  exec?: boolean
  /** 这个名字现在是个文件夹 */
  dir?: boolean
}

function lstatIfPresent(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  })
}

/** 逐级看，遇到链接就停：不能顺着链接写到项目外面 */
export async function onDisk(cwd: string, path: string): Promise<DiskFile> {
  const parts = path.split('/')
  let target = cwd
  let exec = false
  for (const [i, part] of parts.entries()) {
    target = join(target, part)
    const info = await lstatIfPresent(target)
    if (!info) return { state: null }
    if (info.isSymbolicLink()) return { state: UNKNOWN, link: true }
    if (i < parts.length - 1) continue
    if (info.isDirectory()) return { state: UNKNOWN, dir: true }
    if (!info.isFile() || info.size > MAX_BYTES) return { state: UNKNOWN }
    exec = (info.mode & 0o100) !== 0
  }
  const bytes = await readFile(target)
  return { state: sha256(bytes), bytes, exec }
}

/** 文件夹里剩下的是不是都在要删的里面：删完它就空出来了，能放回同名的文件 */
export async function willBeEmpty(cwd: string, path: string, removed: ReadonlySet<string>): Promise<boolean> {
  for (const entry of await readdir(join(cwd, path), { withFileTypes: true })) {
    const child = `${path}/${entry.name}`
    if (entry.isDirectory() ? !(await willBeEmpty(cwd, child, removed)) : !removed.has(pathKey(child))) return false
  }
  return true
}

interface EditSpan {
  before: FileState
  after: FileState
}

/** 把同一个文件的几次写接起来；中间有别人动过就接不上 */
export function joinEdits(edits: readonly FileEdit[]): EditSpan | 'changed' | 'unsaved' {
  if (!edits.length) return 'unsaved'
  const spans: EditSpan[] = []
  for (let i = 0; i < edits.length;) {
    const { group } = edits[i]
    let end = i + 1
    while (group && edits[end]?.group === group) end += 1
    const batch = edits.slice(i, end)
    const { after } = batch[batch.length - 1]
    const afters = new Set(batch.map((edit) => edit.after))
    const starts = [...new Set(batch.map((edit) => edit.before))].filter((state) => state !== UNKNOWN)
    const first = starts.length > 1 ? starts.filter((state) => !afters.has(state)) : starts
    if (!starts.length || after === UNKNOWN) return 'unsaved'
    if (first.length !== 1) return 'changed'
    spans.push({ before: first[0], after })
    i = end
  }
  for (let i = 1; i < spans.length; i += 1) if (spans[i].before !== spans[i - 1].after) return 'changed'
  return { before: spans[0].before, after: spans[spans.length - 1].after }
}

export interface EditPlanInput {
  dir: string
  cwd: string
  edits: readonly FileEdit[]
  /** 只撤这一轮：此刻起的写算后面几轮的 */
  until?: number
  /** 检查点自己管得到的文件 */
  archived: (path: string) => boolean
  /** 界面上列给用户看的文件；没有记录的也要说清楚 */
  shown?: readonly string[]
  /** 别的会话也写过的文件 */
  others?: (path: string) => boolean
}

export async function planFileEdits({ dir, cwd, edits, until = Infinity, archived, shown = [], others = () => false }: EditPlanInput): Promise<EditPlan> {
  const byPath = new Map<string, { path: string; edits: FileEdit[] }>()
  for (const path of shown) if (!archived(path)) byPath.set(pathKey(path), { path, edits: [] })
  for (const edit of edits) {
    if (archived(edit.path)) continue
    const key = pathKey(edit.path)
    const entry = byPath.get(key) ?? { path: edit.path, edits: [] }
    entry.edits.push(edit)
    byPath.set(key, entry)
  }
  const changes: EditChange[] = []
  const kept: CheckpointKept[] = []
  const blocked: EditChange[] = []
  for (const { path, edits: steps } of byPath.values()) {
    const now = await onDisk(cwd, path).catch((): DiskFile => ({ state: UNKNOWN }))
    const mine = steps.filter((edit) => edit.at < until)
    const span = joinEdits(mine)
    const origin = typeof span === 'object' ? span.before : steps.length ? steps[0].before : null
    if (now.state === origin && origin !== UNKNOWN) continue
    const reason = ((): CheckpointKept['reason'] | null => {
      if (now.link) return 'link'
      if (!steps.length) return 'unsaved'
      if (!mine.length) return 'later'
      if (span === 'unsaved') return span
      if (span !== 'changed' && (now.state === span.after || (now.dir && span.after === null && span.before !== null))) return null
      return mine.length < steps.length ? 'later' : others(path) ? 'other' : 'changed'
    })()
    if (reason) {
      kept.push({ path, reason })
      continue
    }
    const { before: to, after: from } = span as EditSpan
    if (to !== null && !(await readBlob(dir, to))) {
      kept.push({ path, reason: 'unsaved' })
      continue
    }
    ;(now.dir ? blocked : changes).push({ path, status: to === null ? 'A' : from === null ? 'D' : 'M', from, to, ...(mine[0].exec ? { exec: true } : {}) })
  }
  const removed = new Set(changes.filter((change) => change.to === null).map((change) => pathKey(change.path)))
  for (const change of blocked) {
    if (await willBeEmpty(cwd, change.path, removed).catch(() => false)) changes.push(change)
    else kept.push({ path: change.path, reason: 'changed' })
  }
  const byName = (a: { path: string }, b: { path: string }): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return { changes: changes.sort(byName), kept: kept.sort(byName) }
}

/** 动文件之前先把现在的内容存下，撤销这次回退时要用 */
export async function saveForUndo(dir: string, cwd: string, changes: readonly EditChange[]): Promise<void> {
  for (const change of changes) {
    if (change.from === null) continue
    const now = await onDisk(cwd, change.path)
    if (now.bytes && now.state === change.from) await saveBlob(dir, now.bytes)
  }
}

async function dropEmptyParents(cwd: string, path: string): Promise<void> {
  for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
    if (!(await rmdir(join(cwd, path.slice(0, end))).then(() => true, () => false))) return
  }
}

async function applyChange(dir: string, cwd: string, change: EditChange): Promise<CheckpointKept['reason'] | null> {
  try {
    const now = await onDisk(cwd, change.path)
    if (now.link) return 'link'
    if (now.state !== change.from) return 'changed'
    const target = join(cwd, change.path)
    if (change.to === null) {
      await rm(target)
      await dropEmptyParents(cwd, change.path)
      return null
    }
    const bytes = await readBlob(dir, change.to)
    if (!bytes) return 'unsaved'
    if (change.from === null) await mkdir(dirname(target), { recursive: true })
    try {
      await writeFile(target, bytes, change.from === null ? { flag: 'wx', mode: change.exec ? 0o777 : 0o666 } : undefined)
    } catch (error) {
      // 写到一半失败（多半是磁盘满了）：放回原样，不留半截内容
      if (now.bytes) await writeFile(target, now.bytes)
      else if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await rm(target, { force: true })
      throw error
    }
    return null
  } catch (error) {
    console.warn('[checkpoints] could not roll back a file: ', error instanceof Error ? error.message : error)
    return 'failed'
  }
}

export async function applyFileEdits(dir: string, cwd: string, changes: readonly EditChange[], owner: { session: string; restore: string }): Promise<{ applied: number; kept: CheckpointKept[] }> {
  if (!changes.length) return { applied: 0, kept: [] }
  // 先记下再动手：中途出错也能撤销已经动过的，没动成的撤销时看现状就会跳过
  const at = Date.now()
  const runnable = new Set<string>()
  for (const { path } of changes) if (process.platform !== 'win32' && (await onDisk(cwd, path).catch(() => null))?.exec) runnable.add(path)
  await queued(dir, () => append(dir, changes.map(({ path, from, to }) => ({ ...owner, at, path, before: from, after: to, ...(runnable.has(path) ? { exec: true as const } : {}) }))))
  const kept: CheckpointKept[] = []
  // 先删后写：文件和文件夹同名互换时，要等位置空出来
  for (const change of [...changes].sort((a, b) => Number(a.to !== null) - Number(b.to !== null))) {
    const reason = await applyChange(dir, cwd, change)
    if (reason) kept.push({ path: change.path, reason })
  }
  return { applied: changes.length - kept.length, kept }
}

export function pruneFileEdits(dir: string, oldest: number): Promise<void> {
  return queued(dir, async () => {
    const all = await readAll(dir)
    const alive = all.filter((edit) => edit.at >= oldest)
    if (alive.length !== all.length) await atomicWriteFile(ledger(dir), lines(alive), { mode: 0o600 })
    const used = new Set(alive.flatMap((edit) => [edit.before, edit.after]))
    for (const name of await readdir(join(dir, 'edits')).catch(() => [])) {
      if (!used.has(name)) await rm(blobPath(dir, name), { force: true })
    }
  })
}
