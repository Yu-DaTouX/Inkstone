import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type JSX, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { ChevronLeft, ChevronRight, GripVertical, PaperclipIcon } from '../ui/icons'
import { useI18n, useT } from '../i18n'
import { useStore } from '../state/store'
import { splitColumns, splitTileKey, useSplitView, type SplitLayout, type SplitSessionRef } from '../state/split-view'
import { Icon } from '../features/session/Icon'
import { Button, IconButton, Splitter } from '../ui'
import { Card, CardActions, CardHead, CardMeta, CardTitle } from '../ui/Card'
import { localizeApprovalText } from '../features/session/approval-reason-text'
import { useSessionText } from '../features/session/text'
import '../features/session/approval.css'
import { ChatMain } from './ChatMain'
import { SessionView } from '../features/session/SessionView'
import { composerSubmitIdentity } from '../state/composer-recovery'
import { FileDropOverlay, useFileDropZone } from '../features/composer/FileDropZone'
import { attachDroppedFiles, captureDroppedFiles } from '../features/composer/drop-attach'
import { ComposerV3 } from '../features/composer/ComposerV3'
import { collapsedPanes, createSplitHeaderSelector, createSplitPeerComposerSelector } from './SideBySideLayout'
import { closeSplitPane, focusSplitSession, runSplitCommand } from '../features/split/split-actions'
import { startPaneDrag } from '../features/split/pane-drag'
import { answerSplitSession, usePeerAsk } from '../features/split/peer-ask'
import { createPeerAskSelector } from '../features/split/peer-ask-view'
import { rowBoundsFor, rowSplitFor } from '../features/split/split-drop-model'
import { observeHeight, observeWidth } from '../features/split/split-measure'
import { splitText } from '../features/split/split-text'
import {
  KEY_STEP,
  LARGE_KEY_STEP,
  bindPairObserver,
  clampPairValue,
  pairBounds,
  samePair,
  weightsForLeft,
  type PairMetrics
} from './split-resizer-model'
import { noteTileInteraction } from '../state/split-interaction'
import { PanelPaneContext } from '../state/right-panel'
import { PaneToggles, PaneWorkspace, usePaneWorkspace } from './PaneWorkspace'
import './SideBySide.css'

const COMPOSER_SETTLE_MS = 250
let liveComposerFloor = 0
const liveComposerListeners = new Set<() => void>()

function reportLiveComposerHeight(height: number): void {
  if (!(height > 0)) return
  const next = liveComposerFloor > 0 ? Math.min(liveComposerFloor, height) : height
  if (next === liveComposerFloor) return
  liveComposerFloor = next
  liveComposerListeners.forEach((listener) => listener())
}

function resetLiveComposerFloor(): void {
  if (liveComposerFloor === 0) return
  liveComposerFloor = 0
  liveComposerListeners.forEach((listener) => listener())
}

function subscribeLiveComposerFloor(listener: () => void): () => void {
  liveComposerListeners.add(listener)
  return () => { liveComposerListeners.delete(listener) }
}

export interface SideBySideProps {
  split: SplitLayout | null
  narrow: boolean
  maxColumns?: number
}

