import { pick } from '../../shared/ui-lang'
import type { IpcRegistrar } from './registrar'
import { runGitAction } from '../git-actions'
import { listUntracked, listWorktrees } from '../git-worktree'
import { runGitRead } from '../git-read-host'
import { readRemoteIdentity } from '../git-remote-identity'
import { screenPaths } from '../git-path-screen'
import type { AuthorizeReadCwd } from '../git-inspect'
import type { GitChangesScope } from '../../shared/git'

export interface GitIpcDeps {
  authorizeReadCwd: AuthorizeReadCwd
  diffIgnoreWhitespace?(): Promise<boolean>
}

export function registerGitIpc(ipc: IpcRegistrar, deps: GitIpcDeps): void {
  const { handle } = ipc
  const { authorizeReadCwd } = deps
  handle('yan:git:state', async (cwd: string, rawOptions?: unknown) => {
    try {
      const auth = await authorizeReadCwd(String(cwd ?? ''))
      if (!auth.ok) return { repo: null, error: auth.error }
      const options = rawOptions as { light?: unknown; fresh?: unknown } | null | undefined
      return await runGitRead({ op: 'state', cwd: auth.cwd, light: options?.light === true, ...(options?.fresh === true ? { fresh: true } : {}) }, authorizeReadCwd)
    } catch (error) {
      return { repo: null, error: error instanceof Error ? error.message : String(error) }
    }
  })
  handle('yan:git:refs', async (cwd: string) => {
    try {
      const auth = await authorizeReadCwd(String(cwd ?? ''))
      if (!auth.ok) return { ok: false, refs: [], busyBranches: [], error: auth.error }
      return await runGitRead({ op: 'refs', cwd: auth.cwd }, authorizeReadCwd)
    } catch (error) {
      return {
        ok: false,
        refs: [],
        busyBranches: [],
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })

  handle('yan:git:changes', async (cwd: string, rawOptions?: unknown) => {
    try {
      const options = (rawOptions ?? {}) as Record<string, unknown>
      return await runGitRead(
        {
          op: 'changes',
          cwd: String(cwd ?? ''),
          options: {
            ...(options.scope !== undefined ? { scope: options.scope as GitChangesScope } : {}),
            patches: options.patches === true,
            ...((await deps.diffIgnoreWhitespace?.().catch(() => false)) === true ? { ignoreWhitespace: true } : {})
          }
        },
        authorizeReadCwd
      )
    } catch (error) {
      return {
        ok: false,
        root: null,
        scope: '.',
        branch: null,
        detached: false,
        unborn: false,
        head: null,
        files: [],
        truncated: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })
  handle('yan:git:diff', async (req: unknown) => {
    const raw = (req ?? {}) as Record<string, unknown>
    const cwd = String(raw.cwd ?? '')
    const path = String(raw.path ?? '')
    try {
      const ignoreWhitespace = (await deps.diffIgnoreWhitespace?.().catch(() => false)) === true
      return await runGitRead({ op: 'diff', cwd, path, options: { scope: raw.scope, images: raw.images === true, contents: raw.contents === true, ignoreWhitespace } }, authorizeReadCwd)
    } catch (error) {
      return {
        ok: false,
        path,
        patch: '',
        truncated: false,
        binary: false,
        staged: false,
        unstaged: false,
        untracked: false,
        bytes: 0,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })

  handle('yan:git:action', async (req: unknown) => {
    const raw = (req ?? {}) as Record<string, unknown>
    const requestedCwd = String(raw.cwd ?? '')
    const auth = await authorizeReadCwd(requestedCwd).catch((error: unknown) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : String(error)
    }))
    if (!auth.ok) {
      return { ok: false, failure: { code: 'invalid-input', message: auth.error, retrySafe: true } }
    }
    const cwd = auth.cwd
    const expected = (raw.expected ?? {}) as Record<string, unknown>
    const base = {
      requestId: String(raw.requestId ?? ''),
      cwd,
      expected: {
        head: typeof expected.head === 'string' ? expected.head : null,
        indexDigest: String(expected.indexDigest ?? ''),
        statusDigest: String(expected.statusDigest ?? '')
      }
    }
    const kind = String(raw.kind ?? '')
    const paths = Array.isArray(raw.paths) ? raw.paths.map((v) => String(v ?? '')) : []
    const message = typeof raw.message === 'string' ? raw.message : ''
    const branch = typeof raw.branch === 'string' ? raw.branch : ''
    const startPoint = typeof raw.startPoint === 'string' && raw.startPoint ? raw.startPoint : null
    const remote = typeof raw.remote === 'string' && raw.remote ? raw.remote : null

    let action: Parameters<typeof runGitAction>[0]
    switch (kind) {
      case 'stage':
      case 'unstage':
        action = { ...base, kind, paths }
        break
      case 'prepare-discard':
      case 'discard': {
        const root = typeof raw.root === 'string' ? raw.root : ''
        if (!root || !(await authorizeReadCwd(root)).ok) {
          return { ok: false, failure: { code: 'path-rejected', message: pick('仓库超出授权范围', 'Repository is outside the authorized scope'), retrySafe: false } }
        }
        if (kind === 'prepare-discard') {
          return runGitRead({ op: kind, request: { ...base, kind, root, paths } }, authorizeReadCwd)
        }
        action = { ...base, kind, root, paths, confirmation: typeof raw.confirmation === 'string' ? raw.confirmation : '' }
        break
      }
      case 'stage-all':
      case 'unstage-all':
        action = { ...base, kind }
        break
      case 'commit':
        action = { ...base, kind, message }
        break
      case 'switch-branch':
        action = { ...base, kind, branch }
        break
      case 'create-branch':
        action = { ...base, kind, branch, startPoint, checkout: !!raw.checkout }
        break
      case 'fetch':
        action = { requestId: base.requestId, cwd, kind, remote }
        break
      case 'push':
        action = {
          ...base,
          kind,
          remote,
          setUpstream: !!raw.setUpstream,
          branch: branch || null
        }
        break
      default:
        return {
          ok: false,
          failure: { code: 'unknown', message: pick(`不支持的操作：${kind}`, `Unsupported action: ${kind}`), retrySafe: false }
        }
    }
    try {
      return await runGitAction(action)
    } catch (error) {
      return {
        ok: false,
        failure: {
          code: 'unknown',
          message: error instanceof Error ? error.message : String(error),
          retrySafe: false
        }
      }
    }
  })
  handle('yan:git:untracked', async (cwd: string) => {
    const auth = await authorizeReadCwd(String(cwd ?? ''))
    if (!auth.ok) return []
    return listUntracked(auth.cwd)
  })
  handle('yan:git:worktrees', async (cwd: string) => {
    try {
      const auth = await authorizeReadCwd(String(cwd ?? ''))
      if (!auth.ok) return { ok: false, repoRoot: '', worktrees: [], error: auth.error }
      return await listWorktrees(auth.cwd)
    } catch (error) {
      return {
        ok: false,
        repoRoot: '',
        worktrees: [],
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })
  handle('yan:git:identity', async (cwd: string, refresh?: unknown) => {
    try {
      const auth = await authorizeReadCwd(String(cwd ?? ''))
      if (!auth.ok) return null
      return await readRemoteIdentity(auth.cwd, { refresh: refresh === true })
    } catch {
      return null
    }
  })
  handle('yan:git:screenPaths', async (cwd: string, paths?: unknown) => {
    try {
      const auth = await authorizeReadCwd(String(cwd ?? ''))
      if (!auth.ok) return { ignored: [], missing: [] }
      return await screenPaths(auth.cwd, Array.isArray(paths) ? paths : [])
    } catch {
      return { ignored: [], missing: [] }
    }
  })
  handle('yan:git:remotes', async (cwd: string) => {
    try {
      const auth = await authorizeReadCwd(String(cwd ?? ''))
      if (!auth.ok) return []
      return await runGitRead({ op: 'remotes', cwd: auth.cwd }, authorizeReadCwd)
    } catch {
      return []
    }
  })
}
