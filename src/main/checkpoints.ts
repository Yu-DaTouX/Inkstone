import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { YAN_DIR } from './paths'
import { atomicWriteFile } from './atomic-write'
import { gitRun } from './git-service'
import { createGitDeadline, type GitDeadline } from './git-run-policy'
import {
  textFingerprint,
  type CheckpointChange,
  type CheckpointPreview,
  type CheckpointRecord,
  type CheckpointRestoreResult,
  type SessionChangeFile,
  type SessionChanges,
  type SessionFileDiff,
  type SessionFileRevert,
  type WorkspaceFit
} from '../shared/checkpoints'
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
const ATTRIBUTE_OVERRIDES = '* -text -filter -ident -working-tree-encoding\n'
const STAT_BATCH = 64
const ASSESS_TIMEOUT_MS = 8_000
const EXTRA_EXCLUDES = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.gradle/', '.next/', '.cache/', '.turbo/']

interface StoredRecord extends CheckpointRecord {
  sha: string
  /** 存档时项目里有 .git：之后 .git 没了要告诉用户，存档里没有它 */
  gitDir?: boolean
  /** 存档时因为超过单文件上限没存进去的大文件（最多记 20 个） */
  oversized?: string[]
}

interface Index {
  version: 1
  cwd: string
  records: StoredRecord[]
  lastTree?: string
  lastSha?: string
  lastGcAt?: number
}

function normalizeCwd(cwd: string): string {
  return resolve(cwd).replace(/[\\/]+$/, '').toLowerCase()
}

function projectDir(cwd: string): string {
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
function serialized<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  locks.set(key, next)
  void next.finally(() => { if (locks.get(key) === next) locks.delete(key) }).catch(() => undefined)
  return next
}

export function checkpointSkipState(cwd: string): { at: number; reason: 'maintenance' | 'busy'; count: number } | null {
  return skippedCaptures.get(normalizeCwd(cwd)) ?? null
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

async function readIndex(dir: string, cwd: string, onCorrupt: 'reset' | 'throw' = 'reset'): Promise<Index> {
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
      return { version: 1, cwd: cwd || (typeof parsed.cwd === 'string' ? parsed.cwd : ''), records: parsed.records, lastTree: parsed.lastTree, lastSha: parsed.lastSha, lastGcAt: parsed.lastGcAt }
    }
  } catch {
  }
  if (onCorrupt === 'throw') throw new Error(pick('检查点索引损坏', 'Checkpoint index is corrupted'))
  await copyFile(file, `${file}.corrupt-${Date.now()}`)
  return { version: 1, cwd, records: [] }
}

async function writeIndex(dir: string, index: Index): Promise<void> {
  await atomicWriteFile(join(dir, 'index.json'), JSON.stringify(index))
}

