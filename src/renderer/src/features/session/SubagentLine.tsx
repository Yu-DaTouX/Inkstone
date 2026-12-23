import { memo, useEffect, useState, type CSSProperties, type JSX, type KeyboardEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useI18n, useT, type MessageKey } from '../../i18n'
import { useStore } from '../../state/store'
import { thinkLevelLabel } from '../../state/think-label'
import { FastBolt } from '../../t3/components/chat/ComposerModelMenuPanels'
import { savedSpeed } from '../../../../shared/fast-mode'
import { useRunsV3, phaseWord, runTone } from '../../state/runs-v3'
import { findSubagentSnapshot, subagentLineModel, type SubagentLineModel } from './turn-lines'
import { selectSubagentRuns, subagentRunsForTurnScope, type TurnSubagentScope } from '../../state/subagent-view'
import { sessionViewIdentity } from './view-state'
import { formatDuration } from '../../../../shared/duration'
import { isLiveSubagentRun, subagentRowLabel, subagentSummaryLine, type SubagentTaskRow } from '../../../../shared/subagent-task-rows'
import type { ModelInfo } from '../../../../shared/ipc'
import type { SubagentOutcomeKey } from '../../../../shared/subagent-outcome'
import type { SubagentRun } from '../../../../shared/ipc'
import type { RunSnapshot } from '../../../../shared/runs'
import type { AssistantTurn } from '../../../../shared/turns'
import { Icon } from './Icon'
import { localizeApprovalText } from './approval-reason-text'
import { useSmoothHeight } from './smooth-height'
import { SubagentBot } from './SubagentBot'
import { SubagentStateIcon } from './SubagentState'
import { useSessionText, type SessionTextKey } from './text'
import { openSubagentPane, rowLang, useFocusedSubagentRun, useSubagentPaneActive, useSubagentRow } from './subagent-actions'
import {
  cachedSubagentAnchors,
  orderSubagentRuns,
  subagentListOpen,
  subagentListSlice,
  subagentListTotals,
  subagentRowFocusTarget,
  useSubagentGroups,
  type SubagentListTotals
} from './subagent-list'
import { useToolExpansion } from './use-tool-run'
import { useRunNow } from './run-clock'
import './subagents.css'
import { useSubagentModelName } from './subagent-model-name'
import { findTurnModel } from './turn-model-label'
import { Badge, Button, ProgressBar, ShimmerText } from '../../ui'
import { Card, CardStatus, CardSummary, CardTitle, type CardStatusTone } from '../../ui/Card'
import { ContextGauge } from '../../patterns/ContextGauge'
import { workflowIdOfAnchor } from '../../../../shared/workflows'

const OUTCOME_KEY: Record<SubagentOutcomeKey, MessageKey> = {
  starting: 'sa.state.starting',
  running: 'sa.state.running',
  dismissed: 'sa.state.dismissed',
  wrapUp: 'sa.state.wrapUp',
  done: 'sa.state.done',
  timeout: 'sa.state.timeout',
  budget: 'sa.state.budget',
  failed: 'sa.state.failed',
  stopped: 'sa.state.stopped',
  interrupted: 'sa.state.interrupted',
  review: 'sa.state.review',
  conflict: 'sa.state.conflict'
}

export const SUBAGENT_CARD_BOT = 20
const SUBAGENT_GRID_MIN = 5
const SUBAGENT_GRID_SHOWN = 12
const SUBAGENT_ITEM = '[data-testid="v3-subagent-row"], [data-testid="v3-subagent-tile"]'
const GRID_KEYS: Readonly<Record<string, string>> = { ArrowRight: 'ArrowDown', ArrowLeft: 'ArrowUp' }

