import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../../../state/store'
import { deriveWorkspaceOwner } from '../../workbench/ownership'

export interface ViewedProject {
  cwd: string
  sessionId: string | null
  /** 正在查看的会话就是运行中的那个，可以重载 */
  live: boolean
}

/** 正在查看的会话所属的项目。只读打开的旧会话没有 session，不能直接退回设置里的默认目录。 */
export function useViewedProject(): ViewedProject {
  const { hasSession, sessionId, sessionFile, conversationId, conversationFile, cwd, fallback, ...view } = useStore(useShallow((s) => ({
    peekedSessionId: s.peekedSessionId,
    peekedPath: s.peekedPath,
    pendingActivation: s.pendingActivation,
    activeRunnerId: s.activeRunnerId,
    runners: s.runners,
    sessions: s.sessions,
    hasSession: !!s.session,
    sessionId: s.session?.sessionId,
    sessionFile: s.session?.sessionFile,
    conversationId: s.session?.conversationId,
    conversationFile: s.session?.conversationFile,
    cwd: s.session?.cwd,
    fallback: s.settings?.cwd ?? ''
  })))
  const { peekedSessionId, peekedPath, pendingActivation, activeRunnerId, runners, sessions } = view
  return useMemo(() => {
    const owner = deriveWorkspaceOwner({
      peekedSessionId, peekedPath, pendingActivation, activeRunnerId, runners, sessions,
      session: hasSession ? { sessionId, sessionFile, conversationId, conversationFile, cwd } : null
    })
    return { cwd: owner.cwd || fallback, sessionId: owner.sessionId, live: owner.active && hasSession && !!sessionId }
  }, [peekedSessionId, peekedPath, pendingActivation, activeRunnerId, runners, sessions, hasSession, sessionId, sessionFile, conversationId, conversationFile, cwd, fallback])
}
