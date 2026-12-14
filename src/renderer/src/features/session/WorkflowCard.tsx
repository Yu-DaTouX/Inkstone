import { useEffect, useMemo, useState, type JSX } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useT, type MessageKey } from '../../i18n'
import { useStore, type Store } from '../../state/store'
import { useRunsV3 } from '../../state/runs-v3'
import { useWorkflows, workflowsForTurn } from '../../state/workflows'
import type { TurnSubagentScope } from '../../state/subagent-view'
import type { SubagentRun } from '../../../../shared/ipc'
import type { RunSnapshot } from '../../../../shared/runs'
import type { AssistantTurn } from '../../../../shared/turns'
import {
  isLargeWorkflow,
  isLiveWorkflow,
  workflowAnchor,
  workflowPhaseStats,
  workflowTotals,
  type WorkflowRunView,
  type WorkflowStatus
} from '../../../../shared/workflows'
import { Badge, Button, ProgressBar } from '../../ui'
import { Card, CardChevron, CardStatus, CardSummary, CardTitle, type CardStatusTone } from '../../ui/Card'
import { Icon } from './Icon'
import { findSubagentSnapshot } from './turn-lines'
import { sessionViewIdentity } from './view-state'
import { subagentAnchorIds, useSubagentGroups } from './subagent-list'
import { SubagentTile } from './SubagentLine'
import { useToolExpansion } from './use-tool-run'
import { WorkflowModelGrid } from './WorkflowModelGrid'
import './workflows.css'

const STATUS_KEY: Record<WorkflowStatus, MessageKey> = {
  running: 'wf.status.running',
  paused: 'wf.status.paused',
  done: 'wf.status.done',
  failed: 'wf.status.failed',
  stopped: 'wf.status.stopped',
  interrupted: 'wf.status.interrupted'
}

const STATUS_TONE: Record<WorkflowStatus, CardStatusTone> = {
  running: 'run',
  paused: 'ask',
  done: 'ok',
  failed: 'fail',
  stopped: 'muted',
  interrupted: 'ask'
}

const TILES_SHOWN = 12
const NO_RUNS: WorkflowRunView[] = []
let anchorCache: { messages: unknown; runs: Record<string, WorkflowRunView>; anchors: Map<string, string> } | null = null

function workflowAnchors(messages: Parameters<typeof subagentAnchorIds>[0], runs: Record<string, WorkflowRunView>): Map<string, string> {
  if (anchorCache?.messages === messages && anchorCache.runs === runs) return anchorCache.anchors
  const pseudo = Object.values(runs).map((run) => ({ id: run.id, parentMessageId: run.parentMessageId, startedAt: run.startedAt }))
  const anchors = subagentAnchorIds(messages, pseudo)
  anchorCache = { messages, runs, anchors }
  return anchors
}

const NO_IDENTITY: { sessionId: string | null; messages: Store['messages'] } = { sessionId: null, messages: [] }

export function WorkflowCards({ turn, scope }: { turn: AssistantTurn; scope?: TurnSubagentScope }): JSX.Element | null {
  useEffect(() => {
    void useWorkflows.getState().load()
  }, [])
  const allRuns = useWorkflows((s) => s.runs)
  const anyRuns = Object.keys(allRuns).length > 0
  const identity = useStore(useShallow((s) => {
    if (!anyRuns) return NO_IDENTITY
    const view = sessionViewIdentity({ peekedSessionId: s.peekedSessionId, peekedPath: s.peekedPath, session: s.session })
    return { sessionId: view.sessionId, messages: s.messages }
  }))
  const runs = useMemo(() => {
    if (!Object.keys(allRuns).length) return NO_RUNS
    const anchors = workflowAnchors(identity.messages, allRuns)
    const ids = new Set([turn.id, ...turn.sourceIds])
    const sessionIds = scope ? scope.sessionIds : identity.sessionId ? [identity.sessionId] : []
    const remapped: Record<string, WorkflowRunView> = {}
    for (const run of Object.values(allRuns)) remapped[run.id] = { ...run, parentMessageId: anchors.get(run.id) ?? run.parentMessageId }
    const found = workflowsForTurn(remapped, ids, sessionIds, scope?.parentRunIds ?? [])
    return found.length ? found.map((run) => allRuns[run.id]) : NO_RUNS
  }, [allRuns, identity.messages, identity.sessionId, scope, turn.id, turn.sourceIds])
  if (!runs.length) return null
  return (
    <>
      {runs.map((run) => <WorkflowCard key={run.id} run={run} />)}
    </>
  )
}

