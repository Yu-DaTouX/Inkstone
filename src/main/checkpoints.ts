import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { PI_AGENT_DIR, YAN_DIR } from './paths'
import { atomicWriteFile } from './atomic-write'
import { gitRun } from './git-service'
import { createGitDeadline, type GitDeadline } from './git-run-policy'
import { NO_EDITS, appendCommandEdits, appendFileEdit, applyFileEdits, pathKey, planFileEdits, pruneFileEdits, readFileEdits, saveForUndo, type EditPlan } from './file-edits'
import { workSince } from './workspace-activity'
import type { FileSides } from './snapshots'
import {
  textFingerprint,
  type CheckpointChange,
  type CheckpointKept,
  type CheckpointPreview,
  type CheckpointRecord,
  type CheckpointRestoreResult,
  type SessionChangeFile,
  type SessionChanges,
  type SessionFileDiff,
  type SessionFileRevert,
  type WorkspaceFit
} from '../shared/checkpoints'
import { agentText } from '../shared/session-message'
import { pick } from '../shared/ui-lang'

const ROOT = join(YAN_DIR, 'checkpoints')
const KEEP_MS = 30 * 24 * 60 * 60 * 1000
const MAX_RECORDS = 400
const MAX_FILES = 30_000
const MAX_LISTED_CHANGES = 200
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
const STALE_TEMP_MS = 10 * 60 * 1000
const LOCK_EVIDENCE_SLACK_MS = 1_000
const LAST_WRITES_MS = 10 * 60_000
const ATTRIBUTE_OVERRIDES = '* -text -filter -ident -working-tree-encoding\n'
const STAT_BATCH = 64
/** 嵌套的 Git 仓库在存档里只有一个提交号 */
export const NESTED_REPO = '160000'
const MAX_ENDS = 4
const ASSESS_TIMEOUT_MS = 8_000
const EXTRA_EXCLUDES = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.gradle/', '.next/', '.cache/', '.turbo/']

/** 一轮结束时的样子。和开头那份比，就知道这一轮动了哪些文件 */
interface TurnEnd {
  at: number
  /** 存完的时刻：从 at 到这时别的会话写的，也可能已经在里面 */
  done?: number
  sha: string
  /** 这一轮期间别的会话也在同一个文件夹里跑过，差别不一定都是这一轮的 */
  shared?: true
  /** 跑过命令：没有写文件记录的改动也可能是这一轮的 */
  commands?: true
}

export interface StoredRecord extends CheckpointRecord {
  sha: string
  /** 开始存的时刻：大项目要存几秒，从这时到 at 别的会话写的，可能没赶上 */
  since?: number
  /** 存档时项目里有 .git：之后 .git 没了要告诉用户，存档里没有它 */
  gitDir?: boolean
  /** 存档时因为超过单文件上限没存进去的大文件（最多记 20 个） */
  oversized?: string[]
  /** 完整的遗漏路径（含忽略的目录）；旧索引只有截断的 oversized，不能据此断言文件是新增的。 */
  unarchived?: string[]
  /** 忽略目录中经回退预检确认可写入的具体路径，撤销时不能放行整个目录。 */
  restorePaths?: string[]
  partial?: boolean
  /** 自动继续、子代理后来才跑完，都会再存一份 */
  ends?: TurnEnd[]
  /** 只撤一轮的那次回退：没有存整个项目，撤回来时只把动过的文件放回去 */
  turnOnly?: true
}

interface SnapshotTree {
  tree: string
  oversized: string[]
  /** 大文件以外没存进去的：还没有任何提交的嵌套仓库、当时读不了的文件 */
  missed?: string[]
  /** 存成一个提交号的嵌套仓库 */
  nested: string[]
  partial: boolean
  fileCount: number
  totalBytes: number
  ignored?: { ok: boolean; stdout: string }
}

export interface Index {
  version: 1
  cwd: string
  records: StoredRecord[]
  lastTree?: string
  lastSha?: string
  lastGcAt?: number
  lastIndexSize?: number
  lastIndexMtimeMs?: number
  lastFileCount?: number
  lastTotalBytes?: number
  lastNested?: string[]
}

function normalizeCwd(cwd: string): string {
  return resolve(cwd).replace(/[\\/]+$/, '').toLowerCase()
}

export function projectDir(cwd: string): string {
  const hash = createHash('sha1').update(normalizeCwd(cwd)).digest('hex').slice(0, 16)
  return join(ROOT, hash)
}

function isCheckpointablePath(cwd: string): boolean {
  if (!cwd) return false
  const abs = resolve(cwd)
  const root = parse(abs).root
  return abs !== root && normalizeCwd(abs) !== normalizeCwd(homedir())
}

export function isCheckpointableDir(cwd: string): boolean {
  return isCheckpointablePath(cwd) && existsSync(resolve(cwd))
}

const locks = new Map<string, Promise<unknown>>()
const maintenance = new Map<string, string>()
const skippedCaptures = new Map<string, { at: number; reason: 'maintenance' | 'busy'; count: number }>()
const GC_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000
export function serialized<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  locks.set(key, next)
  void next.finally(() => { if (locks.get(key) === next) locks.delete(key) }).catch(() => undefined)
  return next
}

export function checkpointSkipState(cwd: string): { at: number; reason: 'maintenance' | 'busy'; count: number } | null {
  return skippedCaptures.get(projectDir(cwd)) ?? null
}

function noteCaptureSkipped(key: string, waitedMs: number): void {
  const reason = maintenance.has(key) ? 'maintenance' : 'busy'
  const previous = skippedCaptures.get(key)
  skippedCaptures.set(key, { at: Date.now(), reason, count: (previous?.count ?? 0) + 1 })
  console.warn(
    reason === 'maintenance'
      ? `[checkpoints] checkpoint skipped: the project lock stayed held by ${maintenance.get(key)} for ${waitedMs}ms; the next turn will try again`
      : `[checkpoints] checkpoint skipped: the project lock stayed busy for ${waitedMs}ms; the next turn will try again`
  )
}

async function dropRefs(cwd: string, dir: string, shas: Iterable<string>): Promise<void> {
  const list = [...new Set(shas)].filter((sha) => /^[0-9a-f]{40}$/.test(sha))
  if (!list.length) return
  await shadowGit(cwd, dir, ['update-ref', '--stdin'], {
    allowFailure: true,
    timeout: 30_000,
    stdin: `${list.map((sha) => `delete refs/cp/${sha}`).join('\n')}\n`
  })
}

export async function readIndex(dir: string, cwd: string, onCorrupt: 'reset' | 'throw' = 'reset'): Promise<Index> {
  const file = join(dir, 'index.json')
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { version: 1, cwd, records: [] }
    throw error
  }
  try {
    const parsed = JSON.parse(text) as Partial<Index>
    if (parsed?.version === 1 && Array.isArray(parsed.records)) {
      return {
        version: 1,
        cwd: cwd || (typeof parsed.cwd === 'string' ? parsed.cwd : ''),
        records: parsed.records,
        lastTree: parsed.lastTree,
        lastSha: parsed.lastSha,
        lastGcAt: parsed.lastGcAt,
        lastIndexSize: typeof parsed.lastIndexSize === 'number' ? parsed.lastIndexSize : undefined,
        lastIndexMtimeMs: typeof parsed.lastIndexMtimeMs === 'number' ? parsed.lastIndexMtimeMs : undefined,
        lastFileCount: typeof parsed.lastFileCount === 'number' ? parsed.lastFileCount : undefined,
        lastTotalBytes: typeof parsed.lastTotalBytes === 'number' ? parsed.lastTotalBytes : undefined,
        lastNested: Array.isArray(parsed.lastNested) ? parsed.lastNested : undefined
      }
    }
  } catch {
  }
  if (onCorrupt === 'throw') throw new Error(pick('检查点索引损坏', 'Checkpoint index is corrupted'))
  await copyFile(file, `${file}.corrupt-${Date.now()}`)
  return { version: 1, cwd, records: [] }
}