export function useSubagentView(run: SubagentRun, snapshot?: RunSnapshot): {
  model: SubagentLineModel
  status: string
  tone: string
} {
  const t = useT()
  const { lang } = useI18n()
  const now = useRunNow(isLiveSubagentRun(run))
  const model = subagentLineModel(run, snapshot, now)

  const status = model.phase ? phaseWord(lang, model.phase) : t(OUTCOME_KEY[model.outcomeKey])
  const dotTone = model.phase ? runTone(model.phase) : model.outcomeTone
  const tone = dotTone === 'run' || dotTone === 'live' ? 'run'
    : dotTone === 'ok' || dotTone === 'done' ? 'ok'
      : dotTone === 'err' || dotTone === 'fail' ? 'fail'
        : dotTone === 'ask' || dotTone === 'stall' || dotTone === 'warn' ? 'ask'
          : ''
  return { model, status, tone }
}

const NO_RUNS: SubagentRun[] = []

function phaseKind(snapshot: RunSnapshot | undefined): string {
  return snapshot?.phase.kind ?? ''
}

type SessionText = (key: SessionTextKey, vars?: Record<string, string | number>) => string

function viewIdentityOf(s: ReturnType<typeof useStore.getState>): ReturnType<typeof sessionViewIdentity> {
  return sessionViewIdentity({ peekedSessionId: s.peekedSessionId, peekedPath: s.peekedPath, session: s.session })
}

function subagentCountsText(totals: SubagentListTotals, tt: SessionText): string {
  return [
    tt('subagentCount', { n: totals.total }),
    totals.live ? tt('subagentLiveCount', { n: totals.live }) : null,
    totals.failed ? tt('subagentFailedCount', { n: totals.failed }) : null,
    totals.done ? tt('subagentDoneCount', { n: totals.done }) : null,
    totals.interrupted ? tt('subagentInterruptedCount', { n: totals.interrupted }) : null,
    totals.stopped ? tt('subagentStoppedCount', { n: totals.stopped }) : null
  ].filter(Boolean).join(' · ')
}

type SubagentCount = 'awaiting' | 'live' | 'failed' | 'done' | 'interrupted' | 'stopped'

const COUNT_KEY: Record<SubagentCount, SessionTextKey> = {
  awaiting: 'subagentAwaitingCount',
  live: 'subagentLiveCount',
  failed: 'subagentFailedCount',
  done: 'subagentDoneCount',
  interrupted: 'subagentInterruptedCount',
  stopped: 'subagentStoppedCount'
}

const COUNT_ORDER: readonly SubagentCount[] = ['awaiting', 'live', 'failed', 'done', 'interrupted', 'stopped']

const LEAD_TONE: Record<SubagentCount, CardStatusTone> = { awaiting: 'ask', failed: 'fail', live: 'run', interrupted: 'muted', stopped: 'muted', done: 'ok' }

const ALL_KEY: Record<SubagentCount, SessionTextKey> = {
  awaiting: 'subagentAllAwaiting',
  live: 'subagentAllLive',
  failed: 'subagentAllFailed',
  done: 'subagentAllDone',
  interrupted: 'subagentAllInterrupted',
  stopped: 'subagentAllStopped'
}

function sameAsSessionModel(run: Pick<SubagentRun, 'model' | 'thinkingLevel' | 'fork' | 'modelPinned'>, model: ModelInfo | undefined, thinking: string | undefined): boolean {
  if (!run.model || !model || run.fork || run.modelPinned) return false
  const sameId = run.model === `${model.provider}/${model.id}` || run.model === model.id
  return sameId && (run.thinkingLevel || 'off') === (thinking || 'off')
}

function doneLabel(row: Pick<SubagentTaskRow, 'state' | 'label' | 'description'>, generic: string): string {
  if (row.state !== 'done' || !row.description) return row.label
  return row.label === `${generic}：${row.description}` || row.label === `${generic}: ${row.description}` ? row.description : row.label
}

