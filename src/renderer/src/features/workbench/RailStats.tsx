import { useMemo, useRef, type ReactElement } from 'react'
import { MiniBars, SegmentBar, Swatch } from '../../ui'
import { useT } from '../../i18n'
import { useStore, type Store } from '../../state/store'
import { useStreamingThrottledStore } from '../../state/streaming-throttle'
import { viewSubagentMetrics } from '../../state/subagent-view'
import { useMoney } from '../usage/UsageOverview'
import {
  latencyFloor,
  liveStepId,
  projectSessionMetrics,
  splitLiveStep,
  stepSpeeds,
  windowSpeed
} from '../../../../shared/session-metrics'
import type { UIMessage } from '../../../../shared/ipc'
import { buildRailStats, retainRailSpeed, type RailFact, type RailSpeedHold, type RailSegment, type RailStatsModel } from './rail-stats'
import { railOperationCounts, useToolStructureMessages } from './rail-data'
import { sessionViewIdentity } from '../session/view-state'
import './rail-stats.css'

const SPEED_BARS = 12

const NO_MESSAGES: UIMessage[] = []

function viewKey(s: Store): string {
  return sessionViewIdentity({ session: s.session, peekedSessionId: s.peekedSessionId, peekedPath: s.peekedPath }).key
}

function antigravityMessages(messages: readonly UIMessage[]): UIMessage[] {
  const result: UIMessage[] = []
  let user: UIMessage | undefined
  for (const message of messages) {
    if (message.role === 'user') user = message
    else if (message.role === 'assistant' && message.model?.startsWith('antigravity/')) {
      if (user) result.push(user)
      result.push(message)
      user = undefined
    }
  }
  return result
}

export function useRailStats(enabled: boolean, timeline?: UIMessage[]): RailStatsModel | null {
  const t = useT()
  const money = useMoney()
  const stats = useStore((s) => enabled ? s.stats : null)
  const antigravity = useStore((s) => enabled && !s.peekedSessionId && s.session?.model?.provider === 'antigravity')
  const streaming = useStore((s) => enabled && !s.peekedSessionId && !!s.session?.isStreaming)
  const running = useStore((s) => enabled && !s.peekedSessionId && !!(s.session?.isAgentRunning || s.session?.isStreaming))
  const startedAt = useStore((s) => enabled && !s.peekedSessionId && s.session?.isAgentRunning ? s.session.runStartedAt ?? null : null)
  const historyPartial = useStore((s) => enabled && (s.peekNote?.truncated ?? 0) > 0)
  const view = useStore((s) => enabled ? viewKey(s) : '')
  const childTokens = useStore((s) => (enabled && !antigravity ? viewSubagentMetrics(s).tokens : 0))
  const childCost = useStore((s) => (enabled && !antigravity ? viewSubagentMetrics(s).cost : 0))
  const speedHold = useRef<RailSpeedHold | null>(null)
  const fallback = useStreamingThrottledStore((s) => enabled && !timeline ? s.messages : NO_MESSAGES)
  const source = enabled ? timeline ?? fallback : NO_MESSAGES
  const messages = useMemo(() => antigravity ? antigravityMessages(source) : source, [antigravity, source])
  const countSource = useToolStructureMessages(messages)
  const counts = useMemo(() => (enabled ? railOperationCounts(countSource) : null), [enabled, countSource])
  const history = useMemo(() => {
    if (!enabled) return null
    const liveId = liveStepId(source, streaming)
    const { settled, live } = splitLiveStep(messages, liveId)
    const floor = latencyFloor(settled)
    const reading = windowSpeed(settled, live, floor)
    const identity = JSON.stringify([view, antigravity, messages.findLast((message) => message.role === 'user')?.id])
    speedHold.current = retainRailSpeed(speedHold.current, identity, reading)
    const heldReading = speedHold.current.sample
    return {
      metrics: projectSessionMetrics(settled, stats, { historyPartial, activeRunStartedAt: startedAt, antigravity }),
      counts: antigravity ? { turns: messages.filter((m) => m.role === 'user').length, steps: messages.reduce((n, m) => n + (m.toolCalls?.length ?? 0), 0) } : counts ?? railOperationCounts(messages),
      speeds: stepSpeeds(settled, live ? SPEED_BARS - 1 : SPEED_BARS),
      heldReading,
      running
    }
  }, [enabled, source, streaming, running, startedAt, messages, stats, historyPartial, view, counts, antigravity])
  return useMemo(() => {
    if (!history) return null
    const { metrics, counts, speeds, heldReading, running } = history
    return buildRailStats({
      metrics,
      counts,
      historyPartial,
      subagentTokens: antigravity ? 0 : childTokens,
      subagentCost: antigravity ? 0 : childCost,
      speeds,
      latestSpeed: heldReading?.speed ?? null,
      latestSpeedEstimated: heldReading?.estimated ?? false,
      liveSpeed: running ? (heldReading?.speed ?? null) : undefined,
      liveSpeedEstimated: heldReading?.estimated ?? false,
      money,
      t
    })
  }, [history, historyPartial, childTokens, childCost, money, t, antigravity])
}

