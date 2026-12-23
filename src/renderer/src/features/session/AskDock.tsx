import { useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import { useStore } from '../../state/store'
import { Badge, Button } from '../../ui'
import { motionAllowed } from '../../ui/motion-hooks'
import { Icon } from './Icon'
import { useSessionText } from './text'
import { ComposerBanner } from '../../t3/components/chat/ComposerBanner'
import { ApprovalDetail } from './ApprovalReceipt'
import { ApprovalCard } from './ApprovalCard'
import { ApprovalReviewCard } from './ApprovalReviewCard'
import { BrowserHandoffCard } from './BrowserHandoffCard'
import { QuestionCard } from './QuestionCard'
import { LateQuestionCard } from './LateQuestionCard'
import { useLateQuestions } from './late-question'
import { approvalMatchesView, sessionViewIdentity, viewMatchesProjectedSession } from './view-state'

export const ASK_DOCK_SELECTOR = '[data-ask-dock]'
const ASK_DOCK_OVERLAP = 17

const ASK_FOCUS_ORDER = ['.v3-qoption-row', '.v3-qoption', 'textarea', 'input', '.ui-card [tabindex]', 'button:not([disabled])']

export function focusAskDock(): void {
  const store = useStore.getState()
  if (store.uiCollapsed) store.setUiCollapsed(false)
  requestAnimationFrame(() => {
    const dock = document.querySelector<HTMLElement>(ASK_DOCK_SELECTOR)
    if (!dock) return
    const target = ASK_FOCUS_ORDER.map((selector) => dock.querySelector<HTMLElement>(selector)).find((node) => !!node)
    target?.focus({ preventScroll: true })
  })
}

const FOCUS_SETTLE_MAX_MS = 1500

export function focusAskDockFor(sessionId: string): void {
  const started = performance.now()
  const check = (): void => {
    if (useStore.getState().session?.sessionId === sessionId && document.querySelector(ASK_DOCK_SELECTOR)) {
      focusAskDock()
      return
    }
    if (performance.now() - started < FOCUS_SETTLE_MAX_MS) window.setTimeout(check, 50)
  }
  check()
}

export function AskDock(): JSX.Element | null {
  const session = useStore((s) => s.session)
  const peekedSessionId = useStore((s) => s.peekedSessionId)
  const peekedPath = useStore((s) => s.peekedPath)
  const approval = useStore((s) => s.approvals[0])
  const approvalSubagentParent = useStore((s) => {
    const id = s.approvals[0]?.subagentId
    return id ? (s.subagents.find((run) => run.id === id)?.parentSessionId ?? null) : null
  })
  const asking = useStore((s) => s.uiRequests.some((request) => request.nativeConfirmation !== 'trust' || s.nativeSessionPanel?.mode !== 'trust'))
  const view = useMemo(
    () => sessionViewIdentity({ peekedSessionId, peekedPath, session }),
    [peekedSessionId, peekedPath, session]
  )
  const viewActive = viewMatchesProjectedSession(view, session)
  const handoff = useStore((s) => {
    const browser = (view.sessionId ? s.browserStates?.[view.sessionId] : undefined) ?? s.browserState
    const request = browser?.userControl ? browser.userControlRequest : undefined
    return !!request && (!request.sessionId || request.sessionId === view.sessionId)
  })
  const showApproval =
    !!approval &&
    (viewActive ||
      approvalMatchesView(
        approval,
        approval.subagentId && approvalSubagentParent ? [{ id: approval.subagentId, parentSessionId: approvalSubagentParent }] : [],
        view
      ))
  const review = useStore((s) => s.approvalReviews.find((item) => viewActive || approvalMatchesView(item, item.subagentId ? s.subagents.map((run) => ({ id: run.id, parentSessionId: run.parentSessionId ?? undefined })) : [], view)))
  const showQuestion = viewActive && asking
  const late = useLateQuestions((s) => (view.sessionId ? s.items.find((item) => item.sessionId === view.sessionId) : undefined))
  const showLate = viewActive && !!late && !showQuestion
  const showHandoff = viewActive && handoff
  const showReview = !showApproval && !!review
  const shown = showApproval || showReview || showQuestion || showHandoff || showLate
  const lastHeight = useRef(0)
  const wasShown = useRef(false)
  const [leaving, setLeaving] = useState<number | null>(null)
  const [leaveGen, setLeaveGen] = useState(0)
  const focusWasInside = useRef(false)
  useLayoutEffect(() => {
    if (!shown) {
      if (focusWasInside.current && (!document.activeElement || document.activeElement === document.body)) {
        useStore.getState().requestComposerFocus({})
      }
      focusWasInside.current = false
      return
    }
    const dock = document.querySelector<HTMLElement>(ASK_DOCK_SELECTOR)
    const onFocusIn = (): void => { focusWasInside.current = true }
    const onFocusOut = (event: FocusEvent): void => {
      const next = event.relatedTarget as Node | null
      if (next && dock?.contains(next)) return
      if (next) focusWasInside.current = false
    }
    dock?.addEventListener('focusin', onFocusIn)
    dock?.addEventListener('focusout', onFocusOut)
    if (dock?.contains(document.activeElement)) focusWasInside.current = true
    return () => {
      dock?.removeEventListener('focusin', onFocusIn)
      dock?.removeEventListener('focusout', onFocusOut)
    }
  }, [shown])
  useLayoutEffect(() => {
    if (shown) {
      wasShown.current = true
      lastHeight.current = document.querySelector<HTMLElement>(ASK_DOCK_SELECTOR)?.offsetHeight ?? lastHeight.current
      setLeaving(null)
      return
    }
    if (!wasShown.current) return
    wasShown.current = false
    if (lastHeight.current > 0 && motionAllowed()) {
      setLeaving(lastHeight.current)
      setLeaveGen((n) => n + 1)
    }
  })
  useLayoutEffect(() => {
    if (leaving === ASK_DOCK_OVERLAP) {
      const timer = window.setTimeout(() => setLeaving(null), 400)
      return () => window.clearTimeout(timer)
    }
    if (leaving === null) return
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => setLeaving(ASK_DOCK_OVERLAP)))
    return () => cancelAnimationFrame(frame)
  }, [leaveGen, leaving])
  if (!shown) {
    if (leaving === null) return null
    return <div key={leaveGen} className="ask-dock-leave" data-composer-banner-surface="attached" style={{ height: leaving }} aria-hidden="true" onTransitionEnd={() => setLeaving(null)} />
  }
  return (
    <ComposerBanner.Root className="ask-dock" data-ask-dock="true" data-testid="v3-ask-dock">
      <div className="ask-dock-list">
        {showApproval ? <ApprovalCard /> : null}
        {showReview && review ? <ApprovalReviewCard request={review} /> : null}
        {showQuestion ? <QuestionCard /> : null}
        {showLate && late ? <LateQuestionCard key={late.id} item={late} /> : null}
        {showHandoff ? <BrowserHandoffCard sessionId={view.sessionId} /> : null}
      </div>
    </ComposerBanner.Root>
  )
}

export function AskPill({ kind, title }: { kind: 'answer' | 'approval'; title?: string }): JSX.Element {
  const tt = useSessionText()
  const approval = useStore((s) => kind === 'approval' ? s.approvals[0] : undefined)
  const [expandedId, setExpandedId] = useState<string>()
  const expanded = !!approval && expandedId === approval.id
  return (
    <>
    <Button size="xs" variant="ghost" className="v3-ask-pill" data-kind={kind} data-testid="v3-ask-pill"
      aria-expanded={approval?.detail ? expanded : undefined}
      onPress={approval?.detail ? () => setExpandedId(expanded ? undefined : approval.id) : focusAskDock}>
      {kind === 'approval'
        ? <Badge tone="ask" role="img" aria-label={tt('awaitApproval')} title={tt('awaitApproval')}><Icon name="shield" size={12} /></Badge>
        : <Badge tone="ask">{tt('awaitAnswer')}</Badge>}
      {title ? <span className="v3-ask-pill-title">{title}</span> : null}
      <span aria-hidden="true">{expanded ? '↑' : '↓'}</span>
    </Button>
    {expanded && approval.detail ? <ApprovalDetail detail={approval.detail} /> : null}
    </>
  )
}