export const SideBySide = memo(function SideBySide({ split, narrow, maxColumns }: SideBySideProps): JSX.Element {
  const layout = useMemo(() => collapsedPanes(split, narrow, maxColumns), [split, narrow, maxColumns])
  const weights = useSplitView((s) => s.weights)
  const storedRow = useSplitView((s) => s.rowSplit)
  const [hostHeight, setHostHeight] = useState(0)
  const hostRef = useCallback((element: HTMLDivElement | null) => observeHeight(element, setHostHeight), [])
  useEffect(() => {
    const chat = document.querySelector<HTMLElement>('.v3-chat')
    return observeWidth(chat, (width) => useSplitView.getState().setContainerWidth(width))
  }, [])

  useEffect(() => {
    if (!layout || !split) resetLiveComposerFloor()
  }, [layout, split])

  if (!layout || !split) {
    return <ChatMain />
  }

  const movable = !narrow && layout.tiles.length > 1
  const shown = layout.tiles
  const columns = splitColumns(shown)
  const rowSplit = rowSplitFor(storedRow, hostHeight)
  const cycleTotal = shown.length < split.tiles.length ? split.tiles.length : 0
  const slotAt = (position: number): number => {
    if (position <= 0) return split.tiles.indexOf(shown[0])
    if (position < shown.length) return split.tiles.indexOf(shown[position])
    return split.tiles.indexOf(shown[shown.length - 1]) + 1
  }

  const renderPane = (position: number): JSX.Element => {
    const target = shown[position]
    const live = position === layout.live
    const index = split.tiles.indexOf(target)
    return (
      <PaneFrame
        target={target}
        index={index}
        shown={shown}
        position={position}
        leftSlot={slotAt(position - 1)}
        rightSlot={slotAt(position + 2)}
        movable={movable}
        live={live}
        cycleAt={cycleTotal ? split.live + 1 : 0}
        cycleTotal={cycleTotal}
      />
    )
  }

  return (
    <div
      className="v3-split"
      data-testid="v3-split"
      data-columns={columns.length}
      ref={hostRef}
      style={{ '--split-row': rowSplit } as CSSProperties}
    >
      {columns.map((column, at) => {
        const top = shown[column[0]]
        return (
          <Fragment key={splitTileKey(top) || `col-${at}`}>
            {at > 0 ? <SplitResizer left={shown[columns[at - 1][0]]} right={top} /> : null}
            <div
              className="v3-split-column"
              data-col={at}
              data-stacked={column.length > 1 ? '1' : undefined}
              style={{ flexGrow: weights[splitTileKey(top)] ?? 1, flexBasis: 0 }}
            >
              {column.map((position, row) => (
                <Fragment key={splitTileKey(shown[position]) || `pane-${position}`}>
                  {row > 0 ? <RowResizer height={hostHeight} value={rowSplit} /> : null}
                  {renderPane(position)}
                </Fragment>
              ))}
            </div>
          </Fragment>
        )
      })}
    </div>
  )
})

function focusGrip(key: string): void {
  requestAnimationFrame(() => {
    const host = [...document.querySelectorAll<HTMLElement>('[data-tile-key]')].find((el) => el.dataset.tileKey === key)
    host?.querySelector<HTMLElement>('[data-tile-grip]')?.focus()
  })
}

