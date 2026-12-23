import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import { useT, type MessageKey } from '../../i18n'
import { useWorkflows } from '../../state/workflows'
import {
  isLiveWorkflow,
  workflowPhaseStats,
  type WorkflowAgentView,
  type WorkflowModelCall,
  type WorkflowModelCellStatus,
  type WorkflowModelIo,
  type WorkflowRunView,
  type WorkflowStatus
} from '../../../../shared/workflows'
import { Button, EmptyState, Notice, ProgressBar, Spinner } from '../../ui'
import { CardChevron, CardStatus, type CardStatusTone } from '../../ui/Card'
import { PaneTitle } from '../workbench/pane-chrome'
import { Icon } from './Icon'
import { openSubagentPane, useTicker } from './subagent-actions'
import { useWorkflowFocus } from './workflow-actions'
import { formatWorkflowCost, formatWorkflowTime, shortModelName } from './workflow-format'
import './workflow-pane.css'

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

const ROWS_SHOWN = 60
const REFRESH_MS = 500

type Swatch = 'queued' | 'running' | 'done' | 'failed' | 'stopped'

function swatchOf(status: WorkflowModelCellStatus): Swatch {
  return status === 'cached' ? 'done' : status
}

/** 运行视图每次推送都会变；只在点阵状态串或计数变化时重新拉逐次调用表，运行中再节流 */
function useModelCalls(run: WorkflowRunView): WorkflowModelCall[] | null {
  const [calls, setCalls] = useState<WorkflowModelCall[] | null>(null)
  const models = run.models
  const signature = `${run.attempt}:${run.status}:${models?.cells ?? ''}:${models?.cost ?? 0}`
  const live = isLiveWorkflow(run.status)
  const kick = useRef<((live: boolean) => void) | null>(null)
  useEffect(() => {
    if (typeof window.yan?.workflows?.modelCalls !== 'function') return undefined
    let alive = true
    let loaded = false
    let busy = false
    let dirty = false
    let timer: number | null = null
    const fetchCalls = (): void => {
      timer = null
      busy = true
      void window.yan.workflows.modelCalls(run.id).then((found) => {
        loaded = true
        if (alive) setCalls(found)
      }).catch(() => undefined).finally(() => {
        busy = false
        if (alive && dirty) schedule(true)
      })
    }
    const schedule = (isLive: boolean): void => {
      dirty = false
      timer = window.setTimeout(fetchCalls, loaded && isLive ? REFRESH_MS : 0)
    }
    kick.current = (isLive) => {
      if (timer !== null || busy) {
        dirty = true
        return
      }
      schedule(isLive)
    }
    return () => {
      alive = false
      kick.current = null
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [run.id])
  useEffect(() => {
    kick.current?.(live)
  }, [run.id, signature, live])
  return calls
}

function useModelIo(runId: string, index: number, status: WorkflowModelCellStatus): WorkflowModelIo | null | undefined {
  const [io, setIo] = useState<WorkflowModelIo | null | undefined>(undefined)
  useEffect(() => {
    if (typeof window.yan?.workflows?.modelIo !== 'function') {
      setIo(null)
      return undefined
    }
    let alive = true
    void window.yan.workflows.modelIo(runId, index).then((found) => {
      if (alive) setIo(found)
    }, () => {
      if (alive) setIo(null)
    })
    return () => {
      alive = false
    }
  }, [runId, index, status])
  return io
}

function IoBlock({ label, text, tone, note, testId }: { label: string; text: string; tone?: 'fail'; note?: string; testId: string }): JSX.Element {
  return (
    <section className="wf-io" data-tone={tone} data-testid={testId}>
      <h5 className="wf-io-label">{label}{note ? <span className="wf-io-note">{note}</span> : null}</h5>
      <pre className="wf-io-text">{text}</pre>
    </section>
  )
}

function CallIo({ runId, call }: { runId: string; call: WorkflowModelCall }): JSX.Element {
  const t = useT()
  const io = useModelIo(runId, call.index, call.status)
  const facts = [
    call.model ? call.model : null,
    call.tokens ? t('wf.pane.tokens', { n: call.tokens.toLocaleString() }) : null,
    call.status === 'cached' ? t('wf.grid.cached') : null
  ].filter((part): part is string => !!part)
  return (
    <div className="wf-call-io" data-testid="v3-workflow-call-io">
      {facts.length ? <p className="wf-call-facts">{facts.join(' · ')}</p> : null}
      {io === undefined ? <p className="wf-call-facts" role="status"><Spinner size="sm" />{t('wf.pane.loading')}</p> : null}
      {io?.system ? <IoBlock label={t('wf.pane.system')} text={io.system} testId="v3-workflow-call-system" /> : null}
      {io?.prompt ? (
        <IoBlock label={t('wf.pane.input')} text={io.prompt} note={io.promptClipped ? t('wf.pane.clipped', { n: io.prompt.length.toLocaleString() }) : undefined} testId="v3-workflow-call-input" />
      ) : io !== undefined ? <p className="wf-call-facts">{t('wf.pane.noInput')}</p> : null}
      {io?.result !== undefined ? <IoBlock label={t('wf.pane.output')} text={io.result} testId="v3-workflow-call-output" /> : null}
      {call.error && call.status !== 'stopped' ? <IoBlock label={t('wf.pane.error')} text={call.error} tone="fail" testId="v3-workflow-call-error" /> : null}
    </div>
  )
}

function CallRow({ runId, call, open, now, onToggle }: { runId: string; call: WorkflowModelCall; open: boolean; now: number; onToggle: () => void }): JSX.Element {
  const t = useT()
  const swatch = swatchOf(call.status)
  const took = call.startedAt ? (call.endedAt ?? (call.status === 'running' ? now : call.startedAt)) - call.startedAt : null
  const meta = [
    took !== null && took > 0 ? formatWorkflowTime(t, took) : null,
    call.cost ? formatWorkflowCost(call.cost) : null
  ].filter((part): part is string => !!part).join(' · ')
  const sub = call.status === 'failed' ? call.error : call.preview
  const model = shortModelName(call.model)
  return (
    <li className="wf-call" data-status={call.status} data-index={call.index} data-open={open || undefined} data-testid="v3-workflow-call">
      <button type="button" className="wf-call-head" aria-expanded={open} onClick={onToggle} data-testid="v3-workflow-call-head">
        <i className="v3-wf-mgrid-swatch wf-call-swatch" data-state={swatch} aria-label={t(`wf.grid.${swatch}` as MessageKey)} />
        <span className="wf-call-name">{call.label || t('wf.grid.cell', { n: call.index + 1 })}</span>
        <span className="wf-call-meta">{model ? <span className="wf-call-model" title={call.model}>{model}</span> : null}{meta ? <span>{meta}</span> : null}</span>
        <CardChevron />
        {sub ? <span className="wf-call-sub" data-tone={call.status === 'failed' ? 'fail' : undefined}>{sub}</span> : null}
      </button>
      {open ? <CallIo runId={runId} call={call} /> : null}
    </li>
  )
}

function AgentRow({ agent }: { agent: WorkflowAgentView }): JSX.Element {
  const t = useT()
  const swatch: Swatch = agent.status === 'cached' ? 'done' : agent.status
  const id = agent.subagentId
  return (
    <li className="wf-call" data-status={agent.status} data-testid="v3-workflow-agent">
      <button type="button" className="wf-call-head" disabled={!id} onClick={() => { if (id) openSubagentPane(id) }}>
        <i className="v3-wf-mgrid-swatch wf-call-swatch" data-state={swatch} aria-label={t(`wf.grid.${swatch}` as MessageKey)} />
        <span className="wf-call-name">{agent.label || `#${agent.seq + 1}`}</span>
        <span className="wf-call-meta"><Icon name="bot" size={13} />{t('wf.pane.agent')}</span>
        <CardChevron />
        {agent.error ? <span className="wf-call-sub" data-tone="fail">{agent.error}</span> : null}
      </button>
    </li>
  )
}

export function WorkflowPane({ runId }: { runId: string }): JSX.Element {
  const t = useT()
  useEffect(() => {
    void useWorkflows.getState().load()
  }, [])
  const run = useWorkflows((s) => s.runs[runId])
  if (!run) return <EmptyState className="wf-pane-empty" title={t('wf.pane.gone')} data-testid="v3-workflow-pane-gone" />
  return <WorkflowPaneBody run={run} />
}

function WorkflowPaneBody({ run }: { run: WorkflowRunView }): JSX.Element {
  const t = useT()
  const calls = useModelCalls(run)
  const live = isLiveWorkflow(run.status)
  const now = useTicker(live)
  const [openIndex, setOpenIndex] = useState<Set<number>>(() => new Set())
  const [allShown, setAllShown] = useState<Set<string>>(() => new Set())
  const scrollRef = useRef<HTMLDivElement>(null)
  const focus = useWorkflowFocus()
  const [pendingFocus, setPendingFocus] = useState(-1)

  useEffect(() => {
    if (focus.runId !== run.id || focus.index < 0) return
    setOpenIndex(new Set([focus.index]))
    setPendingFocus(focus.index)
  }, [focus.nonce, focus.runId, focus.index, run.id])

  const phases = useMemo(() => {
    const byPhase = new Map<string, WorkflowModelCall[]>()
    for (const call of calls ?? []) {
      const key = call.phase ?? ''
      const list = byPhase.get(key)
      if (list) list.push(call)
      else byPhase.set(key, [call])
    }
    const agents = new Map<string, WorkflowAgentView[]>()
    for (const agent of run.agents) {
      const key = agent.phase ?? ''
      const list = agents.get(key)
      if (list) list.push(agent)
      else agents.set(key, [agent])
    }
    return workflowPhaseStats(run).map((stat) => ({ stat, calls: byPhase.get(stat.title) ?? [], agents: agents.get(stat.title) ?? [] }))
  }, [calls, run])

  useEffect(() => {
    if (pendingFocus < 0) return
    const phase = phases.find((item) => item.calls.some((call) => call.index === pendingFocus))
    if (!phase) return
    const at = phase.calls.findIndex((call) => call.index === pendingFocus)
    if (at >= ROWS_SHOWN && !allShown.has(phase.stat.title)) setAllShown((previous) => new Set(previous).add(phase.stat.title))
  }, [pendingFocus, phases, allShown])

  useLayoutEffect(() => {
    if (pendingFocus < 0) return
    const row = scrollRef.current?.querySelector<HTMLElement>(`[data-testid="v3-workflow-call"][data-index="${pendingFocus}"]`)
    if (!row) return
    row.scrollIntoView({ block: 'nearest' })
    row.querySelector<HTMLButtonElement>('.wf-call-head')?.focus({ preventScroll: true })
    setPendingFocus(-1)
  })

  const models = run.models
  const tone = STATUS_TONE[run.status]
  const took = (run.endedAt ?? now) - run.startedAt
  const total = (models?.total ?? 0) + run.agents.length
  const facts = [
    t('wf.pane.calls', { n: total }),
    took > 0 ? formatWorkflowTime(t, took) : null,
    models?.cost ? t('wf.grid.cost', { cost: formatWorkflowCost(models.cost) }) : null
  ].filter((part): part is string => !!part)
  const toggle = (index: number): void => setOpenIndex((previous) => {
    const next = new Set(previous)
    if (next.has(index)) next.delete(index)
    else next.add(index)
    return next
  })

  return (
    <div className="wf-pane" data-status={run.status} data-testid="v3-workflow-pane">
      <PaneTitle>
        <span className="wf-pane-head" data-testid="v3-workflow-pane-head">
          <CardStatus tone={tone} icon={tone === 'fail' ? <Icon name="warn" size={14} /> : tone === 'ok' ? <Icon name="check" size={14} /> : undefined}>
            {t(STATUS_KEY[run.status])}
          </CardStatus>
          <span className="wf-pane-name" title={run.name}>{run.name}</span>
        </span>
      </PaneTitle>
      <div className="wf-pane-scroll" ref={scrollRef}>
        <header className="wf-pane-summary">
          {run.description ? <p className="wf-pane-desc">{run.description}</p> : null}
          <p className="wf-pane-facts" data-testid="v3-workflow-pane-facts">{facts.join(' · ')}</p>
          {run.error ? <Notice tone="fail" compact data-testid="v3-workflow-pane-error">{run.error}</Notice> : null}
        </header>
        {calls === null && models?.total ? <p className="wf-pane-wait" role="status"><Spinner size="sm" />{t('wf.pane.loading')}</p> : null}
        {calls !== null && !phases.some((phase) => phase.calls.length || phase.agents.length) ? <p className="wf-pane-wait">{t('wf.pane.empty')}</p> : null}
        {phases.map(({ stat, calls: list, agents }) => {
          if (!list.length && !agents.length) return null
          const title = stat.title || t('wf.phaseUnnamed')
          const failed = Math.max(0, stat.failed - stat.stopped)
          const shown = allShown.has(stat.title) ? list : list.slice(0, ROWS_SHOWN)
          return (
            <section key={stat.title} className="wf-phase" aria-label={title} data-testid="v3-workflow-pane-phase">
              <h4 className="wf-phase-head">
                <span className="wf-phase-name">{title}</span>
                <span className="wf-phase-count">{`${stat.done}/${stat.total}`}{failed ? <span className="v3-wf-phase-fail">{` · ${t('wf.phaseFailed', { n: failed })}`}</span> : null}</span>
              </h4>
              <ProgressBar
                aria-label={t('wf.phaseProgress', { title, done: stat.done, total: stat.total })}
                value={stat.done}
                maxValue={Math.max(1, stat.total)}
                tone={stat.done + stat.failed >= stat.total ? 'ink' : 'run'}
              />
              <ol className="wf-calls">
                {agents.map((agent) => <AgentRow key={`a${agent.seq}`} agent={agent} />)}
                {shown.map((call) => <CallRow key={call.index} runId={run.id} call={call} open={openIndex.has(call.index)} now={now} onToggle={() => toggle(call.index)} />)}
              </ol>
              {list.length > shown.length ? (
                <Button variant="ghost" size="sm" className="wf-more" onPress={() => setAllShown((previous) => new Set(previous).add(stat.title))} data-testid="v3-workflow-pane-more">
                  {t('wf.showMore', { n: list.length - shown.length })}
                </Button>
              ) : null}
            </section>
          )
        })}
        {run.logs.length ? <IoBlock label={t('wf.pane.log')} text={run.logs.join('\n')} testId="v3-workflow-pane-log" /> : null}
      </div>
    </div>
  )
}