function noteParts(text: string): ReactElement[] {
  return text.split(' · ').map((part, i) => (
    <span key={i} className="wb-rs-part">{part}</span>
  ))
}

function barLabel(label: string, segments: readonly RailSegment[]): string {
  return `${label}: ${segments.map((s) => `${s.label} ${s.text}`).join(', ')}`
}

interface LegendRow {
  key: string
  label: string
  text: string
  title: string
  swatch?: RailSegment['tone']
}

interface StatCell {
  key: 'total' | 'cost' | 'hit'
  label: string
  value: string
  unit?: string
  extra?: string
  extraTitle?: string
  extraTestId?: string
  title?: string
}

export function RailStatsBody({ model, running = false }: { model: RailStatsModel | null; running?: boolean }): ReactElement {
  const t = useT()
  const tokens = model?.tokens ?? null
  const time = model?.time ?? null
  const speed = model?.speed ?? null
  const fact = (key: RailFact['key']): RailFact | undefined => model?.facts.find((item) => item.key === key)
  const total = fact('total')
  const hit = fact('hit')
  const cost = fact('cost')
  const subagents = fact('subagents')
  const subagentsExtra = subagents ? t('sm.subagentsExtra', { n: subagents.value }) : undefined
  const lead: StatCell = cost
    ? { key: 'cost', label: cost.label, value: cost.value, title: [cost.title, subagents?.title].filter(Boolean).join('\n') || undefined }
    : {
        key: 'total',
        label: total?.label ?? t('sm.total'),
        value: total?.value ?? '—',
        unit: total?.unit,
        extra: subagentsExtra,
        extraTitle: subagents?.title ?? undefined,
        extraTestId: 'wb-rail-stats-subagents',
        title: [total?.title, subagents?.title].filter(Boolean).join('\n') || undefined
      }
  const tokenTitle = tokens ? [tokens.title, ...tokens.segments.map((seg) => seg.title), subagents?.title].filter(Boolean).join('\n') : undefined
  const allCells: StatCell[] = [
    lead,
    { key: 'hit', label: hit?.label ?? t('sm.hitRate'), value: hit?.value ?? '—', title: hit?.title ?? undefined }
  ]
  const settled = running ? allCells : allCells.filter((cell) => cell.value !== '—')
  const cells = settled.length ? settled : allCells
  const breakdown: ReactElement[] = []
  if (tokens && tokens.segments.length) {
    const fresh = tokens.segments.filter((seg) => seg.key !== 'cacheRead')
    const barSegments = fresh.some((seg) => seg.value > 0) ? fresh : tokens.segments
    const read = tokens.segments.find((seg) => seg.key === 'cacheRead')
    const write = tokens.segments.find((seg) => seg.key === 'cacheWrite')
    const cached = read && write
      ? { key: 'cache', label: t('sm.cacheReadWrite'), text: `${read.text} / ${write.text}`, title: `${read.title}\n${write.title}`, swatch: barSegments.includes(write) ? write.tone : undefined }
      : null
    const legend: LegendRow[] = []
    for (const seg of tokens.segments) {
      if (cached && (seg === read || seg === write)) {
        if (seg === read) legend.push(cached)
        continue
      }
      legend.push({ key: seg.key, label: seg.label, text: seg.text, title: seg.title, swatch: barSegments.includes(seg) ? seg.tone : undefined })
    }
    breakdown.push(
      <section key="tokens" className="wb-rs-block" data-block="tokens" title={tokenTitle}>
        <span className="wb-rs-label wb-rs-num">{`${t('sm.total')} ${tokens.total} ${tokens.unit}`}</span>
        <SegmentBar aria-label={barLabel(tokens.ariaLabel, tokens.segments)} segments={barSegments} />
        <ul className="wb-rs-legend">
          {legend.map((row) => (
            <li key={row.key} title={row.title} data-seg={row.key}>
              {row.swatch ? <Swatch tone={row.swatch} /> : <span aria-hidden="true" />}
              <span className="wb-rs-name">{row.label}</span>
              <span className="wb-rs-num wb-rs-val">{row.text}</span>
            </li>
          ))}
        </ul>
      </section>
    )
  }
  if (time?.segments.length) {
    breakdown.push(
      <section key="time" className="wb-rs-block" data-block="time" title={time.title ?? undefined}>
        <div className="wb-rs-head">
          <span className="wb-rs-label">{time.ariaLabel}</span>
          {time.ttft ? (
            <span className="wb-rs-aside" data-seg="ttft">
              {time.ttft.label} <span className="wb-rs-num wb-rs-val">{time.ttft.text}</span>
            </span>
          ) : null}
        </div>
        <SegmentBar aria-label={barLabel(time.ariaLabel, time.segments)} segments={time.segments} />
        <ul className="wb-rs-legend">
          {time.segments.map((seg) => (
            <li key={seg.key} title={seg.title} data-seg={seg.key}>
              <Swatch tone={seg.tone} />
              <span className="wb-rs-name">{seg.label}</span>
              <span className="wb-rs-num wb-rs-val">{seg.text}</span>
            </li>
          ))}
        </ul>
      </section>
    )
  }
  if (speed) {
    breakdown.push(
      <section key="speed" className="wb-rs-block" data-block="speed">
        <div className="wb-rs-head">
          <span className="wb-rs-label">{speed.label}</span>
          {speed.latest ? (
            <span className="wb-rs-aside" data-seg="latest-speed">
              {speed.latest.label} <span className="wb-rs-num wb-rs-val">{speed.latest.text}</span>
            </span>
          ) : null}
        </div>
        <MiniBars values={speed.bars} labels={speed.barLabels} pending={speed.live} pendingLabel={speed.liveLabel} slots={SPEED_BARS} stretch />
        {speed.caption ? <p className="wb-rs-note wb-rs-num">{noteParts(speed.caption)}</p> : null}
      </section>
    )
  }
  return (
    <div className="wb-rail-stats" data-testid="wb-rail-stats">
      <ul className="wb-rs-grid">
        {cells.map((cell) => (
          <li key={cell.key} className="wb-rs-cell" data-row={cell.key} data-empty={cell.value === '—' ? '1' : undefined} title={cell.title} data-testid={`wb-rail-stats-${cell.key}`}>
            <span className="wb-rs-label">{cell.label}</span>
            <span className="wb-rs-num wb-rs-strong">
              {cell.value}
              {cell.unit ? <> <span className="wb-rs-unit">{cell.unit}</span></> : null}
            </span>
            {cell.extra ? <span className="wb-rs-num wb-rs-extra" title={cell.extraTitle} data-testid={cell.extraTestId}>{cell.extra}</span> : null}
          </li>
        ))}
      </ul>
      {breakdown.length ? (
        <div className="wb-rs-breakdown" data-testid="wb-rail-stats-breakdown">
          {breakdown}
        </div>
      ) : null}
    </div>
  )
}
