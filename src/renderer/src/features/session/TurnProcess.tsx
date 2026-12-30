import { Fragment, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type JSX, type ReactNode, type RefCallback, type RefObject } from 'react'
import { CompactionMarker } from './CompactionMarker'
import { useT } from '../../i18n'
import type { TurnSegment } from '../../../../shared/turns'
import { TranslatedMarkdown } from './TranslatedMarkdown'
import { ToolSteps, ToolTallyScope } from './ToolSteps'
import { ThinkingLine } from './Thinking'
import { Button, Collapsible, CollapsibleHeader, DiffStat, Expand, ShimmerText, TermSpinner } from '../../ui'
import { activityKey, liveActivity, useHeldActivity, useStatusCopy, type LiveActivity } from './live-activity'
import { GROUP_ANIMATION } from '../../../../shared/pixel-animations'
import { CirclePause } from '../../ui/icons'
import { formatDuration } from '../../../../shared/duration'
import { useSessionText } from './text'
import { conciseSegment, hasSegmentContent, liveProcessCaption, mergeQuietSegments, processGroupArtifacts, splitAtCompaction, type CompactionCut, pickLiveSegments, processSummary, segmentSteps, spreadProcess, stageSegmentCount, withoutThinking, type ProcessFileChange, type ProcessSummary } from './turn-process'
import { buildProcessFindableText } from './process-findable'
import { useStore } from '../../state/store'
import { activeTodoRow, buildTodoTileModel } from '../todos/todo-tile-model'
import { ToolExpansionScope, ToolLocateScope, useToolExpansion } from './use-tool-run'
import { toolExpansion } from './tool-expansion'
import { useRunProgress, useWorkingLine } from './run-status'
import { isHistoryQuestionCall } from './question-receipt'
import { QuestionHistory } from './QuestionReceipt'
import type { TranscriptView } from './transcript-view-model'
import type { ApprovalReceipt } from '../../../../shared/approval'
import { receiptForCall, TurnApprovalLine } from './ApprovalReceipt'
import { isWebTool } from './tool-run-model'
import { ToolImagePreviews, ToolImagePreviewScope } from './ToolImagePreviews'
import { sameProcessGroupProps } from './process-group-props'
import { TurnArtifacts } from './MessageParts'

const NO_APPROVALS: ReadonlySet<string> = new Set()
const NO_RECEIPTS: readonly ApprovalReceipt[] = []
const SPREAD_HISTORY_ITEMS = 40
const STEADY_HOLD_MS = 30000
const USER_TOGGLE_MS = 500
const BOTTOM_SLACK_PX = 48

const OPEN_KINDS = ['step', 'group', 'web'] as const

function callOpened(scope: string, id: string): boolean {
  return OPEN_KINDS.some((kind) => toolExpansion.get(scope, `${kind}:${id}`) === true)
}

function openedCalls(process: readonly TurnSegment[], scope: string): string {
  let key = ''
  for (const segment of process) for (const call of segment.tools) if (callOpened(scope, call.id)) key += `${call.id}|`
  return key
}

function readingHistory(node: HTMLElement): boolean {
  const stream = node.closest<HTMLElement>('.v3-stream')
  return !!stream && stream.scrollHeight - stream.clientHeight - stream.scrollTop > BOTTOM_SLACK_PX
}

function contentBottom(node: HTMLElement): number {
  let bottom = node.getBoundingClientRect().top
  for (const child of node.children) bottom = Math.max(bottom, child.getBoundingClientRect().bottom)
  return bottom
}

function heldGapVisible(node: HTMLElement): boolean {
  const stream = node.closest<HTMLElement>('.v3-stream')
  if (!stream) return false
  const view = stream.getBoundingClientRect()
  const gapTop = contentBottom(node)
  const gapBottom = node.getBoundingClientRect().bottom
  return gapBottom - gapTop > 1 && gapTop < view.bottom && gapBottom > view.top
}

