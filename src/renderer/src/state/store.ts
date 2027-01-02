import { create } from 'zustand'
import type {
  AppSettings,
  Attachment,
  AuthProviderInfo,
  BrowserState,
  ExtensionUiRequest,
  QuestionLogEntry,
  ApprovalReceipt,
  MainPush,
  ModelInfo,
  HistoryDamage,
  PiInfo,
  QueueMode,
  QueueState,
  RuntimeEnvelope,
  RunnerStatus,
  SessionSelection,
  SessionState,
  SessionStats,
  SessionSummary,
  SessionTodo,
  SessionTodoSnapshot,
  SlashCommand,
  ClearedSubagentUsage,
  SubagentRun,
  UIMessage,
  UIMessageImage,
  UIToolCall,
  ApprovalAnswerIdentity,
  ApprovalChoice,
  ApprovalRequest,
  GitInstallProgress,
  ZoomState
} from '../../../shared/ipc'
import type { CheckpointRecord, CheckpointView, TurnUndoScope } from '../../../shared/checkpoints'
import { attentionForOutcome } from '../../../shared/turn-outcome'
import { playSound } from '../lib/sound'
import type { BrowserOpenTarget } from '../features/browser/browser-open'
import { adoptResyncSnapshot, applySyncDelta, mergeCoveredDelta, mergePeekedHistory, mergeSyncHistory } from './session-message-merge'
import { createViewResyncScheduler, viewResyncKey, type ViewResyncNeed } from './view-resync'
import { MessagePatchBatch, createFrameFlush } from './push-coalesce'
import { cancelClockFrame, requestClockFrame } from '../lib/frame-clock'
import { SubagentPatchBatch, applySubagentPatches } from './subagent-patch-batch'
import { cssQuoted, highlightMessageElement, locateMessageInView } from './message-locator'
import { composerSubmitIdentity, sameComposerView, type ComposerSubmitIdentity } from './composer-recovery'
import type { SendOwner } from './slices/send'
import type { QueueOp } from '../features/composer/queue-plan'
import { reuseIfSame } from './same-messages'
import { keepRef } from './stable-ref'
import {
  migratePathDraft,
  migrateSessionRuntime,
  pruneSessionRuntimes,
  reduceSessionRuntime,
  patchArtifact,
  patchMessage,
  seedRuntimeHistory,
  sessionRuntimeKey,
  type SessionRuntimeMap
} from './session-runtime'
import { routePush, viewingSessionId } from './push-routing'
import { useSplitView } from './split-view'
import { withSessionScope } from './session-scope'
import { pushBelongsToView, viewIdentityOf } from './view-identity'
import { consumeQuestionPush, consumeShellPush, consumeSubagentPush, consumeTaskStatePush } from './push-consumers'
import { releaseResource } from './resource-owners'
import { browserResourceKey } from '../features/browser/ownership'
import type { SubmittingMessage } from './submitting-messages'
import { compactionErrorText } from './compaction-view'
import { uiText } from '../i18n/ui-text'
import { piCall, pushNotice, type SliceContext } from './slices/shared'
import { applyBrowserVisibility, createBrowserSlice, revealBrowserPane, revealTerminalPane, syncPaneBrowser } from './slices/browser'
import { createSettingsSlice } from './slices/settings'
import {
  EMPTY_QUEUE,
  awaitingNewView,
  findRuntimeSnapshot,
  nav,
  projectSnapshotKeepingHistory,
  runtimeFromRunner,
  sessionActionTarget,
  snapshotForView,
  switchToRuntimeSnapshot,
  viewedActiveRunner
} from './slices/runtime'
import { createSessionListSlice } from './slices/session-list'
import { createComposerSlice } from './slices/composer'
import { blankViewKey, createSendSlice, pendingSendsForView, type PendingSend } from './slices/send'
import { useLateQuestions } from '../features/session/late-question'
import { applyQueueRecovery, heldQueueReclaims, holdQueueReclaim, takeHeldQueueReclaim, type QueueReclaim } from './slices/queue-recovery'
import { createUiRequestsSlice } from './slices/ui-requests'
import { alertAttention, alertTurnSettled } from './slices/attention'
import { soundOn } from '../../../shared/attention-policy'
import { createSessionNavSlice } from './slices/session-nav'
import { createNoticesSlice } from './slices/notices'
import { createCheckpointsSlice } from './slices/checkpoints'
import { createPreviewSlice, type FilePreviewState } from './slices/preview'
import { createSubagentsSlice } from './slices/subagents'
import { createModelSlice } from './slices/model'
import { createQuotaResumeSlice, stopRetryWhenQuotaWindowFull } from './slices/quota-resume'
import { watchAppUpdates } from '../features/update/update-watch'

export { pushNotice }
export { blankViewKey, pendingSendsForView }
export type { PendingSend, FilePreviewState }

export type ConnState = 'starting' | 'ready' | 'exited' | 'error'

export type WidgetPlacement = 'aboveEditor' | 'belowEditor'

let stopUpdateWatch: (() => void) | null = null

export interface Notice {
  id: string
  type: 'info' | 'warning' | 'error'
  text: string
  at: number
  action?: 'search-api-hint' | 'git-install' | 'pwsh-install' | 'app-update' | 'copy-share-link'
  actionValue?: string
  sessionScoped?: boolean
  sessionId?: string
}

export interface RewindTarget {
  /** 从「本轮改动」卡片来的：只撤这一轮，没有恢复的也会列出来 */
  turn?: TurnUndoScope
  recordId: string | null
  entryId: string | null
  /** 弹窗里引用的那句话 */
  preview: string
  /** 回到这句之前后放回输入框的文字 */
  composerText: string
  composerImages?: UIMessageImage[]
}

export interface Store {
  conn: ConnState
  connDetail: string
  bootstrapError: string | null
  logs: string[]
  startupPhase: boolean

  session: SessionState | null
  stats: SessionStats | null
  queue: QueueState
  pendingSends: PendingSend[]
  compactCommand: { sessionId: string; text: string } | null
  quotaResume: Record<string, import('../../../shared/quota-resume').QuotaResumeWait> | null
  sessionTimers: Record<string, import('../../../shared/session-timer').SessionTimer[]> | null
  runTail: { sessionId: string; id: string } | null
  messages: UIMessage[]
  sessions: SessionSummary[]
  todos: SessionTodo[]
  todoHistory: SessionTodoSnapshot[]

  models: ModelInfo[]
  modelsLoadedFor: string | undefined
  thinkingLevels: string[]
  commands: SlashCommand[]
  authProviders: AuthProviderInfo[]
  // 凭证（auth.json）每变一次加一，设置页、额度卡片据此重新读取
  authRevision: number

  settings: AppSettings | null
  settingsOpen: boolean
  nativeSessionPanel: {
    mode: import('../../../shared/native-session').NativeSessionMode | 'entries' | 'info'
    sessionId: string
  } | null
  openSessionInfo: () => void
  closeNativeSessionPanel: () => void
  nativeSession: (action: import('../lib/composer-submit').NativeSessionAction, args?: string) => Promise<import('../../../shared/native-session-host').NativeSessionHostResult>
  settingsTab: string
  settingsRequestRevision: number
  checkpoints: CheckpointRecord[]
  /** 回到某句话之前：recordId 是文件存档（没有就只能回退对话），entryId 是会话树里那条用户消息（没有就只能恢复文件） */
  rewind: RewindTarget | null
  refreshCheckpoints: (view: CheckpointView) => Promise<void>
  openRewind: (target: RewindTarget) => void
  closeRewind: () => void
  titles: Record<string, string>
  manualTitles: Record<string, string>
  autoRetryEnabled: boolean
  maximized: boolean

