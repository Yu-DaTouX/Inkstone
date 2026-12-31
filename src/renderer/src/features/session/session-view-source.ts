import { useCallback, useEffect, useMemo, useState } from 'react'
import type { HistoryDamage, QuestionLogEntry, UIMessage } from '../../../../shared/ipc'
import type { ApprovalReceipt } from '../../../../shared/approval'
import { useStore, type Store } from '../../state/store'
import { viewingSessionId } from '../../state/push-routing'
import { restorePreviewText } from '../../state/session-message-merge'
import { displayedSessionOf, sameSplitSession, type SplitSessionRef } from '../../state/split-view'
import { newestMessages } from '../../state/split-snapshots'
import { sharePaneHistory } from '../../state/session-scope'
import { sameComposerView, type ComposerSubmitIdentity } from '../../state/composer-recovery'
import type { TurnSubagentScope } from '../../state/subagent-view'
import type { TurnScope } from './turn-scope'
import type { SessionViewIdentity } from './view-state'

export interface SessionPaneBinding {
  target: SplitSessionRef
  live: boolean
}

export type SessionViewData = Pick<
  Store,
  | 'messages'
  | 'session'
  | 'runTail'
  | 'peekedSessionId'
  | 'peekedPath'
  | 'settings'
  | 'switchLoading'
  | 'submittingMessages'
> & {
  questionLog: QuestionLogEntry[]
  questionLogSession: string | null
  approvalLog: ApprovalReceipt[]
  approvalLogSession: string | null
}

export interface SessionViewSource extends SessionViewData {
  partialTail?: boolean
  damaged?: HistoryDamage
  readOnly: boolean
  ownsSubmission: (identity: ComposerSubmitIdentity) => boolean
  view?: SessionViewIdentity
  scrollKey?: string
  streamingId?: string
  subagentScope?: TurnSubagentScope
  turnScope: TurnScope | null
}

const NO_MESSAGES: UIMessage[] = []
const NO_QUESTION_LOG: QuestionLogEntry[] = []
const NO_APPROVAL_LOG: ApprovalReceipt[] = []
const ownsStoreSubmission = (identity: ComposerSubmitIdentity): boolean => sameComposerView(useStore.getState(), identity)

export const paneKey = (target: SplitSessionRef): string => target.path ?? target.sessionId ?? ''

function storeOwnsPane(state: Store, target: SplitSessionRef, peerHasMessages: boolean): boolean {
  if (state.peekedSessionId || state.peekedPath) return true
  if (!sameSplitSession(displayedSessionOf(state), target)) return false
  return !state.switchLoading || !peerHasMessages
}

