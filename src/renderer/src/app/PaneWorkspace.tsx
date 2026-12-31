import { Suspense, lazy, memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactElement, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { PANEL_MOTION_DEFAULT, sanitizePanelMotion } from '../../../shared/appearance'
import { Columns3 } from '../ui/icons'
import { PanelToggleIcon } from '../ui/PanelToggleIcon'
import { IconButton, Splitter, usePresence, type Presence } from '../ui'
import { useI18n } from '../i18n'
import { afterPanelSlide, panelSliding } from '../lib/panel-slide'
import { useStore, type Store } from '../state/store'
import { EMPTY_PANEL, HOME_PANEL_KEY, panelActionsFor, panelEntryOf, panelKeyFor, toolSurface, useRightPanel, type PanelPane, type PanelToolKind, type RightPanelEntry } from '../state/right-panel'
import { PANE_CHAT_MIN_WIDTH_PX, panelLayoutOf, type PanelLayout, type PanelSpace } from '../state/panel-layout'
import { usePaneLayout } from '../state/pane-layout'
import { SessionScopeContext, createSessionScope, usePaneHistory, type SessionScope } from '../state/session-scope'
import { sameSessionFile } from '../state/view-identity'
import type { SplitSessionRef } from '../state/split-view'
import { paneKey } from '../features/session/session-view-source'
import { activateSplitSession } from '../features/split/split-actions'
import { splitText } from '../features/split/split-text'
import { RightPanelT3 } from '../features/workbench/RightPanelT3'
import { WORKBENCH_PANES } from '../features/workbench/panes'
import { WORKBENCH_ACTIVE_TABS, type WorkbenchTabId } from '../features/workbench/types'
import { useWorkspaceOwner } from '../features/workbench/use-owner'
import { rightPanelText } from '../features/workbench/right-panel-text'
import { railText } from '../features/workbench/rail-text'
import { PanelErrorBoundary } from './ErrorBoundary'
import { v3Text } from './v3-text'
import { paneBarLayout, defaultPanePanelWidth } from './pane-workspace-layout'
import { TILES_WIDTH_DEFAULT, TILES_WIDTH_MAX, TILES_WIDTH_MIN, TILES_WIDTH_STEP, clampTilesWidth, readTilesWidth } from './tiles-width'
import './PaneWorkspace.css'

const OverviewPane = lazy(() => import('../features/workbench/OverviewPane').then((m) => ({ default: m.OverviewPane })))

export interface PaneWorkspaceModel {
  target: SplitSessionRef
  pane: PanelPane
  rowRef: (el: HTMLElement | null) => (() => void) | undefined
  space: PanelSpace
  entry: RightPanelEntry
  layout: PanelLayout
  motionMs: number
  bar: { on: boolean; shown: boolean; fits: boolean; floating: boolean; width: number; max: number; presence: Presence; skipEnter: boolean }
  toggleBar: () => void
  hideFloatingBar: () => void
  resizeBar: (width: number) => void
  togglePanel: () => void
}

const sessionIdOf = (target: SplitSessionRef) => (state: Pick<Store, 'sessions'>): string | undefined =>
  target.sessionId ?? (target.path ? state.sessions.find((item) => sameSessionFile(item.path, target.path))?.id : undefined)

/** 分屏里一格的会话栏和右栏：开合、宽度、打开的标签都记在这一格的会话名下 */
export function usePaneWorkspace(target: SplitSessionRef, live: boolean, root: RefObject<HTMLElement | null>): PaneWorkspaceModel {
  const key = panelKeyFor(useStore(useMemo(() => sessionIdOf(target), [target])))
  const pane = useMemo<PanelPane>(() => ({ key, live, root }), [key, live, root])
  const [row, setRow] = useState(0)
  const entry = useRightPanel((state) => state.byKey[key] ?? EMPTY_PANEL)
  const shared = useRightPanel(useShallow((state) => ({ width: state.width, dockLeft: state.dockLeft })))
  const own = usePaneLayout((state) => state.byKey[key])
  const barByDefault = useStore((s) => s.settings?.workspaceTiles !== false)
  const motionMs = useStore((s) => sanitizePanelMotion(s.settings?.panelMotionMs) ?? PANEL_MOTION_DEFAULT)
  const [sharedBarWidth] = useState(() => readTilesWidth(localStorage))

  useLayoutEffect(() => {
    if (key !== HOME_PANEL_KEY) usePaneLayout.getState().adopt(key)
  }, [key])

  const measure = (width: number): { space: PanelSpace; layout: PanelLayout; bar: ReturnType<typeof paneBarLayout> } => {
    const space: PanelSpace = { row: width, viewport: width, pane: true }
    const layout = panelLayoutOf(entry, entry.open, space, { width: own?.panelWidth ?? defaultPanePanelWidth(width, shared.width), leftWidth: own?.dockLeft ?? shared.dockLeft })
    const taken = layout.left + (entry.open ? layout.right : 0)
    return { space, layout, bar: paneBarLayout({ lane: width - taken, on: own?.bar, onByDefault: barByDefault, width: own?.barWidth ?? sharedBarWidth }) }
  }
  const { layout, bar } = measure(row)
  const space = useMemo<PanelSpace>(() => ({ row, viewport: row, pane: true }), [row])

  // 开合动画期间宽度逐帧在变，只有摆法会跟着变时才重渲染，其余等开合结束再补一次
  const signature = useRef<(width: number) => string>(() => '')
  signature.current = (width) => {
    const next = measure(width)
    return [next.layout.mode, next.layout.right, next.layout.left, next.bar.fits, next.bar.width].join('|')
  }
  const rowNow = useRef(0)
  const rowRef = useCallback((el: HTMLElement | null) => {
    if (!el) return undefined
    const apply = (): void => {
      rowNow.current = el.clientWidth
      setRow(el.clientWidth)
    }
    apply()
    let pending: (() => void) | null = null
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === rowNow.current) return
      if (panelSliding() && signature.current(el.clientWidth) === signature.current(rowNow.current)) {
        pending ??= afterPanelSlide(() => {
          pending = null
          apply()
        })
        return
      }
      flushSync(apply)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      pending?.()
    }
  }, [])

  // 头一次在分屏里打开：对话和右栏各占一半，不沿用整窗时的宽度把对话挤到最窄
  useLayoutEffect(() => {
    if (!entry.open || own?.panelWidth !== undefined || !(row > 0) || layout.mode !== 'inline') return
    usePaneLayout.getState().patch(key, { panelWidth: defaultPanePanelWidth(row, shared.width) })
  }, [entry.open, own?.panelWidth, row, layout.mode, key, shared.width])

  // 右栏浮在这一格上时会把会话栏盖住，这时按没露出来算，点开关先收右栏
  const covered = entry.open && layout.mode === 'sheet'
  const shown = bar.on && bar.fits && row > 0 && !covered
  const floating = !!own?.barOver && bar.on && !bar.fits && !covered
  const previous = useRef({ shown, fits: bar.fits })
  const skipEnter = useRef(true)
  if (shown !== previous.current.shown || bar.fits !== previous.current.fits) {
    if (shown && !previous.current.shown) skipEnter.current = !previous.current.fits && bar.fits
    else if (!shown) skipEnter.current = false
    previous.current = { shown, fits: bar.fits }
  }
  const presence = usePresence(shown, { animate: motionMs > 0 && bar.fits, exit: motionMs })

  const visible = shown || floating
  const fitsAsked = paneBarLayout({ lane: row - layout.left - (entry.open ? layout.right : 0), on: true, onByDefault: true, width: sharedBarWidth }).fits
  const toggleBar = useCallback(() => {
    if (covered) panelActionsFor(key).setOpen(false)
    usePaneLayout.getState().patch(key, { bar: !visible, barOver: !visible && !fitsAsked })
  }, [key, visible, fitsAsked, covered])
  const hideFloatingBar = useCallback(() => usePaneLayout.getState().patch(key, { barOver: false }), [key])
  const resizeBar = useCallback((width: number) => usePaneLayout.getState().patch(key, { barWidth: clampTilesWidth(width) }), [key])

  const togglePanel = useCallback(() => {
    const current = panelEntryOf(key)
    const actions = panelActionsFor(key)
    actions.setOpen(!current.open)
    const active = current.surfaces.find((item) => item.id === current.active)
    if (!current.open && live && active && WORKBENCH_ACTIVE_TABS.has(active.kind)) void activateSplitSession(target)
  }, [key, live, target])

  return {
    target,
    pane,
    rowRef,
    space,
    entry,
    layout,
    motionMs,
    bar: { ...bar, shown, floating, presence, skipEnter: skipEnter.current },
    toggleBar,
    hideFloatingBar,
    resizeBar,
    togglePanel
  }
}