async function writeIndex(dir: string, index: Index): Promise<void> {
  await atomicWriteFile(join(dir, 'index.json'), JSON.stringify(index), { durable: true, strictReplace: true })
}

export function shadowGit(cwd: string, dir: string, args: string[], opts: { timeout?: number; allowFailure?: boolean; stdin?: string; deadline?: GitDeadline } = {}) {
  return gitRun(
    cwd,
    [
      '--git-dir', join(dir, 'repo.git'),
      '--work-tree', cwd,
      '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.longpaths=true',
      '-c', 'gc.auto=0', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false',
      '-c', 'user.name=Inkstone', '-c', 'user.email=checkpoint@inkstone.local',
      ...args
    ],
    { timeout: opts.timeout ?? 60_000, allowFailure: opts.allowFailure, stdin: opts.stdin, deadline: opts.deadline }
  ).then((result) => {
    if (result.timedOut) killedGitAt.set(dir, Date.now())
    return result
  })
}

const killedGitAt = new Map<string, number>()
const ensuredRepos = new Set<string>()

export function noteCheckpointGitKilled(cwd: string, at = Date.now()): void {
  if (!cwd) return
  killedGitAt.set(projectDir(cwd), at)
}

async function removeStaleTemp(dir: string, now = Date.now(), deadline?: GitDeadline): Promise<void> {
  const repo = join(dir, 'repo.git')
  const candidates: string[] = [join(repo, 'index.lock')]
  for (const sub of [join(repo, 'objects', 'pack'), join(repo, 'objects')]) {
    if (deadline?.expired()) return
    try {
      for (const name of await readdir(sub)) {
        if (/^tmp_(pack|idx|obj|rev)_/.test(name) || /^\.tmp-/.test(name)) candidates.push(join(sub, name))
      }
    } catch {
    }
  }
  for (const path of candidates) {
    if (deadline?.expired()) return
    try {
      const st = await stat(path)
      if (st.isFile() && now - st.mtimeMs > STALE_TEMP_MS) await rm(path, { force: true })
    } catch {
    }
  }
}

/** 项目文件夹里放着砚自己的存档和会话：回退会连它们一起退掉，再也找不回。被忽略的不进存档，不受影响 */
export async function holdsOwnData(cwd: string, dir: string): Promise<boolean> {
  for (const path of [YAN_DIR, PI_AGENT_DIR]) {
    const inside = relative(resolve(cwd), path)
    if (isAbsolute(inside) || inside.split(sep)[0] === '..') continue
    if (!inside || !(await shadowGit(cwd, dir, ['check-ignore', '--quiet', '--', inside], { allowFailure: true, timeout: 10_000 })).ok) return true
  }
  return false
}

async function ensureRepo(cwd: string, dir: string, deadline?: GitDeadline): Promise<boolean> {
  return (await prepareRepo(cwd, dir, deadline)) && !(await holdsOwnData(cwd, dir))
}

async function prepareRepo(cwd: string, dir: string, deadline?: GitDeadline): Promise<boolean> {
  if (deadline?.expired()) return false
  const repo = join(dir, 'repo.git')
  if (
    ensuredRepos.has(dir) &&
    !killedGitAt.has(dir) &&
    existsSync(join(repo, 'HEAD')) &&
    existsSync(join(repo, 'info', 'attributes')) &&
    !existsSync(join(repo, 'index.lock'))
  ) {
    return !deadline?.expired()
  }
  await removeStaleTemp(dir, Date.now(), deadline)
  if (deadline?.expired()) return false
  if (!existsSync(join(repo, 'HEAD'))) {
    await mkdir(dir, { recursive: true })
    const res = await gitRun(cwd, ['init', '--bare', '--quiet', repo], { allowFailure: true, timeout: 20_000, deadline })
    if (!res.ok) return false
  }
  if (deadline?.expired()) return false
  const exclude = join(repo, 'info', 'exclude')
  try {
    const desired = `${EXTRA_EXCLUDES.join('\n')}\n`
    const current = await readFile(exclude, 'utf8').catch(() => '')
    if (current !== desired) {
      await mkdir(join(repo, 'info'), { recursive: true })
      await writeFile(exclude, desired, 'utf8')
    }
  } catch {
  }
  if (!(await keepAttributeOverrides(dir))) return false
  if (!ensuredRepos.has(dir)) await dropBrokenObjects(cwd, dir).catch(() => undefined)
  if (deadline?.expired()) return false
  ensuredRepos.add(dir)
  return true
}

/**
 * 断电时刚写的对象可能只剩文件名（空的或一片零）。Git 见名字在就不重写，之后同样的内容一直存不进去，
 * 所以每次启动先扔掉坏的。只看最后一批写入，不用把几万个对象都读一遍。
 */
async function dropBrokenObjects(cwd: string, dir: string): Promise<void> {
  const repo = join(dir, 'repo.git')
  const root = join(repo, 'objects')
  const folders = (await Promise.all((await readdir(root)).filter((name) => /^[0-9a-f]{2}$/.test(name)).map(async (name) => {
    const info = await stat(join(root, name)).catch(() => null)
    return info?.isDirectory() ? [{ path: join(root, name), at: info.mtimeMs }] : []
  }))).flat()
  const since = Math.max(0, ...folders.map(({ at }) => at)) - LAST_WRITES_MS
  let dropped = false
  for (const { path } of folders.filter(({ at }) => at >= since)) {
    for (const name of await readdir(path)) {
      const file = join(path, name)
      const info = await stat(file).catch(() => null)
      if (!/^[0-9a-f]{38}$/.test(name) || !info?.isFile() || (info.size > 0 && info.mtimeMs < since)) continue
      if (info.size > 0 && await startsLikeZlib(file)) continue
      await rm(file, { force: true })
      dropped = true
    }
  }
  if (!dropped) return
  console.warn('[checkpoints] dropped archive objects damaged by an unclean shutdown')
  // 索引和上一份存档还当它们存好了，扔掉、不再沿用，才会重新存一遍
  await rm(join(repo, 'index'), { force: true })
  const index = await readIndex(dir, cwd)
  if (index.lastSha) await writeIndex(dir, { ...index, lastTree: undefined, lastSha: undefined })
}

async function startsLikeZlib(file: string): Promise<boolean> {
  const handle = await open(file, 'r')
  try {
    const head = Buffer.alloc(1)
    return (await handle.read(head, 0, 1, 0)).bytesRead === 1 && head[0] === 0x78
  } finally {
    await handle.close()
  }
}

async function keepAttributeOverrides(dir: string): Promise<boolean> {
  const file = join(dir, 'repo.git', 'info', 'attributes')
  try {
    const current = await readFile(file, 'utf8').catch(() => '')
    if (current === ATTRIBUTE_OVERRIDES) return true
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, ATTRIBUTE_OVERRIDES, 'utf8')
    return true
  } catch (error) {
    console.warn('[checkpoints] cannot disable project git attributes; skipping this checkpoint to keep original bytes: ', error instanceof Error ? error.message : error)
    return false
  }
}

async function reclaimKilledGitLock(dir: string): Promise<boolean> {
  const killedAt = killedGitAt.get(dir)
  if (killedAt === undefined) return false
  killedGitAt.delete(dir)
  const lock = join(dir, 'repo.git', 'index.lock')
  const info = await stat(lock).catch(() => null)
  if (!info || !info.isFile() || info.mtimeMs > killedAt + LOCK_EVIDENCE_SLACK_MS) return false
  return rm(lock, { force: true }).then(() => true, () => false)
}

