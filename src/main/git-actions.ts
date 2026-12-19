import { pick } from '../shared/ui-lang'
import { isAbsolute, join, resolve } from 'node:path'
import { stat, unlink } from 'node:fs/promises'
import type { GitRepoState } from '../shared/git'
import {
  buildCommitArgs,
  buildCreateBranchArgs,
  buildFetchArgs,
  buildPushArgs,
  buildSetUpstreamAfterCreateArgs,
  buildStageAllArgs,
  buildStageArgs,
  buildSwitchArgs,
  buildUnstageAllArgs,
  buildUnstageArgs,
  classifyGitFailure,
  expectedMismatch,
  hookFailure,
  MAX_ACTION_PATHS,
  staleFailure,
  summarizeFiles,
  timeoutFailure,
  validateBranchName,
  validateCommitMessage
} from '../shared/git-actions'
import type { GitActionExpected, GitActionRequest, GitActionResult, GitDiscardRequest, GitFailure } from '../shared/git-actions'
import { gitRun, readExpected, readRepoState, readStatus, refExists, resolveRepo, safeRepoPath } from './git-service'
import { discardFileVersion, discardSnapshot, validDiscardPaths } from './git-discard'
import { checkSwitch } from './git-branch-switch'
import { decidePrBranch, normalizeRepoKey, prBranchCandidates, pushRightsNote, type PrCheckoutOptions } from './git-pr-branch'
import type { RepoIdentity } from './git-service'

const WRITE_TIMEOUT = 120_000
const NETWORK_TIMEOUT = 90_000

let ctx: WriteContext = {}

export function configureWriteContext(next: WriteContext): void {
  ctx = next
}

export interface WriteContext {
  hasRunningTask?: (cwd: string) => boolean
}

const queues = new Map<string, Promise<unknown>>()

function withRepoLock<T>(repoId: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(repoId) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  queues.set(
    repoId,
    next.then(
      () => undefined,
      () => undefined
    )
  )
  return next
}

export { readExpected } from './git-service'

type GuardLevel = "none" | "head" | "full"

function guardExpected(
  actual: GitActionExpected,
  expected: GitActionExpected,
  level: GuardLevel = "none"
): GitFailure | null {
  if (level === "none") return null
  if (level === "head") {
    if (expected.head === actual.head) return null
    return staleFailure(["HEAD"])
  }
  const changed = expectedMismatch(expected, actual)
  if (!changed) return null
  return staleFailure(changed)
}

type PrepareResult = { ok: true; repo: RepoIdentity } | { ok: false; failure: GitFailure }

async function prepare(cwd: string): Promise<PrepareResult> {
  const repo = await resolveRepo(cwd)
  if (!repo) {
    return {
      ok: false,
      failure: { code: "not-a-repo", message: pick("这个目录不是 Git 仓库", "This folder is not a Git repository"), retrySafe: true }
    }
  }
  return { ok: true, repo }
}

async function finish(
  repo: RepoIdentity,
  headBefore: string | null,
  summary: string,
  extra: Partial<GitActionResult> = {},
  withRefs = true
): Promise<GitActionResult> {
  const state: GitRepoState | null = await readRepoState(repo.root, withRefs ? {} : { withRefs: false }).catch(() => null)
  return {
    ok: true,
    summary,
    headBefore,
    headAfter: state?.head ?? null,
    ...(state ? { state } : {}),
    ...extra
  }
}

async function runWrite(
  root: string,
  args: string[],
  opts: { timeout?: number } = {}
): Promise<{ ok: true; stdout: string; stderr: string } | { ok: false; failure: GitFailure; timedOut: boolean }> {
  try {
    const res = await gitRun(root, args, { allowFailure: true, timeout: opts.timeout ?? WRITE_TIMEOUT })
    const timedOut = res.timedOut === true
    if (res.ok) return { ok: true, stdout: res.stdout, stderr: res.stderr }
    return {
      ok: false,
      failure: timedOut ? timeoutFailure(res.error ?? res.stderr ?? res.stdout) : classifyGitFailure(res.stderr || res.stdout),
      timedOut
    }
  } catch (error) {
    const detail = error as { message?: unknown; timedOut?: boolean }
    const message = String(detail.message ?? error)
    const timedOut = detail.timedOut === true || /timed? ?out|killed|SIGTERM/i.test(message)
    return {
      ok: false,
      failure: timedOut ? timeoutFailure(message) : classifyGitFailure(message),
      timedOut
    }
  }
}

