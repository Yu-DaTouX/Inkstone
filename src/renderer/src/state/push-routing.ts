import type { MainPush, RunnerStatus, SessionState } from '../../../shared/ipc'
import { migrateSessionRuntime, reduceSessionRuntime, pruneSessionRuntimes, type SessionRuntimeMap } from './session-runtime'

export interface PushRoutingView {
  runners: RunnerStatus[]
  activeRunnerId: string | null
  sessionRuntimes: SessionRuntimeMap
  peekedSessionId: string | null
  peekedPath?: string | null
  session: SessionState | null
  visibleSessionIds?: string[]
}

export interface PushRoute {
  patch: { sessionRuntimes?: SessionRuntimeMap; activeRunnerId?: string } | null
  project: boolean
}

export function viewingSessionId(s: Pick<PushRoutingView, 'peekedSessionId' | 'session'>): string | undefined {
  return s.peekedSessionId ?? s.session?.sessionId ?? undefined
}

const normPath = (p: string): string => p.replace(/\\/g, '/').toLowerCase()

// 还没落盘的空会话在运行实例刷新（换凭据、改模型配置等）后，pi 按同一路径重开会给它新的会话 id；
// 视图要跟着换，否则之后的切档、换模型等操作都按旧 id 找不到运行实例而被丢掉。
function reloadedUnsavedSession(s: PushRoutingView, m: MainPush): boolean {
  if (m.ch !== 'state' || s.peekedPath || s.peekedSessionId) return false
  const viewed = s.session?.sessionFile
  const next = m.payload.sessionFile
  return !!viewed && !!next && m.payload.sessionId === m.runtime?.sessionId && normPath(viewed) === normPath(next)
}

export function routePush(s: PushRoutingView, m: MainPush): PushRoute {
  if (m.runtime) {
    const currentRunner = s.runners.find((runner) => (runner.runId ?? runner.id) === m.runtime!.runId)
    if (currentRunner && m.runtime.generation < currentRunner.generation) return { patch: null, project: false }

    const active = s.activeRunnerId
      ? s.activeRunnerId === m.runtime.runId &&
        (!currentRunner || m.runtime.generation >= currentRunner.generation)
      : true
    const viewing = viewingSessionId(s)
    const belongs = (!s.peekedPath || !!viewing) && (!viewing || !m.runtime.sessionId || m.runtime.sessionId === viewing || (active && reloadedUnsavedSession(s, m)))
    const project = belongs && (active || (!!viewing && m.runtime.sessionId === viewing))
    // The frame flush reduces these pushes in arrival order, including background sessions.
    if (m.ch === 'msg-update') return { patch: {}, project }
    let cache = migrateSessionRuntime(
      reduceSessionRuntime(s.sessionRuntimes, m.runtime, m),
      m.runtime
    )
    if (m.ch === 'sync' || m.ch === 'sync-delta' || m.ch === 'state') {
      const keep = new Set([viewingSessionId(s) ?? '', m.runtime.sessionId || `run:${m.runtime.runId}`, ...(s.visibleSessionIds ?? [])])
      for (const runner of s.runners) if (runner.running || runner.waiting || runner.isActive) {
        keep.add(runner.sessionId || `run:${runner.runId}`)
      }
      cache = pruneSessionRuntimes(cache, keep)
    }
    const patch: PushRoute['patch'] =
      cache !== s.sessionRuntimes || !s.activeRunnerId
        ? {
            ...(cache !== s.sessionRuntimes ? { sessionRuntimes: cache } : {}),
            ...(s.activeRunnerId ? {} : { activeRunnerId: m.runtime.runId })
          }
        : null
    return { patch, project }
  }
  return { patch: null, project: true }
}