async function measureFiles(cwd: string, paths: string[], deadline?: GitDeadline): Promise<{ oversized: string[]; folders: string[]; total: number; largest: { path: string; bytes: number } | null } | null> {
  const oversized: string[] = []
  const folders: string[] = []
  let total = 0
  let largest: { path: string; bytes: number } | null = null
  for (let i = 0; i < paths.length; i += STAT_BATCH) {
    if (deadline?.expired()) return null
    const batch = paths.slice(i, i + STAT_BATCH)
    const sizes = await Promise.all(batch.map((p) => lstat(join(cwd, p)).then((st) => (st.isFile() ? st.size : st.isDirectory() ? -1 : 0), () => 0)))
    sizes.forEach((size, j) => {
      if (size < 0) {
        folders.push(batch[j].replace(/\/$/, ''))
        return
      }
      if (size > MAX_FILE_BYTES) oversized.push(batch[j])
      else total += size
      if (!largest || size > largest.bytes) largest = { path: batch[j], bytes: size }
    })
  }
  return deadline?.expired() ? null : { oversized, folders, total, largest }
}

export function assessCheckpointFit(cwd: string): Promise<WorkspaceFit | null> {
  if (!isCheckpointableDir(cwd)) return Promise.resolve(null)
  return serialized(projectDir(cwd), async () => {
    const dir = projectDir(cwd)
    if (!(await ensureRepo(cwd, dir))) return null
    const listing = await shadowGit(cwd, dir, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { allowFailure: true, timeout: ASSESS_TIMEOUT_MS })
    if (listing.timedOut) return { files: MAX_FILES + 1, tooManyFiles: true, oversizedFiles: 0, largest: null, totalBytes: 0, tooLarge: false, fits: false }
    if (!listing.ok) return null
    const listed = [...new Set(listing.stdout.split('\0').filter(Boolean))]
    if (listed.length > MAX_FILES) return { files: listed.length, tooManyFiles: true, oversizedFiles: 0, largest: null, totalBytes: 0, tooLarge: false, fits: false }
    const measured = await measureFiles(cwd, listed)
    if (!measured) return null
    const { oversized, total, largest } = measured
    const tooLarge = total > MAX_TOTAL_BYTES
    return {
      files: listed.length,
      tooManyFiles: false,
      oversizedFiles: oversized.length,
      largest: oversized.length ? largest : null,
      totalBytes: total,
      tooLarge,
      fits: !oversized.length && !tooLarge
    }
  })
}

/** 刚 git init、还没提交过的嵌套仓库（比如 cargo new 建的）会让 git add 整个失败，连带整个项目没有存档 */
async function unbornRepos(cwd: string, listed: readonly string[], deadline?: GitDeadline): Promise<string[]> {
  const unborn: string[] = []
  // 已经存过的嵌套仓库列出来不带斜杠，这里只有新出现的
  for (const path of listed.filter((item) => item.endsWith('/'))) {
    const head = await gitRun(join(cwd, path), ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { allowFailure: true, timeout: 10_000, deadline })
    if (!head.ok) unborn.push(path)
  }
  return unborn
}

function unreadableFolders(stderr: string): string[] {
  return [...stderr.matchAll(/could not open directory '(.+?)\/?': /g)].map((match) => `${match[1]}/`)
}

async function snapshotTree(cwd: string, dir: string, deadline?: GitDeadline, strict = false): Promise<SnapshotTree | null> {
  const estimate = await shadowGit(cwd, dir, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { allowFailure: true, deadline })
  if (!estimate.ok) return null
  const listed = [...new Set(estimate.stdout.split('\0').filter(Boolean))]
  if (listed.length > MAX_FILES) return null
  const measured = await measureFiles(cwd, listed, deadline)
  if (!measured || measured.total > MAX_TOTAL_BYTES) return null
  const { oversized } = measured
  const unborn = await unbornRepos(cwd, listed, deadline)
  // Git 读不了的文件夹只提醒一声就跳过，里面的不算没有
  const closed = unreadableFolders(estimate.stderr)
  // 去掉了 .git 的嵌套仓库：索引里还当它是仓库，里面的文件就一直存不进去
  const flattened = measured.folders.filter((path) => !existsSync(join(cwd, path, '.git')))
  const nested = measured.folders.filter((path) => !flattened.includes(path) && !unborn.includes(`${path}/`))
  const stray = [...oversized, ...flattened]
  if (stray.length) {
    const drop = await shadowGit(cwd, dir, ['update-index', '--force-remove', '-z', '--stdin'], { allowFailure: true, stdin: `${stray.join('\0')}\0`, deadline })
    if (!drop.ok) return null
  }
  const addFlags = strict ? ['add', '-A'] : ['add', '-A', '--ignore-errors']
  const add = oversized.length || unborn.length
    ? await shadowGit(cwd, dir, [...addFlags, '--pathspec-from-file=-', '--pathspec-file-nul'], {
        allowFailure: true,
        stdin: ['.', ...[...oversized, ...unborn].map((p) => `:(exclude,literal)${p}`)].join('\0') + '\0',
        deadline
      })
    : await shadowGit(cwd, dir, addFlags, { allowFailure: true, deadline })
  if (deadline?.expired() || (!add.ok && (strict || !/permission denied|unable to index|Invalid argument|short read|failed to insert/i.test(add.stderr)))) return null
  // 读不了的文件（多半被占用），索引里留着的是它更早的样子，不能当成现在的存下
  const stale = add.ok ? null : await shadowGit(cwd, dir, ['diff-files', '--name-only', '--ignore-submodules=all', '-z'], { allowFailure: true, deadline })
  const unreadable = stale?.stdout.split('\0').filter(Boolean) ?? []
  if (stale && !stale.ok) return null
  if (unreadable.length) {
    const drop = await shadowGit(cwd, dir, ['update-index', '--force-remove', '-z', '--stdin'], { allowFailure: true, stdin: `${unreadable.join('\0')}\0`, deadline })
    if (!drop.ok) return null
  }
  // All three inspect the staged entries / working tree without mutating entries.
  const [count, written, ignored] = await Promise.allSettled([
    shadowGit(cwd, dir, ['ls-files', '--cached', '-z'], { allowFailure: true, deadline }),
    shadowGit(cwd, dir, ['write-tree'], { allowFailure: true, deadline }),
    shadowGit(cwd, dir, ['ls-files', '--others', '--ignored', '--directory', '--exclude-standard', '-z'], { allowFailure: true, deadline })
  ])
  if (count.status !== 'fulfilled' || !count.value.ok || count.value.stdout.split('\0').length > MAX_FILES) return null
  if (written.status !== 'fulfilled' || deadline?.expired()) return null
  const tree = written.value
  const sha = tree.stdout.trim()
  const stagedCount = count.value.stdout.split('\0').filter(Boolean).length
  const ignoredRes = ignored.status === 'fulfilled' ? { ok: ignored.value.ok, stdout: ignored.value.stdout } : undefined
  return tree.ok && /^[0-9a-f]{40}$/.test(sha)
    ? { tree: sha, oversized, missed: [...unborn, ...closed, ...unreadable], nested, partial: !add.ok, fileCount: stagedCount, totalBytes: measured.total, ignored: ignoredRes }
    : null
}

async function commitTree(cwd: string, dir: string, tree: string, message: string, deadline?: GitDeadline): Promise<string | null> {
  const res = await shadowGit(cwd, dir, ['commit-tree', tree, '-m', message.slice(0, 200)], { allowFailure: true, deadline })
  const sha = res.stdout.trim()
  return res.ok && /^[0-9a-f]{40}$/.test(sha) ? sha : null
}