const PaneFrame = memo(function PaneFrame({
  target,
  index,
  shown,
  position,
  leftSlot,
  rightSlot,
  movable,
  live,
  cycleAt,
  cycleTotal
}: {
  target: SplitSessionRef
  index: number
  shown: readonly SplitSessionRef[]
  position: number
  leftSlot: number
  rightSlot: number
  movable: boolean
  live: boolean
  cycleAt: number
  cycleTotal: number
}): JSX.Element {
  const t = useT()
  const { lang } = useI18n()
  const text = splitText(lang)
  const { title, project } = useStore(useMemo(() => createSplitHeaderSelector(target), [target]))
  const key = splitTileKey(target)
  const inactive = !live
  const asking = useStore(useMemo(() => {
    const selectAsk = createPeerAskSelector(target.sessionId)
    return (state: Parameters<typeof selectAsk>[0]) => inactive && !!selectAsk(state)
  }, [inactive, target.sessionId]))
  const onClose = useCallback(() => closeSplitPane(index), [index])
  const root = useRef<HTMLElement | null>(null)
  const workspace = usePaneWorkspace(target, live, root)

  const startDrag = (event: ReactPointerEvent<HTMLElement>): void => {
    if ((event.target as HTMLElement).closest('[data-tile-action]')) return
    startPaneDrag(event, { key, label: title || t('split.untitled'), shown, position })
  }

  const moveByKey = (event: ReactKeyboardEvent): void => {
    const to = event.key === 'ArrowLeft' ? leftSlot : event.key === 'ArrowRight' ? rightSlot : null
    if (to === null) return
    event.preventDefault()
    useSplitView.getState().move(index, to)
    focusGrip(key)
  }

  const activateOnPress = (event: ReactPointerEvent<HTMLElement>): void => {
    if (!inactive || event.button !== 0) return
    const node = event.target as HTMLElement
    if (node.closest('[data-tile-action], .v3-stream, .v3-split-peer-ask')) return
    // 点的是这一格的右栏或会话栏：焦点会话跟过来，光标留在点的地方，不跳进输入框
    const beside = !root.current?.contains(node) || !!node.closest('.t3-rp, .t3-rp-frame__float, .rp-dock, .v3-sessionbar')
    focusSplitSession(target, { composer: !beside })
  }

  return (
    <PanelPaneContext.Provider value={workspace.pane}>
    <section
      ref={root}
      className="v3-split-col"
      role="region"
      aria-label={title || t('split.untitled')}
      aria-current={live ? 'true' : undefined}
      data-live={live ? '1' : '0'}
      data-kind="session"
      data-split-inactive={inactive ? '' : undefined}
      data-asking={asking ? '' : undefined}
      data-row={target.below ? '1' : '0'}
      data-testid="v3-split-col"
      data-pane={target.sessionId ?? target.path ?? ''}
      data-scroll-key={target.path ?? target.sessionId ?? ''}
      data-tile-key={key}
      data-split-index={index}
      onPointerDownCapture={inactive ? activateOnPress : undefined}
    >
      <header className="v3-split-head" data-split-own data-movable={movable ? '1' : undefined} onPointerDownCapture={movable ? startDrag : undefined}>
        {movable ? (
          <IconButton size="sm" className="v3-split-grip" aria-label={text.grip} title={text.grip} data-tile-grip data-testid="v3-split-grip" onKeyDown={moveByKey}>
            <GripVertical size={14} />
          </IconButton>
        ) : null}
        <span className="v3-split-title" title={title}>{title || t('split.untitled')}</span>
        {cycleTotal > 0 ? (
          <span className="v3-split-cycle" data-tile-action data-testid="v3-split-cycle">
            <IconButton size="sm" aria-label={text.prevPane} title={text.prevPane} onPress={() => runSplitCommand('focus-previous')}><ChevronLeft size={14} /></IconButton>
            <span className="ui-num v3-split-cycle-count">{cycleAt}/{cycleTotal}</span>
            <IconButton size="sm" aria-label={text.nextPane} title={text.nextPane} onPress={() => runSplitCommand('focus-next')}><ChevronRight size={14} /></IconButton>
          </span>
        ) : null}
        {project ? <span className="v3-split-proj" title={project}>{project}</span> : null}
        <PaneToggles model={workspace} />
        <IconButton
          size="sm"
          className="v3-split-action"
          aria-label={t('split.close')}
          title={t('split.close')}
          onPress={onClose}
          data-tile-action
          data-testid="v3-split-close"
        >
          <Icon name="close" size={14} />
        </IconButton>
      </header>
      <PaneWorkspace model={workspace}><PaneBody target={target} live={live} /></PaneWorkspace>
    </section>
    </PanelPaneContext.Provider>
  )
})