function useSteadyHeight(active: boolean): { ref: RefCallback<HTMLDivElement>; minHeight: number | undefined } {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const [minHeight, setMinHeight] = useState(0)
  useLayoutEffect(() => {
    setMinHeight(0)
    if (!active || !node) return undefined
    let width = node.getBoundingClientRect().width
    let release = 0
    let suspendedUntil = 0
    let lastHeight = 0
    let held = false
    const releaseHold = (): void => {
      window.clearTimeout(release)
      held = false
      setMinHeight(0)
    }
    const releaseIfGapShows = (): void => {
      if (held && (!readingHistory(node) || heldGapVisible(node))) releaseHold()
    }
    const observer = new ResizeObserver(() => {
      for (const child of node.children) observer.observe(child)
      const box = node.getBoundingClientRect()
      const height = contentBottom(node) - box.top
      const shrinking = height < lastHeight - 0.5
      lastHeight = height
      const now = performance.now()
      if (now < suspendedUntil) {
        if (shrinking) suspendedUntil = now + USER_TOGGLE_MS
        return
      }
      if (Math.abs(box.width - width) > 0.5) {
        width = box.width
        releaseHold()
        return
      }
      if (held && shrinking) {
        releaseIfGapShows()
        return
      }
      if (box.height <= 0.5) return
      held = true
      setMinHeight((current) => (box.height > current + 0.5 ? box.height : current))
      window.clearTimeout(release)
      const settle = (): void => {
        if (readingHistory(node) && !heldGapVisible(node)) {
          release = window.setTimeout(settle, STEADY_HOLD_MS)
          return
        }
        releaseHold()
      }
      release = window.setTimeout(settle, STEADY_HOLD_MS)
    })
    const releaseNow = (): void => {
      suspendedUntil = performance.now() + USER_TOGGLE_MS
      releaseHold()
    }
    const stream = node.closest<HTMLElement>('.v3-stream')
    const scope = node.closest<HTMLElement>('.v3-process') ?? node
    observer.observe(node)
    scope.addEventListener('click', releaseNow, true)
    scope.addEventListener('keydown', releaseNow, true)
    stream?.addEventListener('scroll', releaseIfGapShows, { passive: true })
    return () => {
      observer.disconnect()
      scope.removeEventListener('click', releaseNow, true)
      scope.removeEventListener('keydown', releaseNow, true)
      stream?.removeEventListener('scroll', releaseIfGapShows)
      window.clearTimeout(release)
    }
  }, [active, node])
  const ref = useCallback<RefCallback<HTMLDivElement>>((element) => {
    setNode(element)
    return () => setNode((current) => (current === element ? null : current))
  }, [])
  return { ref, minHeight: active && minHeight > 0 ? minHeight : undefined }
}

const SKIP_WIDTH_EPSILON_PX = 0.5