function WorkflowCard({ run }: { run: WorkflowRunView }): JSX.Element {
  const t = useT()
  const [storedOpen, setStoredOpen] = useToolExpansion(`workflow:${run.id}`)
  const [storedAll, setStoredAll] = useToolExpansion(`workflow-all:${run.id}`)
  const [reopenedPhases, setReopenedPhases] = useState(() => new Map<string, number>())
  const [busy, setBusy] = useState<'pause' | 'resume' | 'stop' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const anchor = workflowAnchor(run.id)
  const ids = useMemo(() => new Set(run.agents.map((agent) => agent.subagentId).filter((id): id is string => !!id)), [run.agents])
  const subagents = useStore(useShallow((s): SubagentRun[] => s.subagents.filter((item) => item.parentMessageId === anchor || ids.has(item.id))))
  const snapshots = useRunsV3(useShallow((s): Record<string, RunSnapshot | undefined> => {
    const found: Record<string, RunSnapshot | undefined> = {}
    for (const item of subagents) found[item.id] = findSubagentSnapshot(s.runs, item.id)
    return found
  }))
  const publish = useSubagentGroups((s) => s.publish)
  const byId = useMemo(() => new Map(subagents.map((item) => [item.id, item])), [subagents])
  const ordered = useMemo(() => run.agents.map((agent) => agent.subagentId).filter((id): id is string => !!id && byId.has(id)), [run.agents, byId])
  const signature = [...new Set(ordered)].join('\n')
  useEffect(() => {
    if (signature) publish(signature.split('\n'))
  }, [publish, signature])

  const live = isLiveWorkflow(run.status)
  const totals = workflowTotals(run)
  const large = isLargeWorkflow(run)
  const open = storedOpen === true
  const showAll = storedAll === true
  const agentsByPhase = new Map<string, typeof run.agents>()
  for (const agent of run.agents) {
    const key = agent.phase ?? ''
    const group = agentsByPhase.get(key)
    if (group) group.push(agent)
    else agentsByPhase.set(key, [agent])
  }
  const phases = workflowPhaseStats(run).map((phase) => {
    const title = phase.title || t('wf.phaseUnnamed')
    const tiles = new Map<string, SubagentRun>()
    let waiting = 0
    for (const agent of agentsByPhase.get(phase.title) ?? []) {
      if (!agent.subagentId) waiting += 1
      else {
        const tile = byId.get(agent.subagentId)
        if (tile) tiles.set(tile.id, tile)
      }
    }
    const complete = phase.total > 0 && phase.done === phase.total
    const hasDetails = tiles.size > 0 || waiting > 0
    const expanded = open && hasDetails && (!complete || reopenedPhases.get(phase.title) === phase.total)
    return { ...phase, label: title, tiles, waiting, expanded, canToggle: complete && hasDetails }
  })
  const expandedPhases = phases.filter((phase) => phase.expanded)
  const hasPhaseToggle = phases.some((phase) => phase.canToggle)
  const latestLog = run.logs.length ? run.logs[run.logs.length - 1] : ''
  const statusText = t(STATUS_KEY[run.status])
  const tone = STATUS_TONE[run.status]
  const models = run.models
  const counts = [
    totals.total || !models?.total ? t('wf.counts', { done: totals.done, total: totals.total }) : null,
    totals.failed ? t('wf.failedCount', { n: totals.failed }) : null,
    totals.queued && live ? t('wf.queuedCount', { n: totals.queued }) : null,
    models?.total ? t('wf.modelCounts', { done: models.done + models.cached, total: models.total }) : null,
    models && models.failed + models.stopped ? t('wf.modelFailed', { n: models.failed + models.stopped }) : null,
    models?.waitingQuota && live ? t('wf.modelQuota') : null
  ].filter(Boolean).join(' · ')

  const act = async (action: 'pause' | 'resume' | 'stop'): Promise<void> => {
    setBusy(action)
    setActionError(null)
    try {
      const result = await window.yan.workflows[action](run.id)
      if (!result.ok) setActionError(t('wf.actionFailed', { error: result.error ?? '' }))
    } catch (error) {
      setActionError(t('wf.actionFailed', { error: error instanceof Error ? error.message : String(error) }))
    } finally {
      setBusy(null)
    }
  }

  let tileIndex = 0
  return (
    <div className="v3-subagents v3-wf" data-testid="v3-workflow" data-run-id={run.id} data-status={run.status} data-large={large ? '' : undefined}>
      <Card padding="none" receipt={!live} className="v3-sa-card">
        <CardSummary
          className="v3-wf-head"
          expanded={open}
          onPress={() => setStoredOpen(!open)}
          title={run.description}
          data-testid="v3-workflow-head"
        >
          <CardStatus tone={tone} icon={tone === 'fail' ? <Icon name="warn" size={14} /> : tone === 'ok' ? <Icon name="check" size={14} /> : undefined}>
            {statusText}
          </CardStatus>
          <CardTitle clamp>{`${t('wf.label')} · ${run.name} · ${counts}`}</CardTitle>
          {large ? <Badge tone="ask" className="v3-wf-large" title={t('wf.largeHint')} data-testid="v3-workflow-large">{t('wf.large')}</Badge> : null}
        </CardSummary>
        <div className="v3-wf-body">
          {phases.length ? (
            <ol className="v3-wf-phases" aria-label={t('wf.phases')} data-testid="v3-workflow-phases">
              {phases.map((phase) => {
                const { label: title } = phase
                const failedOnly = Math.max(0, phase.failed - phase.stopped)
                const state = phase.total === 0 ? 'idle' : phase.done + phase.failed >= phase.total ? (phase.failed ? 'partial' : 'done') : phase.running ? 'running' : 'waiting'
                const heading = (
                  <>
                    <span className="v3-wf-phase-name">{hasPhaseToggle ? <CardChevron /> : null}<span>{title}</span></span>
                    <span className="v3-wf-phase-count">{`${phase.done}/${phase.total}`}{failedOnly ? <span className="v3-wf-phase-fail">{` · ${t('wf.phaseFailed', { n: failedOnly })}`}</span> : null}</span>
                  </>
                )
                return (
                  <li key={phase.title} className="v3-wf-phase" data-phase={phase.title} data-state={state} data-testid="v3-workflow-phase">
                    {phase.canToggle ? (
                      <button type="button" className="v3-wf-phase-head" aria-expanded={phase.expanded} onClick={() => {
                        if (!open) setStoredOpen(true)
                        setReopenedPhases((previous) => {
                          const next = new Map(previous)
                          if (phase.expanded) next.delete(phase.title)
                          else next.set(phase.title, phase.total)
                          return next
                        })
                      }}>{heading}</button>
                    ) : <span className="v3-wf-phase-head">{heading}</span>}
                    <ProgressBar
                      aria-label={failedOnly ? t('wf.phaseProgressFailed', { title, done: phase.done, total: phase.total, failed: failedOnly }) : t('wf.phaseProgress', { title, done: phase.done, total: phase.total })}
                      value={phase.done}
                      maxValue={Math.max(1, phase.total)}
                      tone={phase.stopped && phase.failed <= phase.stopped ? 'muted' : state === 'done' || state === 'partial' ? 'ink' : 'run'}
                    />
                  </li>
                )
              })}
            </ol>
          ) : null}
          {models?.cells ? <WorkflowModelGrid runId={run.id} models={models} live={live} running={run.status === 'running'} open={open} /> : null}
          {latestLog || run.error || actionError ? (
            <p className="v3-wf-note" data-tone={run.error || actionError ? 'fail' : undefined} data-testid="v3-workflow-note">{actionError ?? run.error ?? latestLog}</p>
          ) : null}
          {live ? (
            <div className="v3-wf-actions">
              <Button
                size="sm"
                variant="ghost"
                isDisabled={busy !== null}
                onPress={() => void act(run.status === 'paused' ? 'resume' : 'pause')}
                data-testid="v3-workflow-pause"
              >
                {run.status === 'paused' ? t('wf.resume') : t('wf.pause')}
              </Button>
              <Button size="sm" variant="ghost" isDisabled={busy !== null} onPress={() => void act('stop')} data-testid="v3-workflow-stop">
                {t('wf.stop')}
              </Button>
            </div>
          ) : null}
        </div>
        {expandedPhases.length ? (
          <div className="v3-wf-groups" data-testid="v3-workflow-grid">
            {expandedPhases.map((phase) => {
              const tiles = [...phase.tiles.values()]
              const shown = showAll ? tiles : tiles.slice(0, TILES_SHOWN)
              return (
                <section key={phase.title} className="v3-wf-group" aria-label={phase.label} data-testid="v3-workflow-group">
                  <h4 className="v3-wf-group-title">{`${phase.label} · ${phase.done}/${phase.total}`}</h4>
                  {shown.length ? (
                    <div className="v3-sa-list" data-layout="grid" role="group">
                      {shown.map((item) => <SubagentTile key={item.id} run={item} snapshot={snapshots[item.id]} index={tileIndex++} />)}
                    </div>
                  ) : null}
                  {phase.waiting ? <p className="v3-wf-waiting">{t('wf.queuedCount', { n: phase.waiting })}</p> : null}
                  {tiles.length > shown.length ? (
                    <Button variant="ghost" size="sm" className="v3-wf-more" onPress={() => setStoredAll(true)} data-testid="v3-workflow-more">
                      {t('wf.showMore', { n: tiles.length - shown.length })}
                    </Button>
                  ) : null}
                </section>
              )
            })}
          </div>
        ) : null}
      </Card>
    </div>
  )
}