function subagentSummary(listTotals: SubagentListTotals, awaiting: number, tt: SessionText, lang: string): {
  tone: CardStatusTone
  status: string
  title: string
  usage: string | null
} {
  const totals = { ...listTotals, awaiting, live: listTotals.live - awaiting }
  const lead: SubagentCount | null = totals.awaiting ? 'awaiting' : totals.failed ? 'failed' : totals.live ? 'live' : totals.interrupted ? 'interrupted' : totals.stopped ? 'stopped' : null
  const rest = lead ? COUNT_ORDER.filter((key) => key !== lead && totals[key] > 0).map((key) => tt(COUNT_KEY[key], { n: totals[key] })) : []
  const usage = totals.ended
    ? subagentSummaryLine({ toolCalls: totals.toolCalls, tokens: totals.tokens || null, durationMs: totals.spanMs }, rowLang(lang))
    : null
  const all = lead !== null && totals[lead] === totals.total
  return {
    tone: lead ? LEAD_TONE[lead] : 'ok',
    status: lead ? (all ? tt(ALL_KEY[lead]) : tt(COUNT_KEY[lead], { n: totals[lead] })) : tt('subagentAllDone'),
    title: [tt('subagentCount', { n: totals.total }), ...rest].join(' · '),
    usage
  }
}

function subagentRowUsage(
  row: Pick<SubagentTaskRow, 'state' | 'latestActivity' | 'toolCalls' | 'tokens'>,
  error: string | null,
  failedWord: string,
  tt: SessionText,
  lang: string
): string {
  if (row.state === 'failed') return firstLine(error ?? '') || failedWord
  if (row.state === 'done' || row.state === 'stopped' || row.state === 'interrupted') {
    return subagentSummaryLine({ toolCalls: row.toolCalls, tokens: row.tokens, durationMs: null }, rowLang(lang))
  }
  return [row.state === 'starting' ? null : row.latestActivity, row.toolCalls > 0 ? tt('subagentCalls', { n: row.toolCalls }) : null].filter(Boolean).join(' · ')
}

function subagentContextUsage(
  usage: SubagentRun['contextUsage']
): { tokens: number; windowSize: number; percent: number; tone: 'ok' | 'ask' | 'fail' } | null {
  if (!usage || typeof usage.tokens !== 'number' || !(usage.contextWindow > 0)) return null
  const percent = Math.max(0, Math.min(100, (usage.tokens / usage.contextWindow) * 100))
  const tone = percent >= 95 ? 'fail' : percent >= 80 ? 'ask' : 'ok'
  return { tokens: usage.tokens, windowSize: usage.contextWindow, percent, tone }
}

function useSubagentModelParts(run: SubagentRun) {
  const t = useT()
  const sameModel = useStore((s) => sameAsSessionModel(run, s.session?.model, s.session?.thinkingLevel))
  const modelName = useSubagentModelName(run.model)
  const noReasoning = useStore((s) => !!run.model && findTurnModel(run.model, s.models)?.reasoningStatus === 'unsupported')
  const name = !sameModel ? modelName : null
  const level = run.thinkingLevel?.trim()
  // 模型本身不支持思考时，「Off」只是噪音，输入框那里也显示「不支持」
  const think = level && !(noReasoning && level === 'off') ? thinkLevelLabel(level) : null
  const speed = savedSpeed(run.fastMode)
  const speedLabel = speed ? t(speed === 'ultrafast' ? 'picker.speed.ultrafast' : 'picker.speed.fast') : null
  const tail = [think, run.sideQuestion ? t('sa.sideQuestion') : run.fork ? 'fork' : null].filter(Boolean).join(' · ')
  const tailLabel = !name && tail ? t('sa.thinkLevel', { level: tail }) : tail
  const content = name || tail || speedLabel ? (
    <>
      {name ? <span className="v3-sa-model-name">{name}</span> : null}
      {speedLabel ? <FastBolt ultra={speed === 'ultrafast'} label={speedLabel} /> : null}
      {tailLabel ? <span className="v3-sa-model-tail" data-testid="v3-subagent-think">{name && !speedLabel ? `· ${tailLabel}` : tailLabel}</span> : null}
    </>
  ) : null
  return { name, speedLabel, content }
}

function useAwaitingApproval(runId: string): boolean {
  return useStore((s) => s.approvals.some((request) => request.subagentId === runId))
}

