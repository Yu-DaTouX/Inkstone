import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import { Check, FolderOpen, RotateCcw, Square } from '../../ui/icons'
import { useShallow } from 'zustand/react/shallow'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { useRunsV3 } from '../../state/runs-v3'
import { Button, EmptyState, IconButton, Notice, Spinner } from '../../ui'
import { createTurnProjector, type Turn } from '../../../../shared/turns'
import { mergeApprovalLog } from '../../../../shared/approval-log'
import type { ApprovalReceipt } from '../../../../shared/approval'
import { briefDisplay, briefPrompt } from '../../../../shared/subagent-brief'
import { splitSubagentImageLegend } from '../../../../shared/subagent-images'
import { isForkDirective } from '../../../../shared/host-notice-text'
import { subagentRowLabel } from '../../../../shared/subagent-task-rows'
import { isDismissed } from '../../../../shared/subagent-outcome'
import type { SubagentRun } from '../../../../shared/ipc'
import { formatDuration } from '../../../../shared/duration'
import type { TurnSubagentScope } from '../../state/subagent-view'
import { PaneTitle, PaneTools } from '../workbench/pane-chrome'
import { isNearBottom } from '../workbench/background-tasks'
import { findSubagentSnapshot } from './turn-lines'
import { SubagentBot } from './SubagentBot'
import { Icon } from './Icon'
import { SubagentStateIcon } from './SubagentState'
import { SubagentReview } from './SubagentReview'
import { SubagentComposer } from './SubagentComposer'
import { forwardedText } from './subagent-composer'
import { foldBrief } from './subagent-brief-fold'
import { SUBAGENT_CARD_BOT, useSubagentView } from './SubagentLine'
import { subagentPaneName } from './subagent-pane-name'
import { retrySubagent, rowLang, stopSubagentChecked, switchSubagentPane, useSubagentRow } from './subagent-actions'
import { subagentNeighbor, subagentSessionPeers } from './subagent-list'
import { useSubagentModelName } from './subagent-model-name'
import { TurnView } from './TurnView'
import { UserImages } from './UserImages'
import { ErrorCardRetryContext } from './ErrorCard'
import { TurnScopeContext, subagentTurnScope } from './turn-scope'
import { useSessionText } from './text'
import './subagent-pane.css'

const RETRYABLE = new Set(['failed', 'timeout', 'budget', 'stopped'])

function subagentBriefText(run: Pick<SubagentRun, 'task' | 'brief'>): string {
  return run.brief ? briefDisplay(run.brief, run.task) : run.task
}

const NO_IMAGES: NonNullable<SubagentRun['images']> = []
const NO_APPROVAL_RECEIPTS: ApprovalReceipt[] = []

type TranscriptItem = SubagentRun['transcript'][number]

const paneItems = new WeakMap<TranscriptItem, { cwd: string; item: TranscriptItem }>()

function paneItem(item: TranscriptItem, cwd: string): TranscriptItem {
  const saved = paneItems.get(item)
  if (saved && saved.cwd === cwd) return saved.item
  const next = { ...item, ...(item.role === 'user' ? { text: forwardedText(item.text).text } : {}), sourceCwd: item.sourceCwd ?? cwd }
  paneItems.set(item, { cwd, item: next })
  return next
}

function subagentTranscriptMessages(run: Pick<SubagentRun, 'id' | 'task' | 'brief' | 'transcript' | 'cwd'>, approvals: readonly ApprovalReceipt[]) {
  const brief = subagentBriefText(run).trim()
  const prompt = run.brief ? briefPrompt(run.brief, run.task).trim() : brief
  const task = run.task.trim()
  return mergeApprovalLog(run.transcript, approvals, run.id)
    .filter((item) => item.role !== 'user' || (item.text.trim() !== brief && item.text.trim() !== prompt && item.text.trim() !== task && !isForkDirective(item.text)))
    .map((item) => paneItem(item, run.cwd))
}

function useFullTranscript(run: SubagentRun): SubagentRun {
  const [loaded, setLoaded] = useState<SubagentRun['transcript'] | null>(null)
  useEffect(() => {
    if (!run.transcriptOmitted) return
    let alive = true
    window.yan.subagents.get(run.id).then((full) => { if (alive && full) setLoaded(full.transcript) }, () => undefined)
    return () => { alive = false }
  }, [run.id, run.transcriptOmitted])
  return useMemo(() => (run.transcriptOmitted && loaded ? { ...run, transcript: loaded } : run), [run, loaded])
}

const FOCUS_TRIES = 12
const USER_SCROLL_MS = 800

type PaneStep = 'prev' | 'next'

