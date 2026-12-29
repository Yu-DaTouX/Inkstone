import { useStore } from '../../state/store'
import { locateMessageInView } from '../../state/message-locator'
import { useUiV3 } from '../../state/ui-v3'

type SessionLookup = Pick<ReturnType<typeof useStore.getState>, 'runners' | 'sessions'>

export type ResolvedSessionLink =
  | { exists: true; sessionId: string; path: string; title: string; archived?: boolean }
  | { exists: false }

const linkCache = new Map<string, { value: ResolvedSessionLink; at: number }>()
const LINK_CACHE_TTL_MS = 15_000

export function sessionPathOf(state: SessionLookup, sessionId: string): string | undefined {
  return state.runners.find((item) => item.sessionId === sessionId)?.sessionFile ?? state.sessions.find((item) => item.id === sessionId)?.path
}

export function sessionTitleOf(state: SessionLookup, sessionId: string): string | undefined {
  return state.sessions.find((item) => item.id === sessionId)?.title
}

export async function resolveSessionCitation(sessionId: string): Promise<ResolvedSessionLink> {
  const cached = linkCache.get(sessionId)
  if (cached && Date.now() - cached.at < LINK_CACHE_TTL_MS) return cached.value
  const state = useStore.getState()
  const localPath = sessionPathOf(state, sessionId)
  if (localPath) {
    const title = sessionTitleOf(state, sessionId)
    if (title) {
      const hit: ResolvedSessionLink = { exists: true, sessionId, path: localPath, title }
      linkCache.set(sessionId, { value: hit, at: Date.now() })
      return hit
    }
  }
  const resolved = await window.yan?.resolveSessionLink?.(sessionId).catch(() => ({ exists: false as const }))
  const value: ResolvedSessionLink = resolved?.exists ? resolved : { exists: false }
  linkCache.set(sessionId, { value, at: Date.now() })
  return value
}

export function openSessionById(sessionId: string): void {
  const state = useStore.getState()
  const path = sessionPathOf(state, sessionId)
  if (path) {
    void state.switchSession(path)
    return
  }
  void openSessionCitation(sessionId)
}

export async function openSessionCitation(sessionId: string, entryId?: string): Promise<boolean> {
  const state = useStore.getState
  const lang = state().settings?.lang ?? 'zh-CN'
  const isEn = lang === 'en-US'
  const target = await resolveSessionCitation(sessionId)
  if (!target.exists) {
    state().notify('info', isEn ? 'Source session was deleted.' : '来源会话已删除')
    return false
  }
  state().closeSettings()
  useUiV3.getState().navigate({ name: 'chat' })
  const current = () => (state().peekedPath ? state().peekedSessionId : state().session?.sessionId)
  try {
    if (current() !== target.sessionId) await state().switchSession(target.path)
    if (current() !== target.sessionId) return false
    if (!entryId) return true
    for (let frame = 0; frame < 30; frame++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      if (current() !== target.sessionId) return false
      if (state().switchLoading) continue
      const message = state().messages.find((item) => item.entryId === entryId)
      if (!message) continue
      if (await locateMessageInView(message.id, undefined, { sessionId: target.sessionId, sessionFile: target.path })) return true
      if (frame > 4) break
    }
    if (current() === target.sessionId) {
      state().notify('info', isEn ? 'Opened session, but the cited message is not on the current branch.' : '已打开来源会话，但当前分支中未找到该原话。')
    }
    return true
  } catch {
    state().notify('error', isEn ? 'Could not open the source session.' : '无法打开来源会话')
    return false
  }
}