function useModelReviews(run: Pick<SubagentRun, 'id' | 'parentSessionId'>): { allowed: number; denied: number; detail: string } | null {
  const tt = useSessionText()
  const { lang } = useI18n()
  const allowed = useStore((s) => (run.parentSessionId ? s.approvalLogs?.[run.parentSessionId] ?? [] : []).filter((item) => item.reviewer === 'model' && item.subagentId === run.id && item.choice !== 'deny').length)
  const denied = useStore((s) => (run.parentSessionId ? s.approvalLogs?.[run.parentSessionId] ?? [] : []).filter((item) => item.reviewer === 'model' && item.subagentId === run.id && item.choice === 'deny').length)
  const detail = useStore((s) => (run.parentSessionId ? s.approvalLogs?.[run.parentSessionId] ?? [] : [])
    .filter((item) => item.reviewer === 'model' && item.subagentId === run.id)
    .map((item) => `${tt(item.choice === 'deny' ? 'subagentReviewDenied' : 'subagentReviewAllowed')} · ${localizeApprovalText(item.title, lang)}${item.feedback ? ` \u2014 ${item.feedback}` : ''}`)
    .join('\n'))
  return allowed + denied ? { allowed, denied, detail } : null
}

function focusRow(list: HTMLElement, index: number): void {
  list.querySelectorAll<HTMLElement>(SUBAGENT_ITEM)[index]?.focus()
}

export function SubagentLine({ turn, scope }: { turn: AssistantTurn; scope?: TurnSubagentScope }): JSX.Element | null {
  const tt = useSessionText()
  const { lang } = useI18n()
  const mine = useStore(useShallow((s): SubagentRun[] => {
    if (!s.subagents.length) return NO_RUNS
    const ids = new Set([turn.id, ...turn.sourceIds])
    const identity = viewIdentityOf(s)
    const sessionIds = identity.sessionId ? [identity.sessionId] : []
    const anchors = scope ? null : cachedSubagentAnchors(s.messages, s.subagents)
    return (scope ? subagentRunsForTurnScope(s.subagents, scope) : selectSubagentRuns(s.subagents, { sessionIds }).all).filter((run) => {
      if (workflowIdOfAnchor(run.parentMessageId)) return false
      const anchor = anchors?.get(run.id) ?? run.parentMessageId
      return !!anchor && ids.has(anchor) && run.review !== 'merged' && run.review !== 'discarded'
    })
  }))
  const snapshots = useRunsV3(useShallow((s): Record<string, RunSnapshot | undefined> => {
    const found: Record<string, RunSnapshot | undefined> = {}
    for (const run of mine) found[run.id] = findSubagentSnapshot(s.runs, run.id)
    return found
  }))
  const [storedOpen, setStoredOpen] = useToolExpansion(`subagents:${turn.id}`)
  const [storedAll, setStoredAll] = useToolExpansion(`subagents-all:${turn.id}`)
  const publish = useSubagentGroups((s) => s.publish)
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null)
  const selectedRunId = useFocusedSubagentRun()
  const awaitingIds = useStore(useShallow((s): string[] => s.approvals.flatMap((request) => request.subagentId ? [request.subagentId] : [])))
  useSmoothHeight(rootEl, [storedOpen, storedAll, selectedRunId, awaitingIds.join(','), ...mine.map((run) => `${run.id}:${run.status}:${run.review ?? ''}:${phaseKind(snapshots[run.id])}`)].join('\n'))

  const phases: Record<string, RunSnapshot['phase']['kind'] | undefined> = {}
  for (const run of mine) phases[run.id] = snapshots[run.id]?.phase.kind
  const ordered = orderSubagentRuns(mine, phases)
  const signature = ordered.map((run) => run.id).join('\n')

  useEffect(() => {
    if (signature) publish(signature.split('\n'))
  }, [publish, signature])

  if (!ordered.length) return null
  const totals = subagentListTotals(ordered)
  const many = ordered.length > 1
  const grid = ordered.length >= SUBAGENT_GRID_MIN
  const open = !many || subagentListOpen(storedOpen, totals)
  const { shown, hidden } = subagentListSlice(ordered, storedAll === true, selectedRunId, grid ? SUBAGENT_GRID_SHOWN : undefined)
  const canFold = ordered.length > shown.length || storedAll === true

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(SUBAGENT_ITEM)]
    const index = rows.findIndex((row) => row === document.activeElement)
    if (index < 0) return
    const target = subagentRowFocusTarget(grid ? GRID_KEYS[event.key] ?? event.key : event.key, index, rows.length)
    if (target === null) return
    event.preventDefault()
    focusRow(event.currentTarget, target)
  }

  const awaiting = ordered.filter((run) => isLiveSubagentRun(run) && awaitingIds.includes(run.id)).length
  const summary = subagentSummary(totals, awaiting, tt, lang)
  const head = many ? (
    <>
      <CardSummary
        className="v3-subagents-head"
        expanded={open}
        onPress={() => setStoredOpen(!open)}
        title={open ? undefined : summary.usage ?? undefined}
        data-failed={totals.failed ? '1' : undefined}
        data-testid="v3-subagents-sum"
      >
        <CardStatus tone={summary.tone} icon={summary.tone === 'fail' ? <Icon name="warn" size={14} /> : summary.tone === 'ok' ? <Icon name="check" size={14} /> : undefined}>
          {summary.status}
        </CardStatus>
        <CardTitle clamp>{summary.title}</CardTitle>
      </CardSummary>
      {totals.live ? (
        <ProgressBar
          className="v3-subagents-progress"
          aria-label={subagentCountsText(totals, tt)}
          value={totals.total - totals.live}
          maxValue={totals.total}
          data-testid="v3-subagents-progress"
        />
      ) : null}
    </>
  ) : null

  return (
    <div className="v3-subagents" ref={setRootEl} data-testid="v3-subagents" data-layout={many ? (open ? 'list' : 'summary') : 'single'}>
      <Card padding="none" receipt={totals.ended} className="v3-sa-card">
        {head}
        {open ? (
          <div className="v3-sa-list" data-layout={grid ? 'grid' : undefined} role="group" aria-label={tt('subagentListLabel')} onKeyDown={onKeyDown} data-testid="v3-subagent-list">
            {shown.map((run, index) => grid ? (
              <SubagentTile key={run.id} run={run} snapshot={snapshots[run.id]} index={index} />
            ) : (
              <SubagentRow key={run.id} run={run} snapshot={snapshots[run.id]} index={index} />
            ))}
            {canFold ? (
              <Button
                variant="ghost"
                size="sm"
                className="v3-sa-more"
                onPress={() => setStoredAll(!(storedAll === true))}
                data-testid="v3-subagents-more"
              >
                {hidden ? tt('subagentShowMore', { n: hidden }) : tt('subagentShowLess')}
              </Button>
            ) : null}
            {many && summary.usage ? <p className="v3-sa-totals" data-testid="v3-subagents-usage">{summary.usage}</p> : null}
          </div>
        ) : null}
      </Card>
    </div>
  )
}

