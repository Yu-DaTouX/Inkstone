import { useEffect, useSyncExternalStore } from 'react'

const gitFolders = new Set<string>()
const checking = new Set<string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// 结果写进共享缓存后要通知所有订阅者：组件可能在查询进行中重挂载，
// 新实例渲染时还没命中、等它的 effect 跑时缓存已写入，只靠本实例 setState 会永远停在 false。
function checkGitFolder(cwd: string): void {
  if (gitFolders.has(cwd) || checking.has(cwd)) return
  checking.add(cwd)
  void window.yan.git.worktrees(cwd).then((res) => res.ok, () => false).then((ok) => {
    checking.delete(cwd)
    if (!ok) return
    gitFolders.add(cwd)
    for (const listener of listeners) listener()
  })
}

export function useGitFolder(cwd: string | undefined, enabled = true): boolean {
  const known = useSyncExternalStore(subscribe, () => !!cwd && gitFolders.has(cwd))
  useEffect(() => {
    if (cwd && enabled) checkGitFolder(cwd)
  }, [cwd, enabled])
  return !!cwd && enabled && known
}
