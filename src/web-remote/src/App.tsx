import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactElement, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type {
  RemoteAnswer,
  RemoteArtifact,
  RemoteInsight,
  RemoteEventEnvelope,
  RemoteImageInput,
  RemoteModel,
  RemoteSpeed,
  RemotePendingQuestion,
  RemoteQueue,
  RemoteQueueOp
} from '@shared/remote-protocol'
import {
  isRunnerBusy,
  isRunnerStopped,
  newlyExitedSessions,
  RemoteClient,
  RemoteEventStream,
  RemoteHttpError,
  type Connection,
  type HistoryMessage,
  type HistoryToolCall,
  type ProjectItem,
  type RemoteSessionState,
  type RunnerItem,
  type SessionListItem,
  type StreamState
} from './api/client'
import { attachmentDigest, type SendIntent } from './api/send-outbox'
import { isTurnCompletionEvent, mergeHistoryTail, readForSync, RemoteRefresh, settleQuestion, type LoadedHistory } from './api/refresh'
import { disableWebPush, dismissRemoteNotices, registerServiceWorker } from './api/push'
import {
  applyThemePref,
  loadActiveConnectionId,
  loadConnections,
  loadHalfFold,
  loadPaneWidths,
  loadSidebarLayout,
  loadThemePref,
  saveActiveConnectionId,
  saveConnections,
  saveHalfFold,
  savePaneWidths,
  saveSidebarLayout,
  saveThemePref,
  type SidebarLayoutPref,
  type ThemePref
} from './api/storage'
import { parsePairingPayload, RelayTunnel, type RelayPairing } from './api/tunnel'
import { ActionSheet, RenameSheet, type SheetAction } from './components/ActionSheet'
import { ApprovalAndQuestion, composerQuestion, isApprovalQuestion } from './components/ApprovalAndQuestion'
import { sortByProviderThenNewest } from '@shared/model-selection'
import { clampThinkingLevel } from '@shared/model-capabilities'
import type { SessionTodo } from '@shared/ipc'
import { Composer, type ComposerAnswerTarget } from './components/Composer'
import { BranchIcon, HalfFoldIcon, MonitorIcon, PanelLeftIcon, PanelRightIcon, RefreshIcon, ShieldIcon, WifiIcon } from './components/Icons'
import { Archive, ArrowLeft, Check, ChevronDown, EllipsisVertical, Folder, ListTree, Minimize2, PencilLine, Pin, PinOff, Trash2, Undo2, X } from '@icons'
import { Home } from './components/Home'
import { MessageList } from './components/MessageList'
import { OutlineSheet } from './components/OutlineSheet'
import { PairView } from './components/PairView'
import { ChangesSheet } from './components/PatchSheet'
import { PushPrompt } from './components/PushPrompt'
import { pick } from '@shared/ui-lang'
import { Sidebar } from './components/Sidebar'
import { ImagePreview } from './components/ImagePreview'
import type { SubagentItem } from './api/client'
import { SidePanel, type PanelSizeMode, type SidePanelTab } from './components/SidePanel'
import { StatusStrip } from './components/StatusStrip'
import { UsageRing } from './components/UsageRing'
import { PROMPT_SUGGESTION_STATUS_KEY, replyPair, visibleSuggestion } from '@shared/prompt-suggestion'
import type { SuggestionInk } from '@shared/suggestion-ink'
import { useOverlayBack } from './useOverlayBack'
import { desktopBridge } from './api/desktop'
import { isNativeApp } from './api/native'

// 手机布局（没有侧栏，首页整屏）：宽不到 600，或者横屏且高不到 500（手机横过来）。
// 600 以上（折叠屏内屏、iPad mini 竖屏、平板）侧栏常驻。和 styles.css 里的媒体查询保持一致。
const PHONE_MAX_W = 600
const SHORT_MAX_H = 500
const isPhoneViewport = (w: number, h: number): boolean => w < PHONE_MAX_W || (w > h && h < SHORT_MAX_H)
// 折叠屏半折、左右两块屏（书本姿态）时，侧栏放左屏、会话放右屏
const BOOK_POSTURE_MQ = '(horizontal-viewport-segments: 2)'
const matches = (query: string): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches
const inBookPosture = (): boolean => matches(BOOK_POSTURE_MQ)
// 上下两块屏（桌面姿态）：浏览器报了折痕就自动进半折布局；没报时用户可以手动打开半折模式
const TABLETOP_MQ = '(vertical-viewport-segments: 2)'
// 触屏设备：横过来（高度小于宽度）时顶栏按钮收进右侧竖栏
const COARSE_MQ = '(pointer: coarse)'
/** 半折（消息占 55%、盖过折痕，下面 45% 输入）时换成手机布局 */
const computeNarrow = (w: number, h: number, book: boolean, halfFold: boolean): boolean => (isPhoneViewport(w, h) || halfFold) && !book
/** 手动半折只在触屏大屏上生效（折叠屏内屏、平板）；合上用外屏、手机横屏时不套用，开关也不显示 */
const halfFoldScreen = (w: number, h: number, coarse: boolean): boolean => coarse && Math.min(w, h) >= SHORT_MAX_H
const SIDE_DEFAULT_W = 256
const PANEL_DEFAULT_W = 380
const SIDE_MIN_W = 200
const PANEL_MIN_W = 280
/** 书本姿态下折痕的位置（左半屏宽度），拿不到时按屏幕一半算 */
const creaseX = (): number => {
  const segs = (window as unknown as { viewport?: { segments?: Array<{ width: number }> } }).viewport?.segments
  return segs && segs.length > 1 ? Math.round(segs[0].width) : Math.round(window.innerWidth / 2)
}
const MIN_CHAT_W = 424
// 只有两栏时放宽到一台窄手机的宽度，否则折叠屏内屏竖持（约 707px）几乎没有可拖的余量
const MIN_CHAT_TWO_W = 320
const STALL_MS = 20_000
/** 切回前台时重连通常一秒内就好，这么快的不提示 */
const LATE_MS = 1_500

function consumeInitialPairing(): RelayPairing | null {
  if (typeof window === 'undefined') return null
  const hash = window.location.hash
  if (!hash) return null
  const parsed = parsePairingPayload(hash)
  if (parsed) {
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
    } catch {}
  }
  return parsed
}

function initialSessionFromQuery(connection: Connection | null): string | null {
  if (typeof window === 'undefined') return null
  const params = new URLSearchParams(window.location.search)
  const device = params.get('device')
  return !device || connection?.deviceId === device ? params.get('session') : null
}

function eventSessionId(event: RemoteEventEnvelope): string | undefined {
  const runtime = event.runtime as { sessionId?: unknown } | undefined
  if (runtime && typeof runtime.sessionId === 'string' && runtime.sessionId) return runtime.sessionId
  const payload = event.payload as { sessionId?: unknown } | undefined
  if (payload && typeof payload.sessionId === 'string' && payload.sessionId) return payload.sessionId
  return undefined
}

function connectionIssue(cause: RelayTunnel['lastFailure']): string {
  switch (cause) {
    case 'blocked': return pick('当前页面没有可用的安全连接地址', 'No compatible secure route')
    case 'offline': return pick('中继已连接，电脑不在线', 'Relay reachable, computer offline')
    case 'timeout': return pick('连接电脑超时', 'Connection timed out')
    case 'heartbeat': return pick('电脑未响应连接探测', 'Connection check timed out')
    case 'handshake': return pick('加密连接未能建立', 'Encrypted handshake failed')
    default: return pick('连不上电脑', 'Can’t reach the computer')
  }
}

function mergeToolCall(list: readonly HistoryToolCall[] | undefined, call: HistoryToolCall, outputDelta?: string): HistoryToolCall[] {
  const next = list ? [...list] : []
  const idx = next.findIndex((item) => item.id === call.id)
  if (idx < 0) {
    next.push({ ...call, ...(outputDelta ? { output: (call.output ?? '') + outputDelta } : {}) })
  } else {
    const prev = next[idx]
    next[idx] = {
      ...prev,
      ...call,
      output: outputDelta !== undefined ? `${prev.output ?? ''}${outputDelta}` : (call.output ?? prev.output)
    }
  }
  return next
}

function Late({ children }: { children: ReactNode }): ReactNode {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(true), LATE_MS)
    return () => window.clearTimeout(timer)
  }, [])
  return shown ? children : null
}

