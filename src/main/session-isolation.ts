import { pick } from '../shared/ui-lang'
import { existsSync, lstatSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { backupCorruptOnce, readOptionalText, writeIfUnchanged } from './persisted-document'
import { gitRun, readStatus, resolveRepo } from './git-service'
import { createWorktree } from './git-worktree'
import { YAN_DIR } from './paths'

const AUTO_ISOLATION_FILE_NAME = 'auto-isolation.json'
const MAX_RECORDS = 500
const MAX_TEXT = 4096
const GIT_WRITE_TIMEOUT = 120_000

export interface AutoIsolationRecord {
  worktree: string
  repoRoot: string
  mainCwd: string
  branch: string
  baseBranch: string
  sessionId: string
  createdAt: number
  syncedAt?: number
}

export type IsolationOutcome =
  | { ok: true; record: AutoIsolationRecord; timings: { repoMs: number; checkoutMs: number } }
  | { ok: false; reason: string }

export type PendingChanges =
  | { ok: true; files: number; commits: number }
  | { ok: false; detail: string }

function text(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, MAX_TEXT) : ''
}

export function isolationCwdKey(value: string): string {
  return String(value ?? '').replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
}

export function isolatedSessionCwd(record: Pick<AutoIsolationRecord, 'worktree' | 'repoRoot' | 'mainCwd'>): string {
  if (!record.repoRoot) return record.worktree
  const sub = relative(resolve(record.repoRoot), resolve(record.mainCwd))
  if (!sub || sub.startsWith('..') || isAbsolute(sub)) return record.worktree
  return join(record.worktree, sub)
}

