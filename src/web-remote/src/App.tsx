import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactElement } from 'react'
import type {
  RemoteAnswer,
  RemoteArtifact,
  RemoteEventEnvelope,
  RemoteImageInput,
  RemoteModel,
  RemoteSpeed,
  RemotePendingQuestion,
  RemoteQueue,
  RemoteQueueOp
} from '@shared/remote-protocol'
import {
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
import { mergeHistoryTail, readForSync, RemoteRefresh, settleQuestion, type LoadedHistory } from './api/refresh'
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
import { Composer, type ComposerAnswerTarget } from './components/Composer'
import { BranchIcon, HalfFoldIcon, MonitorIcon, PanelLeftIcon, PanelRightIcon, RefreshIcon, ShieldIcon, WifiIcon } from './components/Icons'
import { Archive, EllipsisVertical, Minimize2, PencilLine, Pin, PinOff, SquarePenIcon, Trash2, Undo2 } from '@icons'
import { MessageList } from './components/MessageList'
import { PairView } from './components/PairView'
import { PushPrompt } from './components/PushPrompt'
import { pick } from '@shared/ui-lang'
import { Sidebar } from './components/Sidebar'
import { SidePanel, type PanelSizeMode, type SidePanelTab } from './components/SidePanel'
import { useOverlayBack } from './useOverlayBack'
import { desktopBridge } from './api/desktop'
import { isNativeApp } from './api/native'

// 手机布局（侧栏是抽屉）：宽不到 600，或者横屏且高不到 500（手机横过来）。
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
/** 半折（上半屏看消息、下半屏输入）时侧栏改成抽屉，上半屏全给消息 */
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
  const [addingPair, setAddingPair] = useState(false)
  const [theme, setTheme] = useState<ThemePref>(() => loadThemePref())
  const [sidebarLayout, setSidebarLayout] = useState<SidebarLayoutPref>(() => loadSidebarLayout())

  const connection = useMemo(() => connections.find((c) => c.id === activeId) ?? connections[0] ?? null, [connections, activeId])
  const client = useMemo(() => (connection ? new RemoteClient(connection) : null), [connection])
  const recoverSend = useMemo(() => client?.recoverSend.bind(client), [client])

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
  const railMode = coarse && vw > vh && (narrow || halfFold !== null)
  // 手机横屏：右栏改成从右侧滑出的抽屉，盖在消息上，消息区保持整屏高度（半折上下分屏时仍走底部）
  const panelSlide = narrow && vw > vh && halfFold === null
  // 手动半折开关只给触屏的大屏（折叠屏内屏、平板）；浏览器已经报了折痕时不需要
  const canHalfFold = halfFoldScreen(vw, vh, coarse) && !segTabletop
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (typeof window === 'undefined') return true
    const w = window.innerWidth
    const h = window.innerHeight
    return !computeNarrow(w, h, inBookPosture(), matches(TABLETOP_MQ) || (loadHalfFold() && halfFoldScreen(w, h, matches(COARSE_MQ))))
  })
  const narrowRef = useRef(narrow)
  const [sideWidth, setSideWidth] = useState(() => Math.max(SIDE_MIN_W, loadPaneWidths().side ?? SIDE_DEFAULT_W))
  // 书本姿态下左栏默认对齐折痕；拖离折痕后用拖出来的宽度，双击分隔条回到折痕
  const [bookDetached, setBookDetached] = useState(false)
  const [sideHalf, setSideHalf] = useState(false)
  const [panelTab, setPanelTab] = useState<SidePanelTab | null>(null)
  const [panelWidth, setPanelWidth] = useState(() => Math.max(PANEL_MIN_W, loadPaneWidths().panel ?? PANEL_DEFAULT_W))
  const [panelSize, setPanelSize] = useState<PanelSizeMode>('normal')
  const [mobilePanelPct, setMobilePanelPct] = useState(50)
  const [dragging, setDragging] = useState<'left' | 'right' | null>(null)

  const [streamState, setStreamState] = useState<StreamState>('connecting')
  // 连不上超过 20 秒就不再只说「正在重连」，改成列出能自己排查的几项
  const [stalled, setStalled] = useState(false)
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
  const [questions, setQuestions] = useState<RemotePendingQuestion[]>([])
  const [chosenQuestion, setChosenQuestion] = useState<string | null>(null)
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
  const [{ messages, hasMore = false, nextBefore, cached, unreadRunIds, owner }, setHistory] = useState<LoadedHistory & { cached?: boolean; unreadRunIds?: string[]; owner?: string }>({ messages: [] })
  const setMessages = useCallback((update: (old: HistoryMessage[]) => HistoryMessage[]) => {
    setHistory(previous => ({ ...previous, messages: update(previous.messages) }))
  }, [])
  const [loadingMore, setLoadingMore] = useState(false)
  const [sessionState, setSessionState] = useState<RemoteSessionState | null>(null)
  const [queue, setQueue] = useState<RemoteQueue | null>(null)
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
  const [menu, setMenu] = useState<{ id: string; full: boolean } | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null)
  const [compacting, setCompacting] = useState<string | null>(null)

  const activeSessionRef = useRef<string | null>(activeSessionId)
  activeSessionRef.current = activeSessionId

  useEffect(() => {
    // 折叠展开、旋转、分屏、台前调度都会改窗口大小：跨过手机布局的边界时自动收起或打开侧栏，
    // 进入书本姿态时侧栏常驻在左屏
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia(BOOK_POSTURE_MQ) : null
    const tabletopMq = typeof window.matchMedia === 'function' ? window.matchMedia(TABLETOP_MQ) : null
    const coarseMq = typeof window.matchMedia === 'function' ? window.matchMedia(COARSE_MQ) : null
    const onResize = (): void => {
      const w = window.innerWidth
      const h = window.innerHeight
      const book = mq?.matches === true
      const tabletop = tabletopMq?.matches === true
      const isCoarse = coarseMq?.matches === true
      const nextNarrow = computeNarrow(w, h, book, tabletop || (manualHalfFoldRef.current && halfFoldScreen(w, h, isCoarse)))
      if (narrowRef.current !== nextNarrow) {
        setSidebarOpen(!nextNarrow)
        setSideHalf(false)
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
      setActiveId(target.id)
      saveActiveConnectionId(target.id)
      setPanelTab(null)
      setAddingPair(false)
      setActiveSessionId(data.sessionId || null)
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
  const loadModels = useCallback(async (c: RemoteClient, sid: string): Promise<void> => {
    const read = ++modelsRead.current
    try {
      const res = await c.models(sid)
      if (read !== modelsRead.current || activeClient.current !== c || activeSessionRef.current !== sid) return
      setSpeed(res.speed ?? null)
      setPendingModel(!!res.pending)
      setModels(sortByProviderThenNewest(res.models ?? [], res.providerOrder ?? []))
      setFavorites(res.favorites ?? [])
      lastModel.current = res.current ?? null
      setCurrentModel(lastModel.current)
      setThinkingLevel(res.thinking?.level ?? '')
      setThinkingLevels(res.thinking?.levels ?? [])
    } catch (err) {
      if (read === modelsRead.current && activeClient.current === c && activeSessionRef.current === sid) setErrorBanner(err instanceof Error ? err.message : String(err))
    }
  }, [])

  const applyDataEvent = useCallback((event: RemoteEventEnvelope): void => {
    const sid = eventSessionId(event)
    const isCurrent = !sid || sid === activeSessionRef.current
    const p = event.payload as Record<string, unknown>

    switch (event.channel) {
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
      case 'runners': {
        if (Array.isArray(p)) setRunners(p as RunnerItem[])
        else if (p && Array.isArray(p.runners)) setRunners(p.runners as RunnerItem[])
        break
      }
      case 'session-title': {
        const targetId = sid ?? (typeof p?.sessionId === 'string' ? p.sessionId : undefined)
        const title = typeof p?.title === 'string' ? p.title : ''
        if (targetId && title) setSessions((prev) => prev.map((s) => (s.id === targetId ? { ...s, title } : s)))
        break
      }
    }
  }, [loadModels])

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

  const loadHistory = useCallback(async (c: RemoteClient, sid: string, signalOnly = false): Promise<void> => {
    const finish = refresh.beginHistory(sid)
    try {
      const page = await readForSync(() => c.history(sid, signalOnly ? 8 : 150), () => activeClient.current === c && activeSessionRef.current === sid)
      const events = finish(page.messageSeq)
      if (!events || activeClient.current !== c || activeSessionRef.current !== sid) return
      refresh.recordRead(true)
      setHistory(previous => ({
        ...mergeHistoryTail(previous.cached && !signalOnly ? { messages: [] } : previous, page, refresh.ledger),
        unreadRunIds: page.unreadRunIds, owner: JSON.stringify([c.connection.id, sid])
      }))
      if (!signalOnly) c.reading.save(sid, page.messages)
      setSessionState(page.state ?? null)
      setQueue(page.queue ?? null)
      events.forEach(applyDataEvent)
      if (!signalOnly) {
        setErrorBanner('')
        void loadModels(c, sid)
      }
    } catch (err) {
      if (finish() && activeClient.current === c && activeSessionRef.current === sid) {
        if (signalOnly) refresh.recordRead(false)
        setErrorBanner(err instanceof Error ? err.message : String(err))
      }
    }
  }, [loadModels, refresh, applyDataEvent])

  const loadSnapshot = useCallback(async (c: RemoteClient, preferredSession?: string | null): Promise<void> => {
    const finish = refresh.beginSnapshot()
    const selected = activeSessionRef.current
    const version = questionVersion.current
    try {
      const snap = await readForSync(() => c.snapshot(), () => activeClient.current === c)
      const events = finish()
      if (!events || activeClient.current !== c) return
      setSessions(snap.sessions ?? [])
      c.reading.saveIndex(snap.sessions ?? [])
      setProjects(snap.projects ?? [])
      setRunners(snap.runners ?? [])
      events.forEach(applyDataEvent)
      if (version === questionVersion.current) {
        if (snap.questions) {
          setQuestions(snap.questions)
          void dismissRemoteNotices(c.connection.deviceId, { questions: new Set(snap.questions.map(item => item.id)) })
        } else refreshQuestions(c)
      }
      if (selected !== activeSessionRef.current) return
      // 列表里没有不等于删了：刚新建还没发过消息的、排在列表上限之外的都不在里面。确认读不到才换走
      const gone = !!selected && !preferredSession && !snap.sessions.some(s => s.id === selected) &&
        await c.history(selected, 1).then(() => false, err => err instanceof RemoteHttpError && err.status === 404)
      if (activeClient.current !== c || selected !== activeSessionRef.current) return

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

  useLayoutEffect(() => {
    setQuestions([])
    setRunners([])
    setSessions(client?.reading.index() ?? [])
    setProjects([])
  }, [client])

  const pendingRead = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useLayoutEffect(() => {
    const saved = client && activeSessionId ? client.reading.open(activeSessionId) : []
    setHistory({ messages: saved, cached: saved.length > 0, owner: JSON.stringify([client?.connection.id, activeSessionId]) })
    setSessionState(null)
    setQueue(null)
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

  const applyEvent = useCallback((event: RemoteEventEnvelope): void => {
    const sid = eventSessionId(event) ?? activeSessionRef.current
    if (!refresh.accept(event, sid, () => {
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
        if (client) refreshQuestions(client)
        break
      case 'session-seen': {
        const seen = eventSessionId(event)
        if (client && seen) void dismissRemoteNotices(client.connection.deviceId, { sessionId: seen })
        break
      }
      case 'turn-settled':
      case 'agent-error':
        if (client && sid && sid === activeSessionRef.current) void loadHistory(client, sid)
        break
      default:
        applyDataEvent(event)
    }
  }, [client, loadHistory, refresh, applyDataEvent, refreshQuestions])

  useEffect(() => {
    if (!connection || !client) return undefined
    setUnauthorized(false)
    setErrorBanner('')
    void loadSnapshot(client)
    let reconnecting = false
    const stream = new RemoteEventStream(connection, {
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
        client.reading.clear()
        setHistory({ messages: [] })
        setSessions([])
        setQuestions([])
        setUnauthorized(true)
      }
    })
    stream.start()
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') {
        stream.wake()
        void loadSnapshot(client)
      }
    }
    const network = (navigator as Navigator & { connection?: EventTarget }).connection
    const onNetwork = (): void => stream.networkChanged()
    window.addEventListener('online', onNetwork)
    network?.addEventListener?.('change', onNetwork)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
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
        setSideWidth(next)
        if (bookPosture) {
          // 拖回折痕附近就重新吸附到折痕
          setBookDetached(Math.abs(next - creaseX()) >= 24)
        } else {
          setSideHalf(Math.abs(next - total / 2) < 24)
        }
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
      setSideHalf(false)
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

  const toggleLeftHalf = (): void => {
    if (narrow) {
      setSideHalf((v) => !v)
      return
    }
    if (sideHalf) {
      setSideHalf(false)
      setSideWidth(SIDE_DEFAULT_W)
    } else {
      setSideHalf(true)
      setSideWidth(Math.max(280, Math.round(vw * 0.5)))
      if (panelSize === 'max') setPanelSize('normal')
    }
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
      setSideHalf(false)
      if (sidebarOpen && vw < 1100) setSidebarOpen(false)
    }
  }

  const toggleRightMax = (): void => {
    setPanelSize((cur) => (cur === 'max' ? (narrow ? 'half' : 'normal') : 'max'))
  }

  const openPanel = (tab: SidePanelTab): void => {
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
      setSidebarOpen(!nextNarrow)
      setSideHalf(false)
      narrowRef.current = nextNarrow
    }
  }

  const handlePaired = (conn: Connection): void => {
    const next = [conn, ...connections.filter((c) => c.id !== conn.id && c.relay.hostKey !== conn.relay.hostKey)]
    for (const old of connections) {
      if (next.includes(old)) continue
      const replaced = new RemoteClient(old)
      replaced.reading.clear()
      replaced.outbox.clear()
    }
    setConnections(next)
    saveConnections(next)
    setActiveId(conn.id)
    saveActiveConnectionId(conn.id)
    setInitialPairing(null)
    setAddingPair(false)
    setActiveSessionId(null)
    // App 壳里开不了网页推送，配对后不拿一张只能点「知道了」的卡片打断
    if (!desktopBridge() && !isNativeApp()) setPushPrompt(true)
  }

  const handleSwitchConnection = (id: string): void => {
    setActiveId(id)
    saveActiveConnectionId(id)
    const target = connections.find(c => c.id === id)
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
    client.outbox.clear()
    client.reading.clear()
    RelayTunnel.for(connection.relay).close()
    const next = connections.filter((c) => c.id !== connection.id)
    setConnections(next)
    if (!desktop) saveConnections(next)
    const nextId = next[0]?.id ?? null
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

  const panelBeside = Boolean(panelTab) && panelSize !== 'max' && !narrow
  const sideBeside = sidebarOpen && !narrow
  const minChatW = sideBeside && panelBeside ? MIN_CHAT_W : MIN_CHAT_TWO_W

  // 窗口变窄（转竖屏、分屏）后三列连最小宽度都放不下：收起侧栏，会话和右栏留着
  useEffect(() => {
    if (sideBeside && panelBeside && !bookPosture && vw - SIDE_MIN_W - PANEL_MIN_W < MIN_CHAT_W) setSidebarOpen(false)
    // 只在窗口尺寸变化时检查；用户自己打开侧栏走 toggleSidebar
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vw, vh])

  // 手机返回键：先关大图预览，再关盖在会话上的右栏（产物预览是右栏的一页），再关抽屉，都没有才退出 App。并排显示的栏不算盖住
  const shellShown = Boolean(connection) && !initialPairing && !addingPair
  useOverlayBack([
    { open: shellShown && lightboxUrl !== null, close: () => setLightboxUrl(null) },
    { open: shellShown && panelTab !== null && (narrow || panelSize === 'max'), close: () => { setPanelTab(null); setPanelSize('normal') } },
    { open: shellShown && narrow && sidebarOpen, close: () => setSidebarOpen(false) }
  ])

  // 这条之后不能再调用任何 Hook：配对页提前返回，配对成功后同一个组件多渲染出的 Hook 会让 React 报错白屏（#310）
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
  const activeProjectName =
    (activeSession?.projectId ? projects.find((p) => p.id === activeSession.projectId)?.name : undefined)
    ?? activeSession?.cwdName
    ?? sessionState?.cwdName
    ?? ''
  const activeRunner = runners.find((r) => r.sessionId === activeSessionId && r.running)
  const isRunning = Boolean(activeRunner || sessionState?.isStreaming || sessionState?.isAgentRunning)
  const visibleQuestions = questions.filter((q) => !q.sessionId || q.sessionId === activeSessionId)
  const otherSessionQuestions = questions.filter((q) => q.sessionId && q.sessionId !== activeSessionId)
  // 宽度都按"会话至少留 minChatW"夹住：右栏开着时侧栏让出右栏最小宽度，右栏再扣掉侧栏实际宽度。
  // 窗口变小或旋转后存下来的宽度不变，这里每次渲染重新算，所以换方向后会自动收回
  const sideWanted = sideHalf ? Math.max(260, Math.round(vw * 0.5)) : sideWidth
  const effectiveSideW = narrow ? sideWanted : Math.max(SIDE_MIN_W, Math.min(sideWanted, vw - minChatW - (panelBeside ? PANEL_MIN_W : 0)))
  const panelWanted = panelSize === 'half' ? Math.max(300, Math.round(vw * 0.5)) : panelWidth
  const effectivePanelW = Math.max(PANEL_MIN_W, Math.min(panelWanted, vw - minChatW - (sideBeside ? effectiveSideW : 0)))

  const onLoadMore = async (): Promise<void> => {
    if (!client || !activeSessionId || !nextBefore || loadingMore) return
    setLoadingMore(true)
    try {
      const page = await client.history(activeSessionId, 150, nextBefore)
      if (activeClient.current !== client || activeSessionRef.current !== activeSessionId) return
      setHistory(previous => previous.nextBefore !== nextBefore ? previous : {
        ...previous, messages: [...page.messages, ...previous.messages], hasMore: page.hasMore, nextBefore: page.nextBefore
      })
    } finally {
      setLoadingMore(false)
    }
  }

  const onNewSession = async (projectId?: string): Promise<void> => {
    if (!client) return
    try {
      const res = await client.newSession(projectId)
      if (activeClient.current === client) await loadSnapshot(client, res.sessionId ?? null)
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err))
    }
  }

  const onSend = async (text: string, images: RemoteImageInput[], mode: 'steer' | 'followUp' | undefined, onCreated: (id: string) => void): Promise<boolean> => {
    if (!client || cached || unauthorized) return false
    try {
      let targetId = activeSessionId
      if (!targetId) {
        const created = await client.newSession()
        if (activeClient.current !== client || activeSessionRef.current !== activeSessionId) return false
        targetId = created.sessionId ?? null
        if (!targetId) throw new Error('没有可用的会话')
        onCreated(targetId)
        setActiveSessionId(targetId)
      }
      await client.send(targetId, text, images, mode, activeRunner?.taskId)
      if (activeClient.current !== client) return false
      void loadSnapshot(client)
      return true
    } catch (err) {
      if (activeClient.current === client) setErrorBanner(err instanceof Error ? err.message : String(err))
      return false
    }
  }

  const showError = (err: unknown): void => {
    if (activeClient.current === client) setErrorBanner(err instanceof Error ? err.message : String(err))
  }

  const setFlags = (id: string, flags: { pinned?: boolean; archived?: boolean }): void => {
    if (client) void client.setSessionFlags(id, flags).then(() => loadSnapshot(client)).catch(showError)
  }

  const removeSession = (id: string): void => {
    if (client) void client.deleteSession(id).then(() => {
      client.reading.evict(id)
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
    const running = runners.some((r) => r.sessionId === id && r.running)
    const title = session?.title || ''
    const list: SheetAction[] = []
    if (full) list.push(
      { key: 'overview', label: '工作台', detail: '概览、活动、配额与设置', icon: <PanelRightIcon size={18} />, onPress: () => openPanel('overview') },
      { key: 'branches', label: 'Git 分支', icon: <BranchIcon size={18} />, onPress: () => openPanel('branches') }
    )
    if (session && !session.archivedAt) list.push(
      { key: 'rename', label: '重命名', icon: <PencilLine size={18} />, onPress: () => setRenaming({ id, title }) },
      { key: 'pin', label: session.pinned ? '取消置顶' : '置顶', icon: session.pinned ? <PinOff size={18} /> : <Pin size={18} />, onPress: () => setFlags(id, { pinned: !session.pinned }) },
      { key: 'compact', label: '压缩上下文', detail: running ? '任务完成后可用' : '把较早的对话整理成摘要，腾出上下文', icon: <Minimize2 size={18} />, disabled: running || compacting !== null, onPress: () => void onCompact(id) },
      { key: 'archive', label: '归档', detail: running ? '运行中的会话不能归档' : undefined, icon: <Archive size={18} />, disabled: running, onPress: () => setFlags(id, { archived: true }) }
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
      placeholder: answerQuestion.placeholder || '输入回答',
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
  const headActions = (
    <>
      {questions.length > 0 ? (
        <button
          type="button"
          className="v3w-ask-pill"
          title="跳转到待确认会话"
          onClick={() => {
            const next = otherSessionQuestions[0] ?? visibleQuestions[0]
            if (next?.sessionId && next.sessionId !== activeSessionId) {
              setActiveSessionId(next.sessionId)
              if (client) void client.selectSession(next.sessionId).catch(() => undefined)
            }
          }}
        >
          <span className="v3w-dot ask" />
          {questions.length}
        </button>
      ) : null}
      {canHalfFold ? (
        <button
          type="button"
          className={`v3w-icon-btn${manualHalfFold ? ' active' : ''}`}
          title={manualHalfFold ? '退出半折模式' : '半折模式：上半屏看消息，下半屏输入'}
          aria-pressed={manualHalfFold}
          onClick={toggleHalfFold}
          data-testid="remote-halffold-toggle"
        >
          <HalfFoldIcon size={16} />
        </button>
      ) : null}
      {narrow ? (
        <button type="button" className="v3w-icon-btn" title="新建会话" aria-label="新建会话" onClick={() => void onNewSession(activeSession?.projectId)} data-testid="remote-head-new">
          <SquarePenIcon size={18} />
        </button>
      ) : (
        <>
          <button
            type="button"
            className={`v3w-icon-btn${panelTab === 'branches' ? ' active' : ''}`}
            title="Git 分支"
            onClick={() => (panelTab === 'branches' ? setPanelTab(null) : openPanel('branches'))}
          >
            <BranchIcon size={15} />
          </button>
          <button
            type="button"
            className={`v3w-icon-btn${panelTab !== null ? ' active' : ''}`}
            title="切换右栏工作台"
            onClick={() => (panelTab ? setPanelTab(null) : openPanel('overview'))}
            data-testid="remote-panel-toggle"
          >
            <PanelRightIcon size={16} open={panelTab !== null} />
          </button>
        </>
      )}
      <button type="button" className="v3w-icon-btn" title="更多" aria-label="更多" aria-haspopup="dialog" onClick={() => setMenu({ id: activeSessionId ?? '', full: true })} data-testid="remote-more">
        <EllipsisVertical size={18} />
      </button>
    </>
  )

  const splitPanel = narrow && !panelSlide && halfFold === null && panelTab !== null && panelSize !== 'max'
  const headStatus = visibleQuestions.length ? visibleQuestions.some(isApprovalQuestion) ? '等你确认' : '等你回答' : isRunning ? '运行中' : ''

  return (
    <div data-split={splitPanel ? '' : undefined} className={`v3w-shell${dragging ? ' dragging' : ''}`} data-testid="remote-shell" data-layout={narrow ? 'phone' : 'wide'} data-book={bookPosture && !bookDetached ? '' : undefined} data-halffold={halfFold ?? undefined} data-rail={railMode ? '' : undefined}>
      {narrow && sidebarOpen && !sideHalf ? (
        <div className="v3w-scrim" onClick={() => setSidebarOpen(false)} />
      ) : null}

      <Sidebar
        open={sidebarOpen}
        narrow={narrow}
        width={effectiveSideW}
        halfMode={sideHalf}
        layout={sidebarLayout}
        onToggleOpen={toggleSidebar}
        onToggleHalf={toggleLeftHalf}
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
        onSelectSession={(id) => {
          setActiveSessionId(id)
          if (client) void client.selectSession(id).catch(() => undefined)
        }}
        onNewSession={(pid) => void onNewSession(pid)}
        onPinSession={(id, pinned) => setFlags(id, { pinned })}
        onArchiveSession={(id, archived) => setFlags(id, { archived })}
        onDeleteSession={removeSession}
        onSessionMenu={(id) => setMenu({ id, full: false })}
        onSearch={client ? (q) => client.search(q) : undefined}
        onOpenSettings={() => openPanel('settings')}
        onOpenUsage={() => openPanel('usage')}
        onSwitchConnection={handleSwitchConnection}
      />

      {/* tabIndex：Chromium 会把手指触点修正到附近“可点”的元素上，分隔条不可聚焦时拖动会落到旁边的会话行 */}
      {!narrow && sidebarOpen && panelSize !== 'max' ? (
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

      <main className={`v3w-main${panelTab && panelSize === 'max' ? ' hidden-max' : ''}`}>
        <header className="v3w-head">
          <div className="v3w-head-left">
            {!sidebarOpen || narrow ? (
              <button
                type="button"
                className="v3w-icon-btn"
                title="展开左栏"
                onClick={toggleSidebar}
                data-testid="remote-menu-btn"
              >
                <PanelLeftIcon size={16} open={sidebarOpen} />
              </button>
            ) : null}
            <div className="v3w-head-crumb">
              {activeProjectName ? (
                <>
                  <span className="v3w-head-proj">{activeProjectName}</span>
                  <span className="v3w-head-sep">/</span>
                </>
              ) : null}
              <span className="v3w-head-title">{activeSession?.title || sessionState?.sessionName || (activeSessionId ? '新会话' : 'Inkstone')}</span>
              {narrow && (activeProjectName || headStatus) ? (
                <span className="v3w-head-sub">
                  {headStatus ? <span className={`v3w-dot ${visibleQuestions.length ? 'ask' : 'run'}`} /> : null}
                  {[headStatus, activeProjectName].filter(Boolean).join(' · ')}
                </span>
              ) : null}
            </div>
          </div>

          {railMode ? null : <div className="v3w-head-right">{headActions}</div>}
        </header>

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
        ) : streamState !== 'open' ? (
          <div className="v3w-banner warn">
            <span>{streamState === 'reconnecting' ? '正在重连电脑…' : '正在建立端到端加密连接…'}</span>
            <button type="button" className="v3w-btn sm" onClick={() => client && void loadSnapshot(client)}>重试</button>
          </div>
        ) : errorBanner ? (
          <div className="v3w-banner error" role="alert">
            <span>{errorBanner}</span>
            <button type="button" className="v3w-btn sm" onClick={() => setErrorBanner('')}>关闭</button>
          </div>
        ) : otherSessionQuestions.length > 0 ? (
          <div className="v3w-banner warn">
            <span>其他会话有 {otherSessionQuestions.length} 项等待确认</span>
            <button
              type="button"
              className="v3w-btn sm"
              onClick={() => {
                const target = otherSessionQuestions[0]?.sessionId
                if (target) {
                  setActiveSessionId(target)
                  if (client) void client.selectSession(target).catch(() => undefined)
                }
              }}
            >
              前往处理
            </button>
          </div>
        ) : null}

        {cached && <div className="v3w-banner warn" role="status">正在显示本机缓存，等待电脑同步</div>}
        {pushPrompt && client && !unauthorized ? <PushPrompt client={client} onDone={closePushPrompt} /> : null}

        {client ? (
          <MessageList
            key={JSON.stringify([client.connection.id, activeSessionId])}
            unreadRunIds={unreadRunIds}
            client={client}
            sessionId={activeSessionId}
            messages={owner === JSON.stringify([client.connection.id, activeSessionId]) ? messages : []}
            models={models}
            hasMore={hasMore}
            loadingMore={loadingMore}
            running={isRunning}
            onLoadMore={() => void onLoadMore()}
            onOpenArtifact={(art) => { setPreviewArtifact(art); openPanel('artifact') }}
            onOpenImage={setLightboxUrl}
          />
        ) : null}

        {compacting === activeSessionId && compacting !== null || sessionState?.isCompacting ? <div className="rw-pending-model" role="status">正在压缩上下文…</div> : null}
        {pendingModel && <div className="rw-pending-model" role="status">模型设置待生效</div>}
        <Composer
          key={connection.id}
          recoverSend={recoverSend}
          sessionId={activeSessionId}
          dock={<ApprovalAndQuestion questions={visibleQuestions} composerTargetId={answerQuestion?.id ?? null} onChoose={setChosenQuestion} onTarget={setFormTarget} onApprove={onApprove} onAnswer={onAnswer} onProtected={onProtected} />}
          answer={answerTarget}
          disabled={unauthorized || !client || !!cached}
          running={isRunning}
          models={models}
          favorites={favorites}
          currentModel={currentModel}
          thinkingLevel={thinkingLevel}
          thinkingLevels={thinkingLevels}
          queue={queue}
          onSend={onSend}
          onAbort={onAbort}
          speed={speed}
          changing={changing}
          onSelectModel={m => changeControl((c, sid) => c.setModel(sid, m))}
          onSelectThinking={level => changeControl((c, sid) => c.setThinking(sid, level))}
          onSelectSpeed={value => changeControl((c, sid) => currentModel ? c.setSpeed(sid, currentModel, value) : Promise.resolve())}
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
        {railMode ? (
          <nav className="v3w-rail" aria-label="会话操作" data-testid="remote-rail">
            {headActions}
          </nav>
        ) : null}
      </main>

      {!narrow && panelTab && panelSize !== 'max' ? (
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

      {panelSlide && panelTab && client && panelSize !== 'max' ? (
        <div className="v3w-scrim" onClick={() => { setPanelTab(null); setPanelSize('normal') }} data-testid="remote-panel-scrim" />
      ) : null}

      {panelTab && client ? (
        <SidePanel
          tab={panelTab}
          onTabChange={setPanelTab}
          sizeMode={panelSize}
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
          sidebarLayout={sidebarLayout}
          onSidebarLayoutChange={handleSidebarLayoutChange}
          onSwitchConnection={handleSwitchConnection}
          onAddDevice={() => { setPanelTab(null); setAddingPair(true) }}
          onUnpair={handleUnpair}
        />
      ) : null}

      {menu ? (
        <ActionSheet title={sessions.find((s) => s.id === menu.id)?.title || (menu.id ? '未命名会话' : 'Inkstone')} actions={menuActions(menu.id, menu.full)} onClose={() => setMenu(null)} />
      ) : null}
      {renaming && client ? (
        <RenameSheet value={renaming.title} onClose={() => setRenaming(null)} onSave={async (name) => {
          await client.renameSession(renaming.id, name)
          await loadSnapshot(client)
        }} />
      ) : null}

      {lightboxUrl ? (
        <div className="v3w-lightbox" onClick={() => setLightboxUrl(null)}>
          <img src={lightboxUrl} alt="" />
        </div>
      ) : null}
    </div>
  )
}