const SubagentRow = memo(function SubagentRow({ run, snapshot, index = 0 }: { run: SubagentRun; snapshot?: RunSnapshot; index?: number }): JSX.Element {
  const tt = useSessionText()
  const t = useT()
  const { lang } = useI18n()
  const { model, status: phaseStatus } = useSubagentView(run, snapshot)
  const row = useSubagentRow(run)
  const selected = useSubagentPaneActive(run.id)
  const awaiting = useAwaitingApproval(run.id)
  const reviews = useModelReviews(run)
  const status = awaiting ? tt('awaitApproval') : phaseStatus
  const { name: modelName, speedLabel, content: modelInfo } = useSubagentModelParts(run)
  const live = row.state === 'starting' || row.state === 'running'
  const awaitingReview = !live && (run.review === 'pending' || run.review === 'conflict')
  const label = compactTaskPaths(live && row.description ? row.description : doneLabel(row, subagentRowLabel('done', '', rowLang(lang))))
  const time = row.durationMs === null ? '' : formatDuration(row.durationMs, { minSeconds: 1 })
  const activity = live ? (awaiting ? tt('awaitApproval') : run.progressWarning?.trim() || row.latestActivity || '') : ''
  const summary = live ? '' : subagentRowUsage(row, model.error, t(OUTCOME_KEY[model.outcomeKey]), tt, lang)
  const context = row.state === 'failed' ? null : subagentContextUsage(run.contextUsage)
  const usage = context ? '' : summary
  const rowTitle = [model.task, activity || null, context && summary ? summary : null, tt('subagentOpenPane')].filter(Boolean).join('\n')

  return (
    <button
      type="button"
      className="ui-row v3-sa-row"
      data-testid="v3-subagent-row"
      data-run-id={run.id}
      data-state={row.state}
      data-selected={selected ? '' : undefined}
      aria-current={selected ? 'true' : undefined}
      title={rowTitle}
      aria-label={[label, status, activity || usage || (context ? summary : ''), time, modelName, speedLabel].filter(Boolean).join(', ')}
      style={{ '--sa-index': index } as CSSProperties}
      onClick={() => openSubagentPane(run.id)}
    >
      <span className="v3-sa-bot" aria-hidden="true">
        <SubagentBot run={run} snapshot={snapshot} model={model} size={SUBAGENT_CARD_BOT} />
      </span>
      <span className="v3-sa-state">
        <SubagentStateIcon state={row.state} label={status} awaiting={awaiting} />
      </span>
      <span className="v3-sa-title" data-testid="v3-subagent-task">
        {live && !awaiting ? <ShimmerText className="v3-sa-shimmer">{label}</ShimmerText> : label}
        {(activity && activity !== label) || awaitingReview || reviews ? <span className="v3-sa-sub">
      {awaitingReview || reviews ? <span className="v3-sa-badges">
      {awaitingReview ? (
        <Badge
          tone={run.review === 'conflict' ? 'stall' : 'ask'}
          className="v3-sa-review"
          style={{ flex: 'none' }}
          data-testid="v3-subagent-review-badge"
        >
          {t('sa.reviewBadge')}
        </Badge>
      ) : null}
      {reviews ? (
        <Badge
          tone={reviews.denied ? 'stall' : 'ok'}
          className="v3-sa-review"
          style={{ flex: 'none' }}
          title={reviews.detail}
          data-testid="v3-subagent-model-review"
          data-denied={reviews.denied || undefined}
        >
          {tt(reviews.denied ? 'subagentReviewDenied' : 'subagentReviewAllowed')}{reviews.allowed + reviews.denied > 1 ? ` ×${reviews.allowed + reviews.denied}` : ''}
        </Badge>
      ) : null}
      </span> : null}
        {activity && activity !== label ? <span className="v3-sa-activity" data-testid="v3-subagent-activity">{activity}</span> : null}
        </span> : null}
      </span>
      {modelInfo ? (
        <span className="v3-sa-model" data-testid="v3-subagent-model" title={run.model}>
          {modelInfo}
        </span>
      ) : null}
      {context ? <ContextGauge usage={context} className="v3-sa-usage" data-testid="v3-subagent-context" /> : null}
      {usage ? (
        <span className="v3-sa-usage" data-testid="v3-subagent-usage" title={row.state === 'failed' ? model.error ?? undefined : undefined}>{usage}</span>
      ) : null}
      {time ? <span className="v3-sa-time" data-testid="v3-subagent-time">{time}</span> : null}
      <Icon name="chevron-right" size={13} className="v3-chev" />
    </button>
  )
})