export async function captureCheckpoint(cwd: string, sessionKey: string, text: string, budgetMs = 10_000): Promise<CheckpointRecord | null> {
  if (!isCheckpointableDir(cwd) || !sessionKey) return null
  const key = projectDir(cwd)
  const deadline = createGitDeadline(budgetMs, () => performance.now())
  const waitStart = performance.now()
  while (locks.has(key)) {
    if (deadline.expired()) {
      noteCaptureSkipped(key, Math.round(performance.now() - waitStart))
      return null
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        locks.get(key)!.catch(() => undefined),
        new Promise<void>((done) => { timer = setTimeout(done, deadline.remaining()) })
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  return serialized(key, () => takeSnapshot(cwd, sessionKey, text, 'turn', deadline)).catch(() => null)
}

/** 影子索引只是缓存，存档都在引用里。断电写坏了就扔掉重建，不然之后每一次都存不下来 */
async function dropBrokenIndex(cwd: string, dir: string, deadline?: GitDeadline): Promise<boolean> {
  const check = await shadowGit(cwd, dir, ['write-tree'], { allowFailure: true, deadline })
  if (check.ok || !/index file (corrupt|smaller)|bad (signature|index)|unknown index entry|invalid object/i.test(check.stderr)) return false
  console.warn('[checkpoints] the shadow index is damaged; rebuilding it')
  return rm(join(dir, 'repo.git', 'index'), { force: true }).then(() => true, () => false)
}

async function snapshotWithLockRecovery(cwd: string, dir: string, deadline?: GitDeadline, strict = false): Promise<SnapshotTree | null> {
  const first = await snapshotTree(cwd, dir, deadline, strict)
  if (first || deadline?.expired()) return first
  const lock = join(dir, 'repo.git', 'index.lock')
  if (!(await stat(lock).then((info) => info.isFile(), () => false))) {
    return (await dropBrokenIndex(cwd, dir, deadline)) ? snapshotTree(cwd, dir, deadline, strict) : null
  }
  if (!(await reclaimKilledGitLock(dir))) {
    console.warn('[checkpoints] snapshot blocked by index.lock that cannot be attributed to a git process of ours that already exited; skipping this checkpoint')
    return null
  }
  const retried = await snapshotTree(cwd, dir, deadline, strict)
  if (!retried) console.warn('[checkpoints] still no checkpoint after removing the leftover index.lock')
  return retried
}

async function tryFastSnapshot(cwd: string, dir: string, index: Index, deadline?: GitDeadline): Promise<SnapshotTree | null> {
  const last = index.records.at(-1)
  if (
    !index.lastTree ||
    !index.lastSha ||
    index.lastIndexSize === undefined ||
    index.lastIndexMtimeMs === undefined ||
    index.lastFileCount === undefined ||
    index.lastTotalBytes === undefined ||
    last?.partial ||
    last?.oversized?.length ||
    !index.lastNested ||
    index.lastNested.some((path) => !existsSync(join(cwd, path, '.git')))
  ) {
    return null
  }
  const idxStat = await stat(join(dir, 'repo.git', 'index')).catch(() => null)
  if (!idxStat || !idxStat.isFile() || idxStat.size !== index.lastIndexSize || idxStat.mtimeMs !== index.lastIndexMtimeMs) {
    return null
  }
  if (existsSync(join(dir, 'repo.git', 'index.lock'))) return null
  const [diff, ignored] = await Promise.all([
    shadowGit(cwd, dir, ['ls-files', '--modified', '--deleted', '--others', '--exclude-standard', '-z'], { allowFailure: true, deadline }),
    shadowGit(cwd, dir, ['ls-files', '--others', '--ignored', '--directory', '--exclude-standard', '-z'], { allowFailure: true, deadline })
  ])
  if (!diff.ok || unreadableFolders(diff.stderr).length || deadline?.expired()) return null
  const changed = [...new Set(diff.stdout.split('\0').filter(Boolean))]
  if (changed.length === 0) {
    return {
      tree: index.lastTree,
      oversized: [],
      nested: index.lastNested,
      partial: false,
      fileCount: index.lastFileCount,
      totalBytes: index.lastTotalBytes,
      ignored: { ok: ignored.ok, stdout: ignored.stdout }
    }
  }
  if (index.lastFileCount + changed.length > MAX_FILES) return null
  const measured = await measureFiles(cwd, changed, deadline)
  if (!measured || measured.oversized.length > 0 || index.lastTotalBytes + measured.total > MAX_TOTAL_BYTES) return null
  const add = await shadowGit(cwd, dir, ['add', '-A', '--ignore-errors', '--pathspec-from-file=-', '--pathspec-file-nul'], {
    allowFailure: true,
    stdin: `${changed.join('\0')}\0`,
    deadline
  })
  if (!add.ok || deadline?.expired()) return null
  const needsIgnoredRefresh = changed.some((p) => p === '.gitignore' || p.endsWith('/.gitignore') || p === '.git/info/exclude')
  const [written, refreshedIgnored] = needsIgnoredRefresh
    ? await Promise.all([
        shadowGit(cwd, dir, ['write-tree'], { allowFailure: true, deadline }),
        shadowGit(cwd, dir, ['ls-files', '--others', '--ignored', '--directory', '--exclude-standard', '-z'], { allowFailure: true, deadline })
      ])
    : [await shadowGit(cwd, dir, ['write-tree'], { allowFailure: true, deadline }), ignored]
  if (deadline?.expired() || !written.ok) return null
  const tree = written.stdout.trim()
  if (!/^[0-9a-f]{40}$/.test(tree)) return null
  return {
    tree,
    oversized: [],
    nested: [...new Set([...index.lastNested, ...measured.folders])],
    partial: false,
    fileCount: index.lastFileCount + changed.length,
    totalBytes: index.lastTotalBytes + measured.total,
    ignored: { ok: refreshedIgnored.ok, stdout: refreshedIgnored.stdout }
  }
}

async function takeSnapshot(cwd: string, sessionKey: string, text: string, kind: CheckpointRecord['kind'], deadline?: GitDeadline, strict = false): Promise<CheckpointRecord | null> {
  const dir = projectDir(cwd)
  const since = Date.now()
  if (deadline?.expired() || !(await ensureRepo(cwd, dir, deadline))) return null
  const index = await readIndex(dir, cwd)
  if (deadline?.expired()) return null
  const snapshot = (!strict ? await tryFastSnapshot(cwd, dir, index, deadline) : null) ?? (await snapshotWithLockRecovery(cwd, dir, deadline, strict))
  if (!snapshot || deadline?.expired()) return null
  const tree = snapshot.tree
  // 忽略规则变化会让既有文件看似新增；折叠目录，避免枚举整个依赖树。
  const gitDir = existsSync(join(cwd, '.git'))
  const ignored = snapshot.ignored ?? await shadowGit(cwd, dir, ['ls-files', '--others', '--ignored', '--directory', '--exclude-standard', '-z'], { allowFailure: true, deadline })
  const excluded = ignored.stdout.split('\0').filter(Boolean)
  const complete = ignored.ok && !ignored.stdout.includes('\uFFFD') && excluded.length <= MAX_FILES
  if (deadline?.expired()) return null
  const sha = await commitOnce(cwd, dir, index, tree, kind, deadline)
  if (!sha) return null
  // 和界面上那条消息的文字对得上，回到这里时才找得到
  const shown = agentText(text).text
  const record: StoredRecord = {
    id: randomUUID(),
    sessionKey,
    at: Date.now(),
    since,
    textHash: textFingerprint(shown),
    preview: shown.replace(/\s+/g, ' ').trim().slice(0, 80),
    kind,
    sha,
    ...(gitDir ? { gitDir: true } : {}),
    ...(snapshot.oversized.length ? { oversized: snapshot.oversized.slice(0, 20) } : {}),
    ...(snapshot.partial ? { partial: true } : {}),
    ...(complete ? { unarchived: [...snapshot.oversized, ...(snapshot.missed ?? []), ...excluded] } : {})
  }
  if (deadline?.expired()) return null
  await rememberSnapshot(dir, index, snapshot, sha)
  await addRecord(cwd, dir, index, record)
  return viewOf(record)
}

async function commitOnce(cwd: string, dir: string, index: Index, tree: string, label: string, deadline?: GitDeadline): Promise<string | null> {
  const sha = index.lastTree === tree && isSha(index.lastSha)
    ? index.lastSha
    : await commitTree(cwd, dir, tree, `${label} ${new Date().toISOString()}`, deadline)
  if (!sha || deadline?.expired()) return null
  // 复用提交也要确认引用：外部 Git 可能已删除它，或正持有引用锁。
  const ref = await shadowGit(cwd, dir, ['update-ref', '--no-deref', `refs/cp/${sha}`, sha], { allowFailure: true, deadline })
  return ref.ok ? sha : null
}

async function rememberSnapshot(dir: string, index: Index, snapshot: SnapshotTree, sha: string): Promise<void> {
  index.lastTree = snapshot.tree
  index.lastSha = sha
  const idxStat = await stat(join(dir, 'repo.git', 'index')).catch(() => null)
  if (!idxStat?.isFile()) return
  index.lastIndexSize = idxStat.size
  index.lastIndexMtimeMs = idxStat.mtimeMs
  index.lastFileCount = snapshot.fileCount
  index.lastTotalBytes = snapshot.totalBytes
  index.lastNested = snapshot.nested
}

export async function addRecord(cwd: string, dir: string, index: Index, record: StoredRecord): Promise<void> {
  index.records.push(record)
  const discarded = index.records.length > MAX_RECORDS ? index.records.splice(0, index.records.length - MAX_RECORDS) : []
  await writeIndex(dir, index)
  if (!discarded.length) return
  const alive = new Set(index.records.flatMap(shasOf))
  await dropRefs(cwd, dir, discarded.flatMap(shasOf).filter((sha) => !alive.has(sha))).catch(() => undefined)
}

/** 会话停下来以后再存一份，挂在这一轮开头那份上 */
export function noteTurnEnd(cwd: string, sessionKey: string | undefined, budgetMs = 10_000): Promise<boolean> {
  if (!isCheckpointableDir(cwd) || !sessionKey) return Promise.resolve(false)
  const at = Date.now()
  const deadline = createGitDeadline(budgetMs, () => performance.now())
  return serialized(projectDir(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd, 'throw')
    const record = index.records.findLast((r) => r.kind === 'turn' && r.sessionKey === sessionKey)
    if (!record || deadline.expired()) return false
    const snapshot = (await tryFastSnapshot(cwd, dir, index, deadline)) ?? (await snapshotWithLockRecovery(cwd, dir, deadline))
    if (!snapshot || snapshot.partial || deadline.expired()) return false
    // 存的这一会儿里又接着跑起来了，存到的可能已经是后面的样子
    const since = workSince(cwd, sessionKey, at + 1)
    if (since.wrote || since.commands) return false
    const sha = await commitOnce(cwd, dir, index, snapshot.tree, 'end', deadline)
    if (!sha) return false
    const { commands } = workSince(cwd, sessionKey, record.at)
    const { shared } = workSince(cwd, sessionKey, record.since ?? record.at)
    record.ends = [...(record.ends ?? []), { at, done: Date.now(), sha, ...(shared ? { shared } : {}), ...(commands ? { commands } : {}) }].slice(-MAX_ENDS)
    await rememberSnapshot(dir, index, snapshot, sha)
    await writeIndex(dir, index)
    return true
  }).catch(() => false)
}

export function viewOf({ id, sessionKey, at, textHash, preview, kind }: StoredRecord): CheckpointRecord {
  return { id, sessionKey, at, textHash, preview, kind }
}

const isSha = (sha: unknown): sha is string => typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha)

