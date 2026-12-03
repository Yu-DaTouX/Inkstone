import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { VList, type VListHandle } from 'virtua'
import type { UIMessage } from '../../../../shared/ipc'
import { useI18n } from '../../i18n'
import { locateMessageInView } from '../../state/message-locator'
import { currentPanelEntry, useRightPanel } from '../../state/right-panel'
import { useStore } from '../../state/store'
import { viewIdentityOf } from '../../state/view-identity'
import { workspaceKeyFor } from '../../state/workspace-key'
import { Badge, BareButton, Button, EmptyState, SearchField } from '../../ui'
import { operationDuration, useOperationStatus } from '../session/TurnOperations'
import { useSessionText } from '../session/text'
import { toolStepTitle } from '../session/tool-title'
import { PaneTitle } from './pane-chrome'
import { traceRounds, type TraceEvent, type TraceRound } from './trace-model'
import { useTraceAnchor } from './trace-navigation'
import type { WorkspaceOwner } from './types'
import './trace-pane.css'

const EMPTY: UIMessage[] = []
const MODES = ['all', 'messages', 'tools', 'failed'] as const
const TEXT = {
  zh: {
    search: '搜索轨迹', empty: '暂无会话轨迹', noMatches: '没有匹配的记录', overview: '按轮次浏览',
    first: '会话开始', total: (n: number) => `${n} 轮`, round: (n: number) => `第 ${n} 轮`, rounds: (n: number, end: number) => `第 ${n}–${end} 轮`,
    mode: { all: '全部', messages: '消息', tools: '调用', failed: '失败' },
    row: { user: '用户', assistant: '助手', thinking: '助手', context: '上下文', tool: '工具' },
    input: '输入', model: '模型', tool: '工具', thinking: '思考', attachment: '附件'
  },
  en: {
    search: 'Search trace', empty: 'No session trace yet', noMatches: 'No matching records', overview: 'Browse by turn',
    first: 'Session start', total: (n: number) => n === 1 ? '1 turn' : `${n} turns`, round: (n: number) => `Turn ${n}`, rounds: (n: number, end: number) => `Turns ${n}–${end}`,
    mode: { all: 'All', messages: 'Messages', tools: 'Calls', failed: 'Failures' },
    row: { user: 'User', assistant: 'Assistant', thinking: 'Assistant', context: 'Context', tool: 'Tool' },
    input: 'Input', model: 'Model', tool: 'Tools', thinking: 'Thinking', attachment: 'Attachment'
  }
}

type TraceText = typeof TEXT.zh
type TraceMode = typeof MODES[number]
type TraceLine = { id: string; round: TraceRound; event?: TraceEvent }

export function TracePane({ owner, visible = true }: { owner: WorkspaceOwner; visible?: boolean }) {
  return visible ? <VisibleTrace key={owner.key} owner={owner} /> : null
}

