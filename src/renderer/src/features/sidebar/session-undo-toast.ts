import { useSyncExternalStore } from 'react'
import { useT, type TFunc } from '../../i18n'
import { useStore } from '../../state/store'
import { showToast } from '../../ui'
import { viewingSessionPath } from './session-advance'
import { useUiV3 } from '../../state/ui-v3'
import { sameSessionPathLoose } from './session-nav'
import { canUndo, claimUndo, createUndoTicket, expireUndo, releaseUndo, SESSION_UNDO_WINDOW_MS, type SessionUndoTicket } from './session-undo'

export interface SessionUndoNotice {
  text: string | null
  label: string
  undo(): void
}

const UNDO_NOTICE_MS = 8_000
let undoNotice: SessionUndoNotice | null = null
let undoNoticeTimer: ReturnType<typeof setTimeout> | null = null
const undoNoticeListeners = new Set<() => void>()

function publishUndoNotice(next: SessionUndoNotice | null): void {
  if (undoNoticeTimer !== null) {
    clearTimeout(undoNoticeTimer)
    undoNoticeTimer = null
  }
  undoNotice = next
  if (next) undoNoticeTimer = setTimeout(() => publishUndoNotice(null), UNDO_NOTICE_MS)
  for (const listener of undoNoticeListeners) listener()
}

function subscribeUndoNotice(listener: () => void): () => void {
  undoNoticeListeners.add(listener)
  return () => {
    undoNoticeListeners.delete(listener)
  }
}

export function useSessionUndoNotice(): SessionUndoNotice {
  const t = useT()
  const notice = useSyncExternalStore(subscribeUndoNotice, () => undoNotice, () => null)
  return notice ?? { text: null, label: t('sidebar.undo.action'), undo: () => undefined }
}

function offerUndo(ticket: SessionUndoTicket, title: string, t: TFunc, tone: 'info' | 'danger' = 'info'): void {
  showToast(title, {
    tone,
    timeout: SESSION_UNDO_WINDOW_MS,
    action: { label: tone === 'danger' ? t('sidebar.undo.retry') : t('sidebar.undo.action'), onAction: () => void undoDelete(ticket, t) },
    onClose: () => {
      if (canUndo(ticket)) expireUndo(ticket)
    }
  })
  if (tone === 'info') publishUndoNotice({ text: title, label: t('sidebar.undo.action'), undo: () => void undoDelete(ticket, t) })
  else publishUndoNotice(null)
}

async function undoDelete(ticket: SessionUndoTicket, t: TFunc): Promise<void> {
  const token = claimUndo(ticket)
  publishUndoNotice(null)
  if (!token) return
  const store = useStore.getState()
  const res = await store.restoreDeletedSession(token)
  releaseUndo(ticket, res.ok)
  if (!res.ok) {
    offerUndo(ticket, t('sidebar.undo.failed', { error: res.error ?? t('state.error.restoreFailed') }), t, 'danger')
    return
  }
  if (sameSessionPathLoose(viewingSessionPath(), ticket.path)) await useStore.getState().switchSession(ticket.path)
}

// 删正在看的会话：先切到新建会话页（同一个项目里），再删
async function leaveForNewSession(path: string): Promise<boolean> {
  const store = useStore.getState()
  const current = store.session?.sessionFile ?? store.session?.conversationFile
  if (!sameSessionPathLoose(viewingSessionPath(), path) && !(current && sameSessionPathLoose(current, path))) return true
  const summary = store.sessions.find((entry) => sameSessionPathLoose(entry.path, path))
  useUiV3.getState().navigate({ name: 'chat' })
  const target = summary?.projectId && summary.scope !== 'global' ? { projectId: summary.projectId, cwd: summary.cwd } : { scope: 'global' as const }
  const opened = await store.newSession(target)
  return opened.ok
}

export async function deleteSessionWithUndo(path: string, title: string, t: TFunc, opts?: { forgetMemoryIds?: string[] }): Promise<void> {
  if (!(await leaveForNewSession(path))) return
  const res = await useStore.getState().deleteSession(path, opts)
  if (!res.ok) return
  const ticket = createUndoTicket(res.undoToken, path, title)
  if (!ticket) return
  offerUndo(ticket, t('sidebar.undo.deleted', { name: title }), t)
}