export function useSessionViewSource(pane?: SessionPaneBinding): SessionViewSource {
  const hasPane = !!pane
  const target = pane?.target
  const live = pane?.live ?? true
  const runtime = useStore((s) => (target?.sessionId ? s.sessionRuntimes[target.sessionId] : undefined))
  const cached = runtime?.messages
  const targetId = target?.sessionId
  const [snapshot, setSnapshot] = useState<{ path: string; owner: typeof targetId; messages: UIMessage[]; partial: boolean; damaged?: HistoryDamage } | null>(null)
  const history = snapshot && snapshot.path === target?.path && snapshot.owner === targetId && !(snapshot.partial && cached?.length)
    ? snapshot.messages : null
  const peerMessages = useMemo(() => newestMessages(cached, history ?? undefined) ?? NO_MESSAGES, [cached, history])
  const partialTail = !!snapshot?.partial && peerMessages === history
  const peerHasMessages = peerMessages.length > 0
  const fromStore = useStore((s) => !hasPane || (live && !!target && storeOwnsPane(s, target, peerHasMessages)))

  const targetPath = target?.path
  useEffect(() => {
    if (!hasPane || fromStore || cached?.length || !targetPath) return undefined
    let alive = true
    const load = async () => {
      let peek = await window.yan.peekSession(targetPath, { readOnlyPane: 'tail', shareTextBlocks: true })
      if (!alive) return
      if (peek && 'partialTail' in peek && peek.partialTail) {
        if (peek.sessionId === targetId || !targetId) setSnapshot({ path: targetPath, owner: targetId, messages: peek.messages, partial: true })
        peek = await window.yan.peekSession(targetPath, { readOnlyPane: 'full', shareTextBlocks: true })
      }
      if (!alive) return
      let messages = NO_MESSAGES
      let damaged: HistoryDamage | undefined
      if (peek && !('unchanged' in peek) && !peek.partialTail) {
        damaged = peek.damaged
        try { messages = restorePreviewText(peek).messages }
        catch {
          const plain = await window.yan.peekSession(targetPath, { readOnlyPane: 'full' })
          if (plain && !('unchanged' in plain) && !plain.partialTail) {
            messages = plain.messages
            damaged = plain.damaged
          }
        }
      }
      if (alive) setSnapshot({ path: targetPath, owner: targetId, messages, partial: false, damaged })
    }
    void load().catch(() => { if (alive) setSnapshot(null) })
    return () => { alive = false }
  }, [hasPane, fromStore, cached?.length, targetPath, targetId])

  const damaged = useStore((s) => fromStore ? s.peekNote?.damaged : history ? snapshot?.damaged : undefined)
  const sharedPane = target ? paneKey(target) : ''
  const sharedHistory = snapshot && !snapshot.partial && snapshot.path === targetPath && snapshot.owner === targetId ? snapshot.messages : null
  useEffect(() => (sharedPane && sharedHistory?.length ? sharePaneHistory(sharedPane, sharedHistory) : undefined), [sharedPane, sharedHistory])

  const messages = useStore((s) => (fromStore ? s.messages : NO_MESSAGES))
  const session = useStore((s) => (fromStore ? s.session : null))
  const loggedSession = useStore((s) => (fromStore ? viewingSessionId(s) ?? null : null))
  const questionLog = useStore((s) => (loggedSession ? s.questionLogs[loggedSession] ?? NO_QUESTION_LOG : NO_QUESTION_LOG))
  const questionLogSession = loggedSession
  const approvalLog = useStore((s) => (loggedSession ? s.approvalLogs[loggedSession] ?? NO_APPROVAL_LOG : NO_APPROVAL_LOG))
  const approvalLogSession = loggedSession
  const runTail = useStore((s) => (fromStore ? s.runTail : null))
  const peekedSessionId = useStore((s) => (fromStore ? s.peekedSessionId : null))
  const peekedPath = useStore((s) => (fromStore ? s.peekedPath : null))
  const switchLoading = useStore((s) => (fromStore ? s.switchLoading : false))
  const settings = useStore((s) => s.settings)
  const submittingMessages = useStore((s) => s.submittingMessages)

  const ownsPeerSubmission = useCallback(
    (identity: ComposerSubmitIdentity) => sameSplitSession(identity, { sessionId: targetId, path: targetPath }),
    [targetId, targetPath]
  )
  const peerSession = runtime?.session ?? null
  const summaryCwd = useStore((s) => {
    if (!target) return undefined
    const summary = s.sessions.find((item) => !!target.sessionId && item.id === target.sessionId) ?? s.sessions.find((item) => !!target.path && sameSplitSession({ path: item.path }, { path: target.path }))
    return summary?.cwd
  })
  const peerCwd = peerSession?.cwd ?? summaryCwd
  const peerView = useMemo<SessionViewIdentity | undefined>(
    () => (target ? { sessionId: target.sessionId ?? null, sessionFile: target.path ?? null, key: paneKey(target) } : undefined),
    [target?.sessionId, target?.path]
  )
  const turnScope = useMemo<TurnScope>(() => ({ messages: peerMessages, session: peerSession, ...(peerCwd ? { cwd: peerCwd } : {}), ...(peerView ? { view: peerView } : {}) }), [peerMessages, peerSession, peerCwd, peerView])
  const running = !!peerSession?.isAgentRunning || !!peerSession?.isStreaming
  const peerScope = useMemo<TurnSubagentScope | undefined>(
    () => (targetId ? { sessionIds: [targetId] } : undefined),
    [targetId]
  )

  return useMemo<SessionViewSource>(() => {
    if (!hasPane || !target || !peerView) {
      return { messages, session, questionLog, questionLogSession, approvalLog, approvalLogSession, runTail, peekedSessionId, peekedPath, settings, switchLoading, submittingMessages, damaged, readOnly: damaged === 'header', ownsSubmission: ownsStoreSubmission, turnScope: null }
    }
    if (fromStore) {
      return { messages, session, questionLog, questionLogSession, approvalLog, approvalLogSession, runTail, peekedSessionId, peekedPath, settings, switchLoading, submittingMessages, damaged, readOnly: damaged === 'header', ownsSubmission: ownsStoreSubmission, scrollKey: paneKey(target), turnScope: null }
    }
    return {
      messages: peerMessages,
      damaged,
      partialTail,
      session: peerSession,
      questionLog: NO_QUESTION_LOG,
      questionLogSession: null,
      approvalLog: NO_APPROVAL_LOG,
      approvalLogSession: null,
      runTail: null,
      peekedSessionId: null,
      peekedPath: null,
      settings,
      switchLoading: false,
      submittingMessages,
      readOnly: true,
      ownsSubmission: ownsPeerSubmission,
      view: peerView,
      scrollKey: paneKey(target),
      streamingId: running && peerMessages.length ? peerMessages[peerMessages.length - 1].id : undefined,
      subagentScope: peerScope,
      turnScope
    }
  }, [hasPane, target, fromStore, messages, session, questionLog, questionLogSession, approvalLog, approvalLogSession, runTail, peekedSessionId, peekedPath, settings, switchLoading, submittingMessages, peerMessages, peerSession, running, ownsPeerSubmission, peerView, peerScope, turnScope, partialTail, damaged])
}