function normalizePaths(paths: unknown): { paths: string[]; rejected: string[] } {
  const list = Array.isArray(paths) ? paths : []
  const out: string[] = []
  const rejected: string[] = []
  for (const raw of list.slice(0, MAX_ACTION_PATHS)) {
    const safe = safeRepoPath(String(raw ?? ''))
    if (!safe) rejected.push(String(raw ?? ''))
    else out.push(safe)
  }
  if (list.length > MAX_ACTION_PATHS) rejected.push(pick(`（超过 ${MAX_ACTION_PATHS} 个的上限）`, `(over the limit of ${MAX_ACTION_PATHS})`))
  return { paths: out, rejected }
}

async function stageOrUnstage(
  request: Extract<GitActionRequest, { kind: 'stage' | 'unstage' }>
): Promise<GitActionResult> {
  const prep = await prepare(request.cwd)
  if (!prep.ok) return { ok: false, failure: prep.failure }
  const repo = prep.repo

  const { paths, rejected } = normalizePaths(request.paths)
  if (paths.length === 0) {
    return {
      ok: false,
      failure: {
        code: 'path-rejected',
        message: rejected.length ? pick('路径不合法或不在仓库内', 'Invalid path or outside the repository') : pick('没有选中文件', 'No files selected'),
        ...(rejected.length ? { detail: rejected.join('\n') } : {}),
        retrySafe: true
      }
    }
  }

  return withRepoLock(repo.repoId, async () => {

    const state = await readRepoState(repo.root, { withRefs: false })
    const headBefore = state?.head ?? null
    const hasHead = !!state?.hasCommit
    const args = request.kind === 'stage' ? buildStageArgs(paths) : buildUnstageArgs(paths, hasHead)
    const res = await runWrite(repo.root, args, { timeout: 30_000 })
    if (!res.ok) return { ok: false, failure: res.failure, headBefore, headAfter: headBefore }

    const verb = request.kind === 'stage' ? pick('已暂存', 'Staged') : pick('已取消暂存', 'Unstaged')
    return finish(repo, headBefore, summarizeFiles(verb, paths), {}, false)
  })
}

