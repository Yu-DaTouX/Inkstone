import { useStore } from '../../state/store'

type SessionLookup = Pick<ReturnType<typeof useStore.getState>, 'runners' | 'sessions'>

export function sessionPathOf(state: SessionLookup, sessionId: string): string | undefined {
  return state.runners.find((item) => item.sessionId === sessionId)?.sessionFile ?? state.sessions.find((item) => item.id === sessionId)?.path
}

export function openSessionById(sessionId: string): void {
  const state = useStore.getState()
  const path = sessionPathOf(state, sessionId)
  if (path) void state.switchSession(path)
}