const PaneBody = memo(function PaneBody({ target, live }: { target: SplitSessionRef; live: boolean }): JSX.Element {
  const pane = useMemo(() => ({ target, live }), [target, live])
  const convRef = useRef<HTMLDivElement | null>(null)
  const ownComposerHeight = useRef(0)
  const lastLiveHeight = useRef(0)
  const applyComposerHeight = useCallback(() => {
    const own = ownComposerHeight.current
    convRef.current?.style.setProperty('--composer-h', `${Math.max(own, liveComposerFloor, live ? 0 : lastLiveHeight.current)}px`)
  }, [live])
  const composerRef = useCallback((element: HTMLDivElement | null) => {
    let settle = 0
    const stop = observeHeight(element, (height) => {
      ownComposerHeight.current = height
      if (live) {
        window.clearTimeout(settle)
        settle = window.setTimeout(() => {
          lastLiveHeight.current = height
          reportLiveComposerHeight(height)
        }, COMPOSER_SETTLE_MS)
      }
      applyComposerHeight()
    })
    return () => {
      window.clearTimeout(settle)
      stop?.()
    }
  }, [live, applyComposerHeight])
  useLayoutEffect(() => {
    applyComposerHeight()
    return subscribeLiveComposerFloor(applyComposerHeight)
  }, [applyComposerHeight])
  return (
    <div
      className="v3-split-peer"
      data-testid={live ? undefined : 'v3-split-peer'}
      onClickCapture={live ? undefined : (event) => {
        noteTileInteraction(() => focusSplitSession(target, { composer: false }))
        if ((event.target as HTMLElement).closest('a, button, input, textarea, select, summary, [role="button"], [role="link"], .v3-md-code-link, [data-split-own]')) return
        const selection = window.getSelection()
        if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return
        focusSplitSession(target)
      }}
    >
      <div className="v3-conv" ref={convRef}><SessionView pane={pane} /></div>
      <div className="v3-composer" ref={composerRef}>{live ? <ComposerV3 /> : <PeerComposer target={target} />}</div>
    </div>
  )
})

function PeerComposer({ target }: { target: SplitSessionRef }): JSX.Element {
  const t = useT()
  const { lang } = useI18n()
  const text = splitText(lang)
  const { sessionId, title: paneTitle, draft, attachmentCount, running, model, cwdBusy } = useStore(useMemo(() => createSplitPeerComposerSelector(target), [target]))
  const tt = useSessionText()
  const ask = usePeerAsk(target)
  const anchor = useRef<HTMLDivElement>(null)
  const [stopping, setStopping] = useState(false)
  const dropZone = useFileDropZone(anchor, (data) => {
    const dropped = captureDroppedFiles(data)
    if (!dropped || (!sessionId && !target.path)) return
    const identity = composerSubmitIdentity({
      peekedSessionId: sessionId, peekedPath: target.path, runners: useStore.getState().runners
    })
    attachDroppedFiles(dropped, identity, (names) =>
      useStore.getState().notify('error', t('attachment.skipped', { names: names.join(', ') }))
    )
  })

  const name = paneTitle || t('split.untitled')
  const state = ask?.kind === 'approval' ? tt('awaitApproval') : t('split.waiting')
  const headline = ask?.kind === 'approval' ? localizeApprovalText(ask.text, lang) : ask?.text

  // 与跨会话审批卡同一套外观：来源行写明会话，下面是只读的迷你卡，审批本身到该会话里做
  return ask ? (
    <div ref={anchor} className="v3-split-peer-ask" role="group" aria-label={`${name} · ${state}`} data-testid="v3-split-peer-ask">
      <FileDropOverlay state={dropZone} />
      <button
        type="button"
        className="v3-approval-origin"
        data-testid="v3-split-peer-origin"
        title={name}
        onClick={() => answerSplitSession(target)}
      >
        <Icon name="message" size={14} />
        <span className="v3-approval-origin-name">{name}</span>
        <span className="v3-approval-origin-state">· {state}</span>
      </button>
      <Card
        padding="sm"
        tone="ask"
        className="v3-approval v3-approval-mini"
        data-foreign="1"
        data-risk={ask.risk}
        data-testid="v3-split-peer-card"
      >
        <CardHead className="v3-approval-head">
          <CardTitle className="v3-approval-title" title={headline || undefined}>{headline || state}</CardTitle>
          {model ? <CardMeta className="v3-split-model">{model}</CardMeta> : null}
        </CardHead>
        <CardActions className="v3-approval-foot">
          <Button size="sm" variant="primary" onPress={() => answerSplitSession(target)} data-testid="v3-split-peer-answer">
            {ask.kind === 'approval' ? t('split.handle') : t('split.answer')}
          </Button>
        </CardActions>
      </Card>
    </div>
  ) : (
    <div ref={anchor} className="t3-composer-shell v3-split-peer-composer" data-testid="v3-split-peer-composer" title={model || undefined}>
      <FileDropOverlay state={dropZone} />
      <div className="t3-composer-host">
        <input
          className="v3-split-peer-input"
          readOnly
          value={draft.replace(/[\r\n]+/g, ' ')}
          placeholder={text.activate(paneTitle || t('split.untitled'))}
          aria-label={text.activate(paneTitle || t('split.untitled'))}
          onFocus={() => focusSplitSession(target)}
          data-testid="v3-split-peer-input"
        />
        {attachmentCount > 0 ? (
          <span className="v3-split-attachments"><PaperclipIcon size={14} />{attachmentCount}</span>
        ) : null}
        {running && sessionId ? (
          <button
            type="button"
            className="t3-stop"
            data-tile-action
            data-testid="v3-split-peer-stop"
            aria-label={t('composer.t3.stopAria')}
            title={t('composer.t3.stopAria')}
            disabled={stopping}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setStopping(true)
              void useStore.getState().abort(sessionId).finally(() => setStopping(false))
            }}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
              <rect x="2" y="2" width="8" height="8" rx="1.5" />
            </svg>
          </button>
        ) : cwdBusy ? (
          <span className="v3-split-state" title={text.sameCwdRunning} data-testid="v3-split-peer-cwd-busy">{text.sameCwdRunning}</span>
        ) : null}
      </div>
    </div>
  )
}

