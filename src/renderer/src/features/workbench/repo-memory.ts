import type { GitRepoState } from '../../../../shared/git'
import { registerMemoryTrimmer } from '../../lib/memory-trim'

const REPO_MEMORY_MAX = 24
const memory = new Map<string, GitRepoState | null>()

registerMemoryTrimmer((reason) => {
  if (reason === 'idle') memory.clear()
})

export function knownRepo(cwd: string): GitRepoState | null | undefined {
  return memory.get(cwd)
}

export function rememberRepo(cwd: string, repo: GitRepoState | null): void {
  memory.delete(cwd)
  memory.set(cwd, repo)
  while (memory.size > REPO_MEMORY_MAX) {
    const oldest = memory.keys().next().value
    if (oldest === undefined) break
    memory.delete(oldest)
  }
}

// 不再在启动期批量预扫最近 8 个工作区的完整 git 状态，避免开机反复拉起 git-read-worker（~60 MB）
export function prefetchRepos(_cwds: readonly string[]): () => void {
  return () => {}
}