export function PaneToggles({ model }: { model: PaneWorkspaceModel }): ReactElement {
  const { lang } = useI18n()
  const text = v3Text(lang)
  const panel = rightPanelText(lang)
  const { bar, entry, pane } = model
  const barVisible = bar.shown || bar.floating
  const barLabel = barVisible ? text.hideSessionBar : bar.on ? splitText(lang).floatSessionBar : text.showSessionBar
  const panelLabel = entry.open ? panel.hidePanel : panel.panel
  return (
    <span className="v3-pane-toggles" data-tile-action>
      <IconButton size="sm" aria-label={barLabel} tooltip={barLabel} tooltipPlacement="bottom" aria-pressed={barVisible} onPress={model.toggleBar} data-testid="v3-pane-bar-toggle">
        <Columns3 size={14} />
      </IconButton>
      <IconButton size="sm" aria-label={panelLabel} tooltip={panelLabel} tooltipPlacement="bottom" aria-pressed={entry.open} onPress={model.togglePanel} data-testid="v3-pane-panel-toggle" data-right-panel-toggle={pane.key}>
        <PanelToggleIcon side="right" open={entry.open} size={14} />
      </IconButton>
    </span>
  )
}

function useScopeOf(target: SplitSessionRef): SessionScope {
  const { sessionId, path } = target
  const history = usePaneHistory((state) => state.byPane[paneKey(target)])
  const latest = useRef(history)
  latest.current = history
  const core = useMemo(() => createSessionScope({ sessionId, path }, () => latest.current), [sessionId, path])
  // 读到新的历史后换一个作用域对象，用到它的地方才会重算
  return useMemo<SessionScope>(() => ({ target: core.target, project: (state) => core.project(state) }), [core, history])
}