export const SubagentTile = memo(function SubagentTile({ run, snapshot, index = 0 }: { run: SubagentRun; snapshot?: RunSnapshot; index?: number }): JSX.Element {
  const tt = useSessionText()
  const t = useT()
  const { lang } = useI18n()
  const { model, status: phaseStatus } = useSubagentView(run, snapshot)
  const row = useSubagentRow(run)
  const selected = useSubagentPaneActive(run.id)
  const { name: modelName, speedLabel, content: modelInfo } = useSubagentModelParts(run)
  const reviews = useModelReviews(run)
  const live = row.state === 'starting' || row.state === 'running'
  const awaiting = useAwaitingApproval(run.id) && live
  const status = awaiting ? tt('awaitApproval') : phaseStatus
  const awaitingReview = !live && (run.review === 'pending' || run.review === 'conflict')
  const label = compactTaskPaths(live && row.description ? row.description : doneLabel(row, subagentRowLabel('done', '', rowLang(lang))))
  const time = row.durationMs === null ? '' : formatDuration(row.durationMs, { minSeconds: 1 })
  const warning = awaiting ? tt('awaitApproval') : live ? run.progressWarning?.trim() : ''
  const detail = live ? warning || row.latestActivity || '' : subagentRowUsage(row, model.error, t(OUTCOME_KEY[model.outcomeKey]), tt, lang)

  return (
    <button
      type="button"
      className="ui-row v3-sa-tile"
      data-testid="v3-subagent-tile"
      data-run-id={run.id}
      data-state={row.state}
      data-selected={selected ? '' : undefined}
      aria-current={selected ? 'true' : undefined}
      title={[model.task, tt('subagentOpenPane')].filter(Boolean).join('\n')}
      aria-label={[label, status, detail, time, modelName, speedLabel].filter(Boolean).join(', ')}
      style={{ '--sa-index': index } as CSSProperties}
      onClick={() => openSubagentPane(run.id)}
    >
      <span className="v3-sa-tile-head">
        <span className="v3-sa-bot" aria-hidden="true">
          <SubagentBot run={run} snapshot={snapshot} model={model} size={SUBAGENT_CARD_BOT} />
        </span>
        <span className="v3-sa-state">
          <SubagentStateIcon state={row.state} label={status} awaiting={awaiting} />
        </span>
        <span className="v3-sa-title" data-testid="v3-subagent-task">
          {live && !awaiting ? <ShimmerText className="v3-sa-shimmer">{label}</ShimmerText> : label}
        </span>
        {time ? <span className="v3-sa-time">{time}</span> : null}
      </span>
      <span className="v3-sa-tile-detail" data-warning={warning ? '' : undefined} title={detail || undefined}>{detail}</span>
      {modelInfo || awaitingReview || reviews ? (
        <span className="v3-sa-tile-foot">
          {modelInfo}
          {awaitingReview ? <Badge tone={run.review === 'conflict' ? 'stall' : 'ask'} className="v3-sa-review">{t('sa.reviewBadge')}</Badge> : null}
          {reviews ? (
            <Badge
              tone={reviews.denied ? 'stall' : 'ok'}
              className="v3-sa-review"
              title={reviews.detail}
              data-testid="v3-subagent-model-review"
              data-denied={reviews.denied || undefined}
            >
              {tt(reviews.denied ? 'subagentReviewDenied' : 'subagentReviewAllowed')}{reviews.allowed + reviews.denied > 1 ? ` ×${reviews.allowed + reviews.denied}` : ''}
            </Badge>
          ) : null}
        </span>
      ) : null}
    </button>
  )
})

