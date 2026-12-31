import { hourCycleOption } from '../../lib/time-format'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { useI18n, useT, type Lang, type TFunc } from '../../i18n'
import { useStore } from '../../state/store'
import { contextViewOf } from '../../state/context-view'
import { locateMessageInView } from '../../state/message-locator'
import { useShallow } from 'zustand/react/shallow'
import { selectContextSession } from './rail-selectors'
import type { SessionStats, UIMessage } from '../../../../shared/ipc'
import { contextSourcesFromStats, sourceItemLabel, type ContextSourceItem, type SystemPartId } from '../../state/context-sources'
import { contextPartHint, contextPartLabel, type ContextRowId } from './context-parts'
import {
  compactionErrorText,
  compactionErrorTip,
  compactionGrowthText,
  compactionReasonText,
  compactionReclaimText,
  compactionStatusText,
  compactionSummary,
  compactionTokensText,
  idleReasonText
} from '../../state/compaction-view'
import { Button, ListRow, Notice, Spinner } from '../../ui'
import {
  autoCompactDistance,
  autoCompactLimitOf,
  contextPaneData,
  contextPaneToolCalls,
  contextReserve,
  shortTokens,
  type ContextPartId,
  type ContextToolCall
} from './context-pane-view'
import { CELL_COLUMNS, CELL_COUNT, contextCells, type CellKind } from './context-cells'
import { compactionReclaim, loadCompactionHistory, withLastCompactionAfter, type CompactionHistoryItem, type CompactionHistoryLoad } from './context-compactions'
import { contextPaneText, type ContextPaneText } from './context-pane-text'
import type { ContextPaneProps } from './types'
import './workbench.css'

const NO_MESSAGES: UIMessage[] = []
const HISTORY_PREVIEW = 3