export function PaneWorkspace({ model, children }: { model: PaneWorkspaceModel; children: ReactNode }): ReactElement {
  const { lang } = useI18n()
  const { bar, target, pane, layout, entry } = model
  const scope = useScopeOf(target)
  const [leftSlot, setLeftSlot] = useState<HTMLDivElement | null>(null)
  const [bottomSlot, setBottomSlot] = useState<HTMLDivElement | null>(null)
  const maximized = entry.open && entry.maximized && layout.mode === 'inline'
  const openTool = useCallback((tab: WorkbenchTabId | PanelToolKind): void => {
    const surface = toolSurface(tab)
    panelActionsFor(pane.key).open(surface)
    if (WORKBENCH_ACTIVE_TABS.has(surface.kind)) void activateSplitSession(target)
  }, [pane.key, target])
  const activate = useCallback((): Promise<boolean> => activateSplitSession(target), [target])
  const onLanePointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (bar.floating && !(event.target as HTMLElement).closest('.v3-sessionbar')) model.hideFloatingBar()
  }
  const barMounted = bar.presence.present || bar.floating
  const axis = TILES_WIDTH_MAX + TILES_WIDTH_MIN
  return (
    <SessionScopeContext.Provider value={scope}>
      <div className="v3-pane-body">
        <div className="v3-pane-row" ref={model.rowRef} data-panel={maximized ? 'maximized' : entry.open ? layout.mode : 'closed'}>
          <div className="v3-dock-slot" ref={setLeftSlot} />
          <div
            className="v3-pane-lane"
            data-sessionbar={bar.presence.present ? '1' : undefined}
            data-bar-reserve={bar.presence.present && !bar.presence.closing ? '1' : undefined}
            style={{ '--size-tiles': `${bar.width}px`, '--size-chat-min': `${PANE_CHAT_MIN_WIDTH_PX}px` } as CSSProperties}
            onPointerDownCapture={bar.floating ? onLanePointerDown : undefined}
          >
            <SessionScopeContext.Provider value={null}>{children}</SessionScopeContext.Provider>
            {barMounted ? (
              <aside
                className="v3-sessionbar"
                data-floating={bar.floating ? '' : undefined}
                data-no-enter={bar.skipEnter ? '' : undefined}
                data-closing={bar.presence.closing && !bar.floating ? '' : undefined}
                aria-label={lang === 'en-US' ? 'Session bar' : '会话栏'}
                data-testid="v3-sessionbar"
                onKeyDown={bar.floating ? (event) => {
                  if (event.key !== 'Escape' || event.defaultPrevented) return
                  event.preventDefault()
                  model.hideFloatingBar()
                } : undefined}
              >
                <PanelErrorBoundary name="sessionbar">
                  <Suspense fallback={null}>
                    <PaneOverview onOpenView={openTool} />
                  </Suspense>
                </PanelErrorBoundary>
                {bar.floating ? null : (
                  <Splitter
                    className="v3-tiles-resizer ui-splitter--gutter"
                    title={railText(lang).resizeTiles}
                    orientation="vertical"
                    value={axis - bar.width}
                    min={axis - bar.max}
                    max={axis - TILES_WIDTH_MIN}
                    step={TILES_WIDTH_STEP}
                    aria-label={railText(lang).resizeTiles}
                    data-testid="v3-tiles-resizer"
                    onChange={(left) => model.resizeBar(axis - left)}
                    onReset={() => model.resizeBar(TILES_WIDTH_DEFAULT)}
                  />
                )}
              </aside>
            ) : null}
          </div>
          <PanelErrorBoundary name="panel">
            <PanePanel model={model} leftSlot={leftSlot} bottomSlot={bottomSlot} onOpenTool={openTool} onRequestActivation={activate} />
          </PanelErrorBoundary>
        </div>
        <div className="v3-dock-slot" ref={setBottomSlot} />
      </div>
    </SessionScopeContext.Provider>
  )
}

const PaneOverview = memo(function PaneOverview({ onOpenView }: { onOpenView: (tab: WorkbenchTabId) => void }): ReactElement {
  const owner = useWorkspaceOwner()
  return <OverviewPane owner={owner} onOpenView={onOpenView} />
})

function PanePanel({ model, leftSlot, bottomSlot, onOpenTool, onRequestActivation }: { model: PaneWorkspaceModel; leftSlot: HTMLElement | null; bottomSlot: HTMLElement | null; onOpenTool: (kind: PanelToolKind) => void; onRequestActivation: () => Promise<boolean> }): ReactElement {
  const owner = useWorkspaceOwner()
  return (
    <RightPanelT3
      panelMotionMs={model.motionMs}
      owner={owner.key ? owner : null}
      mode={model.layout.mode}
      layout={model.layout}
      space={model.space}
      span={model.space.row}
      panes={WORKBENCH_PANES}
      leftSlot={leftSlot}
      bottomSlot={bottomSlot}
      onOpenTool={onOpenTool}
      onRequestActivation={onRequestActivation}
    />
  )
}