function RowResizer({ height, value }: { height: number; value: number }): JSX.Element {
  const { lang } = useI18n()
  const bounds = rowBoundsFor(height)
  const fixed = !(height > 0) || bounds.min >= bounds.max
  return (
    <Splitter
      className="v3-split-row-resizer"
      orientation="horizontal"
      value={Math.round(value * height)}
      min={Math.round(bounds.min * height)}
      max={Math.round(bounds.max * height)}
      step={KEY_STEP}
      largeStep={LARGE_KEY_STEP}
      isDisabled={fixed}
      aria-label={splitText(lang).resizeRows}
      data-testid="v3-split-row-resizer"
      onChange={(next) => {
        if (height > 0) useSplitView.getState().setRowSplit(next / height)
      }}
      onReset={() => useSplitView.getState().setRowSplit(0.5)}
    />
  )
}

function SplitResizer({ left, right }: { left: SplitSessionRef; right: SplitSessionRef }): JSX.Element {
  const { lang } = useI18n()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [pair, setPair] = useState<PairMetrics | null>(null)
  const leftKey = splitTileKey(left)
  const rightKey = splitTileKey(right)

  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return undefined
    return bindPairObserver(host, (metrics) => setPair((prev) => (samePair(prev, metrics) ? prev : metrics)))
  }, [leftKey, rightKey])

  const total = pair?.total ?? 0
  const bounds = pairBounds(total)

  const resizeTo = (next: number): void => {
    if (!(total > 0)) return
    const share = (useSplitView.getState().weights[leftKey] ?? 1) + (useSplitView.getState().weights[rightKey] ?? 1)
    const weights = weightsForLeft(next, total, share)
    setPair((prev) => (prev ? { left: clampPairValue(next, pairBounds(prev.total)), total: prev.total } : prev))
    useSplitView.getState().setWeights({ [leftKey]: weights.left, [rightKey]: weights.right })
  }

  return (
    <div className="v3-split-resizer" ref={hostRef}>
      <Splitter
        orientation="vertical"
        value={pair ? pair.left : 0}
        min={bounds.min}
        max={bounds.max}
        step={KEY_STEP}
        largeStep={LARGE_KEY_STEP}
        aria-label={splitText(lang).resizeColumns}
        data-testid="v3-split-resizer"
        onChange={resizeTo}
        onReset={() => useSplitView.getState().setWeights({ [leftKey]: 1, [rightKey]: 1 })}
      />
    </div>
  )
}