export function shaOf(record: StoredRecord | undefined): string | null {
  return isSha(record?.sha) ? record.sha : null
}

function shasOf(record: StoredRecord): string[] {
  return [record.sha, ...(record.ends ?? []).map((end) => end.sha)].filter(isSha)
}

export async function listCheckpoints(cwd: string, sessionKey: string): Promise<CheckpointRecord[]> {
  // 整个项目文件夹被删掉时也要列出来，才能从存档里把它找回
  if (!isCheckpointablePath(cwd) || !sessionKey) return []
  const index = await readIndex(projectDir(cwd), cwd, 'throw').catch(() => null)
  return index ? index.records.filter((r) => r.sessionKey === sessionKey).map(viewOf) : []
}

// When a file replaces a directory, only descendants captured in the current
// shadow index can be recovered by Undo. Never follow directory symlinks.
async function unsavedDescendant(cwd: string, path: string, saved: Set<string>): Promise<string | undefined> {
  for (const entry of await readdir(join(cwd, path), { withFileTypes: true })) {
    const child = path + '/' + entry.name
    if (entry.isDirectory()) {
      const conflict = await unsavedDescendant(cwd, child, saved)
      if (conflict) return conflict
    } else if (!saved.has(child)) return child
  }
}

function lstatIfPresent(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
}

// D means absent from the snapshot, not necessarily absent on disk. Git
// read-tree --reset can silently replace an ignored file or a parent of it.
async function inspectMissing(cwd: string, target: string, saved: Set<string>, directories: Set<string>): Promise<{ conflict?: string; oversized?: string }> {
  for (let end = target.indexOf('/'); ; end = target.indexOf('/', end + 1)) {
    const path = end < 0 ? target : target.slice(0, end)
    if (end >= 0 && directories.has(path)) continue
    const info = await lstatIfPresent(join(cwd, path))
    if (!info) return {}
    if (!info.isDirectory()) {
      if (end < 0 && info.isFile() && info.size > MAX_FILE_BYTES) return { oversized: path }
      return saved.has(path) ? {} : { conflict: path }
    }
    if (end < 0) return { conflict: await unsavedDescendant(cwd, path, saved) }
    directories.add(path)
  }
}

export function unarchivedPaths(record: StoredRecord): (path: string) => boolean {
  const paths = new Set(record.unarchived?.map(pathKey))
  const restored = new Set(record.kind === 'restore' ? record.restorePaths : undefined)
  return (path) => {
    if (!record.unarchived) return true
    const name = pathKey(path)
    if (paths.has(name)) return true
    if (restored.has(path)) return false
    for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1)) {
      if (paths.has(name.slice(0, i + 1))) return true
    }
    return false
  }
}

async function restorePlan(cwd: string, dir: string, record: StoredRecord): Promise<{ error: string } | { changes: CheckpointChange[]; oversized: string[]; nested: CheckpointKept[]; untouched: string[] }> {
  const failed = { error: pick('没能核对将被覆盖的文件，已取消，文件没有改动', 'Could not verify files to replace; canceled, files unchanged') }
  if (record.partial) return failed
  const unarchived = unarchivedPaths(record)
  const diff = await shadowGit(cwd, dir, ['diff-index', '--cached', '--raw', '--no-renames', '-z', record.sha, '--'], { allowFailure: true })
  if (!diff.ok || diff.stdout.includes('\uFFFD')) return failed
  const parts = diff.stdout.split('\0')
  if (parts.pop() !== '' || parts.length % 2) return failed
  const changes: CheckpointChange[] = []
  // 嵌套仓库里的内容从来没存过，Git 只会建个空文件夹：不能说成恢复了
  const nested: CheckpointKept[] = []
  const wasNested: string[] = []
  const untouched: string[] = []
  const saved = new Set<string>()
  const missing: string[] = []
  for (let i = 0; i < parts.length; i += 2) {
    const path = parts[i + 1]
    const [, then, now, status] = /^:(\d{6}) (\d{6}) \S+ \S+ ([MADT])$/.exec(parts[i]) ?? []
    if (!path || !status) return failed
    if (then === NESTED_REPO) wasNested.push(path)
    // 那时还是嵌套仓库，里面有什么没存过：留着不动
    if (status === 'A' && wasNested.some((repo) => path.startsWith(`${repo}/`))) {
      untouched.push(path)
      continue
    }
    if (status !== 'T' && (then === NESTED_REPO || now === NESTED_REPO)) {
      // 上次恢复时建的空文件夹不算
      if (status !== 'A' || existsSync(join(cwd, path, '.git'))) nested.push({ path, reason: 'unsaved' })
    } else changes.push({ path, status: status === 'T' ? 'M' : status as CheckpointChange['status'] })
    // With renames disabled any saved ancestor/descendant of D must be A.
    if (status === 'A') {
      if (unarchived(path)) return { error: pick(
        `无法确认“${path}”在存档时不存在，已取消回退，文件没有改动。`,
        `Cannot verify that “${path}” was absent at the checkpoint; canceled, files unchanged.`
      ) }
      saved.add(path)
    }
    if (status === 'D') missing.push(path)
  }
  const oversized = new Set<string>()
  const directories = new Set<string>()
  for (let i = 0; i < missing.length; i += STAT_BATCH) {
    const batch = missing.slice(i, i + STAT_BATCH)
    // 嵌套仓库只会建文件夹，文件夹还在就什么都不盖
    const inspected = await Promise.all(batch.map(async (path): ReturnType<typeof inspectMissing> =>
      wasNested.includes(path) && (await lstatIfPresent(join(cwd, path)))?.isDirectory() ? {} : inspectMissing(cwd, path, saved, directories)
    )).catch(() => null)
    if (!inspected) return failed
    for (const { conflict, oversized: skip } of inspected) {
      if (conflict) return { error: pick(
        `“${conflict}”未纳入快照，回退会覆盖它。请先移走或备份该路径再重试。`,
        `“${conflict}” is outside the snapshot and would be overwritten. Move it aside before retrying.`
      ) }
      if (skip) oversized.add(skip)
    }
  }
  return { changes: changes.filter(change => !oversized.has(change.path)), oversized: [...oversized], nested, untouched }
}