function useSubagentGroupIds(run: SubagentRun): readonly string[] {
  return useStore(useShallow((s): string[] => subagentSessionPeers(s.subagents, run).map((item) => item.id)))
}

function focusPaneStep(runId: string, step: PaneStep, tries = FOCUS_TRIES): void {
  const pick = (): HTMLElement | null => {
    const wanted = document.querySelector<HTMLButtonElement>(`[data-subagent-step="${step}"][data-run-id="${runId}"]`)
    if (wanted && !wanted.disabled) return wanted
    return document.querySelector<HTMLButtonElement>(`[data-subagent-step="${step === 'prev' ? 'next' : 'prev'}"][data-run-id="${runId}"]`)
  }
  const found = pick()
  if (found) {
    found.focus()
    return
  }
  if (tries > 0) window.requestAnimationFrame(() => focusPaneStep(runId, step, tries - 1))
}

function PaneSteps({ run }: { run: SubagentRun }): JSX.Element | null {
  const tt = useSessionText()
  const ids = useSubagentGroupIds(run)
  const index = ids.indexOf(run.id)
  if (ids.length < 2 || index < 0) return null
  const prev = subagentNeighbor(ids, run.id, -1)
  const next = subagentNeighbor(ids, run.id, 1)
  const go = (target: string | null, step: PaneStep): void => {
    if (!target) return
    switchSubagentPane(run.id, target)
    focusPaneStep(target, step)
  }
  return (
    <span className="sa-pane-steps" data-testid="v3-subagent-pane-steps">
      <IconButton
        size="sm"
        aria-label={tt('subagentPrev')}
        isDisabled={!prev}
        onPress={() => go(prev, 'prev')}
        data-subagent-step="prev"
        data-run-id={run.id}
        data-testid="v3-subagent-pane-prev"
      >
        <Icon name="chevron-up" size={13} />
      </IconButton>
      <span className="sa-pane-pos" aria-live="polite" data-testid="v3-subagent-pane-pos">{`${index + 1} / ${ids.length}`}</span>
      <IconButton
        size="sm"
        aria-label={tt('subagentNext')}
        isDisabled={!next}
        onPress={() => go(next, 'next')}
        data-subagent-step="next"
        data-run-id={run.id}
        data-testid="v3-subagent-pane-next"
      >
        <Icon name="chevron-down" size={13} />
      </IconButton>
    </span>
  )
}

export function SubagentTranscriptPane({ runId }: { runId: string }): JSX.Element {
  const t = useT()
  const run = useStore((s) => s.subagents.find((item) => item.id === runId))
  if (!run) return <EmptyState className="sa-pane-missing" data-testid="v3-subagent-pane-missing" title={t('delegate.missing')} description={t('delegate.missingHint')} />
  return <PaneBody key={run.id} run={run} />
}

