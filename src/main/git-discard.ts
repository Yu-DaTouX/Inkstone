import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { MAX_ACTION_PATHS, staleFailure, type GitActionResult, type GitDiscardRequest, type GitPrepareDiscardRequest } from '../shared/git-actions'
import { pick } from '../shared/ui-lang'
import { resolveRepo, safeRepoPath, type RepoIdentity } from './git-service'

const MAX_CONFIRM_BYTES = 64 * 1024 * 1024

export function validDiscardPaths(paths: string[]): boolean {
  return paths.length > 0 && paths.length <= MAX_ACTION_PATHS && new Set(paths).size === paths.length && paths.every((path) =>
    safeRepoPath(path) === path && !path.includes('\0') && !path.includes('\uFFFD') && !path.includes(':') &&
    path.split('/').every((part) => part && part !== '.' && part.toLowerCase() !== '.git' && !/[. ]$/.test(part))
  )
}

function stamp(info: BigIntStats): string {
  return [info.dev, info.ino, info.mode, info.size, info.mtimeNs, info.ctimeNs].join(':')
}

// Never follow links, including a replaced parent directory. Only ENOENT is a confirmed absence.
export async function discardFileVersion(root: string, path: string, budget = { remaining: MAX_CONFIRM_BYTES }): Promise<string> {
  let target = root
  let info: BigIntStats | undefined
  for (const part of path.split('/')) {
    if (info && !info.isDirectory()) throw new Error(path)
    target = join(target, part)
    try {
      info = await lstat(target, { bigint: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
      throw error
    }
  }
  if (!info?.isFile() || info.size > BigInt(budget.remaining)) throw new Error(path)
  budget.remaining -= Number(info.size)
  const before = stamp(info)
  const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (stamp(await file.stat({ bigint: true })) !== before) throw new Error(path)
    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of file.createReadStream({ autoClose: false, end: Number(info.size) })) {
      bytes += chunk.length
      hash.update(chunk)
    }
    if (bytes !== Number(info.size) || stamp(await lstat(target, { bigint: true })) !== before) throw new Error(path)
    return `file:${before}:${hash.digest('hex')}`
  } finally {
    await file.close()
  }
}

export async function discardSnapshot(repo: RepoIdentity, request: GitPrepareDiscardRequest | GitDiscardRequest) {
  const { cwd, root, paths, expected } = request
  if (repo.root !== root || !validDiscardPaths(paths)) throw new Error(root)
  const budget = { remaining: MAX_CONFIRM_BYTES }
  const versions = new Map<string, string>()
  for (const path of paths) versions.set(path, await discardFileVersion(root, path, budget))
  const gitDir = await lstat(repo.gitDir, { bigint: true })
  const digest = createHash('sha256').update(JSON.stringify([
    resolve(cwd), root, repo.gitDir, repo.commonDir, String(gitDir.dev), String(gitDir.ino), String(gitDir.birthtimeNs),
    expected.head, expected.indexDigest, expected.statusDigest, [...versions]
  ])).digest('hex')
  return { digest, versions }
}

export async function prepareDiscard(request: GitPrepareDiscardRequest): Promise<GitActionResult> {
  try {
    const repo = await resolveRepo(request.cwd, true)
    if (!repo || repo.root !== request.root) return { ok: false, failure: staleFailure(['Git']) }
    const snapshot = await discardSnapshot(repo, request)
    return { ok: true, discardConfirmation: snapshot.digest }
  } catch {
    return {
      ok: false,
      failure: {
        code: 'path-rejected',
        message: pick('无法安全确认文件内容或类型，已取消撤销', 'Cannot safely verify the file contents or type. Undo canceled'),
        hint: pick('仅支持普通文件和已删除文件，合计不超过 64 MiB', 'Only regular or deleted files totaling up to 64 MiB are supported'),
        retrySafe: false
      }
    }
  }
}