// Paths tracked in HEAD go back to HEAD in both the index and the worktree;
// anything else is new since HEAD, so it is dropped from the index and deleted.
async function discardPaths(request: GitDiscardRequest): Promise<GitActionResult> {
  const { paths, expected } = request
  const expired = (): GitActionResult => ({ ok: false, failure: staleFailure(paths) })
  if (!request.confirmation || !validDiscardPaths(paths)) return expired()
  const repo = await resolveRepo(request.cwd, true).catch(() => null)
  if (!repo || repo.root !== request.root) return expired()
  return withRepoLock(repo.repoId, async () => {
    if (ctx.hasRunningTask?.(repo.root)) {
      return { ok: false, failure: { code: 'busy', message: pick('这个目录有正在运行的任务，暂时不能撤销改动', 'A task is running in this folder. Cannot undo changes now'), retrySafe: true } }
    }
    const current = await readExpected(repo.root, { strict: true, withStatus: true }).catch(() => null)
    if (!current) return expired()
    const stale = guardExpected(current.expected, expected, 'full')
    if (stale) return { ok: false, failure: stale }
    const headBefore = current.expected.head
    const selected = new Set(paths)
    const changed = new Set<string>()
    const indexed = new Set<string>()
    const originals = new Set<string>()
    for (const entry of current.status.entries) {
      // Even a literal Git pathspec can recursively match staged descendants of a missing file.
      for (let slash = entry.path.indexOf('/'); slash >= 0; slash = entry.path.indexOf('/', slash + 1)) {
        if (selected.has(entry.path.slice(0, slash))) return expired()
      }
      if (!selected.has(entry.path) && !(entry.origPath && selected.has(entry.origPath))) continue
      if (entry.ignored || entry.unmerged) return expired()
      changed.add(entry.path)
      if (!entry.untracked) indexed.add(entry.path)
      if (entry.origPath) {
        if (entry.x !== 'R' || !selected.has(entry.path) || !selected.has(entry.origPath)) return expired()
        originals.add(entry.origPath)
      }
    }
    if (paths.some((path) => !changed.has(path) && !originals.has(path))) return expired()
    const tracked = new Set<string>()
    if (headBefore) {
      const listed = await gitRun(repo.root, ['--literal-pathspecs', 'ls-tree', '-z', headBefore, '--', ...paths], { timeout: 30_000 })
      for (const record of listed.stdout.split('\0').filter(Boolean)) {
        const path = record.slice(record.indexOf('\t') + 1)
        if (!record.startsWith('100') || !selected.has(path)) return expired()
        tracked.add(path)
      }
    }
    // With a commit, restore both sides of a staged rename in one Git operation.
    const restore: string[] = []
    const fresh: string[] = []
    for (const path of paths) {
      if (tracked.has(path) || (headBefore && indexed.has(path))) restore.push(path)
      else fresh.push(path)
    }
    const snapshot = await discardSnapshot(repo, request).catch(() => null)
    if (!snapshot || snapshot.digest !== request.confirmation) return expired()
    // A recreated rename source is an independent file, not part of the rename.
    for (const path of originals) if (snapshot.versions.get(path) !== 'missing') return expired()
    if (restore.length) {
      const res = await runWrite(repo.root, ['--literal-pathspecs', 'restore', `--source=${headBefore}`, '--staged', '--worktree', '--', ...restore], { timeout: 30_000 })
      if (!res.ok) return { ok: false, failure: res.failure, headBefore, headAfter: headBefore }
    }
    if (fresh.length) {
      if (!headBefore && indexed.size) {
        const res = await runWrite(repo.root, ['--literal-pathspecs', 'rm', '--cached', '--quiet', '--ignore-unmatch', '--', ...indexed], { timeout: 30_000 })
        if (!res.ok) return { ok: false, failure: res.failure, headBefore, headAfter: headBefore }
      }
      for (const path of fresh) {
        const version = await discardFileVersion(repo.root, path).catch(() => null)
        if (version !== snapshot.versions.get(path)) return expired()
        if (version !== 'missing') await unlink(join(repo.root, path))
      }
    }
    return finish(repo, headBefore, summarizeFiles(pick('已撤销改动', 'Undid changes'), paths), {}, false)
  })
}

async function stageOrUnstageAll(
  request: Extract<GitActionRequest, { kind: 'stage-all' | 'unstage-all' }>
): Promise<GitActionResult> {
  const prep = await prepare(request.cwd)
  if (!prep.ok) return { ok: false, failure: prep.failure }
  const repo = prep.repo

  return withRepoLock(repo.repoId, async () => {

    const state = await readRepoState(repo.root, { withRefs: false })
    const headBefore = state?.head ?? null
    const hasHead = !!state?.hasCommit
    const args = request.kind === 'stage-all' ? buildStageAllArgs() : buildUnstageAllArgs(hasHead)
    const res = await runWrite(repo.root, args, { timeout: 60_000 })
    if (!res.ok) return { ok: false, failure: res.failure, headBefore, headAfter: headBefore }

    return finish(repo, headBefore, request.kind === 'stage-all' ? pick('已暂存全部变更', 'Staged all changes') : pick('已取消暂存全部变更', 'Unstaged all changes'), {}, false)
  })
}

const HOOK_NAMES = ['pre-commit', 'prepare-commit-msg', 'commit-msg']

async function maybeHookFailure(root: string, failure: GitFailure): Promise<GitFailure> {
  if (failure.code !== 'unknown') return failure
  const found: string[] = []
  for (const name of HOOK_NAMES) {
    const res = await gitRun(root, ['rev-parse', '--git-path', `hooks/${name}`], {
      allowFailure: true,
      timeout: 8000
    })
    if (!res.ok) continue
    const rel = res.stdout.trim()
    if (!rel) continue
    const abs = isAbsolute(rel) ? rel : resolve(root, rel)
    if (await stat(abs).then((s) => s.isFile(), () => false)) found.push(name)
  }
  if (found.length === 0) return failure
  return hookFailure(failure.detail ?? '', found)
}