function useSkipArmed(live: boolean, spreadRef: RefObject<HTMLElement | null>): boolean {
  const [armed, setArmed] = useState(false)
  const [engaged, setEngaged] = useState(live)
  useEffect(() => {
    if (live) setEngaged(true)
  }, [live])
  useEffect(() => {
    const node = spreadRef.current
    if (!engaged || !node) return undefined
    let width = node.getBoundingClientRect().width
    let outer = 0
    let inner = 0
    const cancel = (): void => {
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
    }
    const arm = (): void => {
      cancel()
      outer = requestAnimationFrame(() => {
        inner = requestAnimationFrame(() => setArmed(true))
      })
    }
    arm()
    const observer = new ResizeObserver(() => {
      const next = node.getBoundingClientRect().width
      if (Math.abs(next - width) <= SKIP_WIDTH_EPSILON_PX) return
      width = next
      setArmed(false)
      arm()
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
      cancel()
    }
  }, [engaged, spreadRef])
  return armed
}

export function TurnProcess({ process, live, openByDefault = false, alertFailures, showFailures = true, view, sessionId, turnId, approvalIds = NO_APPROVALS, glowId, compactionAfter = null, hasTail = false }: {
  process: TurnSegment[]
  live: boolean
  openByDefault?: boolean
  alertFailures: boolean
  showFailures?: boolean
  view: TranscriptView
  sessionId: string | null
  turnId?: string
  approvalIds?: ReadonlySet<string>
  glowId?: string | null
  compactionAfter?: CompactionCut | null
  hasTail?: boolean
}): JSX.Element {
  const t = useT()
  const tt = useSessionText()
  const items = spreadProcess(process, { foldThinking: view !== 'thinking' })
  const overflow = live ? 0 : Math.max(0, items.length - SPREAD_HISTORY_ITEMS)
  const target = useContext(ToolLocateScope)
  const reveal = target && overflow && items.slice(0, overflow).some((item) => item.kind === 'group' &&
    item.segments.some((segment) => segment.tools.some((call) => call.id === target.callId))) ? target : null
  const [showAll, setShowAll] = useToolExpansion(`spread:${turnId ?? process[0]?.id ?? ''}`, reveal)
  const skipped = overflow && showAll !== true ? overflow : 0
  const lastGroup = items.findLastIndex((item) => item.kind === 'group')
  const lastNotes = live ? items.findLastIndex((item) => item.kind === 'notes') : -1
  const cutAt = compactionAfter ? items.findLastIndex((item) => item.kind === 'group' && !!splitAtCompaction(item.segments, compactionAfter)) : -1
  const spreadRef = useRef<HTMLDivElement>(null)
  const armed = useSkipArmed(live, spreadRef)

  return (
    <div ref={spreadRef} className="v3-spread" data-live={live || undefined} data-skip={armed || undefined} data-testid="v3-spread">
      {overflow ? (
        <Button size="sm" variant="ghost" className="v3-process-more" aria-expanded={showAll === true} onPress={() => setShowAll(showAll !== true)} data-testid="v3-spread-more">
          {showAll === true ? t('proc.showRecent') : tt('moreItems', { n: overflow })}
        </Button>
      ) : null}
      {compactionAfter && cutAt >= 0 && cutAt < skipped ? <CompactionMarker /> : null}
      {items.slice(skipped).map((item, offset) => {
        const index = skipped + offset
        return item.kind === 'notes'
          ? (
              <div key={item.key} className="v3-process-notes" data-testid="v3-process-notes">
                {item.notes.map((part) => (
                  <div key={part.id} className="v3-para">
                    <TranslatedMarkdown text={part.text} sourceCwd={part.sourceCwd} live={false} fresh={index === lastNotes} sessionId={sessionId} messageId={part.id} />
                  </div>
                ))}
              </div>
            )
          : (() => {
              const groupArtifacts = index < items.length - 1 || hasTail ? processGroupArtifacts(item.segments) : []
              return (
                <Fragment key={item.key}>
                  <MemoProcessGroup
                    groupKey={item.key}
                    segments={item.segments}
                    live={live && index === items.length - 1}
                    openByDefault={openByDefault && index === lastGroup}
                    alertFailures={alertFailures}
                    showFailures={showFailures}
                    view={view}
                    sessionId={sessionId}
                    approvalIds={approvalIds}
                    glowId={glowId}
                    compactionAfter={index === cutAt ? compactionAfter : null}
                  />
                  {groupArtifacts.length ? <TurnArtifacts artifacts={groupArtifacts} sessionId={sessionId} messageId={turnId ?? null} /> : null}
                </Fragment>
              )
            })()
      })}
      {compactionAfter && cutAt < 0 ? <CompactionMarker /> : null}
    </div>
  )
}

function ProcessGroup({ segments, groupKey, live, openByDefault, alertFailures, showFailures, view, sessionId, approvalIds, glowId, compactionAfter }: {
  segments: TurnSegment[]
  groupKey: string
  live: boolean
  openByDefault: boolean
  alertFailures: boolean
  showFailures: boolean
  view: TranscriptView
  sessionId: string | null
  approvalIds: ReadonlySet<string>
  glowId?: string | null
  compactionAfter: CompactionCut | null
}): JSX.Element {
  const t = useT()
  const tt = useSessionText()
  const panelId = useId()
  const key = `process:${groupKey}`
  const target = useContext(ToolLocateScope)
  const reveal = target && segments.some((segment) => segment.tools.some((call) => call.id === target.callId)) ? target : null
  const [manual, setManual] = useToolExpansion(key, reveal)
  const summary = useMemo(() => processSummary(segments), [segments])
  const activity = useHeldActivity(live ? liveActivity({ calls: segments.flatMap((segment) => segment.tools), thinking: segments.some((segment) => segment.thinkingLive) }) : null)
  const copy = useStatusCopy(activity?.group ?? null, activity?.vars, activityKey(activity))
  const activeTodoText = useStore((s) => {
    if (!live) return null
    const todos = !sessionId || s.session?.sessionId === sessionId ? s.todos : s.sessionRuntimes[sessionId]?.todos
    if (!todos?.length) return null
    return activeTodoRow(buildTodoTileModel(todos, true))?.text ?? null
  })
  const liveCaption = useMemo(() => (live ? liveProcessCaption(segments, activeTodoText) : null), [live, segments, activeTodoText])
  const headless = (!summary.thinking && !summary.actions) || (summary.actions > 0 && segments.every((segment) => segment.tools.every(isWebTool)))
  const open = headless || (manual ?? (view === 'thinking' || (openByDefault && !live)))
  const stage = !open && live && manual !== false
  const visible = open || stage
  const findableText = useMemo(() => (visible || headless ? '' : buildProcessFindableText(segments)), [visible, headless, segments])
  const steady = useSteadyHeight(live)
  const source = stage ? segments.map(view === 'side' ? withoutThinking : conciseSegment).filter(hasSegmentContent) : segments
  const halves = compactionAfter ? splitAtCompaction(source, compactionAfter) : null
  const before = halves ? mergeQuietSegments(halves.before) : null
  const merged = halves && before ? [...before, ...mergeQuietSegments(halves.after)] : mergeQuietSegments(source)
  const markerAfter = before?.at(-1)?.id ?? null
  const markerFirst = !!compactionAfter && (!halves || !before?.length)
  const expansionScope = useContext(ToolExpansionScope)
  useSyncExternalStore(toolExpansion.subscribe, () => (live ? openedCalls(segments, expansionScope) : ''), () => '')
  const userOpened = (segment: TurnSegment): boolean => segment.tools.some((call) => callOpened(expansionScope, call.id))
  const picked = stage
    ? pickLiveSegments(merged, stageSegmentCount(merged), userOpened)
    : { shown: merged, hidden: 0 }
  const single = summary.thinking === 1 && !summary.actions
  const lines = live ? null : totalLines([...summary.edits, ...summary.creates])
  const foldedQuestions = open || live ? [] : segments.flatMap((segment) => segment.tools).filter((call) => !call.parentToolCallId && isHistoryQuestionCall(call) && call.status !== 'running' && call.status !== 'pending')
  const approvals = open || live ? NO_RECEIPTS : segments.flatMap((segment) => segment.tools.flatMap((call) => (call.approval ? [receiptForCall(call, call.approval)] : [])))

  const body = (
    <div ref={steady.ref} style={steady.minHeight ? { minHeight: steady.minHeight } : undefined}>
    <div className="v3-process-body" role="group" aria-label={t('proc.title')} data-stage={stage || undefined} data-testid="v3-process-body">
      <ToolImagePreviewScope.Provider value={open}>
      <ToolTallyScope.Provider value>
        {markerFirst || markerAfter && !picked.shown.some((segment) => segment.id === markerAfter) && merged.findIndex((segment) => segment.id === markerAfter) < merged.indexOf(picked.shown[0]) ? <CompactionMarker /> : null}
        {picked.shown.map((segment) => (
          <Fragment key={segment.id}>
            <ProcessSegment segment={segment} approvalIds={approvalIds} glowId={glowId} openThinking={single} alertFailures={alertFailures} staged={stage} />
            {segment.id === markerAfter ? <CompactionMarker /> : null}
          </Fragment>
        ))}
      </ToolTallyScope.Provider>
      </ToolImagePreviewScope.Provider>
    </div>
    </div>
  )

  return (
    <>
    <Collapsible className="v3-process" data-open={open || undefined} data-live={live || undefined} data-headless={headless || undefined} data-testid="v3-process" isExpanded={visible} onExpandedChange={() => setManual(open ? false : stage ? true : live ? undefined : true)}>
      {headless ? null : (
        <CollapsibleHeader
          className="v3-process-head"
          size="compact"
          chevron="end"
          aria-controls={panelId}
          icon={live ? <LiveProcessIcon activity={activity} /> : undefined}
          actions={open ? undefined : <ToolImagePreviews calls={segments.flatMap((segment) => segment.tools)} />}
          data-testid="v3-process-toggle"
        >
          <span className="v3-process-line" data-testid="v3-process-line">
            <span className="v3-process-count" data-kind={summary.actions ? 'actions' : 'thinking'} data-activity={activity?.kind}>
              {liveCaption ? <ShimmerText active>{liveCaption}</ShimmerText> : copy ? <ShimmerText active>{copy.text}</ShimmerText> : groupLabel(summary, tt)}
            </span>
            {lines ? <DiffStat className="v3-process-diff" added={lines.added} removed={lines.removed} /> : null}
            {live ? <LiveElapsed /> : null}
            {summary.failed && showFailures && !live ? <span className={alertFailures ? 'v3-steps-stats err' : 'v3-steps-stats'} data-kind="failed" data-testid="v3-process-failed">{t('tool.wsFailed', { n: summary.failed })}</span> : null}
          </span>
        </CollapsibleHeader>
      )}
      <FindableSlice text={findableText} onReveal={() => setManual(true)} />
      <Expand id={panelId} className="v3-step-panel" open={visible} glide={manual === undefined} role="group" aria-label={t('proc.title')} aria-hidden={!visible || undefined}>
        {visible ? <div className="ui-flow-root">{body}</div> : null}
      </Expand>
      {compactionAfter && !open && !stage ? <CompactionMarker /> : null}
    </Collapsible>
    {foldedQuestions.length ? (
      <div className="v3-qhistory-list" data-testid="v3-question-history-list">
        {foldedQuestions.map((call) => <QuestionHistory key={call.id} call={call} />)}
      </div>
    ) : null}
    {approvals.length ? <TurnApprovalLine approvals={approvals} /> : null}
    </>
  )
}

const MemoProcessGroup = memo(ProcessGroup, sameProcessGroupProps)

export function hasFoldableWork(process: readonly TurnSegment[]): boolean {
  return process.some((segment) => segment.tools.length > 0 || segment.commentary.length > 0)
}

export function TurnFold({ turnId, segments, elapsedMs, children }: {
  turnId: string
  segments: readonly TurnSegment[]
  elapsedMs?: number
  children: ReactNode
}): JSX.Element {
  const t = useT()
  const tt = useSessionText()
  const panelId = useId()
  const target = useContext(ToolLocateScope)
  const reveal = target && segments.some((segment) => segment.tools.some((call) => call.id === target.callId)) ? target : null
  const [manual, setManual] = useToolExpansion(`fold:${turnId}`, reveal)
  const open = manual === true
  const summary = useMemo(() => processSummary(segments as TurnSegment[]), [segments])
  const findableText = useMemo(() => (open ? '' : buildProcessFindableText(segments)), [open, segments])
  const lines = totalLines([...summary.edits, ...summary.creates])
  const worked = elapsedMs && elapsedMs >= 1000 ? tt('turnWorked', { time: formatDuration(elapsedMs) }) : tt('turnWorkedPlain')
  const foldedQuestions = open ? [] : segments.flatMap((segment) => segment.tools).filter((call) => !call.parentToolCallId && isHistoryQuestionCall(call) && call.status !== 'running' && call.status !== 'pending')
  const approvals = open ? NO_RECEIPTS : segments.flatMap((segment) => segment.tools.flatMap((call) => (call.approval ? [receiptForCall(call, call.approval)] : [])))
  return (
    <>
      <Collapsible className="v3-process v3-fold" data-open={open || undefined} data-testid="v3-turn-fold" isExpanded={open} onExpandedChange={() => setManual(!open)}>
        <CollapsibleHeader className="v3-process-head" size="compact" chevron="end" aria-controls={panelId} data-testid="v3-turn-fold-toggle">
          <span className="v3-process-line">
            <span className="v3-process-count" data-kind="elapsed">{worked}</span>
            <span className="v3-process-count" data-kind={summary.actions ? 'actions' : 'thinking'}>{groupLabel(summary, tt)}</span>
            {lines ? <DiffStat className="v3-process-diff" added={lines.added} removed={lines.removed} /> : null}
            {summary.failed ? <span className="v3-steps-stats" data-kind="failed">{t('tool.wsFailed', { n: summary.failed })}</span> : null}
          </span>
        </CollapsibleHeader>
        <FindableSlice text={findableText} onReveal={() => setManual(true)} />
        <Expand id={panelId} className="v3-step-panel" open={open} role="group" aria-label={t('proc.title')} aria-hidden={!open || undefined}>
          {open ? <div className="ui-flow-root"><div className="v3-fold-body" data-testid="v3-turn-fold-body">{children}</div></div> : null}
        </Expand>
      </Collapsible>
      {foldedQuestions.length ? (
        <div className="v3-qhistory-list" data-testid="v3-question-history-list">
          {foldedQuestions.map((call) => <QuestionHistory key={call.id} call={call} />)}
        </div>
      ) : null}
      {approvals.length ? <TurnApprovalLine approvals={approvals} /> : null}
    </>
  )
}

type SessionText = ReturnType<typeof useSessionText>
type TextKey = Parameters<SessionText>[0]

function countText(tt: SessionText, n: number, one: TextKey, many: TextKey): string {
  return n === 1 ? tt(one) : tt(many, { n })
}

function fileText(tt: SessionText, list: readonly ProcessFileChange[], single: TextKey, many: TextKey): string {
  return list.length === 1 ? tt(single, { file: list[0].base }) : tt(many, { n: list.length })
}

function totalLines(list: readonly ProcessFileChange[]): { added: number; removed: number } | null {
  let added = 0
  let removed = 0
  for (const file of list) {
    if (file.added === null || file.removed === null) return null
    added += file.added
    removed += file.removed
  }
  return added + removed > 0 ? { added, removed } : null
}

function LiveProcessIcon({ activity }: { activity: LiveActivity | null }): JSX.Element {
  const line = useWorkingLine()
  return line?.kind === 'waiting' ? <CirclePause size={13} className="v3-process-wait" /> : <TermSpinner variant={activity ? GROUP_ANIMATION[activity.group] : 'orbit'} />
}

function LiveElapsed(): JSX.Element | null {
  const progress = useRunProgress()
  if (!progress) return null
  return <span className="v3-process-count ui-num" data-kind="elapsed" aria-hidden="true">{formatDuration(progress.elapsedMs)}</span>
}

function joinActivities(phrases: readonly string[], join: string): string {
  return phrases.map((phrase, index) => index && /^[A-Z][a-z]/.test(phrase) ? phrase.charAt(0).toLowerCase() + phrase.slice(1) : phrase).join(join)
}

function activityCounts(summary: ProcessSummary): [number, TextKey, TextKey][] {
  return [
    [summary.commands + summary.code, 'processCommands1', 'processCommands'],
    [summary.reads, 'processReads1', 'processReads'],
    [summary.searches, 'processSearch1', 'processSearch'],
    [summary.lists, 'processList1', 'processList'],
    [summary.web, 'processWeb1', 'processWeb'],
    [summary.fetches, 'processFetch1', 'processFetch'],
    [summary.agents, 'processAgent1', 'processAgent'],
    [summary.questions, 'processQuestion1', 'processQuestion'],
    [summary.other, 'processOther1', 'processOther']
  ]
}

function FindableSlice({ text, onReveal }: { text: string; onReveal: () => void }): JSX.Element | null {
  const ref = useRef<HTMLDivElement>(null)
  const revealRef = useRef(onReveal)
  revealRef.current = onReveal
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !text) return undefined
    el.setAttribute('hidden', 'until-found')
    const onMatch = (): void => revealRef.current()
    el.addEventListener('beforematch', onMatch)
    return () => {
      el.removeEventListener('beforematch', onMatch)
      el.removeAttribute('hidden')
    }
  }, [text])
  if (!text) return null
  return <div ref={ref} aria-hidden="true" className="v3-process-findable" data-testid="v3-process-findable">{text}</div>
}