async function savedPaths(dir: string, sha: string): Promise<string[] | null> {
  const listed = await gitRun(dir, ['--git-dir', join(dir, 'repo.git'), 'ls-tree', '-r', '-z', '--name-only', sha], { allowFailure: true, timeout: 60_000 })
  return listed.ok ? listed.stdout.split('\0').filter(Boolean) : null
}

/** 存档找不回的东西：项目的 .git 已被删掉、当时没存的大文件已经不见 */
export function previewLosses(cwd: string, record: StoredRecord): Pick<CheckpointPreview, 'gitDirLost' | 'unsavedLost'> {
  const gitDirLost = record.gitDir === true && !existsSync(join(cwd, '.git'))
  const unsavedLost = (record.oversized ?? []).filter((path) => !existsSync(join(cwd, path)))
  return { ...(gitDirLost ? { gitDirLost } : {}), ...(unsavedLost.length ? { unsavedLost } : {}) }
}

export function projectPath(cwd: string, path: string): string | null {
  return safeSessionPath(cwd, relative(resolve(cwd), resolve(cwd, path)).split(sep).join('/'))
}

/** 写文件工具每写完一次记一笔：被忽略的文件不进存档，撤销靠这个 */
export async function noteFileWritten(cwd: string, sessionKey: string | undefined, { path: written, group, before, after }: FileSides): Promise<void> {
  const path = isCheckpointablePath(cwd) ? projectPath(cwd, written) : null
  const dir = projectDir(cwd)
  if (!path || !sessionKey || !existsSync(join(dir, 'index.json'))) return
  await appendFileEdit(dir, { session: sessionKey, at: Date.now(), path, group }, before, after, async () => {
    const parents = path.split('/').slice(0, -1)
    if (/(^|\/)\.git(\/|$)/i.test(path) || parents.some((_, i) => existsSync(join(cwd, ...parents.slice(0, i + 1), '.git')))) return true
    const ignored = await shadowGit(cwd, dir, ['check-ignore', '--quiet', '--', path], { allowFailure: true, timeout: 10_000 })
    // 没忽略时不出声；报错的是以前存成嵌套仓库的文件夹，里面的也不进存档
    return ignored.ok || !!ignored.timedOut || !!ignored.stderr.trim()
  })
}

/** 跑命令期间变了的文件。只在分不清是谁改的时候用来佐证，所以拿不准的一律不记 */
export async function noteCommandChanged(cwd: string, sessionKey: string | undefined, span: { from: number; to: number }, changed: readonly string[]): Promise<void> {
  const dir = projectDir(cwd)
  if (!sessionKey || !isCheckpointablePath(cwd) || !existsSync(join(dir, 'index.json'))) return
  const paths = changed.flatMap((path) => projectPath(cwd, path) ?? [])
  if (paths.length) await appendCommandEdits(dir, { session: sessionKey, from: span.from, at: span.to }, paths)
}

/** 存档管不到的那部分 */
async function editPlan(cwd: string, dir: string, record: StoredRecord, plan: { changes: CheckpointChange[]; oversized: string[]; untouched: string[] }): Promise<EditPlan | null> {
  const all = await readFileEdits(dir).catch(() => null)
  if (!all) return null
  const edits = all.filter((edit) => edit.from === undefined && (record.kind === 'restore' ? edit.restore === record.id : edit.session === record.sessionKey && edit.at >= record.at))
  if (!edits.length) return NO_EDITS
  const saved = await savedPaths(dir, record.sha)
  if (!saved) return null
  const archived = new Set([...saved, ...plan.changes.map((change) => change.path), ...plan.oversized, ...plan.untouched].map(pathKey))
  return planFileEdits({ dir, cwd, edits, archived: (path) => archived.has(pathKey(path)) })
}

export function previewCheckpoint(cwd: string, recordId: string, sessionKey?: string): Promise<CheckpointPreview> {
  return serialized(projectDir(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd)
    const record = index.records.find((r) => r.id === recordId && (sessionKey === undefined || r.sessionKey === sessionKey))
    const sha = shaOf(record)
    if (!record || !sha || record.turnOnly) return { ok: false, error: checkpointGone(), changes: [], total: 0 }
    const losses = previewLosses(cwd, record)
    if (!existsSync(cwd)) {
      // 整个文件夹没了：存档里的文件全部要恢复
      const paths = await savedPaths(dir, sha)
      if (!paths) return { ok: false, error: pick('没能读取存档', 'Cannot read the checkpoint'), changes: [], total: 0 }
      const changes = paths.map((path) => ({ path, status: 'D' as const }))
      return { ok: true, folderMissing: true, ...losses, changes: changes.slice(0, MAX_LISTED_CHANGES), total: changes.length }
    }
    const snapshot = await snapshotWithLockRecovery(cwd, dir)
    if (!snapshot) return { ok: false, error: pick('没能读取项目文件当前的状态', 'Cannot read the current state of the project files'), changes: [], total: 0 }
    const plan = await restorePlan(cwd, dir, record)
    if ('error' in plan) return { ok: false, error: plan.error, changes: [], total: 0 }
    const edits = await editPlan(cwd, dir, record, plan)
    if (!edits) return { ok: false, error: editsUnreadable(), changes: [], total: 0 }
    const changes = [...edits.changes.map(({ path, status }) => ({ path, status })), ...plan.changes]
    const kept = [...plan.nested, ...edits.kept]
    return { ok: true, ...losses, changes: changes.slice(0, MAX_LISTED_CHANGES), total: changes.length, ...(kept.length ? { kept } : {}) }
  })
}

export function checkpointGone(): string {
  return pick('找不到这个检查点（可能已过期被清理）', 'Checkpoint not found (it may have expired)')
}

export function editsUnreadable(): string {
  return pick('没能读取这一轮写文件的记录，已取消，文件没有改动', 'Could not read the file write log; canceled, files unchanged')
}

async function treeWithout(cwd: string, dir: string, sha: string, current: string, paths: string[]): Promise<string | null> {
  const load = await shadowGit(cwd, dir, ['read-tree', '--reset', sha], { allowFailure: true })
  const drop = load.ok
    ? await shadowGit(cwd, dir, ['update-index', '--force-remove', '-z', '--stdin'], { allowFailure: true, stdin: `${paths.join('\0')}\0` })
    : load
  const tree = drop.ok ? await shadowGit(cwd, dir, ['write-tree'], { allowFailure: true }) : drop
  const back = await shadowGit(cwd, dir, ['read-tree', '--reset', current], { allowFailure: true })
  const out = tree.stdout.trim()
  return tree.ok && back.ok && /^[0-9a-f]{40}$/.test(out) ? out : null
}

