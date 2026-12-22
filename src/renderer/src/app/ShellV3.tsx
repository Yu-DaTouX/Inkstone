import '../design/fonts'
import '../design/index.css'
import { PANEL_MOTION_DEFAULT, PANEL_SHEET_MOTION_DEFAULT, sanitizePanelMotion } from '../../../shared/appearance'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type CSSProperties } from 'react'
import { flushSync } from 'react-dom'
import { LiveAnnouncer, showToast, Splitter, useScrollbarReveal, usePresence } from '../ui'
import { Sheet, SheetPopup } from '../ui-coss/sheet'
import { useTranscriptViews } from '../state/transcript-view'
import { transcriptViewText } from '../features/session/transcript-view-text'
import { useI18n } from '../i18n'
import { useStore, type Store } from '../state/store'
import { useRunnerVisibility } from '../lib/use-runner-visibility'
import { displayedSessionOf, reconcileSplit, splitColumns, useSplitView, type SplitSessionRef } from '../state/split-view'
import { sessionViewIdentity, viewMatchesProjectedSession } from '../features/session/view-state'
import { isModalOpen, modalAllowsReopen, watchHotkeyFocus } from '../lib/modalLayer'
import { dismissBootSplash } from '../lib/boot-splash'
import { afterPanelSlide, PANEL_EXIT_SLACK_MS, panelSliding } from '../lib/panel-slide'
import { useUiV3, useV3RouteSync } from '../state/ui-v3'
import { startRunSync } from '../state/runs-v3'
import { useCurrentRunsSeen } from '../state/use-current-runs-seen'
import type { RunSnapshot } from '../../../shared/runs'
import { WhatsNewDialog } from '../features/update/WhatsNewDialog'
import { FeedbackDialog } from '../features/feedback/FeedbackDialog'
import { CloseAskDialog } from '../features/window/CloseAskDialog'
import { FeedbackCoachmark } from '../features/feedback/FeedbackCoachmark'
import { Sidebar } from '../features/sidebar/Sidebar'
import { SessionDragLayer } from '../features/sidebar/SessionDragLayer'
import { SplitDropLayer } from '../features/split/SplitDropLayer'
import { SPLIT_CONSTRAINED_WIDTH, SPLIT_MIN_PANE_PX } from '../features/split/split-drop-model'
import { runSplitShortcut } from '../features/split/split-keys'
import { useSplitPersistence } from '../features/split/use-split-persistence'
import { SIDEBAR_DRAG_COLLAPSE, SIDEBAR_WIDTH_KEY, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_STEP, SIDEBAR_WIDTH_STEP_LARGE, readSidebarWidth, sidebarMaxForWindow, shouldAutoCollapseSidebar } from '../features/sidebar/sidebar-layout'
import { useSidebarWidthDraft } from '../features/sidebar/useSidebarWidthDraft'
import { SideBySide } from './SideBySide'
import { collapsedPanes, sessionTiles, splitColumnsThatFit } from './SideBySideLayout'
import { SessionSwitcher, useSessionSwitcher } from '../features/commands/SessionSwitcher'
import { resolveV3Shortcut, shortcutOverridesFromSettings } from './shortcuts'
import { NoticeBridge } from './NoticeBridge'
import { useA11yAnnouncements } from './a11y-announcements'
import { BrowserSiteAskDialog } from '../features/browser/SiteAskDialog'
import { SessionWatchDialogs } from '../features/watch/SessionWatchDialogs'
import { StopBackgroundDialog } from '../features/session/StopBackgroundDialog'
import { PermissionAllConfirm } from '../features/permission-confirm'
import { SettingsPanelV3 } from './SettingsPanelV3'
import { useSystemPreferenceSync } from '../lib/system-preferences'
import { openSettingsDialog } from '../features/settings/root/deep-link'
import { RunAttentionToasts } from '../patterns/RunAttentionToasts'
import { Header, RailToggle } from './Header'
import { useColumnGlide } from './column-glide'
import { WindowControls } from './WindowControls'
import { applyAppearanceV3 } from '../lib/appearance-v3'
import { ConnBanner } from './ConnBanner'
import { WindowGradientLayer } from '../features/ambient/WindowGradientLayer'
import { markOnboarded, shouldAutoWizard } from '../features/onboarding/onboarding-state'
import { NativeSessionSurfaces } from '../features/session/native'
import { PanelErrorBoundary, V3ErrorBoundary } from './ErrorBoundary'
import { RightPanelT3, requestNewPanelMenu } from '../features/workbench/RightPanelT3'
import { WORKBENCH_PANES } from '../features/workbench/panes'
import { filesClaimsQuickOpen } from '../features/files/FilesPane'
import { useWorkspaceOwner } from '../features/workbench/use-owner'
import { useChatFilePreview } from '../features/preview/use-chat-file-preview'
import { useLiveHtmlFollow } from '../features/preview/live-html'
import { prefetchRepos } from '../features/workbench/repo-memory'
import { useWorkspaceHasChanges } from '../features/workbench/use-workspace-branch'
import { activateWorkspaceOwner, captureActivationTarget } from '../features/workbench/activation'
import { WORKBENCH_ACTIVE_TABS, WORKBENCH_TABS, type WorkbenchTabId } from '../features/workbench/types'
import { usePruneSubagentSurfaces } from '../features/workbench/use-subagent-surfaces'
import { useTerminalRunning } from '../features/terminal/use-terminal-running'
import { EMPTY_PANEL, currentPanelEntry, panelGroups, toolSurface, useRightPanel, useRightPanelEntry, type PanelToolKind } from '../state/right-panel'
import { panelExitFits, panelLayoutOf, type PanelLayout, type PanelSpace } from '../state/panel-layout'
import { panelSubTabsOf } from '../state/panel-subtabs'
import { reopenLastClosed } from '../state/right-panel-reopen'
import { railText } from '../features/workbench/rail-text'
import { LANE_GAP, MESSAGE_MIN_WIDTH, TILES_WIDTH_DEFAULT, TILES_WIDTH_MAX, TILES_WIDTH_MIN, TILES_WIDTH_STEP, clampTilesWidth, readTilesWidth, tilesWidthRoom, writeTilesWidth } from './tiles-width'
import { createFrameBatch } from './frame-batch'
import { ArtifactLibraryPage, UsagePage } from './route-pages'
import { TooltipProvider } from '../ui-coss/tooltip'
import { TOOLTIP_CLOSE_DELAY_MS, TOOLTIP_OPEN_DELAY_MS } from '../ui/Tooltip'
import './ShellV3.css'
import { startBoot } from '../state/boot'
import { newSessionHere } from '../lib/new-session-here'
import { panelNeedsSidebarRoom, sidebarYieldHolds, useSidebarYield, useSidebarYieldState } from './sidebar-yield'