function groupLabel(summary: ProcessSummary, tt: SessionText): string {
  const phrases: string[] = []
  if (summary.edits.length) phrases.push(fileText(tt, summary.edits, 'processEditFile', 'processEdits'))
  if (summary.creates.length) phrases.push(fileText(tt, summary.creates, 'processCreateFile', 'processCreates'))
  const counts = activityCounts(summary).filter(([n]) => n > 0).sort((a, b) => b[0] - a[0])
  phrases.push(...counts.map(([n, one, many]) => countText(tt, n, one, many)))
  for (const server of summary.mcpServers) phrases.push(tt('processMcpServer', { server }))
  if (phrases.length) return joinActivities(phrases, tt('processKindJoin'))
  return summary.actions ? countText(tt, summary.actions, 'processActions1', 'processActions') : countText(tt, summary.thinking, 'processThinking1', 'processThinking')
}

function ProcessSegment({ segment, approvalIds, glowId, openThinking, alertFailures, staged }: {
  segment: TurnSegment
  approvalIds: ReadonlySet<string>
  glowId?: string | null
  openThinking: boolean
  alertFailures: boolean
  staged: boolean
}): JSX.Element {
  const steps = segmentSteps(segment)
  return (
    <div className="v3-process-seg" data-lead={steps[0]?.kind} data-tail={steps.at(-1)?.kind}>
      {steps.map((step) => step.kind === 'tools'
        ? <ToolSteps key={step.key} tools={step.tools} approvalIds={approvalIds} glowId={glowId} alertFailures={alertFailures} staged={staged} />
        : step.kind === 'thinking'
          ? <ThinkingLine key={step.key} text={step.thinking.text} ms={step.thinking.ms} live={step.thinking.live} startedAt={step.thinking.startedAt} step defaultOpen={openThinking} expansionId={`${segment.id}:${step.key}`} />
          : null)}
    </div>
  )
}