function shadowGit(cwd: string, dir: string, args: string[], opts: { timeout?: number; allowFailure?: boolean; stdin?: string; deadline?: GitDeadline } = {}) {
  return gitRun(
    cwd,
    [
      '--git-dir', join(dir, 'repo.git'),
      '--work-tree', cwd,
      '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.longpaths=true',
      '-c', 'gc.auto=0', '-c', 'core.fsmonitor=false',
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

async function ensureRepo(cwd: string, dir: string, deadline?: GitDeadline): Promise<boolean> {
  if (deadline?.expired()) return false
  await removeStaleTemp(dir, Date.now(), deadline)
  if (deadline?.expired()) return false
  const repo = join(dir, 'repo.git')
  if (!existsSync(join(repo, 'HEAD'))) {
    await mkdir(dir, { recursive: true })
    const res = await gitRun(cwd, ['init', '--bare', '--quiet', repo], { allowFailure: true, timeout: 20_000, deadline })
    if (!res.ok) return false
  }
  if (deadline?.expired()) return false
  const exclude = join(repo, 'info', 'exclude')
  try {
    await mkdir(join(repo, 'info'), { recursive: true })
    await writeFile(exclude, `${EXTRA_EXCLUDES.join('\n')}\n`, 'utf8')
  } catch {
  }
  if (!(await keepAttributeOverrides(dir))) return false
  return !deadline?.expired()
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

async function measureFiles(cwd: string, paths: string[], deadline?: GitDeadline): Promise<{ oversized: string[]; total: number; largest: { path: string; bytes: number } | null } | null> {
  const oversized: string[] = []
  let total = 0
  let largest: { path: string; bytes: number } | null = null
  for (let i = 0; i < paths.length; i += STAT_BATCH) {
    if (deadline?.expired()) return null
    const batch = paths.slice(i, i + STAT_BATCH)
    const sizes = await Promise.all(batch.map((p) => lstat(join(cwd, p)).then((st) => (st.isFile() ? st.size : 0), () => 0)))
    sizes.forEach((size, j) => {
      if (size > MAX_FILE_BYTES) oversized.push(batch[j])
      else total += size
      if (!largest || size > largest.bytes) largest = { path: batch[j], bytes: size }
    })
  }
  return deadline?.expired() ? null : { oversized, total, largest }
}

export function assessCheckpointFit(cwd: string): Promise<WorkspaceFit | null> {
  if (!isCheckpointableDir(cwd)) return Promise.resolve(null)
  return serialized(normalizeCwd(cwd), async () => {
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

async function snapshotTree(cwd: string, dir: string, deadline?: GitDeadline, strict = false): Promise<{ tree: string; oversized: string[] } | null> {
  const estimate = await shadowGit(cwd, dir, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { allowFailure: true, deadline })
  if (!estimate.ok) return null
  const listed = [...new Set(estimate.stdout.split('\0').filter(Boolean))]
  if (listed.length > MAX_FILES) return null
  const measured = await measureFiles(cwd, listed, deadline)
  if (!measured || measured.total > MAX_TOTAL_BYTES) return null
  const { oversized } = measured
  if (oversized.length) {
    const drop = await shadowGit(cwd, dir, ['update-index', '--force-remove', '-z', '--stdin'], { allowFailure: true, stdin: `${oversized.join('\0')}\0`, deadline })
    if (!drop.ok) return null
  }
  const addFlags = strict ? ['add', '-A'] : ['add', '-A', '--ignore-errors']
  const add = oversized.length
    ? await shadowGit(cwd, dir, [...addFlags, '--pathspec-from-file=-', '--pathspec-file-nul'], {
        allowFailure: true,
        stdin: ['.', ...oversized.map((p) => `:(exclude,literal)${p}`)].join('\0') + '\0',
        deadline
      })
    : await shadowGit(cwd, dir, addFlags, { allowFailure: true, deadline })
  if (deadline?.expired() || (!add.ok && (strict || !/permission denied|unable to index|Invalid argument|short read|failed to insert/i.test(add.stderr)))) return null
  // Both inspect the staged entries. write-tree can refresh Git's cache-tree,
  // but never changes those entries. Keep the project lock until both finish.
  const [count, written] = await Promise.allSettled([
    shadowGit(cwd, dir, ['ls-files', '--cached', '-z'], { allowFailure: true, deadline }),
    shadowGit(cwd, dir, ['write-tree'], { allowFailure: true, deadline })
  ])
  if (count.status !== 'fulfilled' || !count.value.ok || count.value.stdout.split('\0').length > MAX_FILES) return null
  if (written.status !== 'fulfilled' || deadline?.expired()) return null
  const tree = written.value
  const sha = tree.stdout.trim()
  return tree.ok && /^[0-9a-f]{40}$/.test(sha) ? { tree: sha, oversized } : null
}

async function commitTree(cwd: string, dir: string, tree: string, message: string, deadline?: GitDeadline): Promise<string | null> {
  const res = await shadowGit(cwd, dir, ['commit-tree', tree, '-m', message.slice(0, 200)], { allowFailure: true, deadline })
  const sha = res.stdout.trim()
  if (!res.ok || !/^[0-9a-f]{40}$/.test(sha)) return null
  const ref = await shadowGit(cwd, dir, ['update-ref', `refs/cp/${sha}`, sha], { allowFailure: true, deadline })
  return ref.ok ? sha : null
}

export async function captureCheckpoint(cwd: string, sessionKey: string, text: string, budgetMs = 10_000): Promise<CheckpointRecord | null> {
  if (!isCheckpointableDir(cwd) || !sessionKey) return null
  const key = normalizeCwd(cwd)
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

async function snapshotWithLockRecovery(cwd: string, dir: string, deadline?: GitDeadline, strict = false): Promise<{ tree: string; oversized: string[] } | null> {
  const first = await snapshotTree(cwd, dir, deadline, strict)
  if (first || deadline?.expired()) return first
  const lock = join(dir, 'repo.git', 'index.lock')
  if (!(await stat(lock).then((info) => info.isFile(), () => false))) return null
  if (!(await reclaimKilledGitLock(dir))) {
    console.warn('[checkpoints] snapshot blocked by index.lock that cannot be attributed to a git process of ours that already exited; skipping this checkpoint')
    return null
  }
  const retried = await snapshotTree(cwd, dir, deadline, strict)
  if (!retried) console.warn('[checkpoints] still no checkpoint after removing the leftover index.lock')
  return retried
}

async function takeSnapshot(cwd: string, sessionKey: string, text: string, kind: CheckpointRecord['kind'], deadline?: GitDeadline, strict = false): Promise<CheckpointRecord | null> {
  const dir = projectDir(cwd)
  if (deadline?.expired() || !(await ensureRepo(cwd, dir, deadline))) return null
  const snapshot = await snapshotWithLockRecovery(cwd, dir, deadline, strict)
  if (!snapshot || deadline?.expired()) return null
  const tree = snapshot.tree
  const index = await readIndex(dir, cwd)
  if (deadline?.expired()) return null
  let sha = index.lastTree === tree ? index.lastSha : undefined
  if (!sha) {
    sha = (await commitTree(cwd, dir, tree, `${kind} ${new Date().toISOString()}`, deadline)) ?? undefined
    if (!sha) return null
  }
  const record: StoredRecord = {
    id: randomUUID(),
    sessionKey,
    at: Date.now(),
    textHash: textFingerprint(text),
    preview: text.replace(/\s+/g, ' ').trim().slice(0, 80),
    kind,
    sha,
    ...(existsSync(join(cwd, '.git')) ? { gitDir: true } : {}),
    ...(snapshot.oversized.length ? { oversized: snapshot.oversized.slice(0, 20) } : {})
  }
  if (deadline?.expired()) return null
  index.records.push(record)
  index.lastTree = tree
  index.lastSha = sha
  const discarded = index.records.length > MAX_RECORDS ? index.records.splice(0, index.records.length - MAX_RECORDS) : []
  await writeIndex(dir, index)
  if (discarded.length) {
    const alive = new Set(index.records.map((r) => shaOf(r)).filter((x): x is string => !!x))
    await dropRefs(cwd, dir, discarded.map((r) => shaOf(r)).filter((x): x is string => !!x && !alive.has(x))).catch(() => undefined)
  }
  return viewOf(record)
}

function viewOf({ id, sessionKey, at, textHash, preview, kind }: StoredRecord): CheckpointRecord {
  return { id, sessionKey, at, textHash, preview, kind }
}

function shaOf(record: StoredRecord | undefined): string | null {
  const sha = record?.sha
  return typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha) ? sha : null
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

// D means absent from the snapshot, not necessarily absent on disk. Git
// read-tree --reset can silently replace an ignored file or a parent of it.
async function inspectMissing(cwd: string, target: string, saved: Set<string>, directories: Set<string>): Promise<{ conflict?: string; oversized?: string }> {
  for (let end = target.indexOf('/'); ; end = target.indexOf('/', end + 1)) {
    const path = end < 0 ? target : target.slice(0, end)
    if (end >= 0 && directories.has(path)) continue
    const info = await lstat(join(cwd, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (!info) return {}
    if (!info.isDirectory()) {
      if (end < 0 && info.isFile() && info.size > MAX_FILE_BYTES) return { oversized: path }
      return saved.has(path) ? {} : { conflict: path }
    }
    if (end < 0) return { conflict: await unsavedDescendant(cwd, path, saved) }
    directories.add(path)
  }
}

async function restorePlan(cwd: string, dir: string, sha: string): Promise<{ error: string } | { changes: CheckpointChange[]; oversized: string[] }> {
  const failed = { error: pick('没能核对将被覆盖的文件，已取消，文件没有改动', 'Could not verify files to replace; canceled, files unchanged') }
  const diff = await shadowGit(cwd, dir, ['diff-index', '--cached', '--name-status', '--no-renames', '-z', sha, '--'], { allowFailure: true })
  if (!diff.ok || diff.stdout.includes('\uFFFD')) return failed
  const parts = diff.stdout.split('\0')
  if (parts.pop() !== '' || parts.length % 2) return failed
  const changes: CheckpointChange[] = []
  const saved = new Set<string>()
  const missing: string[] = []
  for (let i = 0; i < parts.length; i += 2) {
    const status = parts[i], path = parts[i + 1]
    if (!path || !/^[MADT]$/.test(status)) return failed
    changes.push({ path, status: status === 'T' ? 'M' : status as CheckpointChange['status'] })
    // With renames disabled any saved ancestor/descendant of D must be A.
    if (status === 'A') saved.add(path)
    if (status === 'D') missing.push(path)
  }
  const oversized = new Set<string>()
  const directories = new Set<string>()
  for (let i = 0; i < missing.length; i += STAT_BATCH) {
    const batch = missing.slice(i, i + STAT_BATCH)
    const inspected = await Promise.all(batch.map(path => inspectMissing(cwd, path, saved, directories))).catch(() => null)
    if (!inspected) return failed
    for (const { conflict, oversized: skip } of inspected) {
      if (conflict) return { error: pick(
        `“${conflict}”未纳入快照，回退会覆盖它。请先移走或备份该路径再重试。`,
        `“${conflict}” is outside the snapshot and would be overwritten. Move it aside before retrying.`
      ) }
      if (skip) oversized.add(skip)
    }
  }
  return { changes: changes.filter(change => !oversized.has(change.path)), oversized: [...oversized] }
}

async function savedPaths(dir: string, sha: string): Promise<string[] | null> {
  const listed = await gitRun(dir, ['--git-dir', join(dir, 'repo.git'), 'ls-tree', '-r', '-z', '--name-only', sha], { allowFailure: true, timeout: 60_000 })
  return listed.ok ? listed.stdout.split('\0').filter(Boolean) : null
}

/** 存档找不回的东西：项目的 .git 已被删掉、当时没存的大文件已经不见 */
function previewLosses(cwd: string, record: StoredRecord): Pick<CheckpointPreview, 'gitDirLost' | 'unsavedLost'> {
  const gitDirLost = record.gitDir === true && !existsSync(join(cwd, '.git'))
  const unsavedLost = (record.oversized ?? []).filter((path) => !existsSync(join(cwd, path)))
  return { ...(gitDirLost ? { gitDirLost } : {}), ...(unsavedLost.length ? { unsavedLost } : {}) }
}

export function previewCheckpoint(cwd: string, recordId: string): Promise<CheckpointPreview> {
  return serialized(normalizeCwd(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd)
    const record = index.records.find((r) => r.id === recordId)
    const sha = shaOf(record)
    if (!record || !sha) return { ok: false, error: pick('找不到这个检查点（可能已过期被清理）', 'Checkpoint not found (it may have expired)'), changes: [], total: 0 }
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
    const plan = await restorePlan(cwd, dir, sha)
    if ('error' in plan) return { ok: false, error: plan.error, changes: [], total: 0 }
    return { ok: true, ...losses, changes: plan.changes.slice(0, MAX_LISTED_CHANGES), total: plan.changes.length }
  })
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
  return serialized(normalizeCwd(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd)
    const target = index.records.find((r) => r.id === recordId)
    const sha = shaOf(target)
    if (!target || !sha) return { ok: false, error: pick('找不到这个检查点（可能已过期被清理）', 'Checkpoint not found (it may have expired)'), restored: 0 }
    if (!existsSync(cwd)) {
      // 项目文件夹整个被删：先按原路径建回空文件夹，后面照常存一份「回退前」再恢复
      try {
        await mkdir(cwd, { recursive: true })
      } catch (error) {
        return { ok: false, error: pick(`没能重建项目文件夹：${error instanceof Error ? error.message : String(error)}`, `Could not recreate the project folder: ${error instanceof Error ? error.message : String(error)}`), restored: 0 }
      }
    }
    const before = await takeSnapshot(cwd, sessionKey || target.sessionKey, `回退前：${target.preview}`, 'restore', undefined, true)
    if (!before) return { ok: false, error: pick('回退前没能完整存下现在的状态（可能有文件被占用），已取消，文件没有改动', 'Could not save a complete snapshot before rollback (a file may be locked); canceled, files unchanged'), restored: 0 }
    const beforeSha = shaOf((await readIndex(dir, cwd)).records.find((r) => r.id === before.id))
    const plan = await restorePlan(cwd, dir, sha)
    if ('error' in plan) return { ok: false, error: plan.error, restored: 0 }
    let restoreTree = sha
    if (plan.oversized.length) {
      const narrowed = beforeSha ? await treeWithout(cwd, dir, sha, beforeSha, plan.oversized) : null
      if (!narrowed) return { ok: false, error: pick('没能避开超大文件，已取消，文件没有改动', 'Could not skip oversized files; canceled, files unchanged'), undoId: before.id, restored: 0 }
      restoreTree = narrowed
    }
    const reset = await shadowGit(cwd, dir, ['read-tree', '-u', '--reset', restoreTree], { allowFailure: true })
    if (!reset.ok) return {
      ok: false,
      mayHaveChanged: true,
      error: pick(`恢复失败，工作区可能已部分变更；可用撤销检查点 ${before.id} 恢复回退前状态。${reset.error ? ` ${reset.error}` : ''}`, `Restore failed; the workspace may be partly changed. Undo checkpoint ${before.id} restores the pre-rollback state.${reset.error ? ` ${reset.error}` : ''}`),
      undoId: before.id,
      restored: 0
    }
    return { ok: true, undoId: before.id, restored: plan.changes.length }
  })
}

const MAX_SESSION_PATCH_BYTES = 512 * 1024

function sessionBaseline(index: Index, sessionKey: string): { sha: string; at: number } | null {
  let first: StoredRecord | null = null
  for (const record of index.records) {
    if (record.sessionKey !== sessionKey || record.kind !== 'turn' || !shaOf(record)) continue
    if (!first || record.at < first.at) first = record
  }
  const sha = shaOf(first ?? undefined)
  return first && sha ? { sha, at: first.at } : null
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

async function sessionChangeList(cwd: string, dir: string, sha: string): Promise<SessionChangeFile[] | null> {
  const [names, counts] = await Promise.all([
    shadowGit(cwd, dir, ['diff-index', '--cached', '--name-status', '--no-renames', '-z', sha, '--'], { allowFailure: true }),
    shadowGit(cwd, dir, ['diff-index', '--cached', '--numstat', '--no-renames', '-z', sha, '--'], { allowFailure: true })
  ])
  if (!names.ok || !counts.ok) return null
  const parts = names.stdout.split('\0')
  parts.pop()
  const stats = new Map<string, { added: number | null; removed: number | null; binary: boolean }>()
  for (const row of counts.stdout.split('\0')) {
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(row)
    if (!match) continue
    const binary = match[1] === '-' && match[2] === '-'
    stats.set(match[3], { added: binary ? null : Number(match[1]), removed: binary ? null : Number(match[2]), binary })
  }
  const files: SessionChangeFile[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i], path = parts[i + 1]
    if (!path || !/^[MADT]$/.test(status)) return null
    const stat = stats.get(path) ?? { added: null, removed: null, binary: false }
    files.push({ path, status: status === 'T' ? 'M' : status as SessionChangeFile['status'], ...stat })
  }
  return files
}

// Compares the files now against the snapshot taken before this session's first
// message. Only the shadow index is refreshed; no checkpoint record is written.
export function listSessionChanges(cwd: string, sessionKey: string): Promise<SessionChanges> {
  if (!isCheckpointableDir(cwd) || !sessionKey) return Promise.resolve({ ok: true, since: null, files: [], total: 0 })
  return serialized(normalizeCwd(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd, 'throw').catch(() => null)
    const base = index ? sessionBaseline(index, sessionKey) : null
    if (!base) return { ok: true, since: null, files: [], total: 0 }
    if (!(await snapshotWithLockRecovery(cwd, dir))) return { ok: false, error: pick('没能读取项目文件当前的状态', 'Cannot read the current state of the project files'), since: base.at, files: [], total: 0 }
    const files = await sessionChangeList(cwd, dir, base.sha)
    if (!files) return { ok: false, error: pick('没能比较这次会话的改动', 'Could not compare the changes from this session'), since: base.at, files: [], total: 0 }
    return { ok: true, since: base.at, files: files.slice(0, MAX_LISTED_CHANGES), total: files.length }
  })
}

export function sessionFileDiff(cwd: string, sessionKey: string, path: string): Promise<SessionFileDiff> {
  const failed = (error: string): SessionFileDiff => ({ ok: false, error, patch: '', truncated: false, binary: false })
  const safe = isCheckpointableDir(cwd) ? safeSessionPath(cwd, path) : null
  if (!safe || !sessionKey) return Promise.resolve(failed(pick('路径不合法', 'Invalid path')))
  return serialized(normalizeCwd(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd, 'throw').catch(() => null)
    const base = index ? sessionBaseline(index, sessionKey) : null
    if (!base) return failed(pick('这次会话没有存档', 'This session has no checkpoint'))
    const res = await shadowGit(cwd, dir, ['diff', '--cached', '--no-renames', '--no-color', '--no-ext-diff', base.sha, '--', literal(safe)], { allowFailure: true })
    if (!res.ok) return failed(res.error || pick('没能读取改动', 'Could not read the change'))
    const binary = /^Binary files /m.test(res.stdout)
    const truncated = res.stdout.length > MAX_SESSION_PATCH_BYTES
    return { ok: true, patch: binary ? '' : res.stdout.slice(0, MAX_SESSION_PATCH_BYTES), truncated, binary }
  })
}

// Puts one file back to how it was before this session's first message.
export function revertSessionFile(cwd: string, sessionKey: string, path: string): Promise<SessionFileRevert> {
  const safe = isCheckpointableDir(cwd) ? safeSessionPath(cwd, path) : null
  if (!safe || !sessionKey) return Promise.resolve({ ok: false, error: pick('路径不合法', 'Invalid path') })
  return serialized(normalizeCwd(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd, 'throw').catch(() => null)
    const base = index ? sessionBaseline(index, sessionKey) : null
    if (!base) return { ok: false, error: pick('这次会话没有存档', 'This session has no checkpoint') }
    if (!(await snapshotWithLockRecovery(cwd, dir))) return { ok: false, error: pick('没能读取项目文件当前的状态，文件没有改动', 'Cannot read the current state of the project files; nothing changed') }
    const files = await sessionChangeList(cwd, dir, base.sha)
    const change = files?.find((file) => file.path === safe)
    if (!change) return { ok: false, error: pick('这个文件已经和会话开始时一样了', 'This file already matches the start of the session') }
    if (change.status === 'A') {
      const target = join(cwd, safe)
      const info = await lstat(target).catch(() => null)
      if (info?.isDirectory()) return { ok: false, error: pick('这里现在是一个文件夹，没有删除', 'This path is now a folder; nothing was deleted') }
      if (info) await rm(target, { force: true })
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
    const initial = await readIndex(dir, '', 'throw').catch(() => null)
    if (!initial) continue
    const lockKey = initial.cwd ? normalizeCwd(initial.cwd) : `checkpoint-dir:${name}`
    await serialized(lockKey, async () => {
    try {
      const st = await stat(dir)
      if (!st.isDirectory()) return
      await removeStaleTemp(dir)
      const index = await readIndex(dir, '', 'throw')
      const kept = index.records.filter((r) => now - r.at < KEEP_MS)
      if (!kept.length) {
        await rm(dir, { recursive: true, force: true })
        return
      }
      const alive = new Set(kept.map((r) => shaOf(r)).filter((s): s is string => !!s))
      const dropped = new Set(index.records.map((r) => shaOf(r)).filter((s): s is string => !!s && !alive.has(s)))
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
      await writeIndex(dir, { ...index, records: kept, ...(gcAt ? { lastGcAt: gcAt } : {}) })
    } catch {
    }
    })
  }
}
