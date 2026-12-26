export type GitFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'unmerged'

export interface GitRefOption {
  ref: string
  label: string
  kind: 'local' | 'remote' | 'tag' | 'head'
  current: boolean
}

export interface GitRepoState {
  root: string
  name: string
  repoId: string
  worktreeId: string
  branch: string | null
  detached: boolean
  unborn: boolean
  head: string | null
  upstream: string | null
  ahead: number
  behind: number
  busyBranches: string[]
  changedCount: number
  stagedCount: number
  unstagedCount: number
  untrackedCount: number
  unpushedCount: number | null
  hasCommit: boolean
}

export interface GitStatusEntry {
  x: string
  y: string
  path: string
  origPath?: string
  untracked: boolean
  ignored: boolean
  unmerged: boolean
}

export interface GitStatusParse {
  entries: GitStatusEntry[]
  branch: string | null
  detached: boolean
  unborn: boolean
  head: string | null
  upstream: string | null
  ahead: number
  behind: number
}

export function parseStatusV2(stdout: string): GitStatusParse {
  const out: GitStatusParse = {
    entries: [],
    branch: null,
    detached: false,
    unborn: false,
    head: null,
    upstream: null,
    ahead: 0,
    behind: 0
  }
  const segs = stdout.split('\0')
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]
    if (!seg) continue
    if (seg.startsWith('# ')) {
      const rest = seg.slice(2)
      if (rest.startsWith('branch.oid ')) {
        const oid = rest.slice('branch.oid '.length).trim()
        if (oid === '(initial)') out.unborn = true
        else if (oid) out.head = oid
      } else if (rest.startsWith('branch.head ')) {
        const name = rest.slice('branch.head '.length).trim()
        if (name === '(detached)') out.detached = true
        else if (name) out.branch = name
      } else if (rest.startsWith('branch.upstream ')) {
        out.upstream = rest.slice('branch.upstream '.length).trim() || null
      } else if (rest.startsWith('branch.ab ')) {
        const m = /^\+(-?\d+)\s+-(-?\d+)$/.exec(rest.slice('branch.ab '.length).trim())
        if (m) {
          out.ahead = Number(m[1])
          out.behind = Number(m[2])
        }
      }
      continue
    }
    const code = seg[0]
    if (code === '1' || code === '2') {
      const fields = code === '1' ? 8 : 9
      const parts = seg.split(' ')
      const xy = parts[1] ?? '..'
      const path = parts.slice(fields).join(' ')
      const entry: GitStatusEntry = {
        x: xy[0] ?? '.',
        y: xy[1] ?? '.',
        path,
        untracked: false,
        ignored: false,
        unmerged: false
      }
      if (code === '2') {
        const orig = segs[i + 1] ?? ''
        if (orig) entry.origPath = orig
        i++
      }
      out.entries.push(entry)
      continue
    }
    if (code === 'u') {
      const parts = seg.split(' ')
      const xy = parts[1] ?? 'UU'
      out.entries.push({
        x: xy[0] ?? 'U',
        y: xy[1] ?? 'U',
        path: parts.slice(10).join(' '),
        untracked: false,
        ignored: false,
        unmerged: true
      })
      continue
    }
    if (code === '?' || code === '!') {
      const path = seg.slice(2)
      if (!path) continue
      out.entries.push({
        x: code,
        y: code,
        path,
        untracked: code === '?',
        ignored: code === '!',
        unmerged: false
      })
      continue
    }
  }
  return out
}

export interface GitChangeEntry extends GitStatusEntry {
  staged: boolean
  unstaged: boolean
  added?: number
  removed?: number
}

export interface GitChangesResult {
  ok: boolean
  root: string | null
  scope: string
  branch: string | null
  detached: boolean
  unborn: boolean
  head: string | null
  files: GitChangeEntry[]
  truncated: boolean
  added?: number
  removed?: number
  error?: string
  errorCode?: string
  scopeKind?: GitChangesScope['kind']
  baseRef?: string | null
  baseSha?: string | null
  targetSha?: string | null
  patches?: Record<string, GitChangePatch>
  patchBudget?: { inlined: number; bytes: number; deferred: number }
}

export type GitChangesScope =
  | { kind: 'working' }
  | { kind: 'branch'; base?: string }
  | { kind: 'commit'; sha: string }

export interface GitChangesOptions {
  scope?: GitChangesScope
  patches?: boolean
  /** 只取这么多补丁正文；不给就按电脑端的预取额度 */
  patchBudget?: { totalBytes: number; maxFiles: number; singleFileBytes: number }
  ignoreWhitespace?: boolean
}

export interface GitPathScreen {
  ignored: string[]
  missing: string[]
}

export interface GitChangePatch {
  state: 'inline' | 'deferred' | 'binary' | 'too-large'
  patch?: string
  bytes?: number
}

export interface GitImageSide {
  dataUrl?: string
  mime?: string
  size: number
  missing?: boolean
  tooLarge?: boolean
}

export interface GitRemoteIdentity {
  host: string
  owner: string
  name: string
  remote: string
}

export interface GitDiffRequest {
  cwd: string
  path: string
  scope?: GitChangesScope
  images?: boolean
  contents?: boolean
}

export interface GitDiffContents {
  before: string
  after: string
}

export interface GitDiffResult {
  ok: boolean
  path: string
  patch: string
  truncated: boolean
  binary: boolean
  staged: boolean
  unstaged: boolean
  untracked: boolean
  bytes: number
  error?: string
  image?: { before: GitImageSide; after: GitImageSide }
  contents?: GitDiffContents
}