  alwaysOnTop: boolean
  browserState: BrowserState
  browserStates: Record<string, BrowserState>
  browserNativeVisible: boolean
  browserCover: string | null
  filePreview: FilePreviewState | null
  subagents: SubagentRun[]
  clearedSubagentUsage: ClearedSubagentUsage[]
  zoom: ZoomState | null
  piInfo: PiInfo | null
  widgets: Record<string, string[]>
  widgetPlacements: Record<string, WidgetPlacement>
  uiRequests: ExtensionUiRequest[]
  questionLogs: Record<string, QuestionLogEntry[]>
  approvalLogs: Record<string, ApprovalReceipt[]>
  uiCollapsed: boolean
  uiDrafts: Record<string, string>
  composerInsert: string | null
  notices: Notice[]
  nativeMcpStatus: { sessionId: string; pending: boolean; text: string; action?: 'login' | 'logout' | 'reconnect' } | null
  statuses: Record<string, string>
  editorInject: { text: string; mode: 'replace' | 'append' } | null
  composerFocus: { tick: number; at: number; sessionId?: string; path?: string }
  queueRestore: string | null
  attachments: Attachment[]
  pendingSourceLinks: { sessionId: string; text: string; sourceIds: string[] }[]
  submittingMessages: SubmittingMessage[]
  locateMessage: (messageId: string) => Promise<boolean>

  peekedPath: string | null
  peekedSessionId: string | null
  peekNote: { truncated: number; total: number; damaged?: HistoryDamage } | null
  switchLoading: boolean
  pendingActivation: {
    sessionFile?: string
    sessionId?: string
    projectId?: string
    scope?: 'global' | 'project' | 'pending'
    cwd: string
    selection?: SessionSelection
  } | null

  activeRunnerId: string | null
  runners: RunnerStatus[]
  sessionRuntimes: SessionRuntimeMap
  approvals: ApprovalRequest[]
  approvalReviews: ApprovalRequest[]

  bootstrap: (initialSettings?: ReturnType<typeof window.yan.getSettings>) => Promise<void>
  syncRunners: () => Promise<void>
  applyPush: (m: MainPush) => void
  refreshSessions: () => Promise<void>
  reloadModels: () => Promise<void>
  reloadCommands: () => Promise<void>
  loadAuthProviders: () => Promise<void>
  setSessionDraft: (value: string, key?: string) => void
  hydrateComposerDraft: (key: string) => void
  injectComposerText: (text: string) => void
  redetectPi: () => Promise<void>
  commandsAt: number
  markCommandUsed: (name: string) => void
  commandUse: Record<string, number>

  send: (
    text: string,
    images?: { data: string; mimeType: string }[],
    mode?: 'steer' | 'followUp',
    owner?: SendOwner,
    heldAttachments?: Attachment[]
  ) => Promise<boolean>
  holdSend: (text: string, images?: { data: string; mimeType: string }[]) => void
  releaseSend: (id: string, mode: 'steer' | 'followUp') => Promise<void>
  restoreSend: (id: string) => void
  discardSend: (id: string) => void
  steerQueued: (queueId: string) => Promise<void>
  removeQueued: (queueId: string) => Promise<void>
  recoverComposerInput: (input: {
    identity: ComposerSubmitIdentity
    text: string
    attachments: Attachment[]
    idPrefix?: string
    notice?: string
  }) => void
  applyQueueOrder: (next: QueueState) => Promise<void>
  applyQueueOp: (op: QueueOp) => Promise<boolean>
  armQuotaResume: () => Promise<boolean>
  cancelQuotaResume: (sessionId?: string, expectedArmedAt?: number) => Promise<boolean>
  abort: (peerSessionId?: string) => Promise<void>
  abortTurn: (identity?: ComposerSubmitIdentity) => Promise<void>
  runBash: (command: string, options?: { excludeFromContext?: boolean }) => Promise<{ ok: boolean; error?: string }>
  abortBash: () => Promise<void>
  newSession: (target?: { cwd?: string; projectId?: string; scope?: 'global' | 'project' | 'pending'; worktree?: boolean; setupId?: string }) => Promise<{
    ok: boolean
    sessionId?: string
    runId?: string
    error?: string
  }>
  switchSession: (path: string) => Promise<void>
  pickProjectSession: (cwd: string, projectId?: string) => string | undefined
  ensureActivated: (expected?: ComposerSubmitIdentity) => Promise<boolean>
  moveSession: (sessionId: string, projectId: string | null, cwd?: string) => Promise<boolean>
  setSessionArchived: (sessionId: string, archived: boolean) => Promise<boolean>
  setSessionPinned: (sessionId: string, pinned: boolean) => Promise<boolean>
  setSessionSnoozed: (sessionId: string, until: number | null) => Promise<boolean>
  setSessionMarkedUnread: (sessionId: string, marked: boolean) => Promise<boolean>
  renameSession: (name: string) => Promise<void>
  setManualTitle: (sessionId: string, name: string) => Promise<void>
  regenerateTitle: (sessionId: string) => Promise<void>
  deleteSession: (path: string, opts?: { forgetMemoryIds?: string[] }) => Promise<{ ok: boolean; undoToken?: string }>
  restoreDeletedSession: (undoToken: string) => Promise<{ ok: boolean; error?: string }>
  /** images：那条消息的图片，一起放进新会话的输入框 */
  fork: (entryId: string, images?: readonly UIMessageImage[]) => Promise<boolean>
  clone: () => Promise<void>
  exportHtml: (outputPath?: string) => Promise<{ ok: boolean; error?: string }>
  compact: (customInstructions?: string) => Promise<{ ok: boolean; error?: string }>
  stop: () => Promise<void>

  setModel: (provider: string, id: string, quiet?: boolean) => Promise<{ ok: boolean; error?: string }>
  setThinking: (level: string) => Promise<void>
  setAutoCompaction: (on: boolean) => Promise<void>
  setAutoRetry: (on: boolean) => Promise<void>
  setSteeringMode: (mode: QueueMode) => Promise<void>
  setFollowUpMode: (mode: QueueMode) => Promise<void>
  abortRetry: () => Promise<void>
  cycleModel: () => Promise<void>
  cycleModelBack: () => Promise<void>
  cycleThinking: () => Promise<void>
  copyLastReply: () => Promise<void>
  setUiScale: (v: number) => Promise<void>
  openBrowser: (url?: string, target?: BrowserOpenTarget) => Promise<void>
  openLink: (url: string, options?: { target?: 'builtin' }) => Promise<void>
  previewFile: (path: string, line?: number, cwd?: string, lineEnd?: number) => Promise<void>
  loadSubagents: () => Promise<void>
  startSubagent: (task: string, model?: string, isolation?: 'worktree' | 'controlled-cwd' | 'shared-cwd') => Promise<void>
  askSideQuestion: (question: string) => Promise<{ ok: boolean; error?: string }>
  stopSubagent: (id: string) => Promise<void>
  openExternalChrome: (url?: string) => Promise<void>
  closeExternalChrome: () => Promise<void>
  patchSettings: (p: Partial<AppSettings>) => Promise<void>
  removeGuardAllowRoot: (path: string) => Promise<void>
  answerApproval: (id: string, choice: ApprovalChoice, identity?: ApprovalAnswerIdentity, feedback?: string) => Promise<boolean>
  gitInstall: GitInstallProgress
  installGit: () => Promise<void>
  cancelGitInstall: () => Promise<void>
  loadZoom: () => Promise<void>