export function autoIsolationBranch(now: Date = new Date()): string {
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0')
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}${pad(now.getMilliseconds(), 3)}`
  return `Inkstone/${stamp}`
}

export function sanitizeAutoIsolationDocument(raw: unknown): { version: 1; records: AutoIsolationRecord[] } {
  const source = raw as { records?: unknown } | null
  const list = Array.isArray(source?.records) ? source.records : []
  const records: AutoIsolationRecord[] = []
  for (const item of list) {
    const x = item as Record<string, unknown> | null
    const worktree = text(x?.worktree)
    const mainCwd = text(x?.mainCwd)
    const branch = text(x?.branch)
    if (!worktree || !mainCwd || !branch) continue
    records.push({
      worktree,
      repoRoot: text(x?.repoRoot),
      mainCwd,
      branch,
      baseBranch: text(x?.baseBranch),
      sessionId: text(x?.sessionId),
      createdAt: Number.isFinite(x?.createdAt) ? Number(x?.createdAt) : 0,
      ...(Number.isFinite(x?.syncedAt) ? { syncedAt: Number(x?.syncedAt) } : {})
    })
  }
  return { version: 1, records: records.slice(-MAX_RECORDS) }
}

function autoIsolationDocumentPath(root: string = YAN_DIR): string {
  return join(root, AUTO_ISOLATION_FILE_NAME)
}

export class AutoIsolationStore {
  private readonly root: string
  private records: AutoIsolationRecord[] = []
  private loaded = false
  private tail: Promise<unknown> = Promise.resolve()

  constructor(options: { root?: string } = {}) {
    this.root = options.root ?? YAN_DIR
  }

  private update(change?: (records: AutoIsolationRecord[]) => AutoIsolationRecord[]): Promise<void> {
    const run = async () => {
      if (!change && this.loaded) return
      const file = autoIsolationDocumentPath(this.root)
      const snapshot = await readOptionalText(file)
      let doc: { version?: unknown; records?: unknown } | null = null
      try {
        if (snapshot !== null) doc = JSON.parse(snapshot)
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
      const { records } = sanitizeAutoIsolationDocument(doc)
      const damaged = snapshot !== null && (doc?.version !== 1 || !Array.isArray(doc.records) || records.length !== doc.records.length)
      if (damaged) await backupCorruptOnce(file, snapshot)
      const alive = records.filter(({ worktree }) => {
        try {
          lstatSync(worktree)
          return true
        } catch (error) {
          return (error as NodeJS.ErrnoException).code !== 'ENOENT'
        }
      })
      const next = change ? change(alive) : alive
      if (damaged || next !== alive || alive.length !== records.length) {
        await writeIfUnchanged(file, snapshot, `${JSON.stringify({ version: 1, records: next }, null, 2)}\n`)
      }
      this.records = next
      this.loaded = true
    }
    const next = this.tail.then(run, run)
    this.tail = next.catch(() => undefined)
    return next
  }

  async load(refresh = false): Promise<AutoIsolationRecord[]> {
    await this.update(refresh ? (rows) => rows : undefined)
    return this.records
  }

  async all(): Promise<AutoIsolationRecord[]> {
    return await this.load()
  }

  async byWorktree(cwd: string): Promise<AutoIsolationRecord | null> {
    const key = isolationCwdKey(cwd)
    if (!key) return null
    await this.load()
    return this.records.find((r) => isolationCwdKey(r.worktree) === key || isolationCwdKey(isolatedSessionCwd(r)) === key) ?? null
  }

  async bySession(sessionId: string): Promise<AutoIsolationRecord | null> {
    const id = text(sessionId)
    if (!id) return null
    await this.load()
    for (let i = this.records.length - 1; i >= 0; i -= 1) {
      if (this.records[i].sessionId === id) return this.records[i]
    }
    return null
  }

  async add(record: AutoIsolationRecord): Promise<void> {
    const key = isolationCwdKey(record.worktree)
    await this.update((rows) => [...rows.filter((r) => isolationCwdKey(r.worktree) !== key), record].slice(-MAX_RECORDS))
  }

  async bindSession(worktree: string, sessionId: string): Promise<void> {
    const id = text(sessionId)
    if (!id || id.startsWith('pending:')) return
    const key = isolationCwdKey(worktree)
    await this.update((rows) => {
      const hit = rows.find((r) => isolationCwdKey(r.worktree) === key)
      if (!hit || hit.sessionId === id) return rows
      return rows.map((r) => r === hit ? { ...r, sessionId: id } : r)
    })
  }

  async remove(worktree: string): Promise<void> {
    const key = isolationCwdKey(worktree)
    await this.update((rows) => {
      const next = rows.filter((r) => isolationCwdKey(r.worktree) !== key)
      return next.length === rows.length ? rows : next
    })
  }
}

async function currentBranch(cwd: string): Promise<string> {
  const res = await gitRun(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFailure: true, timeout: 10_000 })
  return res.ok ? res.stdout.trim() : ''
}

export async function isolateCwdForConflict(
  cwd: string,
  options: { sessionId?: string; now?: Date; onCheckout?: (branch: string) => void } = {}
): Promise<IsolationOutcome> {
  const dir = resolve(cwd)
  const startedAt = performance.now()
  const repo = await resolveRepo(dir)
  if (!repo) {
    return { ok: false, reason: pick('这个文件夹不是 Git 仓库，开不了工作树', 'This folder is not a Git repository, so a worktree cannot be opened') }
  }
  const baseBranch = await currentBranch(repo.root)
  if (!baseBranch) {
    return { ok: false, reason: pick('项目当前在 detached HEAD 上，先切到一个分支再开工作树', 'The project is on a detached HEAD; switch to a branch before opening a worktree') }
  }

  const branch = autoIsolationBranch(options.now ?? new Date())
  const checkoutAt = performance.now()
  options.onCheckout?.(branch)
  const created = await createWorktree({
    cwd: repo.root,
    branch,
    startPoint: null,
    targetPath: null,
    carry: null
  })
  if (!created.ok || !created.path) {
    return { ok: false, reason: created.failure?.message ?? pick('创建工作树失败', 'Failed to create worktree') }
  }
  const timings = { repoMs: Math.round(checkoutAt - startedAt), checkoutMs: Math.round(performance.now() - checkoutAt) }

  const record: AutoIsolationRecord = {
    worktree: created.path,
    repoRoot: repo.root,
    mainCwd: dir,
    branch,
    baseBranch,
    sessionId: text(options.sessionId),
    createdAt: Date.now()
  }
  await mkdir(isolatedSessionCwd(record), { recursive: true }).catch(() => undefined)
  return { ok: true, record, timings }
}

async function changedFiles(worktree: string): Promise<number | null> {
  try {
    return (await readStatus(worktree, { timeout: 30_000 })).entries.filter((entry) => !entry.ignored).length
  } catch {
    return null
  }
}

export async function discardUnusedIsolation(record: AutoIsolationRecord): Promise<boolean> {
  if (existsSync(record.worktree)) {
    const dirty = await changedFiles(record.worktree)
    if (dirty !== 0) return false
    const ahead = await gitRun(record.mainCwd, ['rev-list', '--count', `${record.baseBranch || 'HEAD'}..${record.branch}`], {
      allowFailure: true,
      timeout: 30_000
    })
    if (!ahead.ok || Number(ahead.stdout.trim() || '0') > 0) return false
    const removed = await gitRun(record.repoRoot, ['worktree', 'remove', record.worktree], { allowFailure: true, timeout: GIT_WRITE_TIMEOUT })
    if (!removed.ok) return false
  }
  await gitRun(record.repoRoot, ['branch', '-d', record.branch], { allowFailure: true, timeout: 30_000 })
  return true
}

const GONE = (): string => pick('隔离工作树已经不在磁盘上（可能已被移除）', 'The isolated worktree is no longer on disk (it may have been removed)')

export async function pendingIsolationChanges(record: AutoIsolationRecord): Promise<PendingChanges> {
  if (!existsSync(record.worktree)) return { ok: false, detail: GONE() }
  const files = await changedFiles(record.worktree)
  if (files === null) return { ok: false, detail: pick('读不出隔离工作树的状态', 'Cannot read the isolated worktree status') }
  const base = record.baseBranch || 'HEAD'
  const ahead = await gitRun(record.repoRoot || record.mainCwd, ['rev-list', '--count', `${base}..${record.branch}`], {
    allowFailure: true,
    timeout: 30_000
  })
  if (!ahead.ok) return { ok: false, detail: ahead.error ?? pick(`找不到隔离分支 ${record.branch}`, `Isolated branch ${record.branch} not found`) }
  return { ok: true, files, commits: Number(ahead.stdout.trim() || '0') }
}