export function App(): ReactElement {
  const [initialPairing, setInitialPairing] = useState<RelayPairing | null>(() => consumeInitialPairing())
  // 砚主窗口里的面板：配对记录归主程序管，面板只显示主窗口点开的那一台，不往本地存储里写
  const [desktopComputers] = useState(() => desktopBridge()?.computers() ?? null)
  const [connections, setConnections] = useState<Connection[]>(() =>
    desktopComputers ? desktopComputers.connections.filter((c) => c.id === desktopComputers.activeId) : loadConnections()
  )
  const [activeId, setActiveId] = useState<string | null>(() => {
    if (desktopComputers) return desktopComputers.activeId
    const list = loadConnections()
    const device = new URLSearchParams(window.location.search).get('device')
    const target = device && list.find(c => c.deviceId === device)
    if (target) return target.id
    const saved = loadActiveConnectionId()
    return (saved && list.some((c) => c.id === saved) ? saved : list[0]?.id) ?? null
  })
  const pairing = useRef({ connections, activeId })
  const [addingPair, setAddingPair] = useState(false)
  const [theme, setTheme] = useState<ThemePref>(() => loadThemePref())
  const [sidebarLayout, setSidebarLayout] = useState<SidebarLayoutPref>(() => loadSidebarLayout())

  const connection = useMemo(() => connections.find((c) => c.id === activeId) ?? connections[0] ?? null, [connections, activeId])
  const client = useMemo(() => (connection ? new RemoteClient(connection) : null), [connection])
  const recoverSend = useMemo(() => client?.recoverSend.bind(client), [client])
  const savedDraft = useMemo(() => client?.savedDraft.bind(client), [client])
  const saveDraft = useMemo(() => client?.reading.saveDraft.bind(client.reading), [client])

  // Viewport + left/right resizable & half-screen layout state
  const [vw, setVw] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280))
  const [vh, setVh] = useState(() => (typeof window !== 'undefined' ? window.innerHeight : 800))
  const [bookPosture, setBookPosture] = useState(inBookPosture)
  const [segTabletop, setSegTabletop] = useState(() => matches(TABLETOP_MQ))
  const [coarse, setCoarse] = useState(() => matches(COARSE_MQ))
  const [manualHalfFold, setManualHalfFold] = useState(loadHalfFold)
  const manualHalfFoldRef = useRef(manualHalfFold)
  // 'seg'：浏览器报了上下两块屏；'manual'：用户手动打开的半折模式，按屏幕正中当折痕
  const halfFold: 'seg' | 'manual' | null = segTabletop ? 'seg' : manualHalfFold && halfFoldScreen(vw, vh, coarse) ? 'manual' : null
  const narrow = computeNarrow(vw, vh, bookPosture, halfFold !== null)
  // 短横屏和悬停模式用竖栏节省高度，宽屏平板保留顶栏，避免挤压会话列
  // 触屏宽屏（折叠屏内屏、平板）左边放手机首页那一页；鼠标用的浏览器放电脑端侧栏，悬停按钮才用得上
  const touchSide = coarse && !narrow
  const railMode = coarse && vw > vh && (narrow || halfFold !== null)
  // 手机横屏：右栏改成从右侧滑出的抽屉，盖在消息上，消息区保持整屏高度（半折上下分屏时仍走底部）
  const panelSlide = narrow && vw > vh && halfFold === null
  // 手动半折开关只给触屏的大屏（折叠屏内屏、平板）；浏览器已经报了折痕时不需要
  const canHalfFold = halfFoldScreen(vw, vh, coarse) && !segTabletop
  // 窄屏时侧栏就是整屏的首页：开着是首页，收起是会话页
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (typeof window === 'undefined') return true
    const w = window.innerWidth
    const h = window.innerHeight
    // 从通知点进来的直接进会话，其余先到首页
    return !initialSessionFromQuery(connection) || !computeNarrow(w, h, inBookPosture(), matches(TABLETOP_MQ) || (loadHalfFold() && halfFoldScreen(w, h, matches(COARSE_MQ))))
  })
  const narrowRef = useRef(narrow)
  const mainRef = useRef<HTMLElement>(null)
  const [sideWidth, setSideWidth] = useState(() => Math.max(SIDE_MIN_W, loadPaneWidths().side ?? SIDE_DEFAULT_W))
  // 书本姿态下左栏默认对齐折痕；拖离折痕后用拖出来的宽度，双击分隔条回到折痕
  const [bookDetached, setBookDetached] = useState(false)
  const [detail, setDetail] = useState<{ client: RemoteClient; sid: string | null; run: SubagentItem } | null>(null)
  const detailSignal = useRef<(() => void) | null>(null)
  const [panelTab, setPanelTab] = useState<SidePanelTab | null>(null)
  const [panelWidth, setPanelWidth] = useState(() => Math.max(PANEL_MIN_W, loadPaneWidths().panel ?? PANEL_DEFAULT_W))
  const [panelSize, setPanelSize] = useState<PanelSizeMode>('normal')
  const [mobilePanelPct, setMobilePanelPct] = useState(50)
  const [dragging, setDragging] = useState<'left' | 'right' | null>(null)

  const [streamState, setStreamState] = useState<StreamState>('connecting')
  // 连不上超过 20 秒就不再只说「正在重连」，改成列出能自己排查的几项
  const [stalled, setStalled] = useState(false)
  const offline = streamState !== 'open'
  const [showOffline, setShowOffline] = useState(false)
  useEffect(() => {
    if (!offline) {
      setShowOffline(false)
      return undefined
    }
    const timer = window.setTimeout(() => setShowOffline(true), LATE_MS)
    return () => window.clearTimeout(timer)
  }, [offline])
  useEffect(() => {
    if (streamState === 'open') {
      setStalled(false)
      return undefined
    }
    const timer = window.setTimeout(() => setStalled(true), STALL_MS)
    return () => window.clearTimeout(timer)
  }, [streamState])
  const [pushPrompt, setPushPrompt] = useState(false)
  const closePushPrompt = useCallback(() => setPushPrompt(false), [])
  const [unauthorized, setUnauthorized] = useState(false)
  const [errorBanner, setErrorBanner] = useState('')
  const [sessions, setSessions] = useState<SessionListItem[]>([])
  const [projects, setProjects] = useState<ProjectItem[]>([])
  const [runners, setRunners] = useState<RunnerItem[]>([])
  const runnersRef = useRef<RunnerItem[]>([])
  const [questions, setQuestions] = useState<RemotePendingQuestion[]>([])
  const [chosenQuestion, setChosenQuestion] = useState<string | null>(null)
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set())
  const tracksUnread = useRef(false)
  const [snapshotRead, setSnapshotRead] = useState(false)
  const [formTarget, setFormTarget] = useState<ComposerAnswerTarget | null>(null)
  // 砚主窗口里的面板收起或主窗口不在前台时，新的审批和提问用系统通知提醒；首屏已有的不重复提醒
  const notifiedQuestions = useRef<Set<string> | null>(null)
  useEffect(() => {
    const bridge = desktopBridge()
    if (!bridge) return
    const seen = notifiedQuestions.current
    notifiedQuestions.current = new Set(questions.map((q) => q.id))
    if (!seen) return
    const fresh = questions.filter((q) => !seen.has(q.id))
    if (!fresh.length) return
    const first = fresh[0]!
    const title = first.sensitive || first.approvalDigest ? '有操作等你确认' : '有问题等你回答'
    const body = fresh.length > 1 ? `${first.title.slice(0, 80)} 等 ${fresh.length} 项` : first.title.slice(0, 120)
    bridge.notify(title, body)
  }, [questions])
  const [activeSessionId, setActiveSessionId] = useState<string | null>(() => initialSessionFromQuery(connection) ?? client?.reading.last() ?? null)
  const [{ messages, hasMore = false, nextBefore, cached, loaded, readError, unreadRunIds, owner }, setHistory] = useState<LoadedHistory & { cached?: boolean; loaded?: boolean; readError?: string; unreadRunIds?: string[]; owner?: string }>({ messages: [] })
  // 新任务页：发出第一句才在电脑上建会话。before 是点新任务之前开着的会话，取消时回到它
  const [composing, setComposing] = useState<{ projectId?: string; before: string | null } | null>(null)
  const [showOutline, setShowOutline] = useState(false)
  const [jumpTarget, setJumpTarget] = useState<{ id: string; seq: number } | null>(null)
  const composingRef = useRef(composing)
  composingRef.current = composing
  const [pickingProject, setPickingProject] = useState<Element | null>(null)
  const [todos, setTodos] = useState<readonly SessionTodo[]>([])
  const [changes, setChanges] = useState<RemoteInsight['changes']>(null)
  const [context, setContext] = useState<NonNullable<RemoteInsight['stats']>['context']>(undefined)
  const [showChanges, setShowChanges] = useState(false)
  const [helpers, setHelpers] = useState({ agents: 0, jobs: 0 })
  const setMessages = useCallback((update: (old: HistoryMessage[]) => HistoryMessage[]) => {
    setHistory(previous => ({ ...previous, messages: update(previous.messages) }))
  }, [])
  const [loadingMore, setLoadingMore] = useState(false)
  const [sessionState, setSessionState] = useState<RemoteSessionState | null>(null)
  const [queue, setQueue] = useState<RemoteQueue | null>(null)
  const [suggestion, setSuggestion] = useState<string>()
  const [suggestionInk, setSuggestionInk] = useState<SuggestionInk>('green')
  const [speed, setSpeed] = useState<RemoteSpeed | null>(null)
  const [changing, setChanging] = useState(false)
  const [pendingModel, setPendingModel] = useState(false)
  const modelsRead = useRef(0)
  const [models, setModels] = useState<RemoteModel[]>([])
  const [favorites, setFavorites] = useState<Pick<RemoteModel, 'provider' | 'id'>[]>([])
  const [currentModel, setCurrentModel] = useState<RemoteModel | null>(null)
  const [thinkingLevel, setThinkingLevel] = useState('')
  const [thinkingLevels, setThinkingLevels] = useState<string[]>([])
  const [previewArtifact, setPreviewArtifact] = useState<RemoteArtifact | null>(null)
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)
  // 会话菜单：顶栏「更多」和侧栏长按共用；full 时带上概览、分支等只对当前会话有意义的项
  const [menu, setMenu] = useState<{ id: string; full: boolean; at?: Element } | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null)
  const [compacting, setCompacting] = useState<string | null>(null)

  useEffect(() => { setDetail(null) }, [client, activeSessionId, panelTab])
  const activeSessionRef = useRef<string | null>(activeSessionId)
  activeSessionRef.current = activeSessionId

  useEffect(() => {
    // 折叠展开、旋转、分屏、台前调度都会改窗口大小：跨过手机布局的边界时自动收起或打开侧栏，
    // 进入书本姿态时侧栏常驻在左屏
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia(BOOK_POSTURE_MQ) : null
    const tabletopMq = typeof window.matchMedia === 'function' ? window.matchMedia(TABLETOP_MQ) : null
    const coarseMq = typeof window.matchMedia === 'function' ? window.matchMedia(COARSE_MQ) : null
    let size = { w: window.innerWidth, h: window.innerHeight }
    const onResize = (): void => {
      const w = window.innerWidth
      // 键盘弹起只会变矮、宽度不变：沿用弹起前的高度，不然矮屏会被当成横屏
      const typing = w === size.w && !!document.activeElement?.matches('input, textarea')
      const h = typing ? Math.max(window.innerHeight, size.h) : window.innerHeight
      // iOS 套壳里键盘弹起不会自己滚，正在填的那格可能被挡住
      if (typing && window.innerHeight < size.h) document.activeElement?.scrollIntoView({ block: 'nearest' })
      size = { w, h }
      const book = mq?.matches === true
      const tabletop = tabletopMq?.matches === true
      const isCoarse = coarseMq?.matches === true
      const nextNarrow = computeNarrow(w, h, book, tabletop || (manualHalfFoldRef.current && halfFoldScreen(w, h, isCoarse)))
      if (narrowRef.current !== nextNarrow) {
        setSidebarOpen(!nextNarrow || !(activeSessionRef.current || composingRef.current))
      } else if (book) {
        setSidebarOpen(true)
      }
      narrowRef.current = nextNarrow
      setVw(w)
      setVh(h)
      setBookPosture(book)
      setSegTabletop(tabletop)
      setCoarse(isCoarse)
    }
    window.addEventListener('resize', onResize)
    mq?.addEventListener?.('change', onResize)
    tabletopMq?.addEventListener?.('change', onResize)
    coarseMq?.addEventListener?.('change', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      mq?.removeEventListener?.('change', onResize)
      tabletopMq?.removeEventListener?.('change', onResize)
      coarseMq?.removeEventListener?.('change', onResize)
    }
  }, [])

  // 每次进入书本姿态，左栏先对齐折痕
  useEffect(() => {
    if (bookPosture) setBookDetached(false)
  }, [bookPosture])

  useEffect(() => {
    applyThemePref(theme)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (): void => { if (theme === 'system') applyThemePref('system') }
    mq.addEventListener?.('change', onChange)
    return () => mq.removeEventListener?.('change', onChange)
  }, [theme])

  useEffect(() => {
    const sw = navigator.serviceWorker
    const report = (): void => sw?.controller?.postMessage({ type: 'inkstone:active-device', deviceId: connection?.deviceId })
    void registerServiceWorker()
    report()
    sw?.addEventListener?.('controllerchange', report)
    document.addEventListener('visibilitychange', report)
    const onSwMessage = (ev: MessageEvent): void => {
      const data = ev.data as { type?: string; sessionId?: string; deviceId?: string } | null
      if (data?.type === 'inkstone:which-device') report()
      if (data?.type !== 'inkstone:open-session' || desktopComputers) return
      const target = data.deviceId ? connections.find(c => c.deviceId === data.deviceId) : connections.length === 1 ? connections[0] : null
      if (!target) return
      pairing.current.activeId = target.id
      setActiveId(target.id)
      saveActiveConnectionId(target.id)
      setPanelTab(null)
      setAddingPair(false)
      setComposing(null)
      setActiveSessionId(data.sessionId || null)
      if (narrowRef.current) setSidebarOpen(!data.sessionId)
    }
    navigator.serviceWorker?.addEventListener?.('message', onSwMessage)
    return () => {
      sw?.removeEventListener?.('message', onSwMessage)
      sw?.removeEventListener?.('controllerchange', report)
      document.removeEventListener('visibilitychange', report)
    }
  }, [connections, connection, desktopComputers])

  const refresh = useMemo(() => new RemoteRefresh(), [client])
  const activeClient = useRef(client)
  activeClient.current = client
  const questionVersion = useRef(0)
  const refreshQuestions = useCallback((c: RemoteClient) => {
    const version = ++questionVersion.current
    void c.questions().then((q) => {
      if (activeClient.current === c && questionVersion.current === version) {
        setQuestions(q.questions ?? [])
        void dismissRemoteNotices(c.connection.deviceId, { questions: new Set(q.questions.map(item => item.id)) })
      }
    }, () => undefined)
  }, [])

  const lastModel = useRef<RemoteModel | null>(null)
  // 新任务还没有会话，选的模型、档位和速度先记在这里，发送时再设到新会话上；没动过就是空的，沿用电脑的默认
  const draftChoice = useRef<{ model: RemoteModel; thinking?: string; speed?: RemoteSpeed['value'] } | null>(null)
  const loadModels = useCallback(async (c: RemoteClient, sid: string | null): Promise<void> => {
    const read = ++modelsRead.current
    try {
      const res = await c.models(sid)
      if (read !== modelsRead.current || activeClient.current !== c || activeSessionRef.current !== sid) return
      const entries = (res.models ?? []).map(model => {
        const accountBadge = res.accountBadges?.[model.provider]
        return accountBadge ? { ...model, accountBadge } : model
      })
      setModels(sortByProviderThenNewest(entries, res.providerOrder ?? []))
      setFavorites(res.favorites ?? [])
      if (sid === null && draftChoice.current) return
      setSpeed(res.speed ?? null)
      setPendingModel(!!res.pending)
      lastModel.current = res.current ?? null
      setCurrentModel(lastModel.current)
      setThinkingLevel(res.thinking?.level ?? '')
      setThinkingLevels(res.thinking?.levels ?? [])
    } catch (err) {
      // 旧版电脑端不认新任务的查询，这时照旧不显示这几项
      if (sid !== null && read === modelsRead.current && activeClient.current === c && activeSessionRef.current === sid) setErrorBanner(err instanceof Error ? err.message : String(err))
    }
  }, [])

  const dropUnread = useCallback((id: string): void => setUnread((old) => {
    if (!old.has(id)) return old
    const next = new Set(old)
    next.delete(id)
    return next
  }), [])

  const applyDataEvent = useCallback((event: RemoteEventEnvelope, historyReplay = false): void => {
    const sid = eventSessionId(event)
    const isCurrent = !sid || sid === activeSessionRef.current
    const p = event.payload as Record<string, unknown>

    switch (event.channel) {
      case 'codex-badges-changed':
        if (activeClient.current) void loadModels(activeClient.current, activeSessionRef.current)
        break
      case 'status':
        if (sid && isCurrent && p?.key === PROMPT_SUGGESTION_STATUS_KEY) setSuggestion(typeof p.text === 'string' ? p.text : undefined)
        break
      case 'msg-add': {
        if (!isCurrent || !p) break
        const msg = p as unknown as HistoryMessage
        setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]))
        break
      }
      case 'msg-update': {
        if (!isCurrent || !p || typeof p.id !== 'string') break
        const patch = (p.patch ?? {}) as Record<string, unknown>
        setMessages((prev) => prev.map((m) => {
          if (m.id !== p.id) return m
          const next = { ...m }
          if (typeof patch.textDelta === 'string') next.text = `${next.text ?? ''}${patch.textDelta}`
          else if (typeof patch.text === 'string') next.text = patch.text
          if (typeof patch.thinkingDelta === 'string') next.thinking = `${next.thinking ?? ''}${patch.thinkingDelta}`
          else if (typeof patch.thinking === 'string') next.thinking = patch.thinking
          if (typeof patch.isError === 'boolean') next.isError = patch.isError
          if ('error' in patch) next.error = typeof patch.error === 'string' ? patch.error : undefined
          if (typeof patch.elapsedMs === 'number') next.elapsedMs = patch.elapsedMs
          if (typeof patch.model === 'string') next.model = patch.model
          if (typeof patch.errorMessage === 'string') next.errorMessage = patch.errorMessage
          if (Array.isArray(patch.artifacts)) next.artifacts = patch.artifacts as RemoteArtifact[]
          return next
        }))
        break
      }
      case 'tool': {
        if (!isCurrent || !p || typeof p.msgId !== 'string' || !p.call) break
        const call = p.call as HistoryToolCall
        const delta = typeof p.outputDelta === 'string' ? p.outputDelta : undefined
        setMessages((prev) => prev.map((m) => (m.id === p.msgId ? { ...m, toolCalls: mergeToolCall(m.toolCalls, call, delta) } : m)))
        break
      }
      case 'state': {
        if (!isCurrent || !p) break
        const nextState = p as unknown as RemoteSessionState
        setSessionState(nextState)
        setPendingModel(!!nextState.pendingModelChange)
        const model = nextState.model
        if (model) {
          const previous = lastModel.current
          lastModel.current = model
          setCurrentModel(model)
          if (previous?.id !== model.id || previous.provider !== model.provider || previous.ultrafastSupported !== model.ultrafastSupported) {
            setSpeed(null)
            const c = activeClient.current
            const id = activeSessionRef.current
            if (c && id) void loadModels(c, id)
          }
        }
        if (typeof nextState.thinkingLevel === 'string') setThinkingLevel(nextState.thinkingLevel)
        if (Array.isArray(nextState.availableThinkingLevels)) setThinkingLevels(nextState.availableThinkingLevels)
        break
      }
      case 'queue': {
        if (!isCurrent) break
        setQueue((p as unknown as RemoteQueue) ?? null)
        break
      }
      case 'todos': {
        if (sid && isCurrent && Array.isArray(event.payload)) setTodos(event.payload as SessionTodo[])
        break
      }
      case 'runners': {
        const nextRunners = Array.isArray(p) ? (p as RunnerItem[]) : (p && Array.isArray(p.runners) ? (p.runners as RunnerItem[]) : null)
        if (!nextRunners) break
        const exited = newlyExitedSessions(runnersRef.current, nextRunners)
        runnersRef.current = nextRunners
        setRunners(nextRunners)
        // pi 异常退出时不会发 turn-settled，新进入 exited/failed 的会话照样标未读
        if (tracksUnread.current && exited.length) {
          setUnread((old) => {
            if (exited.every((id) => old.has(id))) return old
            const next = new Set(old)
            for (const id of exited) next.add(id)
            return next
          })
        }
        break
      }
      case 'session-seen': {
        const seen = eventSessionId(event)
        if (!seen) break
        if (seen === activeSessionRef.current) setHistory(previous => previous.unreadRunIds?.length ? { ...previous, unreadRunIds: [] } : previous)
        // 历史重放只清旧历史带回的 unreadRunIds，不能再动列表未读，否则会清掉之后新到的未读
        if (!historyReplay) dropUnread(seen)
        break
      }
      case 'turn-settled': {
        const ended = eventSessionId(event)
        if (!ended || !tracksUnread.current || !isTurnCompletionEvent(p as { reason?: string } | null)) break
        if (p?.outcome === 'stopped') dropUnread(ended)
        else setUnread((old) => old.has(ended) ? old : new Set(old).add(ended))
        break
      }
      case 'session-title': {
        const targetId = sid ?? (typeof p?.sessionId === 'string' ? p.sessionId : undefined)
        const title = typeof p?.title === 'string' ? p.title : ''
        if (targetId && title) setSessions((prev) => prev.map((s) => (s.id === targetId ? { ...s, title } : s)))
        break
      }
    }
  }, [loadModels, dropUnread])

  const changeControl = async (change: (c: RemoteClient, sid: string) => Promise<unknown>): Promise<void> => {
    if (!client || !activeSessionId || changing) return
    const current = () => activeClient.current === client && activeSessionRef.current === activeSessionId
    setChanging(true)
    setErrorBanner('')
    try {
      await change(client, activeSessionId)
    } catch (err) {
      if (current()) setErrorBanner(err instanceof Error ? err.message : String(err))
    } finally {
      if (current()) await loadModels(client, activeSessionId)
      if (current()) setChanging(false)
    }
  }

  // 用量圆环和改动卡片，读不到就不显示，不打扰用户
  const loadChanges = useCallback((c: RemoteClient, sid: string): void => {
    void c.insight(sid).then((res) => {
      if (activeClient.current !== c || activeSessionRef.current !== sid) return
      setChanges(res.changes)
      setContext(res.stats?.context)
    }, () => undefined)
  }, [])

  /** 子 Agent 每动一步都有事件：合并成最多 1.5 秒读一次，读的途中又有变化就再读一遍 */
  const helpersRead = useRef({ busy: false, dirty: false })
  const loadHelpers = useCallback(async (): Promise<void> => {
    const state = helpersRead.current
    state.dirty = true
    if (state.busy) return
    state.busy = true
    try {
      while (state.dirty) {
        state.dirty = false
        const c = activeClient.current
        const sid = activeSessionRef.current
        if (!c || !sid) return
        const [runs, jobs] = await Promise.all([c.subagents(sid), c.jobs(sid)])
        if (activeClient.current === c && activeSessionRef.current === sid) setHelpers({
          agents: runs.runs.filter((run) => run.status === 'running' || run.status === 'starting').length,
          jobs: (jobs.jobs ?? []).filter((job) => job.live).length
        })
        await new Promise((done) => setTimeout(done, LATE_MS))
      }
    } catch {
      // 断线时读不到，重连后读历史会再来一次
    } finally {
      state.busy = false
    }
  }, [])

  const loadHistory = useCallback(async (c: RemoteClient, sid: string, signalOnly = false): Promise<void> => {
    const finish = refresh.beginHistory(sid)
    if (!signalOnly) setHistory(prev => prev.readError ? { ...prev, readError: undefined } : prev)
    try {
      const page = await readForSync(() => c.history(sid, signalOnly ? 8 : 150), () => activeClient.current === c && activeSessionRef.current === sid)
      const events = finish(page.messageSeq)
      if (!events || activeClient.current !== c || activeSessionRef.current !== sid) return
      refresh.recordRead(true)
      setHistory(previous => ({
        ...mergeHistoryTail(previous.cached && !signalOnly ? { messages: [] } : previous, page, refresh.ledger),
        loaded: true, readError: undefined, unreadRunIds: page.unreadRunIds, owner: JSON.stringify([c.connection.id, sid])
      }))
      if (!signalOnly) c.reading.save(sid, page.messages)
      setSessionState(page.state ?? null)
      setQueue(page.queue ?? null)
      setSuggestion(page.suggestion)
      setSuggestionInk(page.suggestionInk ?? 'green')
      setTodos(page.plan && !page.plan.stale ? page.plan.todos : [])
      events.forEach(event => applyDataEvent(event, true))
      if (!signalOnly) {
        setErrorBanner('')
        void loadModels(c, sid)
        loadChanges(c, sid)
        void loadHelpers()
      }
    } catch (err) {
      if (finish() && activeClient.current === c && activeSessionRef.current === sid) {
        if (signalOnly) refresh.recordRead(false)
        const readError = (err instanceof Error ? err.message : String(err)) || '读取会话失败'
        setHistory(previous => ({ ...previous, readError }))
      }
    }
  }, [loadModels, loadChanges, loadHelpers, refresh, applyDataEvent])

  /** 刚连上时电脑会把积压的事件整段重放，一轮结束的事件可能连着来几十条：读着的时候只记一笔，读完再补一次 */
  const settledRead = useRef<{ sid: string; again: boolean } | null>(null)
  const readSettled = useCallback(async (c: RemoteClient, sid: string): Promise<void> => {
    if (settledRead.current?.sid === sid) {
      settledRead.current.again = true
      return
    }
    const mine: { sid: string; again: boolean } = { sid, again: true }
    settledRead.current = mine
    while (mine.again && settledRead.current === mine && activeClient.current === c && activeSessionRef.current === sid) {
      mine.again = false
      await loadHistory(c, sid)
    }
    if (settledRead.current === mine) settledRead.current = null
  }, [loadHistory])

  const loadSnapshot = useCallback(async (c: RemoteClient, preferredSession?: string | null): Promise<void> => {
    const finish = refresh.beginSnapshot()
    const selected = activeSessionRef.current
    const version = questionVersion.current
    try {
      const snap = await readForSync(() => c.snapshot(), () => activeClient.current === c)
      const events = finish()
      if (!events || activeClient.current !== c) return
      setSessions(snap.sessions ?? [])
      setSnapshotRead(true)
      tracksUnread.current = !!snap.unreadSessions
      setUnread(new Set(snap.unreadSessions))
      c.reading.saveIndex(snap.sessions ?? [])
      setProjects(snap.projects ?? [])
      const snapRunners = snap.runners ?? []
      runnersRef.current = snapRunners
      setRunners(snapRunners)
      events.forEach(event => applyDataEvent(event))
      if (version === questionVersion.current) {
        if (snap.questions) {
          // 断线前发出的列表请求可能在新快照之后才返回。
          questionVersion.current++
          setQuestions(snap.questions)
          void dismissRemoteNotices(c.connection.deviceId, { questions: new Set(snap.questions.map(item => item.id)) })
        } else refreshQuestions(c)
      }
      if (selected !== activeSessionRef.current || (composingRef.current && !preferredSession)) return
      // 列表里没有不等于删了：刚新建还没发过消息的、排在列表上限之外的都不在里面。确认读不到才换走
      const gone = !!selected && !preferredSession && !snap.sessions.some(s => s.id === selected) &&
        await c.history(selected, 1).then(() => false, err => err instanceof RemoteHttpError && err.status === 404)
      if (activeClient.current !== c || selected !== activeSessionRef.current || (composingRef.current && !preferredSession)) return

      const target = preferredSession
        ?? (gone ? null : selected)
        ?? snap.activeSessionId
        ?? snap.sessions?.[0]?.id
        ?? null
      if (target !== activeSessionRef.current) setActiveSessionId(target)
      else if (target) void loadHistory(c, target)
      setErrorBanner('')
    } catch (err) {
      if (finish() && activeClient.current === c) setErrorBanner(err instanceof Error ? err.message : String(err))
    }
  }, [loadHistory, refresh, applyDataEvent, refreshQuestions])

  const confirmSend = useMemo(() => !client || streamState !== 'open' ? undefined : async (intent: SendIntent) => {
    const state = await client.confirmSend(intent)
    if (state === 'accepted' && activeClient.current === client && activeSessionRef.current === intent.sessionId) {
      void loadSnapshot(client)
    }
    return state
  }, [client, streamState, loadSnapshot])

  useLayoutEffect(() => {
    setQuestions([])
    runnersRef.current = []
    setRunners([])
    setSessions(client?.reading.index() ?? [])
    setProjects([])
    setUnread(new Set())
    setSnapshotRead(false)
  }, [client])

  const onSeen = useCallback((): void => { if (activeSessionId) dropUnread(activeSessionId) }, [activeSessionId, dropUnread])

  const pendingRead = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useLayoutEffect(() => {
    const saved = client && activeSessionId ? client.reading.open(activeSessionId) : []
    setHistory({ messages: saved, cached: saved.length > 0, owner: JSON.stringify([client?.connection.id, activeSessionId]) })
    setSessionState(null)
    setQueue(null)
    setSuggestion(undefined)
    setTodos([])
    setChanges(null)
    setContext(undefined)
    setShowChanges(false)
    setHelpers({ agents: 0, jobs: 0 })
    setChanging(false)
    setSpeed(null)
    setPendingModel(false)
    setModels([])
    setFavorites([])
    lastModel.current = null
    setCurrentModel(null)
    setThinkingLevel('')
    setThinkingLevels([])
    setPreviewArtifact(null)
    setLightboxUrl(null)
    if (client && activeSessionId) void loadHistory(client, activeSessionId)
    return () => {
      clearTimeout(pendingRead.current)
      pendingRead.current = undefined
    }
  }, [client, activeSessionId, loadHistory])

  const drafting = composing !== null && activeSessionId === null
  useEffect(() => {
    draftChoice.current = null
    if (client && snapshotRead && drafting) void loadModels(client, null)
  }, [client, snapshotRead, drafting, loadModels])

  const chooseDraftModel = (model: RemoteModel): void => {
    modelsRead.current++
    const levels = model.draftThinking?.levels ?? []
    const kept = draftChoice.current?.thinking
    const thinking = kept && levels.length ? clampThinkingLevel(kept, levels) : undefined
    draftChoice.current = { model, thinking, speed: model.draftSpeed?.value }
    setCurrentModel(model)
    setSpeed(model.draftSpeed ?? null)
    setThinkingLevel(thinking ?? model.draftThinking?.level ?? '')
    setThinkingLevels(levels)
  }
  const changeDraft = (change: { thinking?: string; speed?: RemoteSpeed['value'] }): void => {
    const base = draftChoice.current ?? (currentModel ? { model: currentModel, speed: speed?.value } : null)
    if (!base) return
    modelsRead.current++
    draftChoice.current = { ...base, ...change }
    if (change.thinking) setThinkingLevel(change.thinking)
    const value = change.speed
    if (value) setSpeed(old => old && { ...old, value })
  }

  const applyEvent = useCallback((event: RemoteEventEnvelope): void => {
    const sid = eventSessionId(event) ?? (event.channel === 'todos' ? null : activeSessionRef.current)
    if (!refresh.accept(event, sid, scope => {
      if (scope === 'sessions') {
        if (client) void loadSnapshot(client)
        return
      }
      if (!client || !sid || sid !== activeSessionRef.current || pendingRead.current !== undefined) return
      // Coalesce bursts without superseding an in-flight read on every streamed token.
      const read = (): void => {
        pendingRead.current = undefined
        if (activeClient.current !== client || activeSessionRef.current !== sid) return
        if (refresh.reading(sid)) pendingRead.current = setTimeout(read, refresh.readDelay)
        else void loadHistory(client, sid, true)
      }
      pendingRead.current = setTimeout(read, refresh.readDelay)
    })) return
    switch (event.channel) {
      case 'approval':
      case 'ui-request':
      case 'approval-close':
      case 'ui-resolved':
      case 'ui-deadline':
        if (client) refreshQuestions(client)
        break
      case 'session-seen': {
        const seen = eventSessionId(event)
        if (client && seen) void dismissRemoteNotices(client.connection.deviceId, { sessionId: seen })
        applyDataEvent(event)
        break
      }
      case 'turn-settled':
      case 'agent-error': {
        if (client && sid && sid === activeSessionRef.current) void readSettled(client, sid)
        // agent-error 之后还可能自动重试，只有 turn-settled 才结算未读状态
        if (event.channel === 'turn-settled') applyDataEvent(event)
        break
      }
      case 'subagent':
      case 'terminal-jobs':
        if (event.channel === 'subagent' && sid === activeSessionRef.current) detailSignal.current?.()
        if (sid && sid === activeSessionRef.current) void loadHelpers()
        break
      default:
        applyDataEvent(event)
    }
  }, [client, loadHistory, loadSnapshot, readSettled, loadHelpers, refresh, applyDataEvent, refreshQuestions])

  useEffect(() => {
    if (!connection || !client) return undefined
    setUnauthorized(false)
    setErrorBanner('')
    void loadSnapshot(client)
    let reconnecting = false
    const stream = new RemoteEventStream(connection, {
      isActive: () => document.visibilityState === 'visible' && runnersRef.current.some(isRunnerBusy),
      onEvent: applyEvent,
      onResync: () => {
        refresh.reset()
        void loadSnapshot(client)
      },
      onState: (state) => {
        setStreamState(state)
        if (state === 'reconnecting') reconnecting = true
        if (state === 'open') {
          setUnauthorized(false)
          if (reconnecting) void loadSnapshot(client)
          reconnecting = false
        }
      },
      onUnauthorized: () => {
        if (activeClient.current !== client) return
        refresh.reset()
        questionVersion.current++
        client.reading.clear()
        setHistory({ messages: [] })
        setSessions([])
        setQuestions([])
        setUnauthorized(true)
      }
    })
    stream.start()
    let lastWake = -Infinity
    const onVisible = (): void => {
      if (document.visibilityState !== 'visible') {
        lastWake = -Infinity
        return
      }
      // 从页面缓存回来时 resume、visibilitychange 和 pageshow 可能连着到。
      const now = Date.now()
      if (now >= lastWake && now - lastWake < 250) return
      lastWake = now
      stream.wake()
      void loadSnapshot(client)
    }
    const onPageShow = (event: PageTransitionEvent): void => { if (event.persisted) onVisible() }
    const network = (navigator as Navigator & { connection?: EventTarget }).connection
    const onNetwork = (): void => stream.networkChanged()
    window.addEventListener('pageshow', onPageShow)
    document.addEventListener('resume', onVisible)
    window.addEventListener('online', onNetwork)
    network?.addEventListener?.('change', onNetwork)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('pageshow', onPageShow)
      document.removeEventListener('resume', onVisible)
      window.removeEventListener('online', onNetwork)
      network?.removeEventListener?.('change', onNetwork)
      document.removeEventListener('visibilitychange', onVisible)
      stream.stop()
      refresh.reset()
    }
  }, [connection, client, applyEvent, loadSnapshot, refresh])

  const startDrag = (side: 'left' | 'right') => (e: PointerEvent<HTMLDivElement>): void => {
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(side)
    const onMove = (ev: globalThis.PointerEvent): void => {
      const total = window.innerWidth
      if (side === 'left') {
        const max = Math.min(Math.floor(total * 0.65), total - minChatW - (panelBeside ? effectivePanelW : 0))
        const next = Math.max(SIDE_MIN_W, Math.min(max, Math.round(ev.clientX)))
        // 靠近屏幕正中就吸附成对半
        setSideWidth(!bookPosture && Math.abs(next - total / 2) < 24 ? Math.round(total / 2) : next)
        // 拖回折痕附近就重新吸附到折痕
        if (bookPosture) setBookDetached(Math.abs(next - creaseX()) >= 24)
      } else {
        const max = Math.min(Math.floor(total * 0.75), total - minChatW - (sideBeside ? effectiveSideW : 0))
        const next = Math.max(PANEL_MIN_W, Math.min(max, Math.round(total - ev.clientX)))
        setPanelWidth(next)
        setPanelSize(Math.abs(next - total / 2) < 24 ? 'half' : 'normal')
      }
    }
    const onUp = (ev: globalThis.PointerEvent): void => {
      setDragging(null)
      const total = window.innerWidth
      if (side === 'left') savePaneWidths({ side: Math.max(SIDE_MIN_W, Math.min(Math.floor(total * 0.65), total - minChatW - (panelBeside ? effectivePanelW : 0), Math.round(ev.clientX))) })
      else savePaneWidths({ panel: Math.max(PANEL_MIN_W, Math.min(Math.floor(total * 0.75), total - minChatW - (sideBeside ? effectiveSideW : 0), Math.round(total - ev.clientX))) })
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  // 双击分隔条：书本姿态回到折痕，否则回到默认宽度
  const resetPane = (side: 'left' | 'right') => (): void => {
    if (side === 'left') {
      if (bookPosture) {
        setBookDetached(false)
        return
      }
      setSideWidth(SIDE_DEFAULT_W)
      savePaneWidths({ side: SIDE_DEFAULT_W })
    } else {
      setPanelSize('normal')
      setPanelWidth(PANEL_DEFAULT_W)
      savePaneWidths({ panel: PANEL_DEFAULT_W })
    }
  }

  // 侧栏、会话、右栏三列放不下（会话 < MIN_CHAT_W）时，打开侧栏就先关掉右栏
  const toggleSidebar = (): void => {
    const opening = !sidebarOpen
    setSidebarOpen(opening)
    if (opening && !narrow && !bookPosture && panelTab && panelSize !== 'max' && vw - SIDE_MIN_W - PANEL_MIN_W < MIN_CHAT_W) setPanelTab(null)
  }

  const toggleRightHalf = (): void => {
    if (narrow) {
      if (panelSize === 'half') {
        setPanelSize('max')
      } else {
        setPanelSize('half')
        setMobilePanelPct(50)
      }
      return
    }
    if (panelSize === 'half') {
      setPanelSize('normal')
      setPanelWidth(PANEL_DEFAULT_W)
    } else {
      setPanelSize('half')
      setPanelWidth(Math.max(320, Math.round(vw * 0.5)))
      if (sidebarOpen && vw < 1100) setSidebarOpen(false)
    }
  }

  const toggleRightMax = (): void => {
    setPanelSize((cur) => (cur === 'max' ? (narrow ? 'half' : 'normal') : 'max'))
  }

  const openPanel = (tab: SidePanelTab): void => {
    setShowChanges(false)
    setPanelTab(tab)
    if (narrow && panelSize === 'normal') {
      setPanelSize('half')
      setMobilePanelPct(50)
      return
    }
    // 书本姿态：右屏整块给右栏，左屏侧栏不动
    if (bookPosture) {
      setPanelSize('max')
      return
    }
    // 中等宽度（折叠屏内屏、iPad 竖屏分屏）放不下侧栏、会话、右栏三列时，先收起侧栏，给会话留出至少 MIN_CHAT_W
    if (!narrow && !bookPosture && sidebarOpen && vw - SIDE_MIN_W - PANEL_MIN_W < MIN_CHAT_W) setSidebarOpen(false)
  }

  const toggleHalfFold = (): void => {
    const next = !manualHalfFold
    manualHalfFoldRef.current = next
    setManualHalfFold(next)
    saveHalfFold(next)
    // 进出半折会切换侧栏是不是抽屉：跟窗口大小变化一样收起或打开侧栏
    const nextNarrow = computeNarrow(window.innerWidth, window.innerHeight, bookPosture, segTabletop || (next && halfFoldScreen(window.innerWidth, window.innerHeight, coarse)))
    if (narrowRef.current !== nextNarrow) {
      setSidebarOpen(!nextNarrow || !(activeSessionId || composing))
      narrowRef.current = nextNarrow
    }
  }

  const handlePaired = (conn: Connection): void => {
    const { connections } = pairing.current
    const next = [conn, ...connections.filter((c) => c.id !== conn.id && c.relay.hostKey !== conn.relay.hostKey)]
    for (const old of connections) {
      if (next.includes(old)) continue
      const replaced = new RemoteClient(old)
      replaced.reading.clear()
      replaced.outbox.clear()
    }
    pairing.current = { connections: next, activeId: conn.id }
    setConnections(next)
    saveConnections(next)
    setActiveId(conn.id)
    saveActiveConnectionId(conn.id)
    setInitialPairing(null)
    setAddingPair(false)
    setComposing(null)
    setActiveSessionId(null)
    setSidebarOpen(true)
    // App 壳里开不了网页推送，配对后不拿一张只能点「知道了」的卡片打断
    if (!desktopBridge() && !isNativeApp()) setPushPrompt(true)
  }

  const handleSwitchConnection = (id: string): void => {
    pairing.current.activeId = id
    setActiveId(id)
    saveActiveConnectionId(id)
    const target = connections.find(c => c.id === id)
    setComposing(null)
    if (narrow) setSidebarOpen(true)
    setActiveSessionId(target ? new RemoteClient(target).reading.last() ?? null : null)
    setHistory({ messages: [] })
    setSessions([])
    setQuestions([])
  }

  const handleUnpair = async (): Promise<void> => {
    if (!connection || !client) return
    const desktop = desktopBridge()
    // 主程序那边负责通知对方吊销、删记录和 SSH 别名
    if (desktop) await desktop.forget(connection.id).catch(() => undefined)
    else {
      // 吊销后凭据失效就退不了订了，所以先退；本机浏览器的订阅也一并取消
      await disableWebPush(client).catch(() => undefined)
      await client.revokeSelf().catch(() => undefined)
    }
    const latest = pairing.current
    if (!latest.connections.includes(connection)) return
    client.outbox.clear()
    client.reading.clear()
    RelayTunnel.for(connection.relay).close()
    const next = latest.connections.filter((c) => c !== connection)
    pairing.current.connections = next
    setConnections(next)
    if (!desktop) saveConnections(next)
    if (latest.activeId !== connection.id) return
    const nextId = next[0]?.id ?? null
    pairing.current.activeId = nextId
    setActiveId(nextId)
    saveActiveConnectionId(nextId)
    setPanelTab(null)
    setActiveSessionId(null)
  }

  const handleThemeChange = (pref: ThemePref): void => {
    setTheme(pref)
    saveThemePref(pref)
  }

  const handleSidebarLayoutChange = (next: SidebarLayoutPref): void => {
    setSidebarLayout(next)
    saveSidebarLayout(next)
  }

  const atHome = narrow && sidebarOpen
  const panelBeside = Boolean(panelTab) && panelSize !== 'max' && !narrow
  const sideBeside = sidebarOpen && !narrow
  const minChatW = sideBeside && panelBeside ? MIN_CHAT_W : MIN_CHAT_TWO_W

  // 窗口变窄（转竖屏、分屏）后三列连最小宽度都放不下：收起侧栏，会话和右栏留着
  useEffect(() => {
    if (sideBeside && panelBeside && !bookPosture && vw - SIDE_MIN_W - PANEL_MIN_W < MIN_CHAT_W) setSidebarOpen(false)
    // 只在窗口尺寸变化时检查；用户自己打开侧栏走 toggleSidebar
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vw, vh])

  /** 取消新任务：宽屏右边不能空着，回到刚才的会话；手机回首页 */
  const cancelNew = (): void => {
    if (!composing) return
    setComposing(null)
    if (!narrow && composing.before) setActiveSessionId(composing.before)
  }
  const leaveChat = (): void => { cancelNew(); setSidebarOpen(true) }

  // 手机返回键：先关大图预览，再关盖在会话上的右栏（产物预览是右栏的一页），再从会话回首页，都没有才退出 App。并排显示的栏不算盖住
  const beside = showChanges && !narrow && activeSessionId !== null
  const shellShown = Boolean(connection) && !initialPairing && !addingPair
  useOverlayBack([
    { open: shellShown && lightboxUrl !== null, close: () => setLightboxUrl(null) },
    { open: shellShown && !!detail, close: () => setDetail(null) },
    { open: shellShown && beside, close: () => setShowChanges(false) },
    { open: shellShown && (panelTab === 'host' || (atHome && panelTab === 'usage')), close: () => setPanelTab('settings') },
    { open: shellShown && panelTab !== null && (narrow || panelSize === 'max' || panelTab === 'activity'), close: () => { setPanelTab(null); setPanelSize('normal') } },
    { open: shellShown && narrow && !sidebarOpen, close: () => leaveChat() }
  ])

  // 这条之后不能再调用任何 Hook：配对页提前返回，配对成功后同一个组件多渲染出的 Hook 会让 React 报错白屏（#310）
  // 装到主屏后状态栏跟着当前这一页的底色走：列表是桌面，会话是纸
  useEffect(() => {
    const page = narrow && !atHome ? mainRef.current : null
    const color = getComputedStyle(page ?? document.body).backgroundColor
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute('content', color)
  }, [narrow, atHome, theme, connection])

  if (!connection || initialPairing || addingPair) {
    return (
      <PairView
        initialPairing={initialPairing}
        hasExisting={connections.length > 0}
        onCancel={connections.length > 0 ? () => { setInitialPairing(null); setAddingPair(false) } : undefined}
        onPaired={handlePaired}
      />
    )
  }

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null
  const quotaWait = composing ? undefined : activeSession?.quotaResume
  const activeProjectName =
    (activeSession?.projectId ? projects.find((p) => p.id === activeSession.projectId)?.name : undefined)
    ?? activeSession?.cwdName
    ?? sessionState?.cwdName
    ?? ''
  const activeRunner = runners.find((r) => r.sessionId === activeSessionId && isRunnerBusy(r))
  const isRunning = Boolean(activeRunner || sessionState?.isStreaming || sessionState?.isAgentRunning || sessionState?.isCompacting)
  const visibleQuestions = questions.filter((q) => !q.sessionId || q.sessionId === activeSessionId)
  const lastMessage = messages.at(-1)
  const hint = suggestion && lastMessage ? visibleSuggestion({
    suggestion, lastUser: messages.findLast(m => m.role === 'user')?.text, dismissed: null, enabled: !cached && !composing,
    running: isRunning, answering: visibleQuestions.length > 0, value: '', attachmentCount: 0
  }) : null
  const isPair = !!hint?.startsWith('pair:')
  const pair = isPair && lastMessage?.role === 'assistant' ? replyPair(hint!, lastMessage.text) : null
  const otherSessionQuestions = questions.filter((q) => q.sessionId && q.sessionId !== activeSessionId)
  // 宽度都按"会话至少留 minChatW"夹住：右栏开着时侧栏让出右栏最小宽度，右栏再扣掉侧栏实际宽度。
  // 窗口变小或旋转后存下来的宽度不变，这里每次渲染重新算，所以换方向后会自动收回
  const effectiveSideW = Math.max(SIDE_MIN_W, Math.min(sideWidth, vw - minChatW - (panelBeside ? PANEL_MIN_W : 0)))
  const panelWanted = panelSize === 'half' ? Math.max(300, Math.round(vw * 0.5)) : panelWidth
  const effectivePanelW = Math.max(PANEL_MIN_W, Math.min(panelWanted, vw - minChatW - (sideBeside ? effectiveSideW : 0)))

  const onLoadMore = async (): Promise<void> => {
    if (!client || !activeSessionId || !nextBefore || loadingMore) return
    setLoadingMore(true)
    try {
      const page = await readForSync(() => client.history(activeSessionId, 150, nextBefore),
        () => activeClient.current === client && activeSessionRef.current === activeSessionId)
      if (activeClient.current !== client || activeSessionRef.current !== activeSessionId) return
      setHistory(previous => previous.nextBefore !== nextBefore ? previous : {
        ...previous, messages: [...page.messages, ...previous.messages], hasMore: page.hasMore, nextBefore: page.nextBefore
      })
    } catch (err) {
      if (activeSessionRef.current === activeSessionId) showError(err)
    } finally {
      setLoadingMore(false)
    }
  }

  const locateOutlineEntry = async (targetId: string): Promise<boolean> => {
    if (!client || !activeSessionId) return false
    if (messages.some((m) => m.id === targetId)) {
      setJumpTarget({ id: targetId, seq: Date.now() })
      return true
    }
    if (loadingMore) return false
    setLoadingMore(true)
    try {
      let earlier: HistoryMessage[] = []
      let more = hasMore
      let cursor = nextBefore
      const seen = new Set<string>()
      while (more && !earlier.some((m) => m.id === targetId)) {
        if (!cursor || seen.has(cursor)) return false
        seen.add(cursor)
        const page = await client.history(activeSessionId, 150, cursor)
        if (activeClient.current !== client || activeSessionRef.current !== activeSessionId) return false
        earlier = [...page.messages, ...earlier]
        more = Boolean(page.hasMore)
        cursor = page.nextBefore
      }
      if (!earlier.some((m) => m.id === targetId)) return false
      setHistory(previous => previous.nextBefore !== nextBefore ? previous : {
        ...previous, messages: [...earlier, ...previous.messages], hasMore: more, nextBefore: cursor
      })
      setJumpTarget({ id: targetId, seq: Date.now() })
      return true
    } catch {
      return false
    } finally {
      setLoadingMore(false)
    }
  }

  const openSession = (id: string): void => {
    setComposing(null)
    setActiveSessionId(id)
    if (narrow) setSidebarOpen(false)
    if (client) void client.selectSession(id).catch(() => undefined)
  }

  const startNew = (projectId?: string): void => {
    // 点了「新任务」就是要打字。iOS 只在点击当下的同步代码里聚焦才弹键盘，所以先把输入框同步渲染出来
    flushSync(() => {
      setComposing({ projectId: projectId ?? composing?.projectId ?? activeSession?.projectId ?? projects[0]?.id, before: activeSessionId ?? composing?.before ?? null })
      setActiveSessionId(null)
      if (narrow) setSidebarOpen(false)
    })
    mainRef.current?.querySelector('textarea')?.focus({ preventScroll: true })
  }

  const onSend = async (text: string, images: RemoteImageInput[], mode: 'steer' | 'followUp' | undefined, onCreated: (id: string) => void): Promise<boolean | SendIntent> => {
    if (!client || cached || unauthorized) return false
    let targetId = activeSessionId
    try {
      if (!targetId) {
        const choice = draftChoice.current
        const created = await client.newSession(composing?.projectId)
        if (activeClient.current !== client || activeSessionRef.current !== activeSessionId) return false
        targetId = created.sessionId ?? null
        if (!targetId) throw new Error('没有可用的会话')
        if (choice) {
          // 换模型会重设档位，所以档位排在模型后面
          await client.setModel(targetId, choice.model)
          if (choice.thinking) await client.setThinking(targetId, choice.thinking)
          if (choice.speed) await client.setSpeed(targetId, choice.model, choice.speed)
          if (activeClient.current !== client || activeSessionRef.current !== activeSessionId) return false
        }
        onCreated(targetId)
        setComposing(null)
        setActiveSessionId(targetId)
      }
      await client.send(targetId, text, images, mode, activeRunner?.taskId)
      if (activeClient.current !== client) return false
      void loadSnapshot(client, activeSessionRef.current)
      return true
    } catch (err) {
      if (activeClient.current !== client) return false
      setErrorBanner(err instanceof Error ? err.message : String(err))
      return targetId ? client.outbox.latest(targetId, text, attachmentDigest(images)) ?? false : false
    }
  }

  const showError = (err: unknown): void => {
    if (activeClient.current === client) setErrorBanner(err instanceof Error ? err.message : String(err))
  }

  const setFlags = (id: string, flags: { pinned?: boolean; archived?: boolean; cancelQuotaResume?: number }): void => {
    if (client) void client.setSessionFlags(id, flags).then(() => loadSnapshot(client)).catch(showError)
  }

  const removeSession = (id: string): void => {
    if (client) void client.deleteSession(id).then(() => {
      client.reading.evict(id)
      client.reading.saveDraft(id)
      client.reading.saveIndex(sessions.filter(s => s.id !== id))
      if (activeClient.current !== client) return
      if (activeSessionRef.current === id) setActiveSessionId(null)
      return loadSnapshot(client)
    }).catch(showError)
  }

  const onCompact = async (id: string): Promise<void> => {
    if (!client || compacting) return
    setErrorBanner('')
    setCompacting(id)
    try {
      await client.compact(id)
      if (activeClient.current === client && activeSessionRef.current === id) void loadHistory(client, id)
    } catch (err) {
      showError(err)
    } finally {
      setCompacting(null)
    }
  }

  const menuActions = (id: string, full: boolean): SheetAction[] => {
    const session = sessions.find((s) => s.id === id)
    const running = runners.some((r) => r.sessionId === id && (isRunnerBusy(r) || (!isRunnerStopped(r) && r.waiting)))
    const title = session?.title || ''
    const list: SheetAction[] = []
    if (full && activeSessionId && (hasMore || messages.length > 0)) list.push({ key: 'outline', label: '会话大纲', icon: <ListTree size={18} />, onPress: () => setShowOutline(true) })
    if (full) list.push(
      { key: 'overview', label: '工作台', icon: <PanelRightIcon size={18} />, onPress: () => openPanel('overview') },
      { key: 'branches', label: 'Git 分支', icon: <BranchIcon size={18} />, onPress: () => openPanel('branches') }
    )
    if (session && !session.archivedAt) list.push(
      { key: 'rename', line: full, label: '重命名', icon: <PencilLine size={18} />, onPress: () => setRenaming({ id, title }) },
      { key: 'pin', label: session.pinned ? '取消置顶' : '置顶', icon: session.pinned ? <PinOff size={18} /> : <Pin size={18} />, onPress: () => setFlags(id, { pinned: !session.pinned }) },
      { key: 'compact', label: '压缩上下文', detail: running ? '任务完成后可用' : undefined, icon: <Minimize2 size={18} />, disabled: running || compacting !== null, onPress: () => void onCompact(id) },
      { key: 'archive', line: true, label: '归档', detail: running ? '任务完成后可用' : undefined, icon: <Archive size={18} />, disabled: running, onPress: () => setFlags(id, { archived: true }) }
    )
    if (session?.archivedAt) list.push(
      { key: 'restore', label: '取消归档', icon: <Undo2 size={18} />, onPress: () => setFlags(id, { archived: false }) },
      { key: 'delete', label: '删除会话', icon: <Trash2 size={18} />, danger: true, onPress: () => { if (window.confirm(`确定删除会话「${title || '未命名会话'}」吗？`)) removeSession(id) } }
    )
    if (full) list.push({ key: 'refresh', label: '刷新', icon: <RefreshIcon size={18} />, onPress: () => { if (client) void loadSnapshot(client) } })
    return list
  }

  const onAbort = async (): Promise<void> => {
    if (!client || !activeRunner) return
    setErrorBanner('')
    try {
      await client.abort(activeRunner.runId, activeRunner.taskId)
    } catch (err) {
      if (activeClient.current === client && activeSessionRef.current === activeSessionId) setErrorBanner(err instanceof Error ? err.message : String(err))
    }
  }

  const onApprove = async (q: RemotePendingQuestion, confirmed: boolean, scope?: 'session'): Promise<void> => {
    if (!client) return
    await settleQuestion(
      client.approve(q, confirmed, scope), () => activeClient.current === client,
      () => setQuestions(prev => prev.filter(item => item.id !== q.id)),
      () => refreshQuestions(client)
    )
  }

  const onProtected = async (q: RemotePendingQuestion, reply: import('@shared/remote-protocol').ProtectedReply): Promise<void> => {
    if (!client) return
    await settleQuestion(
      client.protectedAnswer(q, reply), () => activeClient.current === client,
      () => setQuestions(prev => prev.filter(item => item.id !== q.id)),
      () => refreshQuestions(client)
    )
  }

  const onAnswer = async (questionId: string, answer: RemoteAnswer): Promise<void> => {
    if (!client) return
    await settleQuestion(
      client.answer(questionId, answer), () => activeClient.current === client,
      () => setQuestions(prev => prev.filter(item => item.id !== questionId)),
      () => refreshQuestions(client)
    )
  }

  const answerQuestion = composerQuestion(visibleQuestions, chosenQuestion)
  const answerTarget = answerQuestion?.form?.length ? formTarget : answerQuestion
    ? {
      id: answerQuestion.id,
      placeholder: answerQuestion.placeholder || '回答上面的问题',
      onSubmit: async (text: string) => {
        setErrorBanner('')
        try {
          await onAnswer(answerQuestion.id, { value: text })
          return true
        } catch (err) {
          if (activeClient.current === client && activeSessionRef.current === activeSessionId) setErrorBanner(err instanceof Error ? err.message : String(err))
          return false
        }
      }
    }
    : null

  // 顶栏右侧的按钮：竖屏放顶栏，横屏触屏放右侧竖栏
  // 触屏上别的会话有事等着时，左边列表第一组或下面那条横幅已经说了，顶栏让给标题
  const listShown = touchSide && sidebarOpen && !beside
  const pillCount = railMode ? otherSessionQuestions.length : coarse || narrow || beside ? 0 : questions.length
  const headButton = railMode ? 'v3w-icon-btn' : 'rw-round'
  const headActions = (
    <>
      {pillCount > 0 ? (
        <button
          type="button"
          className="v3w-ask-pill"
          title="跳转到待确认会话"
          onClick={() => {
            const next = otherSessionQuestions[0] ?? visibleQuestions[0]
            if (next?.sessionId && next.sessionId !== activeSessionId) openSession(next.sessionId)
          }}
        >
          <span className="v3w-dot ask" />
          {pillCount}
        </button>
      ) : null}
      {canHalfFold ? (
        <button
          type="button"
          className={railMode && manualHalfFold ? 'v3w-icon-btn active' : headButton}
          title={manualHalfFold ? '退出半折模式' : '半折模式：上面看消息，下面输入'}
          aria-pressed={manualHalfFold}
          onClick={toggleHalfFold}
          data-testid="remote-halffold-toggle"
        >
          <HalfFoldIcon size={16} />
        </button>
      ) : null}
      {composing ? null : (
        <>
          {client ? <UsageRing key={activeSessionId} client={client} context={context} /> : null}
          <button type="button" className={headButton} title="更多" aria-label="更多" aria-haspopup="dialog" onClick={(event) => setMenu({ id: activeSessionId ?? '', full: true, at: event.currentTarget })} data-testid="remote-more">
            <EllipsisVertical size={18} />
          </button>
        </>
      )}
    </>
  )

  const banner = (
    <>
      {unauthorized ? (
        <div className="v3w-banner error">
          <span>这台设备的配对授权已失效或被撤销，请重新扫码配对。</span>
          <button type="button" className="v3w-btn sm" onClick={() => setAddingPair(true)}>重新配对</button>
        </div>
      ) : streamState !== 'open' && stalled ? (
        <div className="v3w-banner error stalled" data-testid="remote-stalled">
          <div>
            <strong>{connectionIssue(RelayTunnel.for(connection.relay).lastFailure)}</strong>
            <ul className="rw-checklist">
              <li><MonitorIcon size={14} />{pick('电脑醒着、砚开着吗？', 'Is the computer awake with Inkstone open?')}</li>
              {connection.relay.direct?.length ? (
                <>
                  <li><ShieldIcon size={14} />{pick('用 Tailscale 的话，手机上它打开了吗？', 'Using Tailscale? Is it turned on on this phone?')}</li>
                  <li><WifiIcon size={14} />{pick('用局域网的话，手机和电脑连的是同一个 Wi-Fi 吗？', 'Using LAN? Are the phone and computer on the same Wi-Fi?')}</li>
                </>
              ) : (
                <li><WifiIcon size={14} />{pick('手机现在能上网吗？', 'Is this phone online?')}</li>
              )}
            </ul>
          </div>
          <button type="button" className="v3w-btn sm" onClick={() => client && void loadSnapshot(client)} data-testid="remote-stalled-retry">{pick('重试', 'Retry')}</button>
        </div>
      ) : offline && showOffline ? (
        <div className="v3w-banner warn">
          <span>{streamState === 'reconnecting' ? '正在重连电脑…' : '正在建立端到端加密连接…'}</span>
          <button type="button" className="v3w-btn sm" onClick={() => client && void loadSnapshot(client)}>重试</button>
        </div>
      ) : errorBanner ? (
        <div className="v3w-banner error" role="alert">
          <span>{errorBanner}</span>
          <button type="button" className="v3w-btn sm" onClick={() => setErrorBanner('')}>关闭</button>
        </div>
      ) : otherSessionQuestions.length > 0 && !atHome && !listShown && !railMode ? (
        <div className="v3w-banner warn">
          <span>其他会话有 {otherSessionQuestions.length} 项等待确认</span>
          <button
            type="button"
            className="v3w-btn sm"
            onClick={() => { if (otherSessionQuestions[0]?.sessionId) openSession(otherSessionQuestions[0].sessionId) }}
          >
            前往处理
          </button>
        </div>
      ) : null}

      {readError && !atHome && client && activeSessionId && !unauthorized ? (
        <div className="v3w-banner error" role="alert">
          <span>{cached ? '正在显示本机缓存 · ' : ''}{readError}</span>
          <button type="button" className="v3w-btn sm" onClick={() => void loadHistory(client, activeSessionId)}>重新读取</button>
        </div>
      ) : cached && !atHome && !(offline && showOffline) ? <Late><div className="v3w-banner warn" role="status">正在显示本机缓存，等待电脑同步</div></Late> : null}
      {pushPrompt && client && !unauthorized ? <PushPrompt client={client} onDone={closePushPrompt} /> : null}
    </>
  )

  const splitPanel = narrow && !atHome && !panelSlide && halfFold === null && panelTab !== null && panelSize !== 'max'
  const retry = activeRunner?.retry
  const headStatus = visibleQuestions.length ? (visibleQuestions.some(isApprovalQuestion) ? '等你确认' : '等你回答')
    : retry ? `重试 ${retry.attempt}/${retry.maxAttempts}` : isRunning ? '运行中' : ''

  return (
    <div data-split={splitPanel ? '' : undefined} className={`v3w-shell${dragging ? ' dragging' : ''}`} data-testid="remote-shell" data-layout={narrow ? 'phone' : 'wide'} data-touch={coarse || navigator.maxTouchPoints > 0 || undefined} data-screen={narrow ? (atHome ? 'home' : 'chat') : undefined} data-book={bookPosture && !bookDetached ? '' : undefined} data-halffold={halfFold ?? undefined} data-rail={railMode ? '' : undefined}>
      {narrow || touchSide ? <Home
        key={connection.id}
        side={touchSide ? { width: effectiveSideW, active: activeSessionId } : undefined}
        hidden={touchSide ? !sidebarOpen || beside : !atHome}
        covered={narrow && panelTab !== null}
        connection={connection}
        connections={connections}
        streamState={streamState}
        unauthorized={unauthorized}
        loading={!snapshotRead}
        banner={atHome ? banner : null}
        sessions={sessions}
        projects={projects}
        runners={runners}
        questions={questions}
        unread={unread}
        onOpen={(id) => { if (id) openSession(id); else if (narrow) setSidebarOpen(false) }}
        onNew={startNew}
        onMenu={(id, at) => setMenu({ id, full: false, at: narrow ? undefined : at })}
        onSearch={client ? (q) => client.search(q) : undefined}
        onSettings={() => openPanel('settings')}
        onSwitchConnection={handleSwitchConnection}
        onAddDevice={desktopBridge() ? undefined : () => setAddingPair(true)}
        onRepair={() => setAddingPair(true)}
      /> : <Sidebar
        open={sidebarOpen && !beside}
        width={effectiveSideW}
        layout={sidebarLayout}
        onToggleOpen={toggleSidebar}
        onToggleLayout={() => handleSidebarLayoutChange(sidebarLayout === 'flat' ? 'grouped' : 'flat')}
        connection={connection}
        connections={connections}
        streamState={streamState}
        via={client?.via ?? null}
        sessions={sessions}
        projects={projects}
        runners={runners}
        questions={questions}
        activeSessionId={activeSessionId}
        onSelectSession={openSession}
        onNewSession={startNew}
        onPinSession={(id, pinned) => setFlags(id, { pinned })}
        onArchiveSession={(id, archived) => setFlags(id, { archived })}
        onDeleteSession={removeSession}
        onSessionMenu={(id, at) => setMenu({ id, full: false, at })}
        onSearch={client ? (q) => client.search(q) : undefined}
        onOpenSettings={() => openPanel('settings')}
        onOpenUsage={() => openPanel('usage')}
        onSwitchConnection={handleSwitchConnection}
      />}

      {/* tabIndex：Chromium 会把手指触点修正到附近“可点”的元素上，分隔条不可聚焦时拖动会落到旁边的会话行 */}
      {!narrow && sidebarOpen && !beside && panelSize !== 'max' ? (
        <div
          className={`v3w-splitter${dragging === 'left' ? ' active' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="左栏宽度"
          tabIndex={-1}
          onPointerDown={startDrag('left')}
          onDoubleClick={resetPane('left')}
          title={bookPosture ? '拖动调节左栏宽度，双击回到折痕' : '拖动调节左栏宽度，双击恢复默认'}
        />
      ) : null}

      <main ref={mainRef} inert={atHome} data-beside={beside || undefined} style={beside && bookPosture ? { flexBasis: creaseX() } : undefined} className={`v3w-main${panelTab && !beside && panelSize === 'max' ? ' hidden-max' : ''}`}>
        <header className="v3w-head">
          <div className="v3w-head-left">
            {narrow ? (
              <button type="button" className="rw-round" aria-label="返回" onClick={leaveChat} data-testid="remote-menu-btn">
                <ArrowLeft size={20} />
              </button>
            ) : (
              <>
                {sidebarOpen && !beside && !touchSide ? null : (
                  <button type="button" className={headButton} title={sidebarOpen && !beside ? '收起左栏' : '展开左栏'} onClick={() => { if (beside) { setShowChanges(false); setSidebarOpen(true) } else toggleSidebar() }} data-testid="remote-menu-btn">
                    <PanelLeftIcon size={16} open={false} />
                  </button>
                )}
                {composing?.before ? <button type="button" className={headButton} title="取消" aria-label="取消" onClick={cancelNew} data-testid="remote-new-cancel"><X size={16} /></button> : null}
              </>
            )}
            <div className="v3w-head-crumb">
              {activeProjectName && !composing ? (
                <>
                  <span className="v3w-head-proj">{activeProjectName}</span>
                  <span className="v3w-head-sep">/</span>
                </>
              ) : null}
              <span className="v3w-head-title">{composing ? '新任务' : activeSession?.title || sessionState?.sessionName || (activeSessionId ? '新会话' : 'Inkstone')}</span>
              {!composing && (activeProjectName || headStatus) ? (
                <span className="v3w-head-sub">
                  {headStatus ? <span className={`v3w-dot ${visibleQuestions.length ? 'ask' : 'run'}`} /> : null}
                  <span>{[headStatus, activeProjectName].filter(Boolean).join(' · ')}</span>
                </span>
              ) : null}
            </div>
          </div>

          {railMode ? null : <div className="v3w-head-right">{headActions}</div>}
        </header>

        {atHome ? null : banner}

        {client ? (
          <MessageList
            key={JSON.stringify([client.connection.id, activeSessionId])}
            unread={!atHome && activeSessionId !== null && unread.has(activeSessionId)}
            unreadRunIds={atHome ? undefined : unreadRunIds}
            onSeen={onSeen}
            client={client}
            sessionId={activeSessionId}
            messages={owner === JSON.stringify([client.connection.id, activeSessionId]) ? messages : []}
            models={models}
            hasMore={hasMore}
            loadingMore={loadingMore}
            loading={!loaded && !readError}
            readFailed={!!readError}
            running={isRunning}
            changes={changes}
            onOpenChanges={() => setShowChanges(true)}
            jumpTarget={jumpTarget}
            onJumpHandled={() => setJumpTarget(null)}
            ink={pair ? { quote: pair.quote, color: suggestionInk } : undefined}
            onLoadMore={() => void onLoadMore()}
            onOpenArtifact={(art) => { setPreviewArtifact(art); openPanel('artifact') }}
            onOpenImage={setLightboxUrl}
          />
        ) : null}

        <Composer
          key={connection.id}
          recoverSend={recoverSend}
          confirmSend={confirmSend}
          savedDraft={savedDraft}
          onSaveDraft={saveDraft}
          sessionId={activeSessionId}
          notice={<>
            {quotaWait && activeSessionId ? (
              <div className="v3w-banner" role="status">
                <span>额度用尽 · {quotaWait.resetAt ? new Date(quotaWait.resetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' 自动续跑' : '恢复后自动续跑'}</span>
                <button type="button" className="v3w-btn sm" disabled={cached} onClick={() => setFlags(activeSessionId, { cancelQuotaResume: quotaWait.armedAt })}>取消自动续跑</button>
              </div>
            ) : null}
            {compacting === activeSessionId && compacting !== null || sessionState?.isCompacting ? <div className="rw-pending-model" role="status">正在压缩上下文…</div> : null}
            {pendingModel && <div className="rw-pending-model" role="status">模型设置待生效</div>}
          </>}
          strip={composing ? (
            <div className="rw-strip rw-strip-row">
              <button type="button" className="rw-pill" aria-haspopup="dialog" onClick={(event) => setPickingProject(event.currentTarget)} data-testid="remote-new-project">
                <Folder size={15} /><span className="rw-pill-text">{projects.find((p) => p.id === composing.projectId)?.name ?? '选择项目'}</span><ChevronDown size={12} />
              </button>
            </div>
          ) : null}
          plan={composing ? null : <StatusStrip key={activeSessionId} todos={todos} running={isRunning} agents={helpers.agents} jobs={helpers.jobs} onWork={() => openPanel('activity')} />}
          dock={<ApprovalAndQuestion questions={visibleQuestions} composerTargetId={answerQuestion?.id ?? null} onChoose={setChosenQuestion} onTarget={setFormTarget} onApprove={onApprove} onAnswer={onAnswer} onProtected={onProtected} />}
          answer={answerTarget}
          suggestion={isPair ? undefined : hint ?? undefined}
          pair={pair ? { ...pair, ink: suggestionInk } : undefined}
          disabled={unauthorized || !client || !!cached}
          running={isRunning}
          models={models}
          favorites={favorites}
          currentModel={currentModel}
          thinkingLevel={thinkingLevel}
          thinkingLevels={thinkingLevels}
          queue={queue}
          onSend={async (...args) => {
            const sent = await onSend(...args)
            if (sent === true && activeSessionRef.current === activeSessionId) setSuggestion(undefined)
            return sent
          }}
          onAbort={activeRunner ? onAbort : undefined}
          speed={speed}
          changing={changing}
          onSelectModel={async m => drafting ? chooseDraftModel(m) : changeControl((c, sid) => c.setModel(sid, m))}
          onSelectThinking={async level => drafting ? changeDraft({ thinking: level }) : changeControl((c, sid) => c.setThinking(sid, level))}
          onSelectSpeed={async value => drafting ? changeDraft({ speed: value }) : changeControl((c, sid) => currentModel ? c.setSpeed(sid, currentModel, value) : Promise.resolve())}
          onQueueOp={async (op: RemoteQueueOp) => {
            if (!client || !activeSessionId) return
            setErrorBanner('')
            try {
              await client.queueOp(activeSessionId, op)
            } catch (err) {
              if (activeClient.current === client && activeSessionRef.current === activeSessionId) setErrorBanner(err instanceof Error ? err.message : String(err))
            }
          }}
        />
        {showOutline && client && activeSessionId ? (
          <OutlineSheet
            client={client}
            sessionId={activeSessionId}
            messages={owner === JSON.stringify([client.connection.id, activeSessionId]) ? messages : []}
            hasMore={hasMore}
            nextBefore={nextBefore}
            onClose={() => setShowOutline(false)}
            onLocate={locateOutlineEntry}
          />
        ) : null}

        {railMode ? (
          <nav className="v3w-rail" aria-label="会话操作" data-testid="remote-rail">
            {headActions}
          </nav>
        ) : null}
      </main>

      {!narrow && panelTab && !beside && panelSize !== 'max' ? (
        <div
          className={`v3w-splitter${dragging === 'right' ? ' active' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="右栏宽度"
          tabIndex={-1}
          onPointerDown={startDrag('right')}
          onDoubleClick={resetPane('right')}
          title="拖动调节右栏宽度，双击恢复默认"
        />
      ) : null}

      {panelSlide && panelTab && client && panelSize !== 'max' && !atHome ? (
        <div className="v3w-scrim" onClick={() => { setPanelTab(null); setPanelSize('normal') }} data-testid="remote-panel-scrim" />
      ) : null}

      {beside && client ? <ChangesSheet side client={client} sessionId={activeSessionId} rev={changes} onClose={() => setShowChanges(false)} /> : null}
      {panelTab && client && !beside ? (
        <SidePanel
          tab={panelTab}
          detail={detail?.client === client && detail.sid === activeSessionId ? detail.run : null}
          onDetail={run => setDetail(run ? { client, sid: activeSessionId, run } : null)}
          signal={detailSignal}
          connected={!offline}
          onTabChange={setPanelTab}
          sizeMode={atHome ? 'max' : panelSize}
          standalone={atHome}
          width={effectivePanelW}
          mobileHeightPct={mobilePanelPct}
          narrow={narrow}
          slide={panelSlide}
          onCycleHalf={toggleRightHalf}
          onToggleMax={toggleRightMax}
          onMobileHeightChange={(pct) => { setMobilePanelPct(pct); setPanelSize('half') }}
          onClose={() => { setPanelTab(null); setPanelSize('normal') }}
          client={client}
          connection={connection}
          connections={connections}
          sessionId={activeSessionId}
          artifact={previewArtifact}
          theme={theme}
          onThemeChange={handleThemeChange}
          sidebarLayout={touchSide ? undefined : sidebarLayout}
          onSidebarLayoutChange={handleSidebarLayoutChange}
          onSwitchConnection={handleSwitchConnection}
          onAddDevice={() => { setPanelTab(null); setAddingPair(true) }}
          onUnpair={handleUnpair}
        />
      ) : null}

      {menu ? (
        <ActionSheet title={sessions.find((s) => s.id === menu.id)?.title || (menu.id ? '未命名会话' : 'Inkstone')} at={menu.at} actions={menuActions(menu.id, menu.full)} onClose={() => setMenu(null)} />
      ) : null}
      {pickingProject && composing ? (
        <ActionSheet title="项目" at={pickingProject} onClose={() => setPickingProject(null)} actions={projects.map((p) => ({
          key: p.id, label: p.name, icon: p.id === composing.projectId ? <Check size={18} /> : <Folder size={18} />, onPress: () => setComposing({ ...composing, projectId: p.id })
        }))} />
      ) : null}
      {showChanges && !beside && client && activeSessionId ? <ChangesSheet side={false} client={client} sessionId={activeSessionId} rev={changes} onClose={() => setShowChanges(false)} /> : null}
      {renaming && client ? (
        <RenameSheet value={renaming.title} onClose={() => setRenaming(null)} onSave={async (name) => {
          await client.renameSession(renaming.id, name)
          await loadSnapshot(client)
        }} />
      ) : null}

      {lightboxUrl ? <ImagePreview url={lightboxUrl} onClose={() => setLightboxUrl(null)} /> : null}
    </div>
  )
}