  addAttachments: (a: Attachment[], identity?: ComposerSubmitIdentity) => void
  addFileRefs: (files: File[], identity?: ComposerSubmitIdentity) => Promise<void>
  addFileRefPaths: (paths: string[], identity?: ComposerSubmitIdentity) => Promise<void>
  removeAttachment: (id: string) => void
  dropSentAttachments: (sentIds: readonly string[], draftKeys: readonly string[]) => void
  clearAttachments: () => void
  pickImages: () => Promise<void>
  pickFiles: () => Promise<void>

  answerUi: (res: { id: string; value?: string; confirmed?: boolean; cancelled?: boolean }) => Promise<boolean>
  extendUi: (id: string, extraMs?: number) => Promise<boolean>
  startUiTimer: (id: string) => Promise<boolean>
  setUiCollapsed: (v: boolean) => void
  setUiDraft: (id: string, value: string) => void
  insertIntoComposer: (text: string) => void
  clearComposerInsert: () => void
  dismissNotice: (id: string) => void
  notify: (type: Notice['type'], text: string) => void
  checkToolchainNotice: () => void
  consumeEditorInject: () => void
  requestComposerFocus: (target: { sessionId?: string; path?: string }) => void
  consumeQueueRestore: () => void
  setSettings: (s: AppSettings) => void
  applyServerSettings: (s: AppSettings) => void
  startConnWatch: () => void
  openSettings: (tab?: string) => void
  closeSettings: () => void
  toggleAlwaysOnTop: () => Promise<void>
  setRightPanelOpen: (v: boolean) => Promise<void>
  setBrowserSurfaceActive: (active: boolean) => void
  acquireOverlayBlocker: (token: string) => () => void
  log: (line: string) => void
  dismissRequest: (id: string) => void
}


const NO_LEVELS: string[] = []

export function currentThinkingLevels(state: Pick<Store, 'session' | 'thinkingLevels'> & Partial<Pick<Store, 'pendingActivation' | 'models'>>): string[] {
  const preview = state.session ? undefined : state.pendingActivation?.selection
  if (preview) return preview.thinkingOptions?.map(({ id }) => id) ??
    state.models?.find((model) => `${model.provider}/${model.id}` === preview.model)?.thinkingLevels ?? NO_LEVELS
  const own = state.session?.availableThinkingLevels
  if (state.session?.model?.provider === 'antigravity') return own ?? []
  return state.session?.thinkingLevelsStatus === 'known' && Array.isArray(own) ? own : state.thinkingLevels
}

export function streamingMessageId(state: Pick<Store, 'session' | 'messages' | 'runTail'>, includeAgentRunning = true): string | undefined {
  const running = state.session?.isStreaming || (includeAgentRunning && state.session?.isAgentRunning)
  const id = running ? state.messages[state.messages.length - 1]?.id : undefined
  if (!id) return undefined
  const tail = state.runTail
  return tail && tail.sessionId === state.session?.sessionId && tail.id === id ? undefined : id
}

// 别处（手机、MCP）手动改的名要盖过这边记着的旧手动标题
function titlePatch(state: Pick<Store, 'titles' | 'manualTitles'>, change: { sessionId: string; title: string; manual?: true }): Partial<Store> {
  return change.manual
    ? { manualTitles: { ...state.manualTitles, [change.sessionId]: change.title } }
    : { titles: { ...state.titles, [change.sessionId]: change.title } }
}

function syncProtectedTail(state: Store, runtime: RuntimeEnvelope | undefined): string | undefined {
  if (!runtime) return undefined
  const viewing = viewingSessionId(state)
  if (viewing && runtime.sessionId && viewing !== runtime.sessionId) return undefined
  const runner = state.runners.find((item) => (item.runId ?? item.id) === runtime.runId)
  if (runner && runtime.generation !== undefined && runner.generation !== runtime.generation) return undefined
  return streamingMessageId(state)
}

function lastAssistantTextOf(messages: readonly UIMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role === 'assistant' && typeof message.text === 'string' && message.text.trim()) return message.text
  }
  return ''
}

export { mergePeekedHistory }

let connWatchActive = false

let approvalBootstrapSeq = 0
type BootPushes = { state: boolean; messages: boolean; full?: RuntimeEnvelope & { file: string } }
let bootPushes: BootPushes | null = null
// 启动全量读取在途时，增量对不上锚点多半只是首份快照还没落地；等它落地再核对，不另取一份同版本历史。
let bootSnapshot: Promise<void> | null = null
let approvalsBootstrapped = false
let approvalChanges = new Map<string, ApprovalRequest | null>()

const pendingMessagePatches = new MessagePatchBatch()
const clockFrames = { request: requestClockFrame, cancel: cancelClockFrame }
const messagePatchFlush = createFrameFlush(() => flushPendingMessagePatches(), clockFrames)
const pendingSubagentPatches = new SubagentPatchBatch()
let subagentResync: Promise<void> | null = null
const subagentPatchFlush = createFrameFlush(() => flushPendingSubagentPatches(), clockFrames)

function flushPendingSubagentPatches(): void {
  subagentPatchFlush.cancel()
  if (pendingSubagentPatches.size === 0) return
  const drained = pendingSubagentPatches.drain()
  let stale = false
  useStore.setState((state) => {
    const out = applySubagentPatches(state.subagents, drained)
    stale = out.stale
    return out.runs === state.subagents ? state : { subagents: out.runs }
  })
  if (stale) resyncSubagents()
}

function resyncSubagents(): void {
  if (!subagentResync) subagentResync = useStore.getState().loadSubagents().finally(() => { subagentResync = null })
}

const VIEW_RESYNC_GAP_MS = 3000
const viewResync = createViewResyncScheduler({
  send: (request) => {
    const sent = window.yan.resyncView(request)
    if (!request.giveUp) void sent.then(() => restorePendingUiRequests()).catch(() => undefined)
    else void sent.catch(() => undefined)
  }
})
let uiRestoreAt = 0

function flushPendingMessagePatches(project = true): void {
  messagePatchFlush.cancel()
  if (!pendingMessagePatches.size) return
  const drained = pendingMessagePatches.drain()
  const missing: ViewResyncNeed[] = []
  useStore.setState((state) => {
    let messages = state.messages
    let sessionRuntimes = state.sessionRuntimes
    for (const { id, patch, runtime, background } of drained) {
      const before = messages
      let shared: UIMessage[] | undefined
      if (runtime) {
        const key = sessionRuntimeKey(runtime)
        const cached = sessionRuntimes[key]
        if (cached && runtime.generation < cached.runtime.generation) continue
        const next = reduceSessionRuntime(sessionRuntimes, runtime, { ch: 'msg-update', payload: { id, patch } })
        if (cached?.messages === before) shared = next[key].messages
        sessionRuntimes = migrateSessionRuntime(next, runtime)
      }
      if (!project || background) continue
      messages = shared ?? patchMessage(before, id, patch)
      if (messages === before) missing.push({ reason: 'patch-target-missing', runtime, missing: [{ kind: 'msg-update', messageId: id, fields: Object.keys(patch) }] })
    }
    return messages === state.messages && sessionRuntimes === state.sessionRuntimes ? state : { messages, sessionRuntimes }
  })
  for (const need of missing) requestViewResync(need)
}

