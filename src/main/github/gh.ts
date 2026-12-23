import { pick } from '../../shared/ui-lang'
import { classifyGhFailure, prFailure, runGh } from './command'
import { listArguments } from './validation'
import { readReviewThreads } from './threads'
import type {
  GhPrDetailJson,
  GhPrDetailResult,
  GhPrDiffResult,
  GhPrListResult,
  GhPrListState,
  GhPrListOptions,
  GhPrListItemJson,
  GithubStatus
} from '../../shared/github'

const DIFF_LIMIT_BYTES = 4 * 1024 * 1024
const DIFF_MAX_BUFFER = DIFF_LIMIT_BYTES + 1024 * 1024
const MAX_PR_NUMBER = 9_999_999

const LIST_FIELDS =
  'number,title,author,state,isDraft,headRefName,baseRefName,updatedAt,reviewDecision,labels,statusCheckRollup,additions,deletions,url,mergeable'
export const DETAIL_FIELDS =
  'number,title,body,author,state,isDraft,headRefName,baseRefName,createdAt,updatedAt,mergedAt,closedAt,reviewDecision,mergeable,mergeStateStatus,statusCheckRollup,files,commits,comments,reviews,latestReviews,reviewRequests,labels,additions,deletions,changedFiles,url,headRefOid'

type GhRun = import('./command').GhRun

function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

function failureText(run: GhRun): string {
  return classifyGhFailure(run).message
}

function isPrNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_PR_NUMBER
}

export async function readGithubStatus(cwd: string, run = runGh): Promise<GithubStatus> {
  const version = await run(cwd, ['--version'])
  if (!version.ok && version.missingCwd) return { installed: false, authed: false, repo: null, error: pick(`项目目录不存在：${cwd}`, `Project folder does not exist: ${cwd}`) }
  if (!version.ok && version.missing) return { installed: false, authed: false, repo: null }
  const auth = await run(cwd, ['auth', 'status'])
  if (!auth.ok) {
    if (auth.missing) return { installed: false, authed: false, repo: null }
    const failure = classifyGhFailure(auth)
    return { installed: true, authed: false, repo: null, ...(failure.code === 'not-authenticated' ? {} : { error: failure.message }) }
  }
  const [repo, viewer] = await Promise.all([
    run(cwd, ['repo', 'view', '--json', 'nameWithOwner,url,defaultBranchRef']),
    run(cwd, ['api', 'user'])
  ])
  const user = viewer.ok ? parseJson<{ login?: unknown }>(viewer.stdout) : null
  const viewerLogin = typeof user?.login === 'string' ? user.login : undefined
  if (!repo.ok) return { installed: true, authed: true, repo: null, viewerLogin, error: failureText(repo) }
  const parsed = parseJson<{ nameWithOwner?: unknown; url?: unknown; defaultBranchRef?: { name?: unknown } | null }>(repo.stdout)
  const nameWithOwner = typeof parsed?.nameWithOwner === 'string' ? parsed.nameWithOwner : ''
  if (!nameWithOwner) return { installed: true, authed: true, repo: null, viewerLogin, error: pick('无法识别当前项目对应的 GitHub 仓库', 'Could not identify the GitHub repository for this project') }
  return {
    installed: true,
    authed: true,
    viewerLogin,
    repo: { nameWithOwner, url: typeof parsed?.url === 'string' ? parsed.url : '', ...(typeof parsed?.defaultBranchRef?.name === 'string' ? { defaultBranch: parsed.defaultBranchRef.name } : {}) }
  }
}

export async function ghPrList(cwd: string, options: GhPrListState | GhPrListOptions, run = runGh): Promise<GhPrListResult> {
  const built = listArguments(options)
  if (!built.ok) return { ok: false, items: [], error: built.failure.message, failure: built.failure }
  const res = await run(cwd, [...built.args, '--json', LIST_FIELDS])
  if (!res.ok) {
    const failure = classifyGhFailure(res)
    return { ok: false, items: [], error: failure.message, failure }
  }
  const parsed = parseJson<GhPrListItemJson[]>(res.stdout)
  if (!Array.isArray(parsed)) return { ok: false, items: [], error: pick('gh 返回的 PR 列表无法解析', 'Could not parse the PR list from gh'), failure: prFailure('other', pick('gh 返回的 PR 列表无法解析', 'Could not parse the PR list from gh')) }
  return { ok: true, items: parsed.slice(0, built.limit), limit: built.limit, hasMore: parsed.length > built.limit }
}

export async function ghPrDetail(cwd: string, number: number, run = runGh): Promise<GhPrDetailResult> {
  if (!isPrNumber(number)) return { ok: false, pr: null, error: pick('PR 编号不合法', 'Invalid PR number') }
  const res = await run(cwd, ['pr', 'view', String(number), '--json', DETAIL_FIELDS])
  if (!res.ok) return { ok: false, pr: null, error: failureText(res), failure: classifyGhFailure(res) }
  const parsed = parseJson<GhPrDetailJson>(res.stdout)
  if (!parsed || typeof parsed !== 'object' || parsed.number !== number) return { ok: false, pr: null, error: pick('gh 返回的 PR 详情无法解析', 'Could not parse PR details from gh') }
  return { ok: true, pr: { ...parsed, ...await readReviewThreads(cwd, number, run) } }
}

export async function ghPrDiff(cwd: string, number: number): Promise<GhPrDiffResult> {
  if (!isPrNumber(number)) return { ok: false, patch: '', truncated: false, bytes: 0, error: pick('PR 编号不合法', 'Invalid PR number') }
  const res = await runGh(cwd, ['pr', 'diff', String(number)], DIFF_MAX_BUFFER)
  const bytes = Buffer.byteLength(res.stdout, 'utf8')
  if (!res.ok && !res.overflow) {
    return { ok: false, patch: '', truncated: false, bytes, error: failureText(res) }
  }
  let patch = res.stdout
  let truncated = res.overflow
  if (bytes > DIFF_LIMIT_BYTES) {
    const head = Buffer.from(patch, 'utf8').subarray(0, DIFF_LIMIT_BYTES).toString('utf8')
    const lineEnd = head.lastIndexOf('\n')
    patch = lineEnd > 0 ? head.slice(0, lineEnd + 1) : head
    truncated = true
  }
  if (!patch) {
    return {
      ok: false,
      patch: '',
      truncated,
      bytes,
      error: res.timedOut ? failureText(res) : pick('这个 PR 没有可显示的 diff', 'This PR has no diff to show')
    }
  }
  return { ok: true, patch, truncated, bytes }
}