function PaneBody({ run }: { run: SubagentRun }): JSX.Element {
  const t = useT()
  const { lang } = useI18n()
  const tt = useSessionText()
  const snapshot = useRunsV3((s) => findSubagentSnapshot(s.runs, run.id))
  const { model } = useSubagentView(run, snapshot)
  const row = useSubagentRow(run)
  const currentSessionId = useStore((s) => s.session?.sessionId ?? null)
  const approvalLog = useStore((s) => (run.parentSessionId ? s.approvalLogs[run.parentSessionId] : undefined) ?? NO_APPROVAL_RECEIPTS)
  const [retrying, setRetrying] = useState(false)
  const [gone, setGone] = useState(false)
  const [dismissing, setDismissing] = useState(false)
  const [dismissError, setDismissError] = useState('')
  const [openOutputsError, setOpenOutputsError] = useState('')

  const modelName = useSubagentModelName(run.model)
  const role = run.sideQuestion
    ? null
    : run.fork
    ? tt('subagentScopeFork')
    : model.isolation === 'controlled-cwd'
    ? tt('subagentScopeReadOnly')
    : model.isolation === 'shared-cwd'
      ? tt('subagentScopeShared')
      : tt('subagentScopeWorktree')
  const statusWord = subagentRowLabel(row.state, '', rowLang(lang))
  const canRetry = model.terminal && RETRYABLE.has(model.outcomeKey) && !!currentSessionId && run.parentSessionId === currentSessionId && !run.fork && !run.brief
  const canDismiss = run.status === 'error' && !isDismissed(run) && run.review !== 'pending' && run.review !== 'conflict'
  const images = run.images ?? NO_IMAGES
  const { text: brief, labels: imageLabels } = splitSubagentImageLegend(subagentBriefText(run), images.length)
  const briefFold = useMemo(() => foldBrief(brief), [brief])
  const [briefOpen, setBriefOpen] = useState(false)
  const briefFolded = !!briefFold && !briefOpen
  const shown = useFullTranscript(run)
  const projector = useMemo(() => createTurnProjector(), [run.id])
  const turns = useMemo<Turn[]>(() => projector(subagentTranscriptMessages(shown, approvalLog)), [projector, shown, approvalLog])
  const errorInTranscript = turns.some((turn) => turn.kind === 'assistant' && !!turn.error && !turn.errorRecovered)
  const scope = useMemo<TurnSubagentScope>(() => ({ sessionIds: [], parentRunIds: [run.id] }), [run.id])
  const turnScope = useMemo(() => subagentTurnScope(run.id, run.cwd), [run.id, run.cwd])

  const scrollRef = useRef<HTMLDivElement>(null)
  const streamRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  const userScrollAt = useRef(0)
  const markUserScroll = (): void => {
    userScrollAt.current = Date.now()
  }
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && followRef.current) el.scrollTop = el.scrollHeight
  }, [run.id, model.live])
  useEffect(() => {
    const el = scrollRef.current
    const stream = streamRef.current
    if (!el || !stream || typeof ResizeObserver !== 'function') return undefined
    const stick = (): void => {
      if (followRef.current && el.clientHeight > 0) el.scrollTop = el.scrollHeight
    }
    const observer = new ResizeObserver(stick)
    observer.observe(stream)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const stop = async (): Promise<void> => {
    setGone(false)
    if ((await stopSubagentChecked(run.id)) === 'gone') setGone(true)
  }
  const retry = async (): Promise<void> => {
    setRetrying(true)
    try {
      await retrySubagent(run)
    } finally {
      setRetrying(false)
    }
  }

  const savedOutputs = run.savedOutputsPath
  const openSavedOutputs = async (path: string): Promise<void> => {
    setOpenOutputsError('')
    try {
      const result = await window.yan.openPath(path)
      if (!result.ok) setOpenOutputsError(t('sa.savedOutputsFailed', { error: result.error ?? '' }))
    } catch (failure) {
      setOpenOutputsError(t('sa.savedOutputsFailed', { error: failure instanceof Error ? failure.message : String(failure) }))
    }
  }

  const dismiss = async (): Promise<void> => {
    setDismissing(true)
    setDismissError('')
    try {
      const result = await window.yan.subagents.dismiss(run.id)
      if (result.ok) await useStore.getState().loadSubagents()
      else setDismissError(result.error || t('sa.dismissFailed'))
    } catch (failure) {
      setDismissError(failure instanceof Error ? failure.message : t('sa.dismissFailed'))
    } finally {
      setDismissing(false)
    }
  }

  return (
    <div className="sa-pane" data-state={row.state} data-testid="v3-subagent-pane">
      <PaneTitle>
        <span className="sa-pane-head" data-state={row.state} data-testid="v3-subagent-pane-head">
          <span className="sa-pane-bot" aria-hidden="true">
            <SubagentBot run={run} snapshot={snapshot} model={model} size={SUBAGENT_CARD_BOT} />
          </span>
          <span className="sa-pane-name" title={model.task}>{subagentPaneName(run)}</span>
          {role ? <span className="sa-pane-role">{`· ${role}`}</span> : null}
          {modelName ? <span className="sa-pane-model" title={run.model}>{modelName}</span> : null}
          <span className="sa-pane-state" aria-label={statusWord} data-testid="v3-subagent-pane-status">
            <SubagentStateIcon state={row.state} />
            <span className="sa-pane-state-label">{statusWord}</span>
            {row.durationMs !== null ? (
              <span className="sa-pane-time" data-testid="v3-subagent-pane-time">
                {formatDuration(row.durationMs, { minSeconds: 1 })}
              </span>
            ) : null}
            {isDismissed(run) ? <span className="sa-pane-state-label" data-testid="v3-subagent-pane-dismissed">{`· ${t('sa.state.dismissed')}`}</span> : null}
          </span>
        </span>
      </PaneTitle>
      <PaneTools>
        <PaneSteps run={run} />
        {row.canStop || row.state === 'stopping' ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<Square size={12} aria-hidden />}
            isPending={row.state === 'stopping'}
            onPress={() => void stop()}
            data-testid="v3-subagent-stop"
          >
            {t('sa.stop')}
          </Button>
        ) : null}
        {canRetry ? (
          <Button size="sm" variant="ghost" icon={<RotateCcw size={12} aria-hidden />} isPending={retrying} onPress={() => void retry()} data-testid="v3-subagent-retry">
            {t('sa.retry')}
          </Button>
        ) : null}
        {savedOutputs ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<FolderOpen size={12} aria-hidden />}
            tooltip={t('sa.savedOutputsHint', { path: savedOutputs })}
            onPress={() => void openSavedOutputs(savedOutputs)}
            data-testid="v3-subagent-saved-outputs"
          >
            {t('sa.savedOutputs')}
          </Button>
        ) : null}
        {canDismiss ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<Check size={12} aria-hidden />}
            tooltip={t('sa.dismissHint')}
            isPending={dismissing}
            onPress={() => void dismiss()}
            data-testid="v3-subagent-dismiss"
          >
            {t('sa.dismiss')}
          </Button>
        ) : null}
      </PaneTools>
      <div
        className="sa-pane-scroll"
        ref={scrollRef}
        onScroll={(event) => {
          const el = event.currentTarget
          if (el.clientHeight <= 0) return
          if (isNearBottom(el)) followRef.current = true
          else if (Date.now() - userScrollAt.current < USER_SCROLL_MS) followRef.current = false
          else if (followRef.current) el.scrollTop = el.scrollHeight
        }}
        onWheel={markUserScroll}
        onPointerDown={markUserScroll}
        onTouchMove={markUserScroll}
        onKeyDown={markUserScroll}
      >
        <div className="sa-pane-stream" ref={streamRef}>
          <article className="v3-msg user sa-pane-brief" aria-label={tt('subagentBrief')} data-testid="v3-subagent-brief">
            <div className="v3-user-body">
              {images.length ? <UserImages images={images} labels={imageLabels} showLabels={imageLabels.length > 0} /> : null}
              <div className="v3-bubble">
                <span className="v3-bubble-text" data-folded={briefFolded || undefined} data-testid="v3-subagent-brief-text">{briefFold && !briefOpen ? `${briefFold.preview}…` : brief}</span>
              </div>
              {briefFold ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={briefOpen}
                  onPress={() => setBriefOpen((open) => !open)}
                  data-testid="v3-subagent-brief-toggle"
                >
                  {briefOpen ? tt('subagentBriefLess') : tt('subagentBriefMore', { n: briefFold.total })}
                </Button>
              ) : null}
            </div>
          </article>
          <TurnScopeContext.Provider value={turnScope}>
            <ErrorCardRetryContext.Provider value={canRetry || !model.terminal}>
              {turns.map((turn) => (
                <div key={turn.id} className="v3-stream-row">
                  <TurnView turn={turn} subagentScope={scope} streaming={turn.kind === 'assistant' && model.live && turn === turns[turns.length - 1]} tail={turn === turns[turns.length - 1]} readOnly />
                </div>
              ))}
            </ErrorCardRetryContext.Provider>
          </TurnScopeContext.Provider>
          {model.live && run.pendingMessages?.length ? run.pendingMessages.map((text, index) => (
            <div key={`pending-${index}`} className="v3-stream-row">
              <article className="v3-msg user sa-pane-pending" data-testid="v3-subagent-pending-message">
                <div className="v3-user-body">
                  <div className="v3-bubble">
                    <span className="v3-bubble-text">{text}</span>
                  </div>
                  <span className="sa-pane-pending-hint">{tt('subagentPendingMessage')}</span>
                </div>
              </article>
            </div>
          )) : null}
          {turns.length === 0 && model.live ? <p className="sa-pane-wait" role="status"><Spinner size="sm" />{t('sa.waitingMessages')}</p> : null}
          {model.error && !errorInTranscript ? (
            <Notice tone="fail" compact data-testid="v3-subagent-error">
              {model.recovery ? `${tt(model.recovery.key, 'n' in model.recovery ? { n: model.recovery.n } : undefined)} · ` : ''}
              {model.error}
            </Notice>
          ) : model.error && model.recovery ? (
            <p className="sa-pane-wait" data-testid="v3-subagent-error">{tt(model.recovery.key, 'n' in model.recovery ? { n: model.recovery.n } : undefined)}</p>
          ) : null}
          {gone ? <Notice tone="info" compact data-testid="v3-subagent-gone">{tt('subagentGone')}</Notice> : null}
          {dismissError ? <Notice tone="fail" compact data-testid="v3-subagent-dismiss-error">{dismissError}</Notice> : null}
          {openOutputsError ? <Notice tone="fail" compact data-testid="v3-subagent-saved-outputs-error">{openOutputsError}</Notice> : null}
        </div>
      </div>
      <footer className="sa-pane-foot" data-testid="v3-subagent-pane-foot">
        <SubagentReview run={run} />
        <SubagentComposer key={run.id} run={run} />
      </footer>
    </div>
  )
}