export function discardPendingMessagePatches(): void {
  viewResync.reset()
  flushPendingMessagePatches(false)
}

function settleViewResync(runtime: RuntimeEnvelope | undefined, adopted: boolean): void {
  for (const key of new Set([viewResyncKey(runtime), 'view'])) {
    if (adopted) viewResync.cancel(key)
    else viewResync.settle(key)
  }
}

function requestViewResync(need: ViewResyncNeed): void {
  if (bootPushes) {
    bootPushes.full = undefined
    return
  }
  viewResync.request(need)
}

async function restorePendingUiRequests(): Promise<void> {
  uiRestoreAt = Date.now()
  const pushes = await window.yan.pendingUiRequests().catch(() => [] as MainPush[])
  for (const push of pushes) useStore.getState().applyPush(push)
}

function restoreMissingUiRequests(runners: readonly RunnerStatus[]): void {
  if (Date.now() - uiRestoreAt < VIEW_RESYNC_GAP_MS) return
  const state = useStore.getState()
  const viewing = viewingSessionId(state)
  const missing = runners.some((runner) =>
    runner.waiting &&
    !!runner.sessionId &&
    !(state.sessionRuntimes[runner.sessionId]?.uiRequests.length) &&
    !(runner.sessionId === viewing && state.uiRequests.length))
  if (missing) void restorePendingUiRequests().catch(() => undefined)
}