export function firstLine(text: string): string {
  return text.split('\n').find((line) => line.trim())?.trim() ?? text
}

const TITLE_BREAK = /[：。；！？]|[:;.!?](?=\s)/
const TITLE_MIN = 4

export function subagentTitle(task: string): string {
  const line = firstLine(task)
  const at = line.search(TITLE_BREAK)
  return at >= TITLE_MIN ? line.slice(0, at).trim() : line
}

const ABSOLUTE_PATH = /(?<![\w.:/\\])(?:[A-Za-z]:[\\/]|[\\/])[^\s"'`<>|*?()[\]{} -⁯　-〿＀-￯一-鿿]*/g
const SHORT_PATH = 32

export function compactTaskPaths(text: string): string {
  return text.replace(ABSOLUTE_PATH, (match) => {
    if (match.length <= SHORT_PATH) return match
    const trailingSlash = /[\\/]$/.test(match)
    const segments = match.split(/[\\/]+/).filter(Boolean)
    if (segments.length < 2) return match
    const last = segments[segments.length - 1]
    const isFile = !trailingSlash && /\.[A-Za-z0-9]{1,8}$/.test(last)
    const tail = isFile && segments.length >= 2 ? `${segments[segments.length - 2]}/${last}` : last
    return `…/${tail}`
  })
}