async function commitChanges(request: Extract<GitActionRequest, { kind: 'commit' }>): Promise<GitActionResult> {
  const invalid = validateCommitMessage(request.message)
  if (invalid) return { ok: false, failure: invalid }

  const prep = await prepare(request.cwd)
  if (!prep.ok) return { ok: false, failure: prep.failure }
  const repo = prep.repo

  return withRepoLock(repo.repoId, async () => {
    const before = await readExpected(repo.root)
    const stale = guardExpected(before, request.expected, 'full')
    if (stale) return { ok: false, failure: stale }
    const res = await runWrite(repo.root, buildCommitArgs(request.message))

    if (!res.ok) {
      if (res.timedOut) {
        const after = await readExpected(repo.root)
        const committed = after.head !== before.head
        const state = await readRepoState(repo.root).catch(() => null)
        return {
          ok: false,
          failure: committed
            ? {
                code: 'timeout',
                message: pick('操作超时，但提交**已经完成**', 'Timed out, but the commit **was completed**'),
                hint: pick('不需要再提交一次；刷新看历史即可', 'No need to commit again. Refresh to see history'),
                retrySafe: false
              }
            : res.failure,
          headBefore: before.head,
          headAfter: after.head,
          committed,
          ...(committed && state?.head ? { commit: shortOf(state.head) } : {}),
          ...(state ? { state } : {})
        }
      }
      return {
        ok: false,
        failure: await maybeHookFailure(repo.root, res.failure),
        headBefore: before.head,
        headAfter: before.head
      }
    }

    const state = await readRepoState(repo.root).catch(() => null)
    const head = state?.head ?? null
    const fromStdout = /\[[^\]]*?([0-9a-f]{7,40})\]/.exec(res.stdout)?.[1] ?? null
    return {
      ok: true,
      summary: pick('已提交', 'Committed'),
      headBefore: before.head,
      headAfter: head,
      committed: true,
      commit: fromStdout ?? (head ? shortOf(head) : null),
      ...(state ? { state } : {})
    }
  })
}

function shortOf(head: string): string {
  return head.slice(0, 7)
}

function runningFailure(kind: 'switch' | 'create'): GitFailure {
  return {
    code: 'busy',
    message:
      kind === 'switch'
        ? pick('这个目录有正在运行的任务，暂时不能切换分支', 'A task is running in this folder. Cannot switch branch now')
        : pick('这个目录有正在运行的任务，暂时不能新建并切换分支', 'A task is running in this folder. Cannot create and switch branch now'),
    hint: pick('等它跑完（或先停止该会话）再切 —— 中途换掉工作区文件会让正在跑的任务读到混乱的代码', 'Wait for it to finish (or stop the session) first. Swapping files mid-run corrupts what the task reads'),
    retrySafe: true
  }
}