export const useStore = withSessionScope(create<Store>((rawSet, get) => {
  const set = (partial: Partial<Store>): void => {
    rawSet((state) => {
      const notices = partial.notices
      if (notices && notices !== state.notices) {
        const added = notices.filter(
          (n) => n.type === 'error' && !state.notices.some((o) => o.id === n.id)
        )
        if (added.length) {
          return {
            ...partial,
            logs: [...(partial.logs ?? state.logs), ...added.map((n) => uiText('state.log.error', { text: n.text }))].slice(-200)
          }
        }
      }
      return partial
    })
  }
  const sliceCtx: SliceContext = { set, get }
  let deltaRead: { key: string } | undefined
  const currentGeneration = (runtime?: RuntimeEnvelope): boolean => {
    if (!runtime) return true
    const runner = get().runners.find(r => (r.runId ?? r.id) === runtime.runId)
    return !runner || runner.generation === runtime.generation
  }
  const syncedNote = (state: Store, sessionId?: string) =>
    state.peekNote?.damaged && sessionId && sessionId === viewingSessionId(state) ? state.peekNote : null
  // 顶层消息与运行态缓存持有同一个数组，避免两份内容相同、身份不同的历史同时常驻。
  const adoptDeltaHistory = (prior: UIMessage[], next: UIMessage[], runtime: RuntimeEnvelope | undefined): void => {
    deltaRead = undefined
    const messages = reuseIfSame(prior, next) as UIMessage[]
    set({
      messages,
      sessionRuntimes: seedRuntimeHistory(get().sessionRuntimes, runtime, messages),
      peekedPath: null,
      peekedSessionId: null,
      peekNote: syncedNote(get(), runtime?.sessionId)
    })
    settleViewResync(runtime, false)
  }
  const refetchAfterDelta = (runtime: RuntimeEnvelope | undefined, delta: Parameters<typeof applySyncDelta>[1]): void => {
    if (!currentGeneration(runtime)) return
    const incoming = runtime?.sessionId
    const s = get()
    const requestedFrom = { runnerId: s.activeRunnerId, sessionId: s.session?.sessionId, peeked: s.peekedSessionId }
    const activeSessionId = s.runners.find((runner) => (runner.runId ?? runner.id) === s.activeRunnerId)?.sessionId
    if (requestedFrom.peeked && (requestedFrom.peeked !== incoming || activeSessionId !== incoming)) return
    // 只有纯锚点通知能按缺口合并；同一锚点后可能跟着不同的新增内容。
    const key = JSON.stringify([requestedFrom, s.session?.sessionFile, s.peekedPath, incoming, runtime?.runId, runtime?.generation,
      delta.anchorId, delta.anchorIndex, delta.anchorSignature])
    if (!delta.messages.length && deltaRead?.key === key) return
    const ticket = { key: delta.messages.length ? '' : key }
    deltaRead = ticket
    void window.yan.getMessages().then((list) => {
      if (deltaRead !== ticket || !currentGeneration(runtime)) return
      const latest = get()
      if (latest.session?.sessionFile !== s.session?.sessionFile || latest.peekedPath !== s.peekedPath) return
      if (latest.activeRunnerId !== requestedFrom.runnerId) return
      if (latest.session?.sessionId !== requestedFrom.sessionId) return
      if (latest.peekedSessionId !== requestedFrom.peeked) return
      const messages = reuseIfSame(latest.messages, mergeSyncHistory(list, latest.messages, syncProtectedTail(latest, runtime))) as UIMessage[]
      set({
        messages,
        sessionRuntimes: seedRuntimeHistory(latest.sessionRuntimes, runtime, messages),
        ...(requestedFrom.peeked ? { peekedPath: null, peekedSessionId: null, peekNote: syncedNote(latest, incoming) } : {})
      })
    }).catch(error => console.warn('[sync-delta] history refresh failed', error)).finally(() => {
      if (deltaRead === ticket) deltaRead = undefined
    })
  }
  return {
  conn: 'starting',
  connDetail: '',
  bootstrapError: null,
  ...createNoticesSlice(sliceCtx),
  startupPhase: true,

  session: null,
  stats: null,
  ...createSendSlice(sliceCtx),
  ...createSessionNavSlice(sliceCtx),
  ...createQuotaResumeSlice(sliceCtx),
  sessionTimers: null,
  runTail: null,
  messages: [],
  ...createSessionListSlice(sliceCtx),
  todos: [],
  todoHistory: [],
  activeRunnerId: null,
  runners: [],
  sessionRuntimes: {},
  ...createUiRequestsSlice(sliceCtx),

  ...createModelSlice(sliceCtx),

  ...createSettingsSlice(sliceCtx),
  nativeSessionPanel: null,
  openSessionInfo: () => set({ nativeSessionPanel: { mode: 'info', sessionId: viewIdentityOf(get()).sessionId ?? '' } }),
  closeNativeSessionPanel: () => set({ nativeSessionPanel: null }),
  nativeSession: async (action, args) => {
    const gate = nav.gate
    const source = composerSubmitIdentity(get())
    if (!(await get().ensureActivated(source)) || gate !== nav.gate || !sameComposerView(get(), source)) {
      return { ok: false, error: uiText('state.error.sessionNotActivated') }
    }
    const sessionId = get().session?.sessionId
    if (!sessionId) return { ok: false, error: uiText('state.error.noActiveSession') }
    if (action === 'tree' || action === 'scoped-models' || action === 'trust') {
      set({ nativeSessionPanel: { mode: action, sessionId } })
      return { ok: true }
    }
    const result = await piCall(() => window.yan.nativeSession({ action, args, expectedSessionId: sessionId }))
    if (result.ok) {
      await get().refreshSessions()
      if (action === 'import' && result.path && gate === nav.gate && sameComposerView(get(), source)) {
        await get().switchSession(result.path)
      }
      if (action === 'reload') await Promise.all([get().reloadModels(), get().reloadCommands()])
      if (result.url) {
        set({ notices: [...get().notices.slice(-2), {
          id: crypto.randomUUID(), type: 'info', text: uiText('state.native.shareLink', { url: result.url }),
          at: Date.now(), action: 'copy-share-link', actionValue: result.url
        }] })
      } else {
        get().notify('info', result.path ? uiText('state.native.donePath', { path: result.path }) : uiText('state.native.done'))
      }
    }
    return result
  },
  ...createCheckpointsSlice(sliceCtx),
  ...createBrowserSlice(sliceCtx),
  ...createPreviewSlice(sliceCtx),
  ...createSubagentsSlice(sliceCtx),
  ...createComposerSlice(sliceCtx),
  statuses: {},
  widgets: {},
  widgetPlacements: {},
  piInfo: null,

  bootstrap: async (initialSettings) => {
    const bootstrapApprovals = ++approvalBootstrapSeq
    approvalChanges = new Map()
    approvalsBootstrapped = false
    const timedBoot = <T,>(name: string, p: Promise<T>): Promise<T> => p.finally(() => { try { performance.measure('yan:boot:' + name, 'yan:bootstrap-start') } catch { } })
    const api = window.yan
    void api.quotaResume?.('sync').catch(() => undefined)
    void api.sessionTimer?.('sync').catch(() => undefined)
    performance.mark('yan:bootstrap-start')
    const pushed: BootPushes = { state: false, messages: false }
    bootPushes = pushed
    let releaseBoot = (): void => undefined
    const bootWait = new Promise<void>((resolve) => { releaseBoot = resolve })
    bootSnapshot = bootWait
    const settleBoot = (): void => {
      if (bootPushes === pushed) bootPushes = null
      if (bootSnapshot === bootWait) bootSnapshot = null
      releaseBoot()
    }
    if (get().bootstrapError) set({ bootstrapError: null })
    void timedBoot('listSessions', get().refreshSessions())
    void timedBoot('piInfo', api.piInfo().catch(() => null)).then((info) => {
      if (info) set({ piInfo: info })
    })
    const settingsTask = timedBoot('settings', initialSettings ?? api.getSettings())
    const titlesTask = timedBoot('titles', api.cachedTitles().catch(() => ({}) as Record<string, string>))
    const manualTitlesTask = timedBoot('manualTitles', api.manualTitles().catch(() => ({}) as Record<string, string>))
    const browserStateTask = api.browser.getState().catch(() => ({ open: false, url: '', title: '', loading: false, canGoBack: false, canGoForward: false } as BrowserState))
    const stateTask = timedBoot('getState', api.getState())
    const receivedFull = (session: Awaited<typeof stateTask>): boolean => {
      const { full } = pushed
      const live = get()
      return !!full && session?.sessionId === full.sessionId && session?.sessionFile === full.file &&
        live.session?.sessionFile === session.sessionFile && live.session.sessionId === full.sessionId &&
        live.activeRunnerId === full.runId && !live.peekedPath && !live.peekedSessionId &&
        live.runners.some(r => (r.runId ?? r.id) === full.runId && r.generation === full.generation && r.sessionId === full.sessionId)
    }
    let stillViewing = () => true
    const messagesTask = timedBoot('getMessages', stateTask.then(session => {
      const { activeRunnerId, runners } = get()
      const generation = runners.find(r => (r.runId ?? r.id) === activeRunnerId)?.generation
      stillViewing = () => {
        const live = get()
        return (!activeRunnerId || (live.activeRunnerId === activeRunnerId &&
          live.runners.find(r => (r.runId ?? r.id) === activeRunnerId)?.generation === generation)) &&
          (!live.session || !session || (live.session.sessionId === session.sessionId && live.session.sessionFile === session.sessionFile)) &&
          !live.peekedPath && !live.peekedSessionId
      }
      return receivedFull(session) ? [] : api.getMessages()
    }))

    let loadedSettings: Awaited<ReturnType<typeof api.getSettings>>
    let titles: Record<string, string>
    let manualTitles: Record<string, string>
    let browserState: BrowserState
    try {
      // 本地配置与标题不依赖 pi 启动，先落地让界面外壳和侧栏第一时间可呈现
      ;[loadedSettings, titles, manualTitles, browserState] = await Promise.all([
        settingsTask,
        titlesTask,
        manualTitlesTask,
        browserStateTask
      ])
      set({
        bootstrapError: null,
        settings: loadedSettings,
        titles,
        manualTitles,
        browserState
      })
      // 旧版本整个应用只记一个「browser」归属，升级后丢掉
      releaseResource('browser')
      if (!browserState.open) releaseResource(browserResourceKey(browserState.sessionId))
    } catch (error) {
      set({ bootstrapError: error instanceof Error ? error.message : String(error) })
      settleBoot()
      return
    }

    let session: Awaited<ReturnType<typeof api.getState>>
    let messages: Awaited<ReturnType<typeof api.getMessages>>
    try {
      ;[session, messages] = await Promise.all([stateTask, messagesTask])
    } catch (error) {
      set({ bootstrapError: error instanceof Error ? error.message : String(error) })
      settleBoot()
      return
    }

    performance.mark('yan:bootstrap-fetched')
    const current = stillViewing() && bootPushes === pushed
    if (!current || receivedFull(session)) messages = []
    const liveMessages = get().messages
    let mergedMessages: UIMessage[]
    if (pushed.messages) {
      const seen = new Set(messages.map((item) => item.id))
      mergedMessages = [...messages, ...liveMessages.filter((item) => !seen.has(item.id))]
    } else {
      mergedMessages = messages.length ? messages : liveMessages
    }

    set({
      bootstrapError: null,
      session: !current || pushed.state ? get().session : session ?? get().session,
      messages: mergedMessages
    })
    settleBoot()
    void timedBoot('getStats', api.getStats().catch(() => null)).then((stats) => {
      if (stats && !get().stats) set({ stats })
    })
    void timedBoot('todos', api.refreshTodos().catch(() => [] as SessionTodo[])).then((todos) => {
      if (todos.length && !get().todos.length) set({ todos })
    })

    performance.mark('yan:bootstrap-set')
    void get().reloadModels()
    void window.yan.pendingApprovals().then((approvals) => {
      if (bootstrapApprovals !== approvalBootstrapSeq) return
      const byId = new Map(approvals.map((item) => [item.id, item]))
      for (const [id, item] of approvalChanges) {
        if (item) byId.set(id, item)
        else byId.delete(id)
      }
      for (const item of get().approvals) if (!approvalChanges.has(item.id)) byId.set(item.id, item)
      set({ approvals: [...byId.values()] })
    }).catch(() => undefined).finally(() => {
      if (bootstrapApprovals !== approvalBootstrapSeq) return
      approvalChanges.clear()
      approvalsBootstrapped = true
    })
    stopUpdateWatch ??= watchAppUpdates((phase, version) => {
      set({
        notices: [
          ...get().notices.filter((n) => n.id !== 'app-update'),
          { id: 'app-update', type: 'info', text: version, at: Date.now(), action: 'app-update', actionValue: phase }
        ]
      })
    })
    void get().loadZoom()
    void get().reloadCommands()
    void get().loadSubagents()
    void get().syncRunners().then(() => restorePendingUiRequests()).catch(() => undefined)
  },

  syncRunners: async () => {
    try {
      const list = await window.yan.runnerStatuses()
      const active = viewedActiveRunner(get(), list)
      set({ runners: keepRef(get().runners, list), ...(active ? { activeRunnerId: active.runId ?? active.id } : {}) })
      if (active) {
        const runtime = runtimeFromRunner(active)
        const snapshot = snapshotForView(get(), findRuntimeSnapshot(get().sessionRuntimes, runtime.sessionId, runtime.runId))
        if (snapshot) set(projectSnapshotKeepingHistory(get(), snapshot))
      }
    } catch {
    }
  },

  applyPush: (m) => {
    if (m.ch === 'quota-resumes') {
      set({ quotaResume: m.payload.length ? Object.fromEntries(m.payload.map(w => [w.sessionId, w])) : null })
      return
    }
    if (m.ch === 'session-timers') {
      const grouped: NonNullable<Store['sessionTimers']> = {}
      for (const timer of m.payload) (grouped[timer.sessionId] ??= []).push(timer)
      set({ sessionTimers: m.payload.length ? grouped : null })
      return
    }
    if (bootPushes) {
      if (m.ch === 'state') bootPushes.state = true
      else if (m.ch.startsWith('msg')) bootPushes.messages = true
    }
    if (!approvalsBootstrapped) {
      if (m.ch === 'approval') approvalChanges.set(m.payload.id, m.payload)
      else if (m.ch === 'approval-close') approvalChanges.set(m.payload.id, null)
    }

    if (m.ch === 'queue-reclaimed') {
      const current = get()
      const items = [...(m.payload.items?.steering ?? []), ...(m.payload.items?.followUp ?? [])]
      const texts = [...m.payload.steering, ...m.payload.followUp].filter((text) => text)
      const reclaimedCount = Math.max(texts.length, items.length)
      if (reclaimedCount > 0) {
        const sessionId = m.payload.sessionId
        const recovery: QueueReclaim = {
          text: texts.join('\n'),
          images: items.flatMap((item) => item.images ?? []),
          idPrefix: 'queue-image',
          notice: uiText('state.queue.reclaimed', { count: reclaimedCount })
        }
        const sameView = !!sessionId && viewingSessionId(current) === sessionId
        const patch: Partial<Store> = sameView
          ? applyQueueRecovery(current, { sessionId, ...recovery, sameSession: true })
          : { notices: pushNotice(current.notices, 'info', recovery.notice) }
        if (sessionId && !sameView) holdQueueReclaim(sessionId, recovery)
        if (sessionId) {
          const cache = patch.sessionRuntimes ?? current.sessionRuntimes
          const cached = cache[sessionId]
          if (cached) patch.sessionRuntimes = { ...cache, [sessionId]: { ...cached, queue: EMPTY_QUEUE } }
          if (sameView) patch.queue = EMPTY_QUEUE
          const removed = new Set([...texts, ...items.map(item => item.text)].map(text => text.trim()))
          patch.pendingSourceLinks = current.pendingSourceLinks.filter(link => link.sessionId !== sessionId || !removed.has(link.text))
        }
        set(patch)
      }
      return
    }

    if (m.ch === 'subagent-patch') {
      pendingSubagentPatches.add(m.payload)
      subagentPatchFlush.schedule()
      return
    }
    if (m.ch === 'subagent' || m.ch === 'subagent-remove') flushPendingSubagentPatches()
    if (m.ch !== 'msg-update') flushPendingMessagePatches()
    if (m.ch === 'turn-settled' || (m.ch === 'msg-add' && m.payload.role === 'user')) {
      const settledKey = m.runtime ? viewResyncKey(m.runtime) : m.ch === 'turn-settled' ? m.payload.sessionId : undefined
      if (settledKey) viewResync.settle(settledKey)
    }

    const s = get()
    const expectedNewView = awaitingNewView()

    // 激活时 pi 可能先发空快照或仅发可达的后半段，不能用它们覆盖已恢复的历史和实例缓存。
    if (m.ch === 'sync' && !m.resync && s.peekedPath && s.peekNote?.damaged &&
        m.runtime?.sessionId === s.peekedSessionId && m.payload.length < s.messages.length) {
      const offset = s.messages.length - m.payload.length
      if (m.payload.every((row, i) => row.entryId && row.entryId === s.messages[offset + i].entryId)) return
    }

    const route = routePush(
      {
        runners: s.runners,
        activeRunnerId: s.activeRunnerId,
        sessionRuntimes: s.sessionRuntimes,
        peekedSessionId: expectedNewView ?? s.peekedSessionId,
        peekedPath: s.peekedPath,
        session: s.session,
        visibleSessionIds: m.ch === 'sync' || m.ch === 'sync-delta' || m.ch === 'state'
          ? useSplitView.getState().split?.tiles.flatMap((tile) => tile.sessionId ? [tile.sessionId] : []) : undefined
      },
      m
    )
    if (m.ch === 'msg-update') {
      if (route.project || route.patch) {
        pendingMessagePatches.add(m.payload.id, m.payload.patch, m.runtime, route.project)
        messagePatchFlush.schedule()
      }
      return
    }
    if (m.ch === 'msg-add' && m.payload.role === 'user' && !m.replay && (route.project || route.patch)) {
      const sid = m.runtime?.sessionId || (route.project ? get().session?.sessionId : undefined)
      const text = (m.payload.text ?? '').trim()
      const entry = sid && get().pendingSourceLinks.find(item => item.sessionId === sid && item.text === text)
      if (entry && sid) {
        set({ pendingSourceLinks: get().pendingSourceLinks.filter(item => item !== entry) })
        void window.yan.sources.link({ sessionId: sid, sourceIds: entry.sourceIds, messageId: m.payload.id }).catch(() => undefined)
      }
    }
    if (route.project && m.runtime && route.patch?.sessionRuntimes &&
        (m.ch === 'tool' || m.ch === 'artifact' || m.ch === 'msg-add')) {
      const key = sessionRuntimeKey(m.runtime)
      const prior = s.sessionRuntimes[key]?.messages
      const messages = route.patch.sessionRuntimes[key]?.messages
      const aligned = prior === s.messages || (m.ch === 'msg-add' && !prior?.length && !s.messages.length)
      if (aligned && messages && messages !== prior) {
        set({ ...route.patch, messages, ...(m.ch === 'msg-add' && { runTail: null, startupPhase: false }) })
        return
      }
    }
    let pendingRoutePatch = route.patch
    const flushRoutePatch = (): void => {
      if (!pendingRoutePatch) return
      const patch = pendingRoutePatch
      pendingRoutePatch = null
      set(patch)
    }
    const setMerged = (patch: Partial<Store>): void => {
      const base = pendingRoutePatch
      pendingRoutePatch = null
      set(base ? { ...base, ...patch } : patch)
    }
    if (m.ch === 'quota-wait') {
      flushRoutePatch()
      if (route.project && m.payload?.ifWindowFull === true) void stopRetryWhenQuotaWindowFull(m.runtime)
      return
    }
    if (!route.project) {
      const runtimes = route.patch?.sessionRuntimes ?? s.sessionRuntimes
      if (m.ch === 'session-title') setMerged(titlePatch(s, m.payload))
      else flushRoutePatch()
      if (m.ch === 'ui-resolved' && m.payload.by === 'timeout' && m.runtime) {
        const expired = s.sessionRuntimes[sessionRuntimeKey(m.runtime)]?.uiRequests.find((r) => r.id === m.payload.id)
        if (expired) useLateQuestions.getState().note(expired, m.runtime.sessionId)
      }
      if (m.ch === 'ui-request' && route.patch && !m.replay) alertAttention(s.settings, 'question', m.payload.message ?? m.payload.title, undefined, null, m.runtime?.sessionId || undefined, m.payload.id)
      if (m.ch === 'turn-settled' && m.payload.sessionId) {
        const event = attentionForOutcome(m.payload.outcome)
        const sid = m.payload.sessionId
        const runtime = runtimes[sid]
        if (event && runtime && !runtime.session?.isAgentRunning) {
          const label = s.manualTitles[sid] || s.titles[sid] || runtime.session?.sessionName || ''
          alertTurnSettled(s.settings, event, sid, label, runtime.messages ?? [], runtime.session?.model ?? null)
        }
      }
      return
    }

    const consumerSet: typeof set = (partial) => {
      if (pendingRoutePatch && typeof partial === 'object' && partial !== null) {
        const base = pendingRoutePatch
        pendingRoutePatch = null
        set({ ...base, ...partial })
        return
      }
      flushRoutePatch()
      set(partial)
    }
    const ctx = { get, set: consumerSet, alertAttention, pushNotice, applyBrowserVisibility: () => applyBrowserVisibility(get), revealBrowser: () => revealBrowserPane(get, false), syncPaneBrowser: (sessionId: string, agentArrived: boolean) => syncPaneBrowser(get, sessionId, agentArrived), revealTerminal: (owner: string, terminalId: string) => revealTerminalPane(get, owner, terminalId), resyncSubagents, t: uiText }
    if (consumeShellPush(m, s, ctx) || consumeQuestionPush(m, s, ctx) || consumeSubagentPush(m, s, ctx) || consumeTaskStatePush(m, s, ctx)) {
      flushRoutePatch()
      return
    }

    switch (m.ch) {
      case 'sync': {
        const incoming = m.runtime?.sessionId
        if (!pushBelongsToView(s, incoming)) break
        deltaRead = undefined
        setMerged({
          messages: reuseIfSame(s.messages, m.resync ? adoptResyncSnapshot(m.payload, s.messages) : mergeSyncHistory(m.payload, s.messages, syncProtectedTail(s, m.runtime))) as typeof s.messages,
          peekedPath: null,
          peekedSessionId: null,
          peekNote: syncedNote(s, incoming)
        })
        if (bootPushes) {
          bootPushes.full = m.payload.length && m.runtime && s.session?.sessionFile && s.session.sessionId === incoming
            ? { ...m.runtime, file: s.session.sessionFile } : undefined
        }
        settleViewResync(m.runtime, m.resync === true)
        break
      }
      case 'sync-delta': {
        const incoming = m.runtime?.sessionId
        if (!pushBelongsToView(s, incoming)) break
        const next = applySyncDelta(s.messages, m.payload, syncProtectedTail(s, m.runtime))
        if (next) {
          adoptDeltaHistory(s.messages, next, m.runtime)
          break
        }
        const waiting = bootSnapshot
        if (waiting) {
          void waiting.then(() => {
            const latest = get()
            if (!currentGeneration(m.runtime) || !pushBelongsToView(latest, incoming)) return
            const at = m.payload.anchorIndex
            const older = latest.messages.length < at + 1 + m.payload.messages.length
            const covered = mergeCoveredDelta(latest.messages, m.payload) ??
              (older ? applySyncDelta(latest.messages, m.payload, syncProtectedTail(latest, m.runtime)) : null)
            if (covered) adoptDeltaHistory(latest.messages, covered, m.runtime)
            else refetchAfterDelta(m.runtime, m.payload)
          })
          break
        }
        refetchAfterDelta(m.runtime, m.payload)
        break
      }
      case 'runners':
        {
          const active = viewedActiveRunner(s, m.payload)
          const keep = new Set([viewingSessionId(s) ?? '',
            ...(useSplitView.getState().split?.tiles.flatMap((tile) => tile.sessionId ? [tile.sessionId] : []) ?? [])])
          for (const runner of m.payload) if (runner.running || runner.waiting || runner.isActive) keep.add(runner.sessionId || `run:${runner.runId}`)
          viewResync.retain(new Set(['view', ...keep, ...m.payload.map((runner) => runner.sessionId || `run:${runner.runId}`)]))
          set({ runners: keepRef(s.runners, m.payload), sessionRuntimes: pruneSessionRuntimes(get().sessionRuntimes, keep), ...(active ? { activeRunnerId: active.runId ?? active.id } : {}) })
          restoreMissingUiRequests(m.payload)
          if (active) {
            const runtime = runtimeFromRunner(active)
            const found = findRuntimeSnapshot(get().sessionRuntimes, runtime.sessionId, runtime.runId)
            let snapshot = snapshotForView(get(), found)
            if (!snapshot && found) {
              const view = get()
              const emptyView =
                !view.peekedSessionId &&
                view.messages.length === 0 &&
                view.uiRequests.length === 0 &&
                view.session?.isStreaming !== true &&
                view.session?.sessionId !== runtime.sessionId
              if (emptyView) snapshot = found
            }
            if (snapshot) set(projectSnapshotKeepingHistory(get(), snapshot))
          }
        }
        break
      case 'tray-new-session':
        void get().newSession({ scope: 'global' })
        break
      case 'tray-select-session': {
        const target = m.payload
        if (target.sessionFile) {
          void get().switchSession(target.sessionFile)
          break
        }
        nav.seq += 1
        const gate = ++nav.gate
        if (get().switchLoading) set({ switchLoading: false })
        void (async () => {
          const res = await piCall(() => window.yan.selectSession(target))
          if (gate !== nav.gate) return
          if (!res.ok) {
            set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.selectRunningFailed')) })
            return
          }
          const runId = res.runId ?? res.id
          const snapshot = findRuntimeSnapshot(
            get().sessionRuntimes,
            res.sessionId ?? target.sessionId,
            runId
          )
          set({
            ...(snapshot ? switchToRuntimeSnapshot(snapshot) : { messages: [], session: null }),
            peekedPath: null,
            peekedSessionId: res.sessionId ?? target.sessionId ?? null,
            peekNote: null,
            queue: snapshot?.queue ?? EMPTY_QUEUE,
            activeRunnerId: runId ?? null,
            stats: snapshot?.stats ?? null,
            pendingActivation: null
          })
          void get().syncRunners()
          void get().reloadModels()
          void get().reloadCommands()
        })()
        break
      }
      case 'session-title':
        setMerged(titlePatch(s, m.payload))
        break
      case 'artifact':
        setMerged({ messages: patchArtifact(s.messages, m.payload.messageId, m.payload.artifact) })
        break
      case 'tool': {
        const { msgId, call, outputDelta } = m.payload
        const msg = s.messages.findLast((x) => x.id === msgId)
        if (!msg) {
          requestViewResync({ reason: 'tool-target-missing', runtime: m.runtime, missing: [{ kind: 'tool-message', messageId: msgId, callId: call.id }] })
          break
        }
        const calls = (msg.toolCalls ?? []).slice()
        const i = calls.findIndex((c) => c.id === call.id)
        if (i >= 0) {
          const base = calls[i]
          const merged: UIToolCall = { ...base, ...call }
          if (outputDelta) merged.output = (base.output ?? '') + outputDelta
          calls[i] = merged
        } else if (m.payload.sameArgs) {
          requestViewResync({ reason: 'tool-target-missing', runtime: m.runtime, missing: [{ kind: 'tool-call', messageId: msgId, callId: call.id }] })
          break
        } else {
          calls.push(outputDelta ? { ...call, output: outputDelta } : call)
        }
        setMerged({ messages: patchMessage(s.messages, msgId, { toolCalls: calls }) })
        break
      }
      case 'turn-settled': {
        const event = attentionForOutcome(m.payload.outcome)
        if (!event || !s.session || s.session.sessionId !== m.payload.sessionId || s.session.isAgentRunning) break
        const sid = s.session.sessionId
        const label = (sid && (s.manualTitles[sid] || s.titles[sid])) || s.session.sessionName || ''
        alertTurnSettled(s.settings, event, sid, label, s.messages)
        break
      }
      case 'attention-sound': {
        const sound = s.settings?.sound
        if (sound && soundOn(sound, m.payload.event)) playSound(m.payload.event, sound.volume)
        break
      }
      case 'state': {
        if (expectedNewView && m.payload.sessionId !== expectedNewView) break
        if (expectedNewView) nav.newView = null
        const endedRun =
          s.session?.sessionId === m.payload.sessionId && s.session?.compaction && !m.payload.compaction
            ? m.payload.lastCompaction
            : undefined
        const wasRunning = !!(s.session?.isAgentRunning || s.session?.isStreaming)
        const nowRunning = !!(m.payload.isAgentRunning || m.payload.isStreaming)
        const tailId = s.messages.at(-1)?.id
        const runTail = !nowRunning ? null
          : !wasRunning && s.session?.sessionId === m.payload.sessionId && tailId ? { sessionId: m.payload.sessionId, id: tailId }
            : s.runTail?.sessionId === m.payload.sessionId ? s.runTail : null
        const cacheNow = pendingRoutePatch?.sessionRuntimes ?? s.sessionRuntimes
        const migratedDrafts = migratePathDraft(cacheNow, m.payload.sessionFile, m.payload.sessionId)
        const statePatch: Partial<Store> = {
          session: s.session ? keepRef(s.session, m.payload) : m.payload,
          runTail,
          ...(migratedDrafts !== cacheNow ? { sessionRuntimes: migratedDrafts } : {})
        }
        if (endedRun?.status === 'failed') {
          statePatch.notices = pushNotice(s.notices, 'error', uiText('state.compact.failed', { error: compactionErrorText(uiText, endedRun.error) }))
        }
        if (Array.isArray(m.payload.availableThinkingLevels)) {
          const levels = keepRef(s.thinkingLevels, m.payload.availableThinkingLevels)
          if (levels !== s.thinkingLevels) statePatch.thinkingLevels = levels
        }
        setMerged(statePatch)
        break
      }
      case 'msg-add': {
        const patch: Partial<Store> = { messages: [...s.messages, m.payload], runTail: null }
        if (s.startupPhase) patch.startupPhase = false
        setMerged(patch)
        break
      }
      case 'stats':
        setMerged({ stats: m.payload })
        break
      case 'queue':
        setMerged({ queue: m.payload })
        break
    }
    flushRoutePatch()
  },

  redetectPi: async () => {
    const info = await window.yan.redetectPi().catch(() => null)
    if (info) set({ piInfo: info })
    const status = await window.yan.agentStatus().catch(() => null)
    if (status) set({ conn: status.state, connDetail: status.detail })
    void get().reloadModels()
  },

  locateMessage: async (messageId) => {
    const id = String(messageId ?? '')
    if (!id) return false
    if (await locateMessageInView(id)) return true
    const quoted = cssQuoted(id)
    const el = document.querySelector(`[data-msg-id="${quoted}"], .v3-msg[data-turn-id="${quoted}"]`)
    if (!el) return false
    highlightMessageElement(el)
    return true
  },

  copyLastReply: async () => {
    const target = await sessionActionTarget(get)
    let text: string | null = null
    if (target) {
      try {
        text = await window.yan.lastAssistantText(target.expected)
      } catch {
      }
      if (!target.current()) return
    }
    if (!text) text = lastAssistantTextOf(get().messages)
    if (!text) {
      set({ notices: pushNotice(get().notices, 'info', uiText('state.error.noReplyToCopy')) })
      return
    }
    try {
      await navigator.clipboard.writeText(text)
      set({ notices: pushNotice(get().notices, 'info', uiText('state.copy.chars', { count: text.length })) })
    } catch {
      set({ notices: pushNotice(get().notices, 'error', uiText('state.error.copyFailedClipboard')) })
    }
  },

  startConnWatch: () => {
    if (connWatchActive) return
    connWatchActive = true
    let tries = 0
    const tick = async (): Promise<void> => {
      if (get().conn === 'ready') {
        connWatchActive = false
        return
      }
      const before = get().conn
      try {
        const st = await window.yan.agentStatus()
        if (st && (st.state !== get().conn || (st.state === 'error' && st.detail !== get().connDetail))) {
          set({ conn: st.state, connDetail: st.detail })
          if (st.state === 'ready' && before !== 'ready') {
            void get().reloadModels()
            void get().reloadCommands()
            void get().refreshSessions()
          }
        }
      } catch {
      }
      const after = get().conn
      if (after === 'ready') {
        connWatchActive = false
        return
      }
      const delay = tries++ < 20 ? 500 : 3000
      setTimeout(() => void tick(), delay)
    }
    void tick()
  },

  }
}))

