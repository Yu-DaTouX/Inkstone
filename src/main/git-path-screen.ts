import { stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { gitRun, resolveRepo } from './git-service'
import type { GitPathScreen } from '../shared/git'

const MAX_PATHS = 500
const CHECK_IGNORE_TIMEOUT = 8000
const BATCH_INTERVAL_MS = 500

interface ScreenEntry {
  raw: string
  abs: string
}

function repoRelative(root: string, abs: string): string | null {
  const rel = relative(root, abs)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  return rel.split(sep).join('/')
}

async function isMissing(abs: string): Promise<boolean> {
  try {
    await stat(abs)
    return false
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR'
  }
}

export type IgnoreCheck = (root: string, paths: readonly string[]) => Promise<{ ignored: readonly string[]; fatal: boolean }>

interface IgnoreRequest {
  paths: readonly string[]
  resolve: (ignored: ReadonlySet<string>) => void
}

const checkIgnore: IgnoreCheck = async (root, paths) => {
  const res = await gitRun(root, ['check-ignore', '--stdin', '-z'], {
    stdin: `${paths.join('\0')}\0`,
    allowFailure: true,
    timeout: CHECK_IGNORE_TIMEOUT,
    env: { LC_ALL: 'C' }
  })
  return { ignored: res.stdout.split('\0').filter(Boolean), fatal: !res.ok && /^fatal:/m.test(res.stderr) }
}

/**
 * 长会话的改动卡片分帧挂载，每张各查一次，请求隔几十毫秒来一个；拉起 git 会同步占住主线程。
 * 空闲时立即查，之后每个仓库每个间隔最多查一批。
 */
export function createIgnoreBatcher(check: IgnoreCheck = checkIgnore, intervalMs = BATCH_INTERVAL_MS): (root: string, paths: readonly string[]) => Promise<ReadonlySet<string>> {
  const queues = new Map<string, IgnoreRequest[]>()

  // 子模块或符号链接里的路径会让 git 整批中止，对半拆开，只让出问题的那个请求结果不全
  async function settle(root: string, requests: readonly IgnoreRequest[]): Promise<void> {
    const paths = [...new Set(requests.flatMap((request) => request.paths))]
    const { ignored, fatal } = await check(root, paths).catch(() => ({ ignored: [], fatal: false }))
    if (fatal && requests.length > 1) {
      const half = Math.ceil(requests.length / 2)
      await settle(root, requests.slice(0, half))
      await settle(root, requests.slice(half))
      return
    }
    const found = new Set(ignored)
    for (const request of requests) request.resolve(found)
  }

  async function drain(root: string, queue: IgnoreRequest[]): Promise<void> {
    while (queue.length) {
      const pause = new Promise((resolve) => setTimeout(resolve, intervalMs))
      await settle(root, queue.splice(0))
      await pause
    }
    queues.delete(root)
  }

  return (root, paths) => new Promise((resolve) => {
    const queue = queues.get(root)
    if (queue) {
      queue.push({ paths, resolve })
      return
    }
    const created: IgnoreRequest[] = [{ paths, resolve }]
    queues.set(root, created)
    void drain(root, created)
  })
}

const batchedIgnore = createIgnoreBatcher()

async function ignoredEntries(cwd: string, entries: readonly ScreenEntry[]): Promise<string[]> {
  if (entries.length === 0) return []
  const repo = await resolveRepo(cwd).catch(() => null)
  if (!repo) return []
  const byRelative = new Map<string, string[]>()
  for (const entry of entries) {
    const rel = repoRelative(repo.root, entry.abs)
    if (!rel) continue
    byRelative.set(rel, [...(byRelative.get(rel) ?? []), entry.raw])
  }
  if (byRelative.size === 0) return []
  const ignored = await batchedIgnore(repo.root, [...byRelative.keys()])
  return [...byRelative].flatMap(([rel, raws]) => (ignored.has(rel) ? raws : []))
}

export async function screenPaths(cwd: string, paths: readonly unknown[]): Promise<GitPathScreen> {
  const unique = [...new Set(paths.filter((p): p is string => typeof p === 'string' && p.trim() !== ''))].slice(0, MAX_PATHS)
  const entries = unique.map((raw) => ({ raw, abs: resolve(cwd, raw) }))
  const missingFlags = await Promise.all(entries.map((entry) => isMissing(entry.abs)))
  const missing = entries.filter((_, i) => missingFlags[i]).map((entry) => entry.raw)
  const present = entries.filter((_, i) => !missingFlags[i])
  const ignored = await ignoredEntries(cwd, present).catch(() => [])
  return { ignored, missing }
}