function compactionTime(at: number | undefined, lang: Lang): string {
  if (at === undefined) return ''
  const date = new Date(at)
  const sameDay = date.toDateString() === new Date().toDateString()
  return new Intl.DateTimeFormat(lang, sameDay
    ? { hour: '2-digit', minute: '2-digit', ...hourCycleOption() }
    : { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', ...hourCycleOption() }).format(date)
}

function historyDetail(item: CompactionHistoryItem, text: ContextPaneText, t: TFunc): string {
  const tokens = item.tokensBefore === undefined
    ? null
    : item.tokensAfter === undefined
      ? text.compactionBefore(shortTokens(item.tokensBefore))
      : text.compactionTokens(
          shortTokens(item.tokensBefore),
          `${item.afterEstimated ? '≈' : ''}${shortTokens(item.tokensAfter)}`,
          item.afterEstimated ? null : compactionReclaim(item)
        )
  const summary = item.summaryTokens > 0 ? text.compactionSummary(shortTokens(item.summaryTokens)) : null
  return [item.awayMs === undefined ? null : idleReasonText(t, item.awayMs), tokens, summary].filter(Boolean).join(' · ')
}

const HISTORY_RETRY_MS = [300, 800, 2000, 5000]
const historyCache = new Map<string, CompactionHistoryLoad>()

function useCompactionHistory(visible: boolean, sessionId: string | null, reloadKey: string): CompactionHistoryLoad | null {
  const [loaded, setLoaded] = useState<{ sessionId: string; load: CompactionHistoryLoad } | null>(null)
  const generation = useRef(0)
  useEffect(() => {
    if (!visible || !sessionId) return undefined
    const run = ++generation.current
    let timer: number | undefined
    const attempt = (tries: number): void => {
      void loadCompactionHistory((request) => window.yan.nativeSession(request), sessionId).then((load) => {
        if (run !== generation.current) return
        if (useStore.getState().session?.sessionId !== sessionId) return
        if (!load.ok && tries < HISTORY_RETRY_MS.length) {
          timer = window.setTimeout(() => attempt(tries + 1), HISTORY_RETRY_MS[tries])
          return
        }
        if (load.ok) historyCache.set(sessionId, load)
        setLoaded({ sessionId, load })
      })
    }
    attempt(0)
    return () => {
      generation.current += 1
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [visible, sessionId, reloadKey])
  if (!sessionId) return null
  if (loaded?.sessionId === sessionId && (loaded.load.ok || !historyCache.has(sessionId))) return loaded.load
  return historyCache.get(sessionId) ?? null
}

function ContextCells({ cells, focus, compacting, reserveFrom }: { cells: CellKind[]; focus: CellKind | null; compacting: boolean; reserveFrom: number | null }): ReactElement {
  return (
    <div
      className="wb-ctxw-field"
      aria-hidden
      data-compacting={compacting ? '1' : undefined}
      data-focus={focus ? '1' : undefined}
      style={{ '--ctx-columns': CELL_COLUMNS } as CSSProperties}
      data-testid="v3-wb-ctx-cells"
    >
      {cells.map((kind, index) => (
        <i
          key={index}
          className={`wb-ctxw-cell c-${kind}`}
          data-lit={focus === kind ? '1' : undefined}
          data-reserve={reserveFrom !== null && index >= reserveFrom ? '1' : undefined}
          style={{ '--cell-step': (index % CELL_COLUMNS) + Math.floor(index / CELL_COLUMNS) * 2 } as CSSProperties}
        />
      ))}
    </div>
  )
}

function ToolCallRows({ rows, text }: { rows: ContextToolCall[]; text: ContextPaneText }): ReactElement {
  const [missed, setMissed] = useState<string | null>(null)
  const locateVersion = useRef(0)
  useEffect(() => {
    if (!missed) return undefined
    const timer = window.setTimeout(() => setMissed(null), 4000)
    return () => window.clearTimeout(timer)
  }, [missed])
  return (
    <>
      <ul className="wb-ctx-tools" data-testid="v3-wb-ctx-top-tools">
        {rows.map((row) => {
          const target = row.target || (row.scriptLines ? text.scriptLines(row.scriptLines) : '')
          const label = target ? `${row.name} · ${target}` : row.name
          return (
            <li key={row.id}>
              <ListRow
                className="wb-ctx-tool"
                title={row.detail ? `${label}\n${row.detail}` : label}
                aria-label={`${text.jumpTo(label)} · ${shortTokens(row.tokens)}`}
                data-testid="v3-wb-ctx-tool"
                trailing={`≈${shortTokens(row.tokens)}`}
                onClick={() => {
                  const version = ++locateVersion.current
                  setMissed(null)
                  const locate = row.toolCallId
                    ? locateMessageInView(row.messageId, row.toolCallId)
                    : useStore.getState().locateMessage(row.messageId)
                  void locate.then((found) => {
                    if (!found && version === locateVersion.current) setMissed(row.id)
                  })
                }}
              >
                {row.name}
                {target ? <span className="wb-ctx-tool-target">{` ${target}`}</span> : null}
              </ListRow>
            </li>
          )
        })}
      </ul>
      {missed ? (
        <Notice tone="info" compact data-testid="v3-wb-ctx-locate-miss">
          {text.locateFailed}
        </Notice>
      ) : null}
    </>
  )
}

const SOURCE_PREVIEW = 5

function SourceList({ id, label, items, text, deferredLabel }: { id: string; label: string; items: ContextSourceItem[]; text: ContextPaneText; deferredLabel: string }): ReactElement {
  const t = useT()
  const [all, setAll] = useState(false)
  const total = items.reduce((sum, item) => sum + (item.deferred ? 0 : item.tokens), 0)
  const shown = all ? items : items.slice(0, SOURCE_PREVIEW)
  return (
    <div className="wb-ctx-source" data-testid={`v3-wb-ctx-source-${id}`}>
      <div className="wb-ctx-source-head">
        <span className="wb-ctx-source-name">{label}</span>
        <span className="wb-ctx-source-count">{items.length}</span>
        <span className="wb-ctx-table-num">{shortTokens(total)}</span>
      </div>
      <ul className="wb-ctx-table">
        {shown.map((item) => (
          <li key={item.name} title={item.name} data-deferred={item.deferred ? '1' : undefined}>
            <span className="wb-ctx-table-name">{sourceItemLabel(item.name, id, t('ctx.item.memoryProfile'))}</span>
            <span className="wb-ctx-table-num">{`${item.deferred ? `${deferredLabel} ` : ''}${shortTokens(item.tokens)}`}</span>
          </li>
        ))}
      </ul>
      {items.length > SOURCE_PREVIEW ? (
        <Button variant="plain" size="sm" className="wb-ctx-more" aria-expanded={all} onPress={() => setAll((value) => !value)}>
          {all ? text.less : text.more(items.length - SOURCE_PREVIEW)}
        </Button>
      ) : null}
    </div>
  )
}

export function ContextPane({ visible = true }: ContextPaneProps): ReactElement {
  const { lang } = useI18n()
  const t = useT()
  const text = useMemo(() => contextPaneText(lang), [lang])

  const lastShown = useRef<{
    session: ReturnType<typeof selectContextSession>
    contextUsage?: SessionStats['contextUsage']
    messages: UIMessage[]
    autoCompactLimit?: number
    rawSources?: SessionStats['contextSources']
  }>({ session: null, messages: NO_MESSAGES })
  const session = useStore(useShallow((s) => visible ? selectContextSession(s) : lastShown.current.session))
  const contextUsage = useStore((s) => visible ? contextViewOf(s).contextUsage : lastShown.current.contextUsage)
  const stats = useMemo(() => contextUsage ? { contextUsage } : null, [contextUsage])
  const messages = useStore((s) => visible ? s.messages : lastShown.current.messages)
  const autoCompactLimit = useStore((s) => visible ? autoCompactLimitOf(contextViewOf(s).session, s.settings) : lastShown.current.autoCompactLimit)
  const rawSources = useStore((s) => visible ? s.stats?.contextSources : lastShown.current.rawSources)
  useLayoutEffect(() => {
    if (visible) lastShown.current = { session, contextUsage, messages, autoCompactLimit, rawSources }
  }, [visible, session, contextUsage, messages, autoCompactLimit, rawSources])
  const sources = useMemo(() => contextSourcesFromStats(rawSources), [rawSources])

  const sessionId = session?.sessionId ?? null
  const last = session?.lastCompaction
  const historyKey = [
    last?.status ?? '',
    last?.endedAt ?? last?.startedAt ?? '',
    last?.entryId ?? '',
    last?.afterTokens ?? '',
    last?.afterMeasured ? 'm' : '',
    session?.contextFrom?.firstKeptEntryId ?? ''
  ].join(':')
  const history = useCompactionHistory(visible, sessionId, historyKey)
  const summaryTokens = history?.ok ? history.items[0]?.summaryTokens ?? 0 : 0

  const data = useMemo(
    () => contextPaneData({ session, stats, messages, autoCompactLimit, summaryTokens, sources }),
    [session, stats, messages, autoCompactLimit, summaryTokens, sources]
  )
  const toolCalls = useMemo(
    () => contextPaneToolCalls({ session, stats, messages, autoCompactLimit }),
    [session, stats, messages, autoCompactLimit]
  )
  const { usage, parts, compacted } = data

  const [showAllHistory, setShowAllHistory] = useState(false)
  const [focusKind, setFocusKind] = useState<CellKind | null>(null)

  const [compactRun, setCompactRun] = useState<{ sessionId: string; pending: boolean } | null>(null)
  const ownRun = compactRun && compactRun.sessionId === sessionId ? compactRun : null
  const running = !!(session?.isStreaming || session?.isAgentRunning)
  const compacting = !!session?.isCompacting || !!ownRun?.pending
  const compactDisabled = !sessionId || running || compacting || (visible && messages.length === 0)

  const compactNow = (): void => {
    if (!sessionId || compactDisabled) return
    setCompactRun({ sessionId, pending: true })
    const settle = (): void => setCompactRun({ sessionId, pending: false })
    void useStore.getState().compact().then(settle, settle)
  }

  const share = (n: number): number => (usage.windowSize > 0 ? (n / usage.windowSize) * 100 : 0)
  const rows = usage.known ? parts.filter((s) => s.tokens > 0) : []
  const focusRow = rows.find((row) => row.id === focusKind) ?? null
  const rowLabel = (id: ContextPartId): string => t(contextPartLabel(id, compacted))
  const rowHint = (id: ContextPartId, approx: boolean | undefined): string | undefined => {
    const hint = contextPartHint(id)
    return [hint ? t(hint) : '', approx ? t('ctx.hint.approx') : ''].filter(Boolean).join(' · ') || undefined
  }
  const modelName = session?.model?.name || session?.model?.id || ''

  const cells = useMemo(() => (usage.known ? contextCells(parts, usage.windowSize) : []), [usage.known, parts, usage.windowSize])
  const limitNote = usage.cappedByLimit ? t('ctx.limitNote', { limit: shortTokens(usage.windowSize) }) : undefined
  const modelWindowNote = usage.cappedByLimit && usage.modelWindow ? `${t('ctx.modelWindow')} ${shortTokens(usage.modelWindow)}` : undefined
  const limitTip = [limitNote, modelWindowNote].filter(Boolean).join(' · ') || undefined
  const windowTitle = usage.cappedByLimit ? t('ctx.autoCompactLimit') : text.windowTitle
  const reserveFrom = usage.known && usage.compactAt !== null && usage.compactAt < usage.windowSize
    ? Math.round((usage.compactAt / usage.windowSize) * CELL_COUNT)
    : null
  const lineNote = reserveFrom !== null && usage.compactAt !== null ? text.lineHint(shortTokens(usage.compactAt)) : undefined
  const distance = autoCompactDistance(usage, session?.autoCompactionEnabled)
  const lastLine = last
    ? (last.status === 'completed'
        ? [
            compactionSummary(t, last),
            compactionTokensText(last),
            compactionReclaimText(t, last),
            compactionGrowthText(t, last, usage.known ? usage.tokens : undefined)
          ]
        : last.status === 'failed'
          ? [compactionSummary(t, last), compactionErrorText(t, last.error)]
          : [compactionSummary(t, last)]
      ).filter(Boolean).join(' · ')
    : null
  const lastTip = last?.status === 'failed' ? compactionErrorTip(t, last.error) : undefined
  const historyItems = useMemo(() => (history?.ok ? withLastCompactionAfter(history.items, last) : null), [history, last])
  const historyPending = visible && !!sessionId && !history
  const shownHistory = historyItems ? (showAllHistory ? historyItems : historyItems.slice(0, HISTORY_PREVIEW)) : []
  const unsettledLast = last && last.status !== 'completed' ? lastLine : null
  const unsettledRow = (run: NonNullable<typeof last>): ReactElement => (
    <li key="unsettled" className="wb-ctx-record-row" title={lastTip} data-status={run.status} data-testid="v3-wb-ctx-compaction">
      <span className="wb-ctx-history-time">{compactionTime(run.endedAt ?? run.startedAt, lang)}</span>
      <span className="wb-ctx-history-flow wb-ctx-record-flow">
        {[compactionReasonText(t, run), run.status === 'failed' ? compactionErrorText(t, run.error) : ''].filter(Boolean).join(' · ')}
      </span>
      <span className="wb-ctx-history-num wb-ctx-record-status">{compactionStatusText(t, run.status)}</span>
    </li>
  )
  const reserve = usage.known ? contextReserve(usage) : null
  const reserveRows: Array<{ id: ContextRowId; tokens: number }> = reserve
    ? [...(reserve.buffer ? [{ id: 'buffer' as const, tokens: reserve.buffer }] : []), { id: 'free' as const, tokens: reserve.free }]
    : []
  const scaled = (id: SystemPartId, items: ContextSourceItem[]): ContextSourceItem[] => {
    const shown = rows.find((row) => row.id === id)?.tokens ?? 0
    const estimate = sources?.parts[id] ?? 0
    if (shown <= 0 || estimate <= 0 || shown === estimate) return items
    return items.map((item) => (item.deferred ? item : { ...item, tokens: Math.round((item.tokens * shown) / estimate) }))
  }
  const sourceLists = sources
    ? [
        { id: 'memory', label: t('ctx.cat.memory'), items: scaled('memory', sources.memoryFiles) },
        { id: 'globalMemory', label: t('ctx.cat.globalMemory'), items: scaled('globalMemory', sources.globalMemory) },
        { id: 'mcpInfo', label: t('ctx.cat.mcpInfo'), items: scaled('mcpInfo', sources.mcpServers) },
        { id: 'mcp', label: t('ctx.cat.mcp'), items: scaled('mcp', sources.mcpTools) },
        { id: 'builtin', label: t('ctx.cat.builtin'), items: scaled('builtin', sources.builtinTools) },
        { id: 'skills', label: t('ctx.cat.skills'), items: scaled('skills', sources.skills) }
      ].filter((list) => list.items.length > 0)
    : []
  const deferredRows = sources
    ? [
        { id: 'deferredMcp', label: t('ctx.cat.deferredMcp'), tokens: sources.deferred.mcp },
        { id: 'deferredBuiltin', label: t('ctx.cat.deferredBuiltin'), tokens: sources.deferred.builtin }
      ].filter((row) => row.tokens > 0)
    : []

  return (
    <section className="wb-ctx" aria-label={text.title} data-testid="v3-wb-context">
      <div className="wb-ctxw" role="group" aria-label={windowTitle} data-tone={usage.known ? usage.tone : undefined}>
        <div className="wb-ctxw-head">
          <span className="wb-ctxw-title" data-testid="v3-wb-ctx-window-title">{windowTitle}</span>
          {modelName ? <span className="wb-ctxw-model" title={modelName}>{modelName}</span> : null}
        </div>
        <div className="wb-ctxw-figure">
          <span className="wb-ctxw-number" aria-hidden>{usage.known ? `${usage.estimated || focusRow?.approx ? '≈' : ''}${shortTokens(focusRow ? focusRow.tokens : usage.tokens)}` : text.unknown}</span>
          <span className="wb-ctxw-figure-label" aria-hidden>
            {focusRow ? rowLabel(focusRow.id) : usage.known ? `/ ${usage.windowAssumed ? '~' : ''}${shortTokens(usage.windowSize)}` : text.used}
          </span>
          <span className="v3-visually-hidden" data-testid="v3-wb-ctx-tokens">
            {usage.known
              ? `${usage.estimated ? '≈' : ''}${shortTokens(usage.tokens)} / ${usage.windowAssumed ? '~' : ''}${shortTokens(usage.windowSize)} (${Math.round(usage.percent!)}%)`
              : text.unknown}
          </span>
          {usage.known ? (
            <span className="wb-ctxw-pct" data-tone={usage.tone} aria-hidden>
              {`${usage.estimated ? '≈' : ''}${Math.round(focusRow ? share(focusRow.tokens) : usage.percent!)}%`}
            </span>
          ) : null}
        </div>
        {limitNote ? (
          <p className="wb-ctxw-note" data-testid="v3-wb-ctx-limit-note">
            {limitNote}
            {modelWindowNote ? (
              <>
                {' · '}
                <span className="wb-ctxw-note-keep">{modelWindowNote}</span>
              </>
            ) : null}
          </p>
        ) : null}

        {usage.known ? (
          <>
            <ContextCells cells={cells} focus={focusKind} compacting={compacting} reserveFrom={reserveFrom} />
            <ul className="wb-ctxw-parts" data-testid="v3-wb-ctx-breakdown">
              {rows.map((r) => (
                <li
                  key={r.id}
                  className="wb-ctxw-part"
                  aria-label={`${rowLabel(r.id)} ${r.approx ? '≈' : ''}${shortTokens(r.tokens)} (${Math.round(share(r.tokens))}%)`}
                  title={rowHint(r.id, r.approx)}
                  data-active={focusKind === r.id ? '1' : undefined}
                  tabIndex={0}
                  onMouseEnter={() => setFocusKind(r.id)}
                  onMouseLeave={() => setFocusKind(null)}
                  onFocus={() => setFocusKind(r.id)}
                  onBlur={() => setFocusKind(null)}
                >
                  <i className={`wb-ctxw-swatch c-${r.id}`} aria-hidden />
                  <span className="wb-ctxw-part-name">{rowLabel(r.id)}</span>
                  <span className="wb-ctxw-part-num">{`${r.approx ? '≈' : ''}${shortTokens(r.tokens)}`}</span>
                  <span className="wb-ctxw-part-pct">{`${share(r.tokens).toFixed(1)}%`}</span>
                </li>
              ))}
              {reserveRows.map((r) => (
                <li key={r.id} className="wb-ctxw-part" data-rest="1">
                  <i className={`wb-ctxw-swatch c-${r.id}`} aria-hidden />
                  <span className="wb-ctxw-part-name">{t(contextPartLabel(r.id, compacted))}</span>
                  <span className="wb-ctxw-part-num">{shortTokens(r.tokens)}</span>
                  <span className="wb-ctxw-part-pct">{`${share(r.tokens).toFixed(1)}%`}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="wb-ctx-note" data-testid="v3-wb-ctx-unknown">
            {text.unknownHint}
          </p>
        )}

        <div className="wb-ctxw-tray">
          <span className="wb-ctxw-tray-text" role="status" aria-live="polite" title={limitTip || lineNote || text.distanceHint} data-testid="v3-wb-ctx-distance" data-kind={distance?.kind} data-compacting={compacting ? '' : undefined}>
            {compacting
              ? text.compacting
              : usage.afterCompactUnknown
                ? text.afterCompact
                : distance
                  ? text.distance(distance.kind, `${usage.estimated ? '≈' : ''}${shortTokens(distance.remaining)}`)
                  : usage.known
                    ? text.left(`${usage.estimated ? '≈' : ''}${shortTokens(Math.max(0, usage.windowSize - usage.tokens))}`)
                    : ''}
          </span>
          <Button
            variant="secondary"
            size="sm"
            isDisabled={compactDisabled}
            icon={compacting ? <Spinner size="xs" /> : undefined}
            title={running ? text.compactBusy : undefined}
            data-testid="v3-wb-ctx-compact"
            onPress={compactNow}
          >
            {text.compactNow}
          </Button>
        </div>
        {usage.windowAssumed ? (
          <p className="wb-ctx-note" data-testid="v3-wb-ctx-window-assumed">
            {t('ctx.windowAssumed', { win: shortTokens(usage.windowSize) })}
          </p>
        ) : null}
      </div>

      {sourceLists.length || deferredRows.length ? (
        <div className="wb-ctx-block" data-testid="v3-wb-ctx-sources">
          <h4 className="wb-ctx-subtitle">{text.loaded}</h4>
          {sourceLists.map((list) => (
            <SourceList key={list.id} id={list.id} label={list.label} items={list.items} text={text} deferredLabel={t('ctx.list.deferred')} />
          ))}
          {deferredRows.length ? (
            <ul className="wb-ctx-table" data-testid="v3-wb-ctx-deferred">
              {deferredRows.map((row) => (
                <li key={row.id}>
                  <span className="wb-ctx-table-name">{row.label}</span>
                  <span className="wb-ctx-table-num">{shortTokens(row.tokens)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {toolCalls.length ? (
        <div className="wb-ctx-block">
          <h4 className="wb-ctx-subtitle">{text.topTools}</h4>
          <ToolCallRows rows={toolCalls} text={text} />
        </div>
      ) : null}

      <div className="wb-ctx-block">
        <h4 className="wb-ctx-subtitle">{text.compaction}</h4>
        {unsettledLast && last && !historyItems?.length ? (
          <ul className="wb-ctx-history">{unsettledRow(last)}</ul>
        ) : null}
        {historyItems?.length ? (
          <>
            <ul className="wb-ctx-history" data-testid="v3-wb-ctx-history">
              {unsettledLast && last ? unsettledRow(last) : null}
              {shownHistory.map((item) => {
                const reclaim = item.afterEstimated ? null : compactionReclaim(item)
                return (
                  <li key={item.id} title={historyDetail(item, text, t)}>
                    <span className="wb-ctx-history-time">{compactionTime(item.at, lang)}</span>
                    <span className="wb-ctx-history-flow">
                      {item.tokensBefore === undefined
                        ? '—'
                        : item.tokensAfter === undefined
                          ? text.compactionBefore(shortTokens(item.tokensBefore))
                          : `${shortTokens(item.tokensBefore)} → ${item.afterEstimated ? '≈' : ''}${shortTokens(item.tokensAfter)}`}
                    </span>
                    <span className="wb-ctx-history-num">{reclaim === null ? '' : text.reclaim(reclaim)}</span>
                    <span className="wb-ctx-history-num">{item.summaryTokens > 0 ? text.compactionSummary(shortTokens(item.summaryTokens)) : ''}</span>
                  </li>
                )
              })}
            </ul>
            {historyItems.length > HISTORY_PREVIEW ? (
              <Button
                variant="plain"
                size="sm"
                className="wb-ctx-more"
                aria-expanded={showAllHistory}
                data-testid="v3-wb-ctx-history-more"
                onPress={() => setShowAllHistory((value) => !value)}
              >
                {showAllHistory ? text.less : text.more(historyItems.length - HISTORY_PREVIEW)}
              </Button>
            ) : null}
          </>
        ) : historyItems || unsettledLast || historyPending ? null : lastLine ? (
          <p className="wb-ctx-record" title={lastTip} data-testid="v3-wb-ctx-compaction">
            {lastLine}
          </p>
        ) : null}
        {!historyItems?.length && !unsettledLast && !historyPending && history?.ok !== false && (historyItems || !lastLine) ? (
          <p className="wb-ctx-note">{text.compactionNone}</p>
        ) : null}
      </div>

      <div className="wb-ctx-block">
        <Button
          variant="ghost"
          size="sm"
          className="wb-ctx-settings"
          data-testid="v3-wb-ctx-settings"
          onPress={() => useStore.getState().openSettings('context')}
        >
          {text.openSettings}
        </Button>
      </div>
    </section>
  )
}