useStore.subscribe((state, previous) => {
  if (state.pendingSends === previous.pendingSends && state.session === previous.session && state.activeRunnerId === previous.activeRunnerId) return
  const identity = viewIdentityOf(state)
  if (!identity.sessionId || identity.peeked) return
  const key = blankViewKey(state)
  if (!key) return
  if (!state.pendingSends.some((item) => item.sessionId === null && item.ownerKey === key && item.navSeq === nav.seq)) return
  const sessionId = identity.sessionId
  useStore.setState({
    pendingSends: state.pendingSends.map((item) => (item.sessionId === null && item.ownerKey === key && item.navSeq === nav.seq ? { ...item, sessionId, ownerKey: undefined, navSeq: undefined } : item))
  })
})

useStore.subscribe((state, previous) => {
  const session = state.session
  if (!session?.sessionId || session.compaction || !session.lastCompaction || state.switchLoading || state.pendingActivation) return
  if (session.sessionId === previous.session?.sessionId && !previous.session.compaction &&
      session.lastCompaction === previous.session.lastCompaction && !previous.switchLoading && !previous.pendingActivation) return
  const items = pendingSendsForView(state)
  void (async () => {
    for (const item of items) {
      await state.releaseSend(item.id, 'followUp')
      if (useStore.getState().pendingSends.includes(item)) break
    }
  })()
})

useStore.subscribe((state, previous) => {
  if (heldQueueReclaims.size === 0) return
  if (viewingSessionId(state) === viewingSessionId(previous)) return
  const patch = takeHeldQueueReclaim(state)
  if (patch) useStore.setState(patch)
})

useStore.subscribe((state, previous) => {
  const id = viewingSessionId(state) ?? 'workspace'
  if (id === (viewingSessionId(previous) ?? 'workspace')) return
  if (state.browserState.sessionId !== id) {
    useStore.setState({ browserState: state.browserStates[id] ?? { open: false, url: '', title: '', loading: false, canGoBack: false, canGoForward: false } })
  }
  if (typeof window.yan?.browser?.activateSession !== 'function') return
  void window.yan.browser.activateSession(id).then((next) => {
    const current = useStore.getState()
    if ((viewingSessionId(current) ?? 'workspace') === id) useStore.setState({ browserState: next })
  }).catch(() => undefined)
})