const CommandPalette = lazy(() => import('../features/commands/CommandPalette').then((m) => ({ default: m.CommandPalette })))
const ShortcutSheet = lazy(() => import('../features/commands/ShortcutSheet').then((m) => ({ default: m.ShortcutSheet })))
const OnboardingWizard = lazy(() => import('../features/onboarding').then((m) => ({ default: m.OnboardingWizard })))
const OverviewPane = lazy(() => import('../features/workbench/OverviewPane').then((m) => ({ default: m.OverviewPane })))

function CurrentRunsSeen(): null {
  useCurrentRunsSeen()
  return null
}

export default function ShellV3(): ReactElement {
  const [sidebarWidth, setSidebarWidth] = useState(() => readSidebarWidth(localStorage))
  const draftSidebarWidth = useSidebarWidthDraft(setSidebarWidth)
  useScrollbarReveal()
  useEffect(() => {
    const timer = setTimeout(() => { try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth)) } catch { } }, 150)
    return () => clearTimeout(timer)
  }, [sidebarWidth])
  const sidebarWidthRef = useRef(sidebarWidth)
  sidebarWidthRef.current = sidebarWidth
  const [sidebarDragHidden, setSidebarDragHidden] = useState(false)
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth)
  const [sidebarCompact, setSidebarCompact] = useState(() => shouldAutoCollapseSidebar(window.innerWidth, sidebarWidth))
  useEffect(() => {
    let last: boolean | null = null
    const apply = (): void => {
      const width = window.innerWidth
      const next = shouldAutoCollapseSidebar(width, sidebarWidthRef.current)
      setWindowWidth(width)
      setSidebarCompact(next)
      if (next === last) return
      last = next
      useUiV3.getState().setSidebarOpen(!next)
    }
    apply()
    window.addEventListener('resize', apply)
    return () => window.removeEventListener('resize', apply)
  }, [])
  const sidebarMax = sidebarMaxForWindow(windowWidth)
  const [tilesWidth, setTilesWidth] = useState(() => readTilesWidth(localStorage))
  const tilesFrame = useRef(0)
  const resizeTiles = useCallback((next: number) => {
    cancelAnimationFrame(tilesFrame.current)
    tilesFrame.current = requestAnimationFrame(() => setTilesWidth(clampTilesWidth(next)))
  }, [])
  useEffect(() => () => cancelAnimationFrame(tilesFrame.current), [])
  useEffect(() => {
    const timer = setTimeout(() => writeTilesWidth(localStorage, tilesWidth), 150)
    return () => clearTimeout(timer)
  }, [tilesWidth])
  const bodyRef = useRef<HTMLDivElement>(null)
  const chatRef = useRef<HTMLDivElement>(null)
  const [dockLeftSlot, setDockLeftSlot] = useState<HTMLDivElement | null>(null)
  const [dockBottomSlot, setDockBottomSlot] = useState<HTMLDivElement | null>(null)
  const [bodyWidth, setBodyWidth] = useState(1000)
  const [measuredChatWidth, setMeasuredChatWidth] = useState(0)
  const measuredChatWidthRef = useRef(0)
  const chatLayoutKeyRef = useRef<(width: number) => string>(() => '')
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    let offset = ''
    const updateOffset = (): void => {
      // 同一帧里帧回调和尺寸回调都会算一遍；值没变就别再写，否则这一帧要多排一次版
      const next = `${Math.max(0, body.getBoundingClientRect().left)}px`
      if (next === offset) return
      offset = next
      body.style.setProperty('--sidebar-offset', next)
    }
    let pending: (() => void) | null = null
    const updateSize = (): void => {
      // 只有非聊天页用到这个宽度；开合期间每帧整棵重渲染不值，等开合结束补一次
      if (panelSliding()) {
        pending ??= afterPanelSlide(() => {
          pending = null
          updateSize()
        })
        updateOffset()
        return
      }
      setBodyWidth(body.clientWidth)
      updateOffset()
    }
    const measure = createFrameBatch<void>(updateSize)
    const observer = new ResizeObserver(() => {
      updateOffset()
      measure.schedule()
    })
    observer.observe(body)
    updateSize()
    return () => {
      observer.disconnect()
      measure.cancel()
      pending?.()
    }
  }, [])
  useV3RouteSync()
  const { lang, setLang } = useI18n()

  const settings = useStore((s) => s.settings)
  const conn = useStore((s) => s.conn)
  const bootstrapError = useStore((s) => s.bootstrapError)
  const hasSession = useStore((s) => s.session !== null)
  const sessionFile = useStore((s) => s.session?.sessionFile)
  const peekedSessionId = useStore((s) => s.peekedSessionId)
  const peekedPath = useStore((s) => s.peekedPath)
  const startConnWatch = useStore((s) => s.startConnWatch)
  const nativeSessionPanel = useStore((s) => s.nativeSessionPanel)

  const route = useUiV3((s) => s.route)
  const sidebarOpen = useUiV3((s) => s.sidebarOpen)
  const panelEntry = useRightPanelEntry()
  const panelStoredWidth = useRightPanel((s) => s.width)
  const hasMessages = useStore((s) => s.messages.length > 0)
  const sessionBarOn = useStore((s) => s.settings?.workspaceTiles !== false)
  const panelOpen = route.name === 'chat' && panelEntry.open
  const [sessionBarWidth] = useState(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--size-tiles')) || 300)
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.shell = 'v3'
    return () => {
      delete root.dataset.shell
    }
  }, [])
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [shortcutSheetOpen, setShortcutSheetOpen] = useState(false)
  // 第一次打开后常驻，关闭时由组件自己的 presence 播完退场再卸载内容
  const [paletteMounted, setPaletteMounted] = useState(false)
  const [shortcutSheetMounted, setShortcutSheetMounted] = useState(false)
  if (paletteOpen && !paletteMounted) setPaletteMounted(true)
  if (shortcutSheetOpen && !shortcutSheetMounted) setShortcutSheetMounted(true)
  const sessionSwitcher = useSessionSwitcher()
  useA11yAnnouncements()
  const stepSessionSwitcher = sessionSwitcher.step
  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const onboardDecided = useRef(false)
  const [narrow, setNarrow] = useState<boolean>(() => window.matchMedia('(max-width: 899px)').matches)

  const owner = useWorkspaceOwner()
  useChatFilePreview(owner.key)
  useLiveHtmlFollow()
  // 用户调过“面板动画”才覆盖默认档：贴边面板 dur-2，覆盖式抽屉与 Sheet dur-3（与 --panel-dur 的 CSS 回退一致）
  const panelMotionCustom = useStore((s) => sanitizePanelMotion(s.settings?.panelMotionMs))
  const panelMotionMs = panelMotionCustom ?? PANEL_MOTION_DEFAULT
  const sheetMotionMs = panelMotionCustom ?? PANEL_SHEET_MOTION_DEFAULT
  // 贴边侧栏收起时先在原位淡出，播完才让出占位：正文、顶栏只在结束时换一次位置，淡出中的侧栏下面不会露出已经挪过来的内容
  const sideShown = sidebarOpen && !sidebarDragHidden
  // 拖过折叠阈值时侧栏当帧藏起、不播退场：否则松手时退场计时还没走完，侧栏会重新占回宽度一两帧
  const sideLeave = usePresence(sideShown, { animate: !sidebarCompact && panelMotionMs > 0 && !sidebarDragHidden, exit: panelMotionMs + PANEL_EXIT_SLACK_MS })
  const sideLeaving = sideLeave.closing && !sidebarCompact && !sidebarDragHidden
  const sideLaidOut = sidebarOpen || sideLeaving
  const sidebarReserves = sideLaidOut && !sidebarCompact
  const panelDockLeftWidth = useRightPanel((s) => s.dockLeft)
  const panelShownEntry = route.name === 'chat' ? panelEntry : EMPTY_PANEL
  const panelSizes = { width: panelStoredWidth, leftWidth: panelDockLeftWidth }
  const panelShownGroups = panelGroups(panelShownEntry)
  const panelDocked = panelShownGroups.some((group) => !!group.side)
  // 侧栏自动让位与右栏开合串成先后两步：侧栏淡出、让完位，右栏才挂成 inline；右栏淡出、卸载后，侧栏才回来。
  // 门槛只看列数和磁贴，与行宽无关，先按整窗宽算
  const panelNeed = panelLayoutOf(panelShownEntry, panelOpen, { row: windowWidth, viewport: windowWidth }, panelSizes).need
  const yieldWanted = panelNeedsSidebarRoom({ panelOpen: panelOpen || panelDocked, compact: sidebarCompact, windowWidth, sidebarWidth, inlineMin: panelNeed })
  const [yieldState, publishYield] = useSidebarYieldState()
  const panelHeld = sidebarYieldHolds(yieldState, panelOpen && yieldWanted, sidebarOpen, sidebarReserves)
  const panelOpenShown = panelOpen && !panelHeld
  // 等让位期间右栏不算进布局：已有磁贴按侧栏仍占宽时的行宽排，节点不卸载
  const rowWidth = Math.max(0, windowWidth - (sidebarReserves ? sidebarWidth + 1 : 0))
  const liveSpace = useMemo(() => ({ row: rowWidth, viewport: windowWidth }), [rowWidth, windowWidth])
  const liveLayout = panelLayoutOf(panelShownEntry, panelOpenShown, liveSpace, panelSizes)
  const panelMaximized = panelOpenShown && liveLayout.mode === 'inline' && panelEntry.maximized
  // 淡出期间沿用打开时的整套布局（模式、宽度、磁贴分配、行宽），占位和根上的 data-panel 与 RightPanelFrame 卸载同时撤掉
  const panelInline = panelOpenShown && liveLayout.mode === 'inline' && !panelMaximized
  const panelExitRef = useRef<{ layout: PanelLayout; space: PanelSpace; row: number; wanted: boolean } | null>(null)
  if (panelInline) panelExitRef.current = { layout: liveLayout, space: liveSpace, row: rowWidth, wanted: yieldWanted }
  // 退场中手动展开侧栏、缩窗或增删磁贴，快照放不下：不按动画走，当帧结束旧退场（连同占位计时）、按当前状态重算
  const panelExitStale = !panelInline && !!panelExitRef.current && !panelExitFits(panelExitRef.current.layout, rowWidth, { left: panelShownGroups.some((group) => group.side === 'left'), bottom: panelShownGroups.some((group) => group.side === 'bottom') })
  const panelLeave = usePresence(panelInline, { animate: panelMotionMs > 0 && !panelExitStale, exit: panelMotionMs + PANEL_EXIT_SLACK_MS })
  const panelExit = !panelOpenShown && panelLeave.closing ? panelExitRef.current : null
  const panelLayout = panelExit?.layout ?? liveLayout
  const panelSpace = panelExit?.space ?? liveSpace
  const panelRow = panelExit?.row ?? rowWidth
  const panelMode = panelHeld ? 'inline' : panelLayout.mode
  const panelState = panelMaximized ? 'maximized' : panelOpenShown ? panelMode : panelLeave.closing ? 'inline' : 'closed'
  useSidebarYield(yieldWanted || !!panelExit?.wanted, sidebarOpen, sidebarCompact, publishYield)
  const liveSessionId = useStore((s) => s.session?.sessionId ?? null)
  useEffect(() => {
    useRightPanel.getState().load(liveSessionId)
  }, [liveSessionId])

  useEffect(() => {
    startBoot()
    startConnWatch()
  }, [startConnWatch])

  useEffect(() => startRunSync(), [])

  const selectRecentCwds = useMemo(() => {
    let previous: Store['sessions'] | undefined
    let result = ''
    return ({ sessions }: Store) => {
      if (sessions === previous) return result
      previous = sessions
      const seen = new Set<string>()
      for (const item of sessions ?? []) {
        if (!item.archivedAt && item.cwd) seen.add(item.cwd)
        if (seen.size >= 8) break
      }
      result = [...seen].join('|')
      return result
    }
  }, [])
  const recentCwds = useStore(selectRecentCwds)
  useEffect(() => (recentCwds ? prefetchRepos(recentCwds.split('|')) : undefined), [recentCwds])

  useSystemPreferenceSync()

  useEffect(() => {
    if (!settings) return
    const theme = settings.theme === 'light' ? 'light' : 'dark'
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('yan.theme', theme)
    } catch {
    }
  }, [settings])

  const appearanceKey = settings
    ? JSON.stringify([settings.density, settings.fontSizeUi, settings.fontUi, settings.fontUiCustom, settings.fontCode, settings.fontCodeCustom, settings.reduceMotion, settings.streamWidth, settings.glassOpacity, settings.sessionBarOpacity, settings.windowGlass, settings.windowGlassOpacity, settings.contrast, settings.panelMotionMs, settings.darkStyle])
    : null
  useEffect(() => {
    const current = useStore.getState().settings
    if (appearanceKey === null || !current) return
    applyAppearanceV3(document.documentElement, current)
  }, [appearanceKey])

  useEffect(() => {
    if (!settings) return
    if (settings.lang !== lang) setLang(settings.lang)
  }, [settings, lang, setLang])

  useEffect(() => {
    if (onboardDecided.current) return
    if (!settings) return
    onboardDecided.current = true
    useStore.getState().checkToolchainNotice()
    if (window.yan.isProbe) return
    if (shouldAutoWizard()) setOnboardingOpen(true)
  }, [settings])

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 899px)')
    const apply = (): void => setNarrow(mq.matches)
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [])

  const displayed = useMemo<SplitSessionRef | null>(
    () =>
      displayedSessionOf({
        peekedSessionId,
        peekedPath,
        session: hasSession ? { sessionId: liveSessionId ?? undefined, sessionFile } : null
      }),
    [peekedSessionId, peekedPath, hasSession, liveSessionId, sessionFile]
  )
  const storedSplit = useSplitView((s) => s.split)
  const split = useMemo(() => (storedSplit ? reconcileSplit(storedSplit, displayed) : null), [storedSplit, displayed])
  useLayoutEffect(() => {
    useSplitView.getState().sync(displayed)
  }, [displayed, storedSplit])
  const splitParked = windowWidth <= SPLIT_CONSTRAINED_WIDTH
  const splitFit = splitColumnsThatFit(route.name === 'chat' ? measuredChatWidth : 0, SPLIT_MIN_PANE_PX)
  const visibleSessions = useMemo(() => {
    const layout = collapsedPanes(split, splitParked, splitFit)
    return layout ? sessionTiles(layout.tiles) : displayed ? [displayed] : []
  }, [split, splitParked, splitFit, displayed])
  useRunnerVisibility(visibleSessions)
  usePruneSubagentSurfaces()
  useSplitPersistence()
  const paneLayout = collapsedPanes(split, splitParked, splitFit)
  const singlePane = !paneLayout
  const laneMinWidth = paneLayout ? splitColumns(paneLayout.tiles).length * MESSAGE_MIN_WIDTH : MESSAGE_MIN_WIDTH
  useLayoutEffect(() => {
    if (route.name !== 'chat') return
    const chat = chatRef.current
    if (!chat) return
    setMeasuredChatWidth(chat.clientWidth)
    let pending: (() => void) | null = null
    const observer = new ResizeObserver(() => {
      const width = chat.clientWidth
      // 开合期间宽度每帧都变：只有会话栏放不放得下、分栏数或会话栏宽度跟着变时才同步重渲染，其余等开合结束补一次
      if (panelSliding() && chatLayoutKeyRef.current(width) === chatLayoutKeyRef.current(measuredChatWidthRef.current)) {
        pending ??= afterPanelSlide(() => {
          pending = null
          setMeasuredChatWidth(chat.clientWidth)
        })
        return
      }
      flushSync(() => setMeasuredChatWidth(width))
    })
    observer.observe(chat)
    return () => {
      observer.disconnect()
      pending?.()
    }
  }, [route.name])
  const chatWidth = route.name === 'chat' ? measuredChatWidth : bodyWidth
  const toastInset = panelOpenShown && panelMode === 'inline' && !panelMaximized ? panelLayout.right : 0
  useEffect(() => {
    document.documentElement.style.setProperty('--toast-inset-right', `${toastInset}px`)
  }, [toastInset])
  const sessionBarFitsNow = chatWidth - (sessionBarWidth + LANE_GAP) >= laneMinWidth
  const sessionBarFitsRef = useRef(sessionBarFitsNow)
  const layoutDragging = document.documentElement.dataset.rpDragging !== undefined || (document.documentElement.dataset.splitterDragging !== undefined && !document.querySelector('.v3-tiles-resizer[data-dragging]'))
  const sessionBarFits = layoutDragging ? sessionBarFitsRef.current && sessionBarFitsNow : sessionBarFitsNow
  sessionBarFitsRef.current = sessionBarFits
  const sessionBarWanted = route.name === 'chat' && (hasMessages || !singlePane) && sessionBarOn
  const sessionBarShown = sessionBarWanted && sessionBarFits
  const prevSessionBarRef = useRef({ shown: sessionBarShown, fits: sessionBarFits })
  const sessionBarSkipEnterRef = useRef(false)
  if (sessionBarShown !== prevSessionBarRef.current.shown || sessionBarFits !== prevSessionBarRef.current.fits) {
    if (sessionBarShown && !prevSessionBarRef.current.shown) {
      sessionBarSkipEnterRef.current = !prevSessionBarRef.current.fits && sessionBarFits
    } else if (!sessionBarShown) {
      sessionBarSkipEnterRef.current = false
    }
    prevSessionBarRef.current = { shown: sessionBarShown, fits: sessionBarFits }
  }
  const sessionBarSkipEnter = sessionBarSkipEnterRef.current
  const sessionBarPresence = usePresence(sessionBarShown, { animate: panelMotionMs > 0 && sessionBarFits, exit: panelMotionMs })
  const tilesRoom = tilesWidthRoom(chatWidth, LANE_GAP, laneMinWidth)
  const shownTilesWidthNow = clampTilesWidth(tilesWidth, tilesRoom)
  const shownTilesWidthRef = useRef(shownTilesWidthNow)
  const shownTilesWidth = layoutDragging ? shownTilesWidthRef.current : shownTilesWidthNow
  shownTilesWidthRef.current = shownTilesWidth
  const tilesMaxShown = clampTilesWidth(TILES_WIDTH_MAX, tilesRoom)
  measuredChatWidthRef.current = measuredChatWidth
  chatLayoutKeyRef.current = (width) => {
    const room = tilesWidthRoom(width, LANE_GAP, laneMinWidth)
    return `${splitColumnsThatFit(width, SPLIT_MIN_PANE_PX)}|${width - (sessionBarWidth + LANE_GAP) >= laneMinWidth}|${clampTilesWidth(tilesWidth, room)}|${clampTilesWidth(TILES_WIDTH_MAX, room)}`
  }
  const tilesAxis = TILES_WIDTH_MAX + TILES_WIDTH_MIN

  useEffect(() => {
    const settled = !!bootstrapError || (!!settings && (conn === 'exited' || conn === 'error' || (conn === 'ready' && hasSession)))
    if (!settled) return
    let id = requestAnimationFrame(() => {
      id = requestAnimationFrame(() => dismissBootSplash())
    })
    return () => cancelAnimationFrame(id)
  }, [bootstrapError, settings, conn, hasSession])

  useEffect(() => {
    const openSearch = (): void => useUiV3.getState().setSidebarOpen(true)
    window.addEventListener('yan-v3-focus-search', openSearch)
    return () => window.removeEventListener('yan-v3-focus-search', openSearch)
  }, [])

  useColumnGlide(chatRef, route.name === 'chat')

  const toggleSessionBar = useCallback((): void => {
    const on = useStore.getState().settings?.workspaceTiles !== false
    void useStore.getState().patchSettings({ workspaceTiles: !on }).catch(() => undefined)
  }, [])

  const requestActivation = (_tab: WorkbenchTabId): Promise<boolean> => activateWorkspaceOwner(captureActivationTarget())

  const openPanes = useMemo(
    () => new Set<WorkbenchTabId>(panelOpen ? panelEntry.surfaces.flatMap((item) => ((WORKBENCH_TABS as readonly string[]).includes(item.kind) ? [item.kind as WorkbenchTabId] : [])) : []),
    [panelOpen, panelEntry.surfaces]
  )
  const activePaneKind = panelOpen ? panelEntry.surfaces.find((item) => item.id === panelEntry.active)?.kind ?? null : null
  const activePane = activePaneKind === 'file' ? 'files' : activePaneKind
  const changesDirty = useWorkspaceHasChanges(owner.cwd || null, route.name === 'chat')
  const terminalRunning = useTerminalRunning(owner.key || null, route.name === 'chat')

  const openWorkspaceTab = useCallback((tab: WorkbenchTabId | PanelToolKind): Promise<boolean> => {
    useUiV3.getState().navigate({ name: 'chat' })
    const surface = toolSurface(tab)
    useRightPanel.getState().open(surface)
    if (!WORKBENCH_ACTIVE_TABS.has(surface.kind)) return Promise.resolve(true)
    return activateWorkspaceOwner(captureActivationTarget())
  }, [])

  const openOverviewView = useCallback((tab: WorkbenchTabId): void => void openWorkspaceTab(tab), [openWorkspaceTab])
  const toggleSidebarFromHeader = useCallback(() => useUiV3.getState().toggleSidebar(), [])
  const openSettingsFromHeader = useCallback(() => openSettingsDialog(), [])
  const goBackFromHeader = useCallback(() => useUiV3.getState().goBack(), [])

  const togglePane = (tab: WorkbenchTabId): void => {
    const entry = currentPanelEntry()
    const id = toolSurface(tab).id
    if (panelOpen && entry.surfaces.some((item) => item.id === id)) {
      if (entry.active === id) useRightPanel.getState().close(id)
      else useRightPanel.getState().activate(id)
      return
    }
    void openWorkspaceTab(tab)
  }
  const togglePaneRef = useRef(togglePane)
  togglePaneRef.current = togglePane
  const togglePaneFromHeader = useCallback((tab: WorkbenchTabId) => togglePaneRef.current(tab), [])

  useEffect(() => {
    if (nativeSessionPanel?.mode !== 'tree') return
    void openWorkspaceTab('branch')
    useStore.getState().closeNativeSessionPanel()
  }, [nativeSessionPanel, openWorkspaceTab])

  const toggleWorkspace = useCallback((): void => {
    useUiV3.getState().navigate({ name: 'chat' })
    const entry = currentPanelEntry()
    if (entry.open) {
      useRightPanel.getState().setOpen(false)
      return
    }
    useRightPanel.getState().setOpen(true)
    const active = entry.surfaces.find((item) => item.id === entry.active)
    if (active && WORKBENCH_ACTIVE_TABS.has(active.kind)) void activateWorkspaceOwner(captureActivationTarget())
  }, [])

  useEffect(() => watchHotkeyFocus(), [])

  useEffect(() => {
    const off = window.yan.onHotkey((action) => {
      const store = useStore.getState()
      if (action === 'cycleModel') {
        if (!filesClaimsQuickOpen()) void store.cycleModel()
      } else if (action === 'cycleModelBack') void store.cycleModelBack()
      else void store.cycleThinking()
    })
    return off
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || paletteOpen) return
      const target = event.target as HTMLElement | null
      const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      const shortcut = resolveV3Shortcut({
        key: event.key,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
        alt: event.altKey,
        shift: event.shiftKey,
        composing: event.isComposing,
        repeat: event.repeat,
        altGraph: typeof event.getModifierState === 'function' ? event.getModifierState('AltGraph') : false,
        inTerminal: !!target?.closest?.('.xterm'),
        editing: typing
      }, shortcutOverridesFromSettings(useStore.getState().settings))
      if (isModalOpen() && !(shortcut && modalAllowsReopen(shortcut))) return
      if (shortcut) {
        const ui = useUiV3.getState()
        switch (shortcut) {
          case 'commandPalette':
            event.preventDefault()
            setPaletteOpen(true)
            return
          case 'newSession':
            event.preventDefault()
            ui.navigate({ name: 'chat' })
            void newSessionHere()
            return
          case 'switchSessionNext':
          case 'switchSessionPrevious':
            if (stepSessionSwitcher(shortcut, event)) event.preventDefault()
            return
          case 'toggleSidebar':
            event.preventDefault()
            ui.toggleSidebar()
            return
          case 'toggleWorkspace':
            event.preventDefault()
            toggleWorkspace()
            return
          case 'openSettings':
            event.preventDefault()
            openSettingsDialog()
            return
          case 'shortcutSheet':
            event.preventDefault()
            setShortcutSheetOpen(true)
            return
          case 'goBack':
            event.preventDefault()
            ui.goBack()
            return
          case 'focusComposer':
            event.preventDefault()
            useStore.getState().requestComposerFocus({})
            return
          case 'copyLastReply':
            event.preventDefault()
            void useStore.getState().copyLastReply()
            return
          case 'stopRun': {
            const s = useStore.getState()
            const view = sessionViewIdentity({ peekedSessionId: s.peekedSessionId, peekedPath: s.peekedPath, session: s.session })
            const running = viewMatchesProjectedSession(view, s.session) && (!!s.session?.isAgentRunning || !!s.session?.isStreaming)
            event.preventDefault()
            if (running) void s.abort()
            return
          }
          case 'openTerminal':
            event.preventDefault()
            void openWorkspaceTab('terminal')
            return
          case 'cycleTranscriptView': {
            if (ui.route.name !== 'chat') return
            event.preventDefault()
            const s = useStore.getState()
            const view = sessionViewIdentity({ peekedSessionId: s.peekedSessionId, peekedPath: s.peekedPath, session: s.session })
            const text = transcriptViewText(lang)
            showToast(text.switched(text.views[useTranscriptViews.getState().cycle(view.sessionId)]), { timeout: 1800 })
            return
          }
          case 'workspaceTab1':
          case 'workspaceTab2':
          case 'workspaceTab3':
          case 'workspaceTab4':
          case 'workspaceTab5':
          case 'workspaceTab6': {
            event.preventDefault()
            const tab = WORKBENCH_TABS[Number(shortcut.slice('workspaceTab'.length)) - 1]
            if (tab) void openWorkspaceTab(tab)
            return
          }
          case 'workspaceClosePane': {
            const entry = currentPanelEntry()
            if (useUiV3.getState().route.name !== 'chat' || !entry.open || !entry.active) return
            event.preventDefault()
            const page = panelSubTabsOf(useRightPanel.getState().key, entry.active)
            if (page?.active) page.actions.close(page.active)
            else useRightPanel.getState().close(entry.active)
            return
          }
          case 'workspaceNewPanel': {
            if (useUiV3.getState().route.name !== 'chat') return
            event.preventDefault()
            if (!currentPanelEntry().open) useRightPanel.getState().setOpen(true)
            requestNewPanelMenu()
            return
          }
          case 'workspaceReopenPanel': {
            if (useUiV3.getState().route.name !== 'chat') return
            event.preventDefault()
            void reopenLastClosed()
            return
          }
          case 'workspaceToggleMaximize': {
            const entry = currentPanelEntry()
            if (useUiV3.getState().route.name !== 'chat' || !entry.open || !entry.surfaces.length) return
            event.preventDefault()
            useRightPanel.getState().setMaximized(!entry.maximized)
            return
          }
          default:
            if (ui.route.name === 'chat' && runSplitShortcut(shortcut, event.target)) {
              event.preventDefault()
              return
            }
        }
      }
      if (event.key === 'Escape' && !typing) {
        const ui = useUiV3.getState()
        if (currentPanelEntry().maximized && currentPanelEntry().open) useRightPanel.getState().setMaximized(false)
        else if (ui.route.name !== 'chat') ui.goBack()
        else if (sidebarCompact && ui.sidebarOpen) ui.setSidebarOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sidebarCompact, paletteOpen, panelMode, toggleWorkspace, openWorkspaceTab, lang, stepSessionSwitcher])

  const drawerOpen = sidebarCompact && sidebarOpen
  const drawerPresence = usePresence(drawerOpen, { animate: sidebarCompact && sheetMotionMs > 0, exit: sheetMotionMs })
  const sideState = drawerOpen ? 'drawer' : sidebarOpen ? 'docked' : drawerPresence.present ? 'closing' : 'closed'
  const lastSideState = useRef(sideState)
  useLayoutEffect(() => {
    const was = lastSideState.current
    lastSideState.current = sideState
    if (sideState === was) return
    if (sideState !== 'closed') return
    const active = document.activeElement
    if (active && active !== document.body && !active.closest('.v3-side')) return
    document.querySelector<HTMLElement>('[data-testid="v3-rail-toggle"]')?.focus({ preventScroll: true })
  }, [sideState])

  // 窄窗口下侧栏是挂在 .v3-root 里的 coss 抽屉：打开时焦点进第一个可聚焦元素、困在抽屉里，Esc 或点遮罩收起，关上后焦点回到标题栏的侧栏按钮
  const [shellRoot, setShellRoot] = useState<HTMLDivElement | null>(null)
  const drawerFinalFocus = useCallback(() => document.querySelector<HTMLElement>('[data-testid="v3-rail-toggle"]') ?? true, [])

  const sidebarActions = useMemo(() => ({
    onClose: () => useUiV3.getState().setSidebarOpen(false),
    onArtifacts: () => useUiV3.getState().navigate({ name: 'artifacts' }),
    onSettings: () => openSettingsDialog(),
    onSearch: () => setPaletteOpen(true)
  }), [])

  const openRunFromPill = (run: RunSnapshot): void => {
    const path = run.sessionPath ?? useStore.getState().sessions.find((s) => s.id === run.sessionId)?.path
    if (!path) return
    useUiV3.getState().navigate({ name: 'chat' })
    void useStore.getState().switchSession(path)
  }

  return (
    <V3ErrorBoundary>
      <TooltipProvider delay={TOOLTIP_OPEN_DELAY_MS} closeDelay={TOOLTIP_CLOSE_DELAY_MS}>
      <div ref={setShellRoot} className="v3-root" style={{ '--sidebar-width': `${sidebarWidth}px` } as CSSProperties} data-narrow={sidebarCompact ? '1' : '0'} data-side={sideShown || sideLeaving ? 'open' : 'closed'} data-side-leaving={sideLeaving ? '' : undefined} data-side-drag={sidebarDragHidden ? '1' : undefined} data-panel={panelState}>
        {!sideLaidOut && !drawerPresence.present ? <button type="button" className="v3-sidebar-reveal" aria-label={lang === 'en-US' ? 'Show sessions' : '展开会话列表'} data-testid="v3-sidebar-reveal" onClick={() => useUiV3.getState().setSidebarOpen(true)} /> : null}
        {!sidebarCompact && (route.name === 'chat' || sidebarOpen) ? <RailToggle open={sidebarOpen} onToggle={toggleSidebarFromHeader} /> : null}
        {!sidebarCompact ? <Sidebar {...sidebarActions} inert={!sidebarOpen || sidebarDragHidden} /> : shellRoot ? (
          <Sheet open={drawerOpen} onOpenChange={(open) => useUiV3.getState().setSidebarOpen(open)}>
            <SheetPopup container={shellRoot} keepMounted finalFocus={drawerFinalFocus} style={{ top: 'calc(var(--size-head) + var(--s-6))', left: 'var(--s-8)', bottom: 'var(--s-8)' }} aria-label={lang === 'en-US' ? 'Sidebar' : '侧栏'} data-testid="v3-sidebar-drawer">
              <Sidebar {...sidebarActions} inert={!sidebarOpen} drawer />
            </SheetPopup>
          </Sheet>
        ) : null}
        {(sidebarOpen || sidebarDragHidden) && !sidebarCompact ? <Splitter className="v3-sidebar-resizer" value={Math.min(sidebarWidth, sidebarMax)} min={SIDEBAR_WIDTH_MIN} max={sidebarMax} step={SIDEBAR_WIDTH_STEP} largeStep={SIDEBAR_WIDTH_STEP_LARGE} collapseBelow={SIDEBAR_DRAG_COLLAPSE} onCollapse={() => useUiV3.getState().setSidebarOpen(false)} onDragHide={setSidebarDragHidden} aria-label={lang === 'en-US' ? 'Resize session list' : '调整会话列表宽度'} data-testid="v3-sidebar-resizer" onChange={draftSidebarWidth} /> : null}
        <main className="v3-main" inert={drawerPresence.present}>
          <Header
            narrow={narrow}
            sidebarOverlay={sidebarCompact}
            sidebarOpen={sideLaidOut}
            route={route.name}
            onToggleSidebar={toggleSidebarFromHeader}
            onSettings={openSettingsFromHeader}
            onBack={goBackFromHeader}
            sessionBarOpen={sessionBarOn}
            sessionBarHidden={route.name === 'chat' && sessionBarOn && (hasMessages || !singlePane) && !sessionBarShown}
            onToggleSessionBar={toggleSessionBar}
            sessionBarShown={sessionBarShown}
            splitActive={!singlePane}
            openPanes={openPanes}
            activePane={activePane}
            changesDirty={changesDirty}
            terminalRunning={terminalRunning}
            onTogglePane={togglePaneFromHeader}
          />
          <RunAttentionToasts onOpen={openRunFromPill} />
          <CurrentRunsSeen />
          <div className="v3-dock-row">
          <div className="v3-dock-slot" ref={setDockLeftSlot} />
          <div
            className="v3-body"
            ref={bodyRef}
            data-panel={panelState}
          >
            {route.name === 'usage' ? (
              <Suspense fallback={null}>
                <UsagePage />
              </Suspense>
            ) : route.name === 'artifacts' ? (
              <Suspense fallback={null}>
                <ArtifactLibraryPage />
              </Suspense>
            ) : null}
            {route.name === 'chat' ? (
              <div className="v3-chat" ref={chatRef} data-single={singlePane ? '1' : undefined} data-sessionbar={sessionBarPresence.present ? '1' : undefined} data-bar-reserve={sessionBarPresence.present && !sessionBarPresence.closing ? '1' : undefined} style={{ '--size-tiles': `${shownTilesWidth}px`, '--size-chat-min': `${MESSAGE_MIN_WIDTH}px` } as CSSProperties}>
                <ConnBanner />
                <PanelErrorBoundary name="chat"><SideBySide split={split} narrow={splitParked} maxColumns={splitFit} /></PanelErrorBoundary>
                {sessionBarPresence.present ? (
                  <aside className="v3-sessionbar" data-no-enter={sessionBarSkipEnter ? '' : undefined} data-closing={sessionBarPresence.closing ? '' : undefined} aria-label={lang === 'en-US' ? 'Session bar' : '会话栏'} data-testid="v3-sessionbar">
                    <PanelErrorBoundary name="sessionbar">
                      <Suspense fallback={null}>
                        <OverviewPane owner={owner} onOpenView={openOverviewView} />
                      </Suspense>
                    </PanelErrorBoundary>
                    <Splitter className="v3-tiles-resizer ui-splitter--gutter" title={railText(lang).resizeTiles} orientation="vertical" value={tilesAxis - shownTilesWidth} min={tilesAxis - tilesMaxShown} max={tilesAxis - TILES_WIDTH_MIN} step={TILES_WIDTH_STEP} aria-label={railText(lang).resizeTiles} data-testid="v3-tiles-resizer" onChange={(left) => resizeTiles(tilesAxis - left)} onReset={() => resizeTiles(TILES_WIDTH_DEFAULT)} />
                  </aside>
                ) : null}
              </div>
            ) : null}
          </div>
          </div>
          <div className="v3-dock-slot" ref={setDockBottomSlot} />
        </main>
        {route.name === 'chat' ? (
          <PanelErrorBoundary name="panel">
          <RightPanelT3
            panelMotionMs={panelExitStale ? 0 : panelMotionMs}
            sheetMotionMs={sheetMotionMs}
            owner={owner.key ? owner : null}
            mode={panelMode}
            layout={panelLayout}
            space={panelSpace}
            span={panelRow}
            held={panelHeld}
            panes={WORKBENCH_PANES}
            leftSlot={dockLeftSlot}
            bottomSlot={dockBottomSlot}
            onOpenTool={(kind) => void openWorkspaceTab(kind)}
            onRequestActivation={requestActivation}
          />
          </PanelErrorBoundary>
        ) : null}
        <div className="v3-window-chrome" inert={drawerPresence.present}>
          <WindowControls panelOpen={panelOpen} onTogglePanel={route.name === 'chat' ? toggleWorkspace : undefined} />
        </div>
      </div>
      {paletteMounted ? (
        <Suspense fallback={null}>
          <CommandPalette
            isOpen={paletteOpen}
            onOpenChange={setPaletteOpen}
            onNavigate={(name) => useUiV3.getState().navigate({ name })}
          />
        </Suspense>
      ) : null}
      {shortcutSheetMounted ? (
        <Suspense fallback={null}>
          <ShortcutSheet isOpen={shortcutSheetOpen} onOpenChange={setShortcutSheetOpen} />
        </Suspense>
      ) : null}
      <SessionSwitcher control={sessionSwitcher} />
      <LiveAnnouncer />
      <WhatsNewDialog />
      <FeedbackDialog />
      <CloseAskDialog />
      <FeedbackCoachmark suppressed={onboardingOpen} />
      <SettingsPanelV3 onShowOnboarding={() => setOnboardingOpen(true)} />
      {onboardingOpen ? (
        <Suspense fallback={null}>
          <OnboardingWizard
            onClose={() => {
              markOnboarded()
              setOnboardingOpen(false)
            }}
          />
        </Suspense>
      ) : null}
      <NativeSessionSurfaces />
      <SessionDragLayer />
      <SplitDropLayer />
      <NoticeBridge />
      <WindowGradientLayer />
      <BrowserSiteAskDialog />
      <SessionWatchDialogs />
      <StopBackgroundDialog />
      <PermissionAllConfirm />
      </TooltipProvider>
    </V3ErrorBoundary>
  )
}