export function restoreCheckpoint(cwd: string, recordId: string, sessionKey: string): Promise<CheckpointRestoreResult> {
  return serialized(projectDir(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd)
    const target = index.records.find((r) => r.id === recordId && r.sessionKey === sessionKey)
    const sha = shaOf(target)
    if (!target || !sha || target.turnOnly) return { ok: false, error: checkpointGone(), restored: 0 }
    if (!existsSync(cwd)) {
      // 项目文件夹整个被删：先按原路径建回空文件夹，后面照常存一份「回退前」再恢复
      try {
        await mkdir(cwd, { recursive: true })
      } catch (error) {
        return { ok: false, error: pick(`没能重建项目文件夹：${error instanceof Error ? error.message : String(error)}`, `Could not recreate the project folder: ${error instanceof Error ? error.message : String(error)}`), restored: 0 }
      }
    }
    const before = await takeSnapshot(cwd, sessionKey, `回退前：${target.preview}`, 'restore', undefined, true)
    if (!before) return { ok: false, error: pick('回退前没能完整存下现在的状态（可能有文件被占用），已取消，文件没有改动', 'Could not save a complete snapshot before rollback (a file may be locked); canceled, files unchanged'), restored: 0 }
    const saved = await readIndex(dir, cwd, 'throw')
    const undo = saved.records.find((r) => r.id === before.id)
    const beforeSha = shaOf(undo)
    if (!undo || !beforeSha || !undo.unarchived) return { ok: false, error: pick('无法确认撤销存档，已取消回退', 'Cannot verify the undo checkpoint. Rollback canceled.'), restored: 0 }
    const plan = await restorePlan(cwd, dir, target)
    if ('error' in plan) return { ok: false, error: plan.error, restored: 0 }
    const edits = await editPlan(cwd, dir, target, plan)
    if (!edits) return { ok: false, error: editsUnreadable(), restored: 0 }
    const stored = await saveForUndo(dir, cwd, edits.changes).then(() => true, () => false)
    if (!stored) return { ok: false, error: pick('回退前没能存下被忽略的文件，已取消，文件没有改动', 'Could not save the ignored files before rollback; canceled, files unchanged'), restored: 0 }
    // inspectMissing 已逐项检查 D；仅这些将写入的文件可在撤销时从被忽略的目录中移除。
    const skipped = new Set(plan.oversized)
    const omitted = unarchivedPaths(undo)
    const paths = plan.changes.filter(c => c.status === 'D' && !skipped.has(c.path) && omitted(c.path)).map(c => c.path)
    if (paths.length) {
      undo.restorePaths = paths
      await writeIndex(dir, saved)
    }
    let restoreTree = sha
    if (plan.oversized.length) {
      const narrowed = await treeWithout(cwd, dir, sha, beforeSha, plan.oversized)
      if (!narrowed) return { ok: false, error: pick('没能避开超大文件，已取消，文件没有改动', 'Could not skip oversized files; canceled, files unchanged'), undoId: before.id, restored: 0 }
      restoreTree = narrowed
    }
    if (plan.untouched.length) {
      // 索引里没有的，Git 不会去删
      const hidden = await shadowGit(cwd, dir, ['update-index', '--force-remove', '-z', '--stdin'], { allowFailure: true, stdin: `${plan.untouched.join('\0')}\0` })
      if (!hidden.ok) return { ok: false, error: pick('没能避开嵌套仓库，已取消，文件没有改动', 'Could not skip a nested repository; canceled, files unchanged'), undoId: before.id, restored: 0 }
    }
    const reset = await shadowGit(cwd, dir, ['read-tree', '-u', '--reset', restoreTree], { allowFailure: true })
    if (!reset.ok) return {
      ok: false,
      mayHaveChanged: true,
      error: pick(`恢复失败，工作区可能已部分变更；可用撤销检查点 ${before.id} 恢复回退前状态。${reset.error ? ` ${reset.error}` : ''}`, `Restore failed; the workspace may be partly changed. Undo checkpoint ${before.id} restores the pre-rollback state.${reset.error ? ` ${reset.error}` : ''}`),
      undoId: before.id,
      restored: 0
    }
    // 项目已经退回去了，这一步再失败也要把「放回来」交出去
    const undone = await applyFileEdits(dir, cwd, edits.changes, { session: before.sessionKey, restore: before.id })
      .catch(() => ({ applied: 0, kept: edits.changes.map(({ path }) => ({ path, reason: 'failed' as const })) }))
    const left = [...plan.nested, ...edits.kept, ...undone.kept]
    return { ok: true, undoId: before.id, restored: plan.changes.length + undone.applied, ...(left.length ? { kept: left } : {}) }
  })
}

const MAX_SESSION_PATCH_BYTES = 512 * 1024

function sessionBaseline(index: Index, sessionKey: string): StoredRecord | null {
  let first: StoredRecord | null = null
  for (const record of index.records) {
    if (record.sessionKey !== sessionKey || record.kind !== 'turn' || !shaOf(record)) continue
    if (!first || record.at < first.at) first = record
  }
  return first
}

function literal(path: string): string {
  return `:(literal)${path}`
}

function safeSessionPath(cwd: string, path: unknown): string | null {
  if (typeof path !== 'string' || !path || path.includes('\0') || isAbsolute(path)) return null
  const parts = path.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) return null
  const abs = resolve(cwd, path)
  return abs.startsWith(resolve(cwd) + sep) ? path : null
}

interface SessionEntry {
  path: string
  status: SessionChangeFile['status']
  version: string
  blob: string
}

function changedMessage(): string {
  return pick('文件、会话或存档已变化，请刷新后重新确认', 'The file, session or checkpoint changed. Refresh and confirm again.')
}

// Use the same two blobs and modes as the displayed diff, not stat timestamps
// or the whole tree (an unrelated edit need not invalidate this confirmation).
async function sessionEntries(cwd: string, dir: string, base: StoredRecord, only?: string): Promise<SessionEntry[] | null> {
  if (base.partial) return null
  const res = await shadowGit(cwd, dir, [
    'diff-index', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z', base.sha, '--', ...(only ? [literal(only)] : [])
  ], { allowFailure: true })
  if (!res.ok || res.stdout.includes('\uFFFD')) return null
  const parts = res.stdout.split('\0')
  if (parts.pop() !== '' || parts.length % 2) return null
  const unarchived = unarchivedPaths(base)
  const entries: SessionEntry[] = []
  const wasNested: string[] = []
  for (let i = 0; i < parts.length; i += 2) {
    const raw = parts[i], path = parts[i + 1]
    const match = /^:(\d{6}) (\d{6}) [0-9a-f]{40} ([0-9a-f]{40}) ([MADT])$/.exec(raw)
    if (!match || !safeSessionPath(cwd, path)) return null
    const [, before, after, blob, status] = match
    if (before === NESTED_REPO) wasNested.push(path)
    if (only && path !== only) continue
    if (!/^(000000|100644|100755)$/.test(before) || !/^(000000|100644|100755)$/.test(after)) continue
    if (status === 'T' || (status === 'A' && (unarchived(path) || wasNested.some((repo) => path.startsWith(`${repo}/`))))) continue
    const version = createHash('sha256').update(JSON.stringify([resolve(cwd), base.sessionKey, base.id, base.sha, path, raw])).digest('hex')
    entries.push({ path, status: status as SessionEntry['status'], version, blob })
  }
  return entries
}

// A missing shadow entry can still be present on disk (oversized, ignored,
// or behind a replaced parent). Never follow a link to check or revert it.
async function matchesDisk(cwd: string, entry: SessionEntry): Promise<boolean> {
  const parts = entry.path.split('/')
  let target = cwd
  for (const part of parts.slice(0, -1)) {
    target = join(target, part)
    const parent = await lstatIfPresent(target)
    if (!parent) return entry.status === 'D'
    if (!parent.isDirectory()) return false
  }
  target = join(cwd, entry.path)
  const info = await lstatIfPresent(target)
  if (!info) return entry.status === 'D'
  if (entry.status === 'D' || !info.isFile() || info.size > MAX_FILE_BYTES) return false
  const bytes = await readFile(target)
  return bytes.length === info.size && createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex') === entry.blob
}