async function switchDirtyFailure(root: string, branch: string): Promise<GitFailure | null> {
  const status = await readStatus(root).catch(() => null)
  if (!status) {
    return {
      code: 'unknown',
      message: pick('读不到仓库状态（Git 无响应或被锁），暂时不能切换分支', 'Cannot read repository state (Git unresponsive or locked). Cannot switch branch now'),
      retrySafe: true
    }
  }
  const entries = status.entries.filter((entry) => !entry.ignored)
  const dirty = entries.flatMap((entry) => (entry.origPath ? [entry.path, entry.origPath] : [entry.path]))
  let targetChanged: string[] | null = null
  if (dirty.length > 0) {
    const target = await gitRun(root, ['rev-parse', '--verify', '--quiet', `${branch}^{commit}`], { allowFailure: true, timeout: 8000 })
    const sha = target.ok ? target.stdout.trim() : ''
    const diff = /^[0-9a-f]{40,64}$/.test(sha)
      ? await gitRun(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', 'HEAD', sha], { allowFailure: true })
      : null
    targetChanged = diff?.ok ? diff.stdout.split('\0').filter(Boolean) : null
  }
  const check = checkSwitch({
    unmerged: entries.some((entry) => entry.unmerged),
    dirty,
    targetChanged,
    caseInsensitive: process.platform === 'win32' || process.platform === 'darwin'
  })
  if (!check.blocked) return null
  const shown = check.paths.slice(0, 10)
  return {
    code: 'dirty-blocks-switch',
    message:
      check.reason === 'unmerged'
        ? pick('还有未解决的合并冲突，暂时不能切换分支', 'Unresolved merge conflicts. Cannot switch branch now')
        : check.reason === 'overlap'
          ? pick(`${check.paths.length} 个未提交的文件与目标分支的改动重叠`, `${check.paths.length} uncommitted files overlap with the target branch's changes`)
          : pick('读不出目标分支的改动，工作区有未提交的文件时暂不切换', 'Cannot read the target branch\'s changes. Not switching while there are uncommitted files'),
    ...(shown.length ? { detail: [...shown, ...(check.paths.length > shown.length ? [pick(`…还有 ${check.paths.length - shown.length} 个`, `…and ${check.paths.length - shown.length} more`)] : [])].join('\n') } : {}),
    hint: pick('先提交或暂存这些文件再切换', 'Commit or stash these files before switching'),
    retrySafe: true
  }
}

async function switchBranch(request: Extract<GitActionRequest, { kind: 'switch-branch' }>): Promise<GitActionResult> {
  const branch = String(request.branch ?? '').trim()
  const invalid = validateBranchName(branch)
  if (invalid) {
    return { ok: false, failure: { code: 'invalid-input', message: invalid, retrySafe: true } }
  }

  const prep = await prepare(request.cwd)
  if (!prep.ok) return { ok: false, failure: prep.failure }
  const repo = prep.repo

  return withRepoLock(repo.repoId, async () => {

    if (ctx.hasRunningTask?.(repo.root)) return { ok: false, failure: runningFailure('switch') }

    if (!(await refExists(repo.root, branch))) {
      return {
        ok: false,
        failure: { code: 'branch-missing', message: pick(`分支不存在：${branch}`, `Branch not found: ${branch}`), retrySafe: true }
      }
    }

    const dirty = await switchDirtyFailure(repo.root, branch)
    if (dirty) return { ok: false, failure: dirty }

    const before = await readExpected(repo.root)
    const res = await runWrite(repo.root, buildSwitchArgs(branch))
    if (!res.ok) {
      const state = await readRepoState(repo.root).catch(() => null)
      return {
        ok: false,
        failure: res.failure,
        headBefore: before.head,
        headAfter: before.head,
        ...(state ? { state } : {})
      }
    }
    return finish(repo, before.head, pick(`已切换到 ${branch}`, `Switched to ${branch}`))
  })
}

async function createBranch(request: Extract<GitActionRequest, { kind: 'create-branch' }>): Promise<GitActionResult> {
  const branch = String(request.branch ?? '').trim()
  const invalid = validateBranchName(branch)
  if (invalid) {
    return { ok: false, failure: { code: 'invalid-input', message: invalid, retrySafe: true } }
  }
  const startPoint = request.startPoint ? String(request.startPoint).trim() : null

  const prep = await prepare(request.cwd)
  if (!prep.ok) return { ok: false, failure: prep.failure }
  const repo = prep.repo

  if (startPoint && !(await refExists(repo.root, startPoint))) {
    return { ok: false, failure: { code: 'branch-missing', message: pick(`起点不存在：${startPoint}`, `Start point not found: ${startPoint}`), retrySafe: true } }
  }

  return withRepoLock(repo.repoId, async () => {
    const before = await readExpected(repo.root)
    const stale = guardExpected(before, request.expected, startPoint ? "none" : "head")
    if (stale) return { ok: false, failure: stale }

    if (request.checkout && ctx.hasRunningTask?.(repo.root)) return { ok: false, failure: runningFailure('create') }

    const res = await runWrite(repo.root, buildCreateBranchArgs(branch, startPoint, request.checkout))
    if (!res.ok) return { ok: false, failure: res.failure, headBefore: before.head, headAfter: before.head }

    const isRemote = startPoint
      ? await gitRun(repo.root, ['rev-parse', '--symbolic-full-name', startPoint], { allowFailure: true })
          .then((r) => r.ok && r.stdout.trim().startsWith('refs/remotes/'))
          .catch(() => false)
      : false
    let upstreamNote = ''
    if (isRemote) {
      const up = await runWrite(repo.root, buildSetUpstreamAfterCreateArgs(branch, startPoint, true), {
        timeout: 15_000
      })
      if (!up.ok) upstreamNote = pick('（上游没设上，推送时勾「设置上游」即可）', ' (upstream not set. Tick "Set upstream" when pushing)')
    }

    return finish(repo, before.head, pick(`${request.checkout ? '已新建并切换到' : '已新建分支'} ${branch}${upstreamNote}`, `${request.checkout ? 'Created and switched to' : 'Created branch'} ${branch}${upstreamNote}`))
  })
}

export async function listRemotes(root: string): Promise<string[]> {
  const res = await gitRun(root, ['remote'], { allowFailure: true, timeout: 8000 })
  if (!res.ok) return []
  return res.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
}

async function fetchRemote(request: Extract<GitActionRequest, { kind: 'fetch' }>): Promise<GitActionResult> {
  const repo = await resolveRepo(request.cwd)
  if (!repo) return { ok: false, failure: { code: 'not-a-repo', message: pick('这个目录不是 Git 仓库', 'This folder is not a Git repository'), retrySafe: true } }

  const remotes = await listRemotes(repo.root)
  if (remotes.length === 0) {
    return {
      ok: false,
      failure: { code: 'no-remote', message: pick('这个仓库没有配置远程', 'This repository has no remote'), hint: pick('添加 remote 后再拉取', 'Add a remote, then pull'), retrySafe: true }
    }
  }
  const remote = request.remote && remotes.includes(request.remote) ? request.remote : null
  if (request.remote && !remote) {
    return { ok: false, failure: { code: 'no-remote', message: pick(`没有这个远程：${request.remote}`, `Remote not found: ${request.remote}`), retrySafe: true } }
  }

  return withRepoLock(repo.repoId, async () => {
    const before = await readExpected(repo.root)
    const res = await runWrite(repo.root, buildFetchArgs(remote), { timeout: NETWORK_TIMEOUT })
    if (!res.ok) return { ok: false, failure: res.failure, headBefore: before.head, headAfter: before.head }
    return finish(repo, before.head, remote ? pick(`已从 ${remote} 拉取`, `Pulled from ${remote}`) : pick('已拉取所有远程', 'Pulled all remotes'))
  })
}

async function pushBranch(request: Omit<Extract<GitActionRequest, { kind: 'push' }>, 'expected'>, requiredBranch?: string): Promise<GitActionResult> {
  const prep = await prepare(request.cwd)
  if (!prep.ok) return { ok: false, failure: prep.failure }
  const repo = prep.repo

  return withRepoLock(repo.repoId, async () => {

    const remotes = await listRemotes(repo.root)
    if (remotes.length === 0) {
      return { ok: false, failure: { code: 'no-remote', message: pick('这个仓库没有配置远程', 'This repository has no remote'), retrySafe: true } }
    }
    const state = await readRepoState(repo.root)
    if (requiredBranch && request.remote && !remotes.includes(request.remote)) return { ok: false, failure: { code: 'no-remote', message: pick('指定的推送远程不存在', 'The specified push remote does not exist'), retrySafe: true } }
    if (requiredBranch && state?.branch !== requiredBranch) return { ok: false, failure: { code: 'stale', message: pick('当前分支与 PR head 不一致，请刷新后重试', 'Current branch does not match the PR head. Refresh and retry'), retrySafe: true } }
    const branch = request.branch || state?.branch || null
    if (branch) {
      const invalid = validateBranchName(branch) ?? (branch.startsWith('+') ? pick('分支名不能以 + 开头', 'Branch name cannot start with +') : null)
      if (invalid) return { ok: false, failure: { code: 'invalid-input', message: invalid, retrySafe: true } }
    }
    const remote =
      request.remote && remotes.includes(request.remote)
        ? request.remote
        : state?.upstream
          ? state.upstream.split('/')[0]
          : remotes[0]

    const before = await readExpected(repo.root)
    const args = buildPushArgs(branch ?? '', remote ?? null, request.setUpstream)
    if (branch) args[args.length - 1] = `refs/heads/${branch}:refs/heads/${branch}`
    const res = await runWrite(repo.root, args, { timeout: NETWORK_TIMEOUT })

    if (!res.ok) {
      const after = await readExpected(repo.root)
      const next = await readRepoState(repo.root).catch(() => null)
      return {
        ok: false,
        failure: res.timedOut
          ? {
              code: 'timeout',
              message: pick('推送超时，结果未知', 'Push timed out. Result unknown'),
              hint: pick('先刷新看「待推送」数：为 0 说明已经推上去了', 'Refresh and check the unpushed count. 0 means it was pushed'),
              retrySafe: false
            }
          : res.failure,
        headBefore: before.head,
        headAfter: after.head,
        pushed: false,
        ...(next ? { state: next } : {})
      }
    }

    const next = await readRepoState(repo.root).catch(() => null)
    const upToDate = /everything up-to-date/i.test(res.stdout + res.stderr)
    return {
      ok: true,
      summary: upToDate ? pick('远程已经是最新', 'Remote is already up to date') : `已推送到 ${remote}${request.setUpstream ? pick('（并设置上游）', ' (upstream set)') : ''}`,
      headBefore: before.head,
      headAfter: next?.head ?? null,
      pushed: true,
      ...(next ? { state: next } : {})
    }
  })
}

export async function pushCurrentBranchForPr(cwd: string, head: string, options: { remote?: string; setUpstream?: boolean }): Promise<GitActionResult> {
  try {
    return await pushBranch({ kind: 'push', cwd, requestId: 'github-pr-push', branch: null, remote: options.remote ?? null, setUpstream: options.setUpstream === true }, head)
  } catch (error) {
    return { ok: false, failure: classifyGitFailure(String((error as Error)?.message ?? error)) }
  }
}

async function configValue(root: string, key: string): Promise<string | null> {
  const res = await gitRun(root, ['config', '--get', key], { allowFailure: true })
  const value = res.ok ? res.stdout.trim() : ''
  return value || null
}

async function switchToPrBranch(root: string, number: number, headOid: string, options: PrCheckoutOptions): Promise<{ ok: true; summary: string } | { ok: false; failure: GitFailure }> {
  for (const name of prBranchCandidates(options.headRef, number)) {
    const tipRes = await gitRun(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { allowFailure: true })
    const tip = tipRes.ok ? tipRes.stdout.trim() || null : null
    const remote = tip ? await configValue(root, `branch.${name}.remote`) : null
    const remoteUrl = remote ? (await configValue(root, `remote.${remote}.url`)) ?? remote : null
    const merge = tip ? await configValue(root, `branch.${name}.merge`) : null
    const descendantOfTip = tip && tip !== headOid ? (await gitRun(root, ['merge-base', '--is-ancestor', tip, headOid], { allowFailure: true })).ok : false
    const decision = decidePrBranch({ exists: !!tip, tip, merge, remoteUrl, descendantOfTip }, headOid, options.headRef, options.headRepoUrl)
    if (decision === 'skip') continue
    const switched = await runWrite(root, decision === 'create' ? ['switch', '-c', name, headOid] : ['switch', name])
    if (!switched.ok) return { ok: false, failure: switched.failure }
    if (decision === 'fast-forward') {
      const merged = await runWrite(root, ['merge', '--ff-only', headOid])
      if (!merged.ok) return { ok: false, failure: merged.failure }
    }
    let upstream = ''
    if (options.headRepoUrl) {
      const listed = await gitRun(root, ['config', '--get-regexp', '^remote\..*\.url$'], { allowFailure: true })
      const key = normalizeRepoKey(options.headRepoUrl)
      const named = listed.ok
        ? listed.stdout.split('\n').map((line) => /^remote\.(.+)\.url (.+)$/.exec(line.trim())).find((m) => m && normalizeRepoKey(m[2]) === key)?.[1]
        : undefined
      const target = named ?? options.headRepoUrl
      const remoteSet = await runWrite(root, ['config', `branch.${name}.remote`, target])
      const mergeSet = remoteSet.ok ? await runWrite(root, ['config', `branch.${name}.merge`, `refs/heads/${options.headRef}`]) : remoteSet
      upstream = mergeSet.ok ? pick(`，上游 ${named ?? '来源仓库'}/${options.headRef}`, `, upstream ${named ?? 'source repo'}/${options.headRef}`) : pick('（上游没设上，推送时勾「设置上游」）', ' (upstream not set. Tick "Set upstream" when pushing)')
    }
    const note = pushRightsNote(options)
    return { ok: true, summary: pick(`已检出 PR #${number} 到本地分支 ${name}${upstream}${note ? `。${note}` : ''}`, `Checked out PR #${number} to local branch ${name}${upstream}${note ? `. ${note}` : ''}`) }
  }
  return { ok: false, failure: { code: 'invalid-input', message: pick('本地已有同名分支且不是这个 PR 的分支，请先改名或删除后再检出', 'A local branch with this name exists and is not this PR\'s. Rename or delete it first'), retrySafe: true } }
}

export async function checkoutPrHead(cwd: string, number: number, repositoryUrl: string, headOid: string, branchOptions?: PrCheckoutOptions): Promise<GitActionResult> {
  if (!Number.isInteger(number) || number < 1 || number > 9_999_999 || !/^[0-9a-f]{40,64}$/.test(headOid)) return { ok: false, failure: { code: 'invalid-input', message: pick('PR checkout 参数不合法', 'Invalid PR checkout parameters'), retrySafe: true } }
  try {
    const url = new URL(repositoryUrl)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return { ok: false, failure: { code: 'invalid-input', message: pick('PR 仓库地址不合法', 'Invalid PR repository URL'), retrySafe: true } }
    const prep = await prepare(cwd)
    if (!prep.ok) return { ok: false, failure: prep.failure }
    const repo = prep.repo
    return await withRepoLock(repo.repoId, async () => {
      if (ctx.hasRunningTask?.(repo.root)) return { ok: false, failure: runningFailure('switch') }
      const fetched = await runWrite(repo.root, ['fetch', '--no-tags', '--', url.toString(), `refs/pull/${number}/head`], { timeout: NETWORK_TIMEOUT })
      if (!fetched.ok) return { ok: false, failure: fetched.failure }
      const fetchedHead = await gitRun(repo.root, ['rev-parse', '--verify', 'FETCH_HEAD'], { allowFailure: true })
      if (!fetchedHead.ok || fetchedHead.stdout.trim() !== headOid) return { ok: false, failure: staleFailure(['PR HEAD']) }
      if (ctx.hasRunningTask?.(repo.root)) return { ok: false, failure: runningFailure('switch') }
      const dirty = await switchDirtyFailure(repo.root, headOid)
      if (dirty) return { ok: false, failure: dirty }
      const before = await readExpected(repo.root)
      if (branchOptions) {
        const onBranch = await switchToPrBranch(repo.root, number, headOid, branchOptions)
        if (!onBranch.ok) return { ok: false, failure: onBranch.failure }
        return finish(repo, before.head, onBranch.summary)
      }
      const switched = await runWrite(repo.root, ['switch', '--detach', headOid])
      if (!switched.ok) return { ok: false, failure: switched.failure }
      return finish(repo, before.head, pick(`已检出 PR #${number}（detached HEAD）`, `Checked out PR #${number} (detached HEAD)`))
    })
  } catch (error) {
    return { ok: false, failure: classifyGitFailure(String((error as Error)?.message ?? error)) }
  }
}

type GitWriteRequest = Exclude<GitActionRequest, { kind: 'prepare-discard' }>

export async function runGitAction(request: GitWriteRequest): Promise<GitActionResult> {
  const suppliedCwd = typeof request.cwd === 'string' ? request.cwd.trim() : ''
  if (!suppliedCwd) {
    return {
      ok: false,
      failure: { code: 'invalid-input', message: pick('缺少项目目录，Git 操作已取消', 'No project folder. Git operation canceled'), retrySafe: true }
    }
  }
  const cwd = resolve(suppliedCwd)
  const normalized = { ...request, cwd } as GitWriteRequest
  try {
    switch (normalized.kind) {
      case 'stage':
      case 'unstage':
        return await stageOrUnstage(normalized)
      case 'discard':
        return await discardPaths(normalized)
      case 'stage-all':
      case 'unstage-all':
        return await stageOrUnstageAll(normalized)
      case 'commit':
        return await commitChanges(normalized)
      case 'switch-branch':
        return await switchBranch(normalized)
      case 'create-branch':
        return await createBranch(normalized)
      case 'fetch':
        return await fetchRemote(normalized)
      case 'push':
        return await pushBranch(normalized)
      default: {
        const never: never = normalized
        return {
          ok: false,
          failure: { code: 'unknown', message: pick(`不认识的操作：${JSON.stringify(never)}`, `Unknown operation: ${JSON.stringify(never)}`), retrySafe: false }
        }
      }
    }
  } catch (error) {
    return {
      ok: false,
      failure: classifyGitFailure(String((error as { message?: unknown })?.message ?? error))
    }
  }
}