function VisibleTrace({ owner }: { owner: WorkspaceOwner }) {
  const { lang } = useI18n()
  const text = lang === 'en-US' ? TEXT.en : TEXT.zh
  const tt = useSessionText()
  const messages = useStore((s) => {
    const identity = viewIdentityOf(s)
    const key = workspaceKeyFor({ sessionId: identity.sessionId ?? undefined, path: identity.sessionFile ?? undefined })
    return key === owner.key && !s.switchLoading ? s.messages : EMPTY
  })
  const stable = useDeferredValue(messages)
  const traceMessages = messages === EMPTY ? EMPTY : stable
  const all = useMemo(() => traceRounds(traceMessages), [traceMessages])
  const anchor = useTraceAnchor((s) => s.anchor?.ownerKey === owner.key ? s.anchor : null)
  const [controls, setControls] = useState({ anchor, query: '', mode: 'all' as TraceMode })
  const query = controls.anchor === anchor ? controls.query : ''
  const mode = controls.anchor === anchor ? controls.mode : 'all'
  const needle = useDeferredValue(query.trim().toLowerCase())
  const list = useRef<VListHandle>(null)
  const targetRound = anchor ? all.find((round) => round.messageIds.includes(anchor.messageId)) : undefined
  const lines = useMemo<TraceLine[]>(() => all.flatMap((round) => {
    const label = round.number ? text.round(round.number) : text.first
    const events = round.events.filter((event) => {
      if (mode === 'messages' && event.kind === 'tool' || mode === 'tools' && event.kind !== 'tool' || mode === 'failed' && !event.failed) return false
      if (!needle || label.toLowerCase().includes(needle)) return true
      const tool = event.call ? toolStepTitle(event.call, tt) : null
      return [text.row[event.kind], event.kind === 'thinking' ? text.thinking : event.text, tool?.label, tool?.meta].some((value) => value?.toLowerCase().includes(needle))
    })
    return events.length ? [{ id: `round:${round.id}`, round }, ...events.map((event) => ({ id: event.id, round, event }))] : []
  }), [all, mode, needle, text, tt])
  const targetIndex = targetRound ? lines.findIndex((line) => line.round.id === targetRound.id) : -1
  useEffect(() => {
    if (targetIndex < 0) return undefined
    const frame = requestAnimationFrame(() => list.current?.scrollToIndex(targetIndex, { align: 'start' }))
    return () => cancelAnimationFrame(frame)
  }, [anchor, targetIndex])

  const reveal = (event: TraceEvent): void => {
    if (document.documentElement.dataset.rpSheetOpen === '1' || currentPanelEntry().maximized) useRightPanel.getState().setOpen(false)
    void locateMessageInView(event.messageId, event.call?.id, owner)
  }

  return (
    <section className="rp-trace" aria-label={text.overview} data-testid="trace-pane">
      <PaneTitle>{text.total(all.at(-1)?.number ?? 0)}</PaneTitle>
      <div className="rp-trace-toolbar">
        <div role="group" aria-label={text.overview} className="rp-trace-filters">
          {MODES.map((choice) => <Button key={choice} size="xs" variant={mode === choice ? 'secondary' : 'ghost'} aria-pressed={mode === choice} data-testid={`trace-filter-${choice}`} onPress={() => setControls({ anchor, query, mode: choice })}>{text.mode[choice]}</Button>)}
        </div>
        <SearchField size="sm" aria-label={text.search} placeholder={text.search} value={query} onChange={(next) => setControls({ anchor, mode, query: next })} data-testid="trace-search" />
      </div>
      {all.length > 0 ? <TraceOverview rounds={all} target={targetRound} text={text} choose={(round) => useTraceAnchor.setState({ anchor: { ownerKey: owner.key, messageId: round.id } })} /> : null}
      {lines.length ? (
        <VList ref={list} className="rp-trace-list" data={lines} itemSize={28}>
          {(line) => line.event ? <TraceRow key={line.id} event={line.event} text={text} onReveal={reveal} /> : (
            <div key={line.id} className="rp-trace-round" data-testid="trace-round" data-round={line.round.number} data-selected={line.round.id === targetRound?.id || undefined}>
              {line.round.number ? text.round(line.round.number) : text.first}
            </div>
          )}
        </VList>
      ) : <EmptyState size="sm" className="rp-trace-empty" title={all.length ? text.noMatches : text.empty} />}
    </section>
  )
}

function TraceOverview({ rounds, target, text, choose }: { rounds: TraceRound[]; target?: TraceRound; text: TraceText; choose: (round: TraceRound) => void }) {
  const step = Math.ceil(rounds.length / 48)
  const columns = useMemo(() => {
    const groups = []
    for (let i = 0; i < rounds.length; i += step) {
      const batch = rounds.slice(i, i + step)
      const events = batch.flatMap((round) => round.events)
      groups.push({ first: batch[0], last: batch.at(-1)!, input: events.some((event) => event.kind === 'user'), model: events.some((event) => event.kind === 'assistant' || event.kind === 'thinking'), tool: events.some((event) => event.kind === 'tool'), failed: events.some((event) => event.failed) })
    }
    return groups
  }, [rounds, step])
  return (
    <div className="rp-trace-overview" role="group" aria-label={text.overview}>
      <span className="rp-trace-legend" aria-hidden="true"><span>{text.input}</span><span>{text.model}</span><span>{text.tool}</span></span>
      {columns.map(({ first, last, input, model, tool, failed }) => {
        const label = first.number !== last.number ? text.rounds(first.number, last.number) : first.number ? text.round(first.number) : text.first
        const selected = target && target.number >= first.number && target.number <= last.number
        return <BareButton key={first.id} className="rp-trace-column" aria-label={label} aria-current={selected ? 'true' : undefined} onPress={() => choose(first)}><i data-lane="input" data-on={input || undefined} /><i data-lane="model" data-on={model || undefined} /><i data-lane="tool" data-on={tool || undefined} data-failed={failed || undefined} /></BareButton>
      })}
    </div>
  )
}

function TraceRow({ event, text, onReveal }: { event: TraceEvent; text: TraceText; onReveal: (event: TraceEvent) => void }) {
  const tt = useSessionText()
  const status = useOperationStatus(event.call)
  const tool = event.call ? toolStepTitle(event.call, tt) : null
  const title = tool ? [tool.label, tool.meta].filter(Boolean).join(' · ') : event.text || (event.kind === 'thinking' ? text.thinking : text.attachment)
  return (
    <Button size="sm" variant="ghost" block flush justify="start" className="rp-trace-row" data-testid="trace-event" data-kind={event.kind} data-depth={event.depth || undefined} data-failed={event.failed || undefined} title={title} onPress={() => onReveal(event)}>
      <span className="rp-trace-row-inner">
        <Badge className="rp-trace-role">{text.row[event.kind]}</Badge>
        <span className="rp-trace-line">{title}</span>
        {status ? <span className="rp-trace-status">{status}</span> : null}
        <span className="rp-trace-duration ui-num" title={event.ms === null ? tt('timelineNoDuration') : undefined}>{operationDuration(event.ms)}</span>
      </span>
    </Button>
  )
}