async function sessionChangeList(cwd: string, dir: string, base: StoredRecord): Promise<SessionChangeFile[] | null> {
  const [entries, counts] = await Promise.all([
    sessionEntries(cwd, dir, base),
    shadowGit(cwd, dir, ['diff-index', '--cached', '--numstat', '--no-renames', '-z', base.sha, '--'], { allowFailure: true })
  ])
  if (!entries || !counts.ok) return null
  const stats = new Map<string, { added: number | null; removed: number | null; binary: boolean }>()
  for (const row of counts.stdout.split('\0')) {
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(row)
    if (!match) continue
    const binary = match[1] === '-' && match[2] === '-'
    stats.set(match[3], { added: binary ? null : Number(match[1]), removed: binary ? null : Number(match[2]), binary })
  }
  const files: SessionChangeFile[] = []
  for (let i = 0; i < entries.length; i += STAT_BATCH) {
    const batch = entries.slice(i, i + STAT_BATCH)
    const valid = await Promise.all(batch.map((entry) => entry.status !== 'D' || matchesDisk(cwd, entry).catch(() => false)))
    batch.forEach(({ path, status, version }, j) => {
      if (!valid[j]) return
      const stat = stats.get(path) ?? { added: null, removed: null, binary: false }
      files.push({ path, status, version, ...stat })
    })
  }
  return files
}

// Compares the files now against the snapshot taken before this session's first
// message. Only the shadow index is refreshed; no checkpoint record is written.
export function listSessionChanges(cwd: string, sessionKey: string): Promise<SessionChanges> {
  if (!isCheckpointableDir(cwd) || !sessionKey) return Promise.resolve({ ok: true, since: null, files: [], total: 0 })
  return serialized(projectDir(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd, 'throw').catch(() => null)
    const base = index ? sessionBaseline(index, sessionKey) : null
    if (!base) return { ok: true, since: null, files: [], total: 0 }
    if (!(await snapshotWithLockRecovery(cwd, dir, undefined, true))) return { ok: false, error: pick('没能读取项目文件当前的状态', 'Cannot read the current state of the project files'), since: base.at, files: [], total: 0 }
    const files = await sessionChangeList(cwd, dir, base)
    if (!files) return { ok: false, error: pick('没能比较这次会话的改动', 'Could not compare the changes from this session'), since: base.at, files: [], total: 0 }
    return { ok: true, since: base.at, files: files.slice(0, MAX_LISTED_CHANGES), total: files.length }
  })
}

export function sessionFileDiff(cwd: string, sessionKey: string, path: string, version: string): Promise<SessionFileDiff> {
  const failed = (error: string): SessionFileDiff => ({ ok: false, error, patch: '', truncated: false, binary: false })
  const safe = isCheckpointableDir(cwd) ? safeSessionPath(cwd, path) : null
  if (!safe || !sessionKey) return Promise.resolve(failed(pick('路径不合法', 'Invalid path')))
  return serialized(projectDir(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd, 'throw').catch(() => null)
    const base = index ? sessionBaseline(index, sessionKey) : null
    if (!base) return failed(pick('这次会话没有存档', 'This session has no checkpoint'))
    const entry = (await sessionEntries(cwd, dir, base, safe))?.[0]
    if (!entry || entry.version !== version) return failed(changedMessage())
    const res = await shadowGit(cwd, dir, ['diff', '--cached', '--no-renames', '--no-color', '--no-ext-diff', base.sha, '--', literal(safe)], { allowFailure: true })
    if (!res.ok) return failed(res.error || pick('没能读取改动', 'Could not read the change'))
    const binary = /^Binary files /m.test(res.stdout)
    const truncated = res.stdout.length > MAX_SESSION_PATCH_BYTES
    return { ok: true, patch: binary ? '' : res.stdout.slice(0, MAX_SESSION_PATCH_BYTES), truncated, binary }
  })
}

// Puts one file back to how it was before this session's first message.
export function revertSessionFile(cwd: string, sessionKey: string, path: string, version: string, stillActive: () => boolean = () => true): Promise<SessionFileRevert> {
  const safe = isCheckpointableDir(cwd) ? safeSessionPath(cwd, path) : null
  if (!safe || !sessionKey) return Promise.resolve({ ok: false, error: pick('路径不合法', 'Invalid path') })
  return serialized(projectDir(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd, 'throw').catch(() => null)
    const base = index ? sessionBaseline(index, sessionKey) : null
    if (!base) return { ok: false, error: pick('这次会话没有存档', 'This session has no checkpoint') }
    const entry = (await sessionEntries(cwd, dir, base, safe))?.[0]
    if (!entry || entry.version !== version || !(await matchesDisk(cwd, entry).catch(() => false)) || !stillActive()) {
      return { ok: false, error: changedMessage() }
    }
    if (entry.status === 'A') {
      await rm(join(cwd, safe))
      return { ok: true }
    }
    const res = await shadowGit(cwd, dir, ['checkout', base.sha, '--', literal(safe)], { allowFailure: true })
    return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() || res.error || pick('还原失败', 'Restore failed') }
  })
}

async function hasCorruptBackup(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).some((name) => name.startsWith('index.json.corrupt-'))
  } catch {
    return true
  }
}

async function orphanRefs(cwd: string, dir: string, alive: Set<string>): Promise<string[]> {
  const listed = await shadowGit(cwd, dir, ['for-each-ref', '--format=%(refname)', 'refs/cp/'], { allowFailure: true, timeout: 30_000 })
  if (!listed.ok) return []
  const orphans: string[] = []
  for (const line of listed.stdout.split('\n')) {
    const match = /^refs\/cp\/([0-9a-f]{40})$/.exec(line.trim())
    if (match && !alive.has(match[1])) orphans.push(match[1])
  }
  return orphans
}

export async function pruneCheckpoints(now = Date.now()): Promise<void> {
  let dirs: string[]
  try {
    dirs = await readdir(ROOT)
  } catch {
    return
  }
  for (const name of dirs) {
    const dir = join(ROOT, name)
    // 首次写入还没有 index.json，不能靠索引里的 cwd 找项目锁。
    const lockKey = dir
    await serialized(lockKey, async () => {
    try {
      const st = await stat(dir)
      if (!st.isDirectory()) return
      const index = await readIndex(dir, '', 'throw')
      await removeStaleTemp(dir)
      const kept = index.records.filter((r) => now - r.at < KEEP_MS)
      if (!kept.length) {
        await rm(dir, { recursive: true, force: true })
        return
      }
      await pruneFileEdits(dir, Math.min(...kept.map((r) => r.since ?? r.at))).catch(() => undefined)
      const alive = new Set(kept.flatMap(shasOf))
      const dropped = new Set(index.records.flatMap(shasOf).filter((sha) => !alive.has(sha)))
      const cwd = index.cwd
      const orphans = cwd && existsSync(cwd) && !(await hasCorruptBackup(dir)) ? await orphanRefs(cwd, dir, alive) : []
      if (kept.length === index.records.length && !orphans.length) return
      let gcAt = index.lastGcAt
      if (cwd && existsSync(cwd)) {
        await dropRefs(cwd, dir, [...dropped, ...orphans])
        if (now - (index.lastGcAt ?? 0) >= GC_INTERVAL_MS) {
          maintenance.set(lockKey, 'gc')
          try {
            await shadowGit(cwd, dir, ['gc', '--prune=now', '--quiet'], { allowFailure: true, timeout: 120_000 })
          } finally {
            maintenance.delete(lockKey)
          }
          gcAt = now
        }
      }
      if (index.lastSha && !alive.has(index.lastSha)) {
        delete index.lastSha
        delete index.lastTree
      }
      await writeIndex(dir, { ...index, records: kept, ...(gcAt ? { lastGcAt: gcAt } : {}) })
    } catch {
    }
    })
  }
}
