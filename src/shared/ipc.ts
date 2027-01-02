import type { BrowserViewport } from './browser-viewport'
import type { WindowGradient } from './appearance'
import type { ApiKeyPools } from './api-keys'
import type { PortablePasswordState } from './credential-vault'
import type { FileNameSearchRequest, FileNameSearchResult } from './file-name-search'
import type { HtmlArtifactPreviewResult } from './html-artifact-preview'
import type { HtmlEditPatch } from './html-edit-patch'
import type { ViewResyncRequest } from './view-resync'
import type { WorktreeSetupInfo, WorktreeSetupProgress } from './worktree-setup'
import type { ArtifactLibraryResult, SaveInlineArtifactInput, SaveInlineArtifactResult } from './artifact-library'
import type { McpSettingsMutation, McpSettingsResult, McpSettingsSnapshot } from './mcp-settings'

export type {
  CustomProviderDiscoverResult,
  CustomProviderSyncResult,
  CustomProviderInput,
  CustomProviderTestResult,
  CustomProviderView,
  LocalLauncherDetectResult,
  LocalLauncherInput,
  LocalLauncherModelView,
  LocalLauncherSaveResult,
  LocalLauncherView,
  LocalModelInput,
  LocalModelServer,
  ModelsShrink
} from './custom-provider'
import type {
  CustomProviderDiscoverResult,
  CustomProviderSyncResult,
  CustomProviderInput,
  CustomProviderTestResult,
  CustomProviderView,
  LocalLauncherDetectResult,
  LocalLauncherInput,
  LocalLauncherSaveResult,
  LocalLauncherView,
  LocalModelInput,
  LocalModelServer,
  ModelsShrink
} from './custom-provider'
import type { CheckpointPreview, CheckpointRecord, CheckpointRestoreResult, CheckpointView, SessionChanges, SessionFileDiff, SessionFileRevert, TurnUndoScope, WorkspaceFit } from './checkpoints'
import type { GitChangesOptions, GitChangesResult, GitDiffRequest, GitDiffResult, GitPathScreen, GitRefOption, GitRemoteIdentity, GitRepoState } from './git'
import type { GithubBridge } from './github'
export type {
  GitActionExpected,
  GitActionKind,
  GitActionRequest,
  GitActionResult,
  GitFailure,
  GitFailureCode
} from './git-actions'
import type { GitActionExpected, GitActionRequest, GitActionResult } from './git-actions'
import type { ApprovalAnswerIdentity, ApprovalChoice, ApprovalReceipt, ApprovalRequest, PermissionMode, SessionGrantInfo } from './approval'
import type { GitInstallProgress, GitRuntimeStatus } from './git-runtime'
export type { GitInstallProgress, GitRuntimeStatus } from './git-runtime'
export type { ApprovalAnswerIdentity, ApprovalChoice, ApprovalKind, ApprovalReceipt, ApprovalRequest, ApprovalSnapshot, PermissionMode } from './approval'
import type { BrowserLoadFailure } from './browser-navigation'
import type { LocalServerSnapshot, LocalServerStopResult } from './local-servers'
export type { LocalServerInfo, LocalServerSnapshot, LocalServerStopResult } from './local-servers'
import type { UsageRange, UsageStatsView } from './usage-stats'
import type { YearLetterRequest, YearLetterResult, YearMaterial, YearRecap } from './year-recap'
export type UsageStatsResult = UsageStatsView & { userName: string }
export type MagpieResult = 'started' | 'active' | 'running' | 'missing' | 'failed' | 'off'
import type { SearchApiConfigView, SearchProviderId } from './search'
import type { TranslateResult } from './translate'
import type { ImageConfigPatch, ImageConfigView, ImageKeyService } from './image-config'
import type { AccountQuotaReport, CodexAccountView, ResetCreditResult } from './account-quota'
import type { OAuthAccountPools } from './oauth-accounts'
import type { QuotaForecast } from './quota-forecast'
import type { TurnOutcome } from './turn-outcome'
import type { PiExtensionSkip } from './pi-extension-skip'

export type { GitChangeEntry, GitChangesResult, GitDiffResult, GitRefOption, GitRepoState } from './git'

export interface RpcResponse {
  id?: string
  type: 'response'
  command: string
  success: boolean
  data?: unknown
  error?: string
}

export type { CapabilityStatus, SessionContextUsage, Usage, ResponseDetail, QuestionLogEntry, UIMessageImage, UIToolCall, TurnTerminalReason, TurnTimingMeta, GenerationTiming, UIMessage, ImageGenerationStage, ImageGenerationProgress, AssistantArtifact } from './ui-message'
import type { CapabilityStatus, SessionContextUsage, QuestionLogEntry, UIToolCall, UIMessage, UIMessageImage, AssistantArtifact } from './ui-message'

export type QueueMode = 'all' | 'one-at-a-time'

export interface PiRuntimePrefs {
  autoRetry: boolean
  steeringMode: QueueMode
  followUpMode: QueueMode
}

export type PiCacheWarming = 'off' | 'streaming' | 'idle'
export type PiProjectTrustDefault = 'ask' | 'always' | 'never'
export type PiShareDestination = 'auto' | 'gist' | 'radius'

export interface PiNativeSettings {
  compactionEnabled: boolean
  retryMaxRetries: number
  retryBaseDelayMs: number
  httpIdleTimeoutMs: number
  cacheWarming: PiCacheWarming
  imagesAutoResize: boolean
  imagesBlockImages: boolean
  defaultProjectTrust: PiProjectTrustDefault
  sessionShareDestination: PiShareDestination
  modelThinkingLevels: Record<string, string>
}

export type PiNativeSettingsResult =
  | { ok: true; settings: PiNativeSettings }
  | { ok: false; error: string; settings?: PiNativeSettings }

export type PiSource =
  | 'override'
  | 'env'
  | 'bundled'
  | 'global'
  | 'path'
  | 'shell'

export interface PiInfo {
  bin: string
  version?: string
  home?: string
  source?: PiSource
  bundled?: boolean
  bundledAvailable?: boolean
  error?: string
}

export interface SessionState {
  antigravity?: import('./antigravity').AntigravitySessionView
  conversationId?: string
  conversationFile?: string
  sessionId: string
  sessionFile?: string
  sessionName?: string
  model?: ModelInfo
  thinkingLevel: string
  pendingModelChange?: {
    previousModel?: ModelInfo
    previousThinkingLevel: string
  }
  availableThinkingLevels: string[]
  thinkingLevelsStatus?: CapabilityStatus
  capabilities?: ModelCapabilitySnapshot
  isStreaming: boolean
  isAgentRunning?: boolean
  runStartedAt?: number
  taskId?: string
  isCompacting: boolean
  compaction?: CompactionRun
  retry?: RetryRun
  lastCompaction?: CompactionRun
  contextFrom?: ContextFrom
  messageCount: number
  pendingMessageCount: number
  cwd: string
  autoCompactionEnabled?: boolean
  steeringMode?: QueueMode
  followUpMode?: QueueMode
}

export interface RetryRun {
  attempt: number
  maxAttempts: number
  delayMs: number
  at: number
  error?: string
}

export interface RuntimeEnvelope {
  taskId?: string
  sessionId: string
  runId: string
  projectId?: string
  generation: number
}

export type ExpectedRuntimeOwner = {
  retryOwner?: { provider: string; at?: number; attempt?: number }
  taskId?: string
  sessionId?: string
  runId: string
  projectId?: string
  generation?: number
}

export interface RunnerStatus {
  taskId?: string
  id: string
  runId: string
  sessionFile?: string
  sessionId?: string
  projectId?: string
  generation: number
  cwd: string
  running: boolean
  waiting: boolean
  failed: boolean
  conn: 'starting' | 'ready' | 'exited' | 'error'
  createdAt: number
  lastActiveAt: number
  isActive: boolean
  isolation?: 'waiting' | 'ready'
  isolationBranch?: string
  extensionSkip?: PiExtensionSkip
}

export type CommandSource = 'pi' | 'extension' | 'skill' | 'prompt' | 'yan' | 'compatibility'

export interface CommandDescriptor {
  name: string
  description?: string
  source: CommandSource
  location?: string
  module?: string
  executable: boolean
  usage?: string
  availability?: string
  hiddenInMenu?: boolean
}

export type SlashCommand = CommandDescriptor

export interface Attachment {
  id: string
  name: string
  mimeType: string
  size: number
  data: string
  preview: string
  kind?: 'image' | 'file'
  path?: string
  isDirectory?: boolean
}

export const CANVAS_CAPTURE_CHANNEL = 'yan:canvas:capture'

export interface CanvasCaptureRect {
  x: number
  y: number
  width: number
  height: number
}

export type CanvasCaptureResult =
  | { ok: true; data: string; width: number; height: number; scaleFactor: number }
  | { ok: false; error: string }

export const VIDEO_EXPORT_START_CHANNEL = 'yan:videoExport:start'
export const VIDEO_EXPORT_CANCEL_CHANNEL = 'yan:videoExport:cancel'
export const VIDEO_EXPORT_PROGRESS_CHANNEL = 'yan:videoExport:progress'

export interface VideoExportRequest {
  id: string
  path: string
  cwd?: string
  fps?: number
  scale?: number
}

export type VideoExportErrorCode =
  | 'export-busy'
  | 'bad-request'
  | 'ffmpeg-missing'
  | 'load-failed'
  | 'no-timeline'
  | 'too-long'
  | 'capture-failed'
  | 'encode-failed'
  | 'output-failed'
  | 'cancelled'
  | 'failed'

export interface VideoExportProgress {
  id: string
  frame: number
  total: number
}

export type VideoExportResult =
  | {
      ok: true
      id: string
      path: string
      frames: number
      fps: number
      width: number
      height: number
      duration: number
      bytes: number
      elapsedMs: number
    }
  | { ok: false; id: string; error: VideoExportErrorCode; detail?: string }

interface VideoExportBridge {
  start(request: VideoExportRequest): Promise<VideoExportResult>
  cancel(id: string): Promise<boolean>
  onProgress(cb: (payload: VideoExportProgress) => void): () => void
}

export const HTML_EDIT_APPLY_CHANNEL = 'yan:htmlEdit:apply'
export const HTML_EDIT_UNDO_CHANNEL = 'yan:htmlEdit:undo'

export type HtmlEditError =
  | 'not-html'
  | 'denied'
  | 'missing'
  | 'too-large'
  | 'encoding'
  | 'conflict'
  | 'draft'
  | 'offset'
  | 'styles'
  | 'attributes'
  | 'text'
  | 'text-children'
  | 'empty'
  | 'undo'
  | 'failed'

export interface HtmlEditRequest {
  path: string
  cwd?: string
  sha256: string
  frameHash: string
  sourceOffset: number
  tag: string
  patch: HtmlEditPatch
}

export interface HtmlEditUndoRequest {
  path: string
  cwd?: string
  sha256: string
}

export type HtmlEditResult =
  | { ok: true; sha256: string }
  | { ok: false; error: HtmlEditError; detail?: string }

export interface ModelInfo {
  id: string
  accountDefault?: boolean
  ultrafastSupported?: boolean
  name: string
  provider: string
  api?: string
  local?: boolean
  reasoning: boolean
  reasoningStatus?: CapabilityStatus
  input?: Array<'text' | 'image' | string>
  inputStatus?: CapabilityStatus
  contextWindow: number
  contextWindowStatus?: CapabilityStatus
  contextWindowAssumed?: boolean
  maxTokens?: number
  maxTokensStatus?: CapabilityStatus
  thinkingLevels?: string[]
  cost?: { input: number; output: number; cacheRead?: number; cacheWrite?: number }
}


export interface ModelCapabilitySnapshot {
  modelKey: string
  reasoning: CapabilityStatus
  input: {
    status: CapabilityStatus
    modalities: Array<'text' | 'image' | string>
  }
  contextWindow: {
    status: CapabilityStatus
    value?: number
  }
  maxTokens: {
    status: CapabilityStatus
    value?: number
  }
  thinkingLevels: {
    status: CapabilityStatus
    values: string[]
  }
}

export interface TokenCounts {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface PiContextSourceEntry { name: string; tokens: number }

/** pi `get_session_stats` `contextSources`: estimated tokens of the system part of the next request. */
export interface PiContextSources {
  sections: PiContextSourceEntry[]
  contextFiles: PiContextSourceEntry[]
  skills: PiContextSourceEntry[]
  mcpServers: Array<PiContextSourceEntry & { section: string }>
  tools: Array<PiContextSourceEntry & { mcp: boolean; declared: boolean }>
}

export interface SessionStats {
  tokens?: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    total: number
  }
  cost?: number
  costEstimated?: number
  overheadUsage?: TokenCounts
  countedUntil?: number | null
  contextUsage?: SessionContextUsage
  contextSources?: PiContextSources
  toolCalls: number
  userMessages: number
  assistantMessages: number
}

export interface QueueItem {
  id: string
  text: string
  images?: { data: string; mimeType: string }[]
}

export interface QueueState {
  steering: QueueItem[]
  followUp: QueueItem[]
}

export type QueueEditOp =
  | { op: 'move'; id: string; direction: 'up' | 'down' }
  | { op: 'edit'; id: string; text: string; images?: QueueItem['images'] }
  | { op: 'remove'; id: string }
  | { op: 'clear'; expected?: { queue: QueueState; taskId?: string } }

export interface QueueSnapshot {
  steering: string[]
  followUp: string[]
  items?: QueueState
}

export interface SessionTodo {
  text: string
  done: boolean
  status?: TodoStatus
}

export type TodoStatus = 'pending' | 'running' | 'done' | 'blocked'

export interface SessionTodoSnapshot {
  id: string
  todos: SessionTodo[]
  round: number
  scope?: string
}

export interface SessionSearchHit {
  path: string
  snippet: string
  matches: number
  updatedAt: number
}

export interface SessionSearchResult {
  hits: SessionSearchHit[]
  indexed: number
  total: number
}

export interface SessionSummary {
  id: string
  path: string
  cwd: string
  title: string
  named: boolean
  parentSession?: string
  branchOrigin?: string
  lastActivityAt?: number
  lastReply?: { id: string; at: number; text: string }
  createdAt: number
  updatedAt: number
  messageCount: number
  model?: string
  projectId?: string
  scope?: SessionScope
  lastOpenedAt?: number
  archivedAt?: number
  pinned?: boolean
  snoozedUntil?: number
  markedUnread?: boolean
  projectCandidates?: string[]
  worktreeBranch?: string
}

export type SessionScope = 'global' | 'project' | 'pending'

export interface SessionSelection {
  model?: string
  thinkingLevel?: string
  thinkingOptions?: { id: string; name: string }[]
  thinkingKnown?: boolean
  autoCompactionEnabled?: boolean
  // Last context occupancy recorded in the session file; contextWindow only when the backend reported its own.
  context?: { tokens: number; estimated?: true; contextWindow?: number; contextFrom?: ContextFrom }
}

export type SessionQuoteResult =
  | { ok: true; path: string; messages: number }
  | { ok: false; error: 'not_session' | 'read' | 'write' }

export interface SessionMoveRecord {
  at: number
  fromProjectId?: string
  toProjectId?: string
  fromScope: SessionScope
  toScope: SessionScope
}

export interface SessionLayoutEntry {
  sessionId: string
  sessionFile?: string
  cwd: string
  scope: SessionScope
  projectId?: string
  projectCandidates?: string[]
  createdAt: number
  updatedAt: number
  lastOpenedAt?: number
  archivedAt?: number
  pinned?: boolean
  snoozedUntil?: number
  markedUnread?: boolean
  moveHistory: SessionMoveRecord[]
}

export interface SessionLayoutDocument {
  version: 1
  entries: SessionLayoutEntry[]
}

export interface PeekOptions {
  trackSync?: boolean
  ifVersion?: string | null
  shareTextBlocks?: boolean
  readOnlyPane?: 'tail' | 'full'
}

export type HistoryDamage = 'header' | 'gap' | 'partial' | 'tail'

export interface PeekResult {
  damaged?: HistoryDamage
  partialTail?: true
  sharedText?: {
    blocks: string[]
    fields: [message: number, field: 'text' | 'thinking' | number, blocks: number[]][]
  }
  version?: string
  messages: UIMessage[]
  total: number
  truncated: number
  bytes: number
  sessionId?: string
}

export type AuthStatus = 'ready' | 'missing' | 'unknown'

export interface CodexLoginResult {
  ok: boolean
  accountId?: string
  error?: string
}

export interface StorageInfoView {
  agentDir: string
  realDir: string
  relocated: boolean
  movable: boolean
  bytes: number
  pendingTarget?: string
  strandedBackup?: string
  oldCopy?: { path: string; bytes: number }
  lastResult?: { ok: boolean; at: number; from: string; to: string; error?: string; leftover?: string }
}

export interface IncompleteRestoreView {
  path: string
  at: number
  bytes: number
  error?: string
}

export interface ComputerUseStatusView {
  supported: boolean
  enabled: boolean
  interactionUncertain: boolean
}

export interface ComputerUseActionResult {
  ok: boolean
  cancelled?: boolean
  error?: string
  log?: string
  needsManual?: boolean
}

export interface OAuthLoginResult {
  ok: boolean
  cancelled?: boolean
  error?: string
}

export type OAuthLoginEvent =
  | { provider: string; type: 'auth_url'; url: string; message?: string }
  | { provider: string; type: 'device_code'; userCode: string; url: string; expiresInSeconds?: number }
  | { provider: string; type: 'progress'; message: string }
  | {
      provider: string
      type: 'prompt'
      promptId: number
      kind: 'manual_code' | 'text' | 'select'
      message: string
      placeholder?: string
      options?: { id: string; label: string }[]
    }
  | { provider: string; type: 'prompt_closed'; promptId: number }
  | { provider: string; type: 'done' }

export type AuthKind = 'subscription' | 'api_key'

export interface CustomProviderResult {
  ok: boolean
  errors?: string[]
  providers?: CustomProviderView[]
  shrink?: ModelsShrink[]
}

export interface ToolStatus {
  ok: boolean
  path?: string
  managed?: boolean
  reason?: ToolMissingReason
}

export type ToolMissingReason =
  | { code: 'shell-path-missing'; path: string }
  | { code: 'bash-missing'; shell: 'pwsh' | 'powershell' }
  | { code: 'git-missing' }

export interface ToolchainStatus {
  platform: string
  bash: ToolStatus
  git: ToolStatus
  pwsh?: ToolStatus
}

export interface ApiKeyCheck {
  state: 'ok' | 'rejected' | 'unknown'
}

export interface AuthProviderInfo {
  id: string
  name: string
  kind: AuthKind
  envVar: string
  authKey: string
  loginCmd?: string
  inAppLogin?: boolean
  status: AuthStatus
  source?: 'auth.json' | 'env'
  envShadowed?: boolean
}

export interface ProjectRecord {
  id: string
  cwd: string
  name: string
  archived: boolean
  createdAt: number
  updatedAt: number
  iconColor?: number
  iconText?: string
  /** Sorts first in project pickers; sidebar grouping order ignores it. */
  pinned?: boolean
}

export interface ProjectDirectoryChange {
  projectId: string
  expectedCwd: string
  cwd: string
}

export type ProjectDirectoryResult = { ok: true; settings: AppSettings } | { ok: false; error: string }

export interface AppSettings {
  lastMainModel?: import('./model-selection').ModelChoice
  modelFavorites?: import('./model-selection').ModelChoice[]
  modelHidden?: import('./model-selection').ModelChoice[]
  modelProviderOrder?: string[]
  codexBadges?: import('./codex-badge').CodexBadges
  cwd: string
  theme: 'dark' | 'light'
  themeFollowSystem?: boolean
  darkStyle?: 'gray' | 'oled'
  timeFormat?: 'h12' | 'h23'
  renderMath?: boolean
  diffIgnoreWhitespace?: boolean
  titleInstructions?: string
  lang: 'zh-CN' | 'en-US'
  piBin?: string
  codemode?: 'auto' | 'on' | 'off'
  asciiBackground?: boolean
  autoArchiveDays?: number
  keepAwake?: boolean
  keepAwakeWhileWorking?: boolean
  visualAnswers?: boolean
  autoCompactTokens?: number
  idleCompaction?: boolean
  fontUi?: 'sans' | 'serif' | 'maple' | 'custom'
  fontUiCustom?: string
  fontCode?: 'maple' | 'custom'
  fontCodeCustom?: string
  fontSizeUi?: number
  streamWidth?: number
  composerHeight?: number
  reduceMotion?: boolean
  scrollbars?: 'auto' | 'always'
  glassOpacity?: number
  sessionBarOpacity?: number
  windowGlass?: 'side' | 'full' | 'off' | 'gradient'
  windowGlassOpacity?: number
  windowGradient?: WindowGradient
  contrast?: number
  codeWrap?: boolean
  panelMotionMs?: number
  sidebarLayout?: 'projects' | 'flat'
  cloneDir?: string
  keepAwakeOnBattery?: boolean
  checkpointsEnabled?: boolean
  userAddressEnabled?: boolean
  guardOutsideWrites?: boolean
  permissionMode?: PermissionMode
  guardAllowRoots?: string[]
  browserAllowedSites?: string[]
  browserSearchEngine?: string
  browserZoom?: number
  linkOpenTarget?: 'builtin' | 'external'
  nativeWebSearch?: boolean
  defaultSessionSpeed?: import('./fast-mode').FastMode
  sessionSpeeds?: import('./fast-mode').SessionSpeeds
  compressArchivedSessions?: boolean
  magpieSync?: boolean
  thinkingDisplay?: 'summarized' | 'updates'
  translateService?: 'bing' | 'google' | 'model'
  translateTarget?: 'auto' | 'zh-Hans' | 'zh-Hant' | 'en' | 'ja' | 'ko'
  translateModel?: string
  /** 是否允许 Agent 搜索与分段读取历史会话（默认开） */
  historySearchEnabled?: boolean
  /** 设为「不让其他项目查到」的项目 ID 列表 */
  historySearchExcludedProjects?: string[]
  /** 是否开启后台自动整理习惯（默认关） */
  memoryAutoOrganize?: boolean
  /** 后台整理所选模型（provider/modelId），未选时不运行 */
  memoryOrganizeModel?: string
  recentCwds: string[]
  projectNames: Record<string, string>
  projects: ProjectRecord[]
  providerBudgets: Record<string, number>
  rightPanelOpen: boolean
  alwaysOnTop: boolean
  closeAction?: 'tray' | 'quit'
  uiScale: number
  profile: UserProfile
  subagentNotify?: boolean
  streamLoopAutoContinue?: boolean
  quotaAutoResume?: boolean
  subscriptionSchedule?: import('./subscription-schedule').SubscriptionSchedule
  apiKeyFailover?: boolean
  accountFailover?: boolean
  subagentHistoryPrune?: boolean
  promptSuggestions?: boolean
  promptSuggestionsLocal?: boolean
  suggestionInk?: import('./suggestion-ink').SuggestionInk
  workspaceTiles?: boolean
  streamPlanCard?: boolean
  smoothText?: boolean
  frictionRecorder?: boolean
  telemetry?: boolean
  usageCurrency?: import('./currency').UsageCurrencySettings
  remoteAccess?: import('./remote-protocol').RemoteAccessSettings
  voiceInput?: import('./voice-input').VoiceInputSettings
  sendKey: 'auto' | 'enter' | 'ctrlEnter'
  queuePlacement?: 'side' | 'above'
  responseDetail: 'brief' | 'standard' | 'detailed'
  density: 'compact' | 'standard' | 'comfortable'
  sound: SoundSettings
  shortcutOverrides?: import('./shortcuts').ShortcutOverrides
}

export type SoundEvent = 'done' | 'question' | 'error'

export interface SoundSettings {
  enabled: boolean
  volume: number
  notifications: boolean
  /** 每个事件响不响 */
  events: Record<SoundEvent, boolean>
  /** 每个事件弹不弹系统通知 */
  popups: Record<SoundEvent, boolean>
}

export interface AttentionNotify {
  kind: SoundEvent
  title: string
  body?: string
  model?: { provider?: string; id?: string }
  sessionId?: string
}

export const SOUND_VOLUME_MIN = 0
export const SOUND_VOLUME_MAX = 1

export interface ProviderQuota {
  provider: string
  supported: boolean
  remaining?: number
  total?: number
  used?: number
  currency?: string
  label?: string
  error?: string
  staleError?: string
  windows?: QuotaWindow[]
  balance?: { label: string; amount: number | null; currency: string }
  checkedAt: number
}

export interface QuotaWindow {
  id: string
  label: string
  used: number
  total: number
  resetAt?: number
  exceeded?: boolean
  informational?: boolean
  estimated?: boolean
  durationMs?: number
  allowsOverage?: boolean
  forecast?: QuotaForecast
}

export interface CompactionInfo {
  enabled: boolean
  reserveTokens: number
  keepRecentTokens: number
  contextWindow: number
  threshold: number
  cappedByInkstone?: boolean
  custom: boolean
  scope?: 'global' | 'project'
  projectIgnored?: boolean
}

export type CompactionReason = 'manual' | 'threshold' | 'overflow' | 'idle'

export type CompactionStatus = 'running' | 'completed' | 'declined' | 'failed' | 'cancelled'

export interface CompactionRun {
  status: CompactionStatus
  reason?: CompactionReason
  reasonRaw?: string
  startedAt?: number
  endedAt?: number
  error?: string
  entryId?: string
  firstKeptEntryId?: string
  beforeTokens?: number
  afterTokens?: number
  afterMeasured?: boolean
  // reason 为 idle 时，距会话上一条消息过了多久
  awayMs?: number
  triggeredBy?: 'policy'
  policyStage?: 'compact' | 'emergency'
}

export interface ContextFrom {
  firstKeptEntryId?: string
  compactedAt?: number
}

export interface UserProfile {
  name: string
}

export interface PiProbe {
  ok: boolean
  cmd: string
  args: string[]
  version?: string
  source: PiSource
  home?: string
  error?: string
  tried: string[]
}

export type TerminalProgramState = 'working' | 'blocked' | 'done' | 'error' | 'idle' | 'clear'

export type TerminalBlockedKind = 'permission' | 'question' | 'auth'

export interface TerminalProgramStatus {
  state: TerminalProgramState
  kind?: TerminalBlockedKind
  progress?: number
  title?: string
  app?: string
}

export interface TerminalSessionInfo {
  id: string
  title: string
  shell: string
  cwd: string
  cols: number
  rows: number
  alive: boolean
  exitCode?: number | null
  status?: TerminalProgramStatus
  owner?: string
}

export interface TerminalSnapshot extends TerminalSessionInfo {
  buffer: string
  seq: number
}

export interface TerminalStartRequest {
  cwd?: string
  strictCwd?: boolean
  fallbackCwd?: string
  cols?: number
  rows?: number
  owner?: string
  title?: string
}

export interface TerminalProcessEntry {
  pid: number
  name: string
}

export interface TerminalProcessList {
  ok: boolean
  processes: TerminalProcessEntry[]
  more?: number
}

export interface TerminalAvailability {
  available: boolean
  error?: string
}

export interface BrowserState {
  sessionId?: string
  open: boolean
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  activeTabId?: string
  tabs?: BrowserTabState[]
  userControl?: boolean
  agentSessionId?: string
  userControlRequest?: { reason: string; sessionId: string; at: number }
  lastDownload?: { path: string; filename: string; size?: number; source?: string }
  permissions?: BrowserPermissionRecord[]
  blockedRequests?: BrowserBlockedRequest[]
  mode?: 'embedded' | 'external' | 'user'
  loadError?: BrowserLoadFailure
  external?: BrowserExternalState
}

export interface BrowserPermissionRecord {
  permission: string
  origin: string
  status: 'allowed' | 'blocked'
  at: number
}

export interface BrowserBlockedRequest {
  host: string
  reason: 'private-host' | 'dns-rebind'
  from: string
  at: number
  count: number
}

export interface BrowserExternalState {
  url: string
  title: string
  loading: boolean
  profileDir?: string
  debuggingPort?: number
}

export interface BrowserLoginImport {
  copied: number
  failed: number
  skipped: number
}

export interface BrowserLoginImportProfile {
  id: string
  name: string
  isDefault: boolean
}

export interface UserBrowserStatusView {
  running: boolean
  connections: Array<{ browser: 'chrome' | 'edge' | 'firefox'; browserVersion: string; extensionVersion: string; trustedInput: boolean; stale: boolean }>
}

export interface BrowserLoginImportSources {
  firefox: BrowserLoginImportProfile[]
}

export interface BrowserLoginImportStart {
  id: string
  url: string
  opened: boolean
  defaultBrowser: string
}

export interface BrowserLoginImportStatus {
  id: string
  phase: 'waiting' | 'importing' | 'done' | 'failed' | 'cancelled'
  connected?: boolean
  error?: 'connection_failed' | 'pairing_expired' | 'read_failed' | 'invalid_payload' | 'import_failed'
  result?: BrowserLoginImport
}

export type { BrowserViewport } from './browser-viewport'

export interface BrowserTabState {
  id: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  loadError?: BrowserLoadFailure
  viewport?: BrowserViewport
  favicon?: string
}

export interface BrowserObservation {
  generationId: string
  url: string
  title: string
  text: string
  elements: Array<{
    ref: string
    role: string
    name: string
    box: [number, number, number, number]
    disabled?: boolean
    value?: string
    href?: string
    frameId?: string
    frameUrl?: string
    offscreen?: boolean
  }>
  accessibilityNodeCount: number
  frameCount?: number
  observedFrameCount?: number
  viewport?: { width: number; height: number }
  scopeRefs?: string[]
}

export interface BrowserNetworkEntry {
  url: string
  method: string
  status?: number
  resourceType?: string
  state: 'pending' | 'finished' | 'failed'
}

export interface BrowserNetworkSnapshot {
  capturedAt: number
  entries: BrowserNetworkEntry[]
  limit: number
}

export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export type ExtensionUiMethod = 'select' | 'confirm' | 'input' | 'editor' | 'notify' | 'setStatus' | 'setWidget' | 'setTitle' | 'set_editor_text'

export interface ExtensionUiRequest {
  id: string
  method: ExtensionUiMethod
  sensitive?: boolean
  purpose?: 'approval'
  nativeConfirmation?: 'inline' | 'trust'
  packageConsentIds?: string[]
  toolCallId?: string
  title?: string
  message?: string
  options?: string[]
  /** 与 options 一一对应的说明和推荐标记，只用于显示 */
  optionDetails?: import('./question-form').QuestionFieldOption[]
  form?: import('./question-form').QuestionField[]
  placeholder?: string
  prefill?: string
  notifyType?: 'info' | 'warning' | 'error'
  statusKey?: string
  statusText?: string
  widgetKey?: string
  widgetLines?: string[]
  widgetPlacement?: 'aboveEditor' | 'belowEditor'
  text?: string
  timeout?: number
  deadline?: number
}

export interface ToolPatch {
  msgId: string
  call: UIToolCall
  outputDelta?: string
  sameArgs?: boolean
}

export type MessagePatch = Partial<UIMessage> & {
  textDelta?: string
  thinkingDelta?: string
}

export type { SubagentBrief, SubagentResult } from './subagent-brief'
export type { ClearedSubagentUsage, SubagentReviewState, SubagentDiffSummary, SubagentUsageTotals, SubagentEndReason, SubagentStopResult, SubagentRun, SubagentQuotaWait, SubagentRecovery } from './subagent-run'
import type { ClearedSubagentUsage, SubagentStopResult, SubagentRun } from './subagent-run'
import type { SubagentPatch, SubagentRunPush } from './subagent-push'
export type { SubagentPatch, SubagentRunPush } from './subagent-push'

export interface SubagentBridge {
  snapshot(): Promise<{ runs: SubagentRun[]; cleared: ClearedSubagentUsage[] }>
  list(): Promise<SubagentRun[]>
  get(id: string): Promise<SubagentRun | null>
  start(
    task: string,
    model?: string,
    isolation?: 'worktree' | 'controlled-cwd' | 'shared-cwd',
    expectedRuntime?: ExpectedRuntimeOwner
  ): Promise<{ ok: boolean; error?: string; run?: SubagentRun }>
  askSideQuestion(question: string, expectedRuntime?: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string; run?: SubagentRun }>
  stop(id: string): Promise<SubagentStopResult>
  send(id: string, message: string): Promise<{ ok: boolean; error?: string; delivery?: 'queued' | 'started' | 'resumed' }>
  dismiss(id: string): Promise<{ ok: boolean; error?: string }>
  clearFinished(ids?: string[]): Promise<void>
  clearedUsage(): Promise<ClearedSubagentUsage[]>
  merge(id: string): Promise<{ ok: boolean; error?: string }>
  discard(id: string): Promise<{ ok: boolean; error?: string }>
  watch(ids: string[]): Promise<void>
  storage(): Promise<SubagentStorageUsage>
}

export interface WorkflowBridge {
  list(): Promise<import('./workflows').WorkflowRunView[]>
  pause(id: string): Promise<{ ok: boolean; error?: string }>
  resume(id: string): Promise<{ ok: boolean; error?: string }>
  stop(id: string): Promise<{ ok: boolean; error?: string }>
  modelCall(id: string, index: number): Promise<import('./workflows').WorkflowModelCall | null>
  modelCalls(id: string): Promise<import('./workflows').WorkflowModelCall[]>
  modelIo(id: string, index: number): Promise<import('./workflows').WorkflowModelIo | null>
}

export type BrowserSiteAddResult = 'ok' | 'invalid' | 'exists' | 'blocked' | 'unavailable'

export interface SessionSyncDelta {
  anchorId: string
  anchorIndex: number
  anchorSignature: string
  messages: UIMessage[]
}

export type MainPushBody =
  | { ch: 'browser-site-ask'; payload: { id: string; origin: string; url: string } | { id: string; expired: true } }
  | { ch: 'sync'; payload: UIMessage[] }
  | { ch: 'sync-delta'; payload: SessionSyncDelta }
  | { ch: 'msg-add'; payload: UIMessage }
  | { ch: 'msg-update'; payload: { id: string; patch: MessagePatch } }
  | { ch: 'artifact'; payload: { messageId: string; artifact: AssistantArtifact } }
  | { ch: 'tool'; payload: ToolPatch }
  | { ch: 'subagent'; payload: SubagentRunPush }
  | { ch: 'subagent-patch'; payload: SubagentPatch }
  | { ch: 'subagent-remove'; payload: string }
  | { ch: 'subagent-cleared-usage'; payload: ClearedSubagentUsage[] }
  | { ch: 'workflow'; payload: import('./workflows').WorkflowRunView }
  | { ch: 'state'; payload: SessionState }
  | { ch: 'stats'; payload: SessionStats }
  | { ch: 'queue'; payload: QueueState }
  | { ch: 'queue-reclaimed'; payload: QueueSnapshot & { sessionId: string } }
  | { ch: 'todos'; payload: SessionTodo[] }
  | { ch: 'approval'; payload: ApprovalRequest }
  | { ch: 'approval-close'; payload: { id: string; sessionId?: string } }
  | { ch: 'approval-review'; payload: ApprovalRequest }
  | { ch: 'approval-review-done'; payload: { id: string } }
  | { ch: 'git-install'; payload: GitInstallProgress }
  | { ch: 'worktree-setup'; payload: WorktreeSetupProgress }
  | { ch: 'todo-history'; payload: SessionTodoSnapshot[] }
  | { ch: 'ui-request'; payload: ExtensionUiRequest }
  | { ch: 'ui-deadline'; payload: { id: string; timeout: number; deadline: number } }
  | { ch: 'ui-resolved'; payload: { id: string; by: 'desktop' | 'remote' | 'timeout' | 'discarded' } }
  | { ch: 'question-log'; payload: { sessionId: string; entries: QuestionLogEntry[] } }
  | { ch: 'approval-log'; payload: { sessionId: string; entries: ApprovalReceipt[] } }
  | { ch: 'notify'; payload: ExtensionUiRequest }
  | { ch: 'agent-error'; payload: { message: string; text: string; source: 'auto-retry' | 'stop-reason' } }
  | { ch: 'quota-resumes'; payload: import('./quota-resume').QuotaResumeWait[] }
  | { ch: 'session-timers'; payload: import('./session-timer').SessionTimer[] }
  | { ch: 'quota-wait'; payload: { provider?: string; cancel?: boolean; ifWindowFull?: boolean } }
  | { ch: 'turn-settled'; payload: { sessionId?: string; taskId?: string; outcome: TurnOutcome } }
  | { ch: 'attention-sound'; payload: { event: SoundEvent } }
  | { ch: 'status'; payload: { key: string; text?: string } }
  | { ch: 'title'; payload: string }
  | { ch: 'win-state'; payload: { maximized: boolean; alwaysOnTop: boolean } }
  | { ch: 'close-ask'; payload: null }
  | { ch: 'session-title'; payload: { sessionId: string; title: string; manual?: true } }
  | { ch: 'sessions-changed'; payload: null }
  | { ch: 'remote-preferences'; payload: import('./remote-preferences').RemotePreferences }
  | { ch: 'session-share'; payload: { sessionId: string; share: import('./session-watch').SessionShareView | null } }
  | { ch: 'watch'; payload: import('./session-watch').WatchPush }
  // 控制端配对的电脑有变化；open：点了系统通知，要在右栏打开这台电脑的面板
  | { ch: 'remote-computers'; payload: { open?: string } }
  | { ch: 'editor-text'; payload: string }
  | { ch: 'widget'; payload: { key: string; lines?: string[]; placement?: 'aboveEditor' | 'belowEditor' } }
  | { ch: 'pi-info'; payload: PiInfo }
  // providersChanged：增减了 provider，运行实例会重启，界面要等新的模型表
  | { ch: 'codex-badges-changed'; payload: null }
  | { ch: 'auth-changed'; payload: { providersChanged: boolean } }
  | { ch: 'proc'; payload: { state: 'starting' | 'ready' | 'exited' | 'stderr' | 'error'; detail?: string; code?: number | null } }
  | { ch: 'fast-mode'; payload: { sessionId: string; fastMode: import('./fast-mode').FastMode } }
  | { ch: 'ui-scale'; payload: { uiScale: number; effective: number; scaleFactor: number; autoScale: number } }
  | { ch: 'browser-state'; payload: BrowserState }
  | { ch: 'terminal-jobs'; payload: import('./terminal-jobs').TerminalJob[] }
  | { ch: 'terminal'; payload: { id: string; kind: 'data' | 'exit' | 'status' | 'agent' | 'removed'; data?: string; seq?: number; exitCode?: number | null; status?: TerminalProgramStatus; owner?: string; agentPhase?: 'start' | 'end'; agentAction?: string } }
  | { ch: 'log'; payload: { text: string; level?: 'info' | 'error' } }
  | { ch: 'search-api-hint'; payload: Record<string, never> }
  | { ch: 'runners'; payload: RunnerStatus[] }
  | { ch: 'runs'; payload: { revision: number; upsert: import('./runs').RunSnapshot[]; remove: string[] } }
  | { ch: 'tray-new-session'; payload: null }
  | { ch: 'github-clone'; payload: import('./github').GithubCloneProgress }
  | { ch: 'backup-progress'; payload: import('./data-backup').BackupProgress | null }
  | { ch: 'session-moved'; payload: { sessionId: string; sessionFile: string; cwd: string; ok: boolean; error?: string; continued?: boolean; continuationError?: string } }
  | {
      ch: 'tray-select-session'
      payload: {
        sessionFile?: string
        sessionId?: string
        projectId?: string
        scope?: SessionScope
        cwd: string
      }
    }

export type MainPush = MainPushBody & {
  runtime?: RuntimeEnvelope
  sessionKey?: string
  replay?: boolean
  resync?: boolean
}


export interface GitBridge {
  state(cwd: string, options?: { light?: boolean; fresh?: boolean }): Promise<{ repo: GitRepoState | null; expected?: GitActionExpected; error?: string }>
  refs(cwd: string): Promise<{ ok: boolean; refs: GitRefOption[]; busyBranches: string[]; error?: string }>
  action(req: GitActionRequest): Promise<GitActionResult>
  remotes(cwd: string): Promise<string[]>
  untracked(cwd: string): Promise<string[]>
  changes(cwd: string, options?: GitChangesOptions): Promise<GitChangesResult>
  screenPaths(cwd: string, paths: string[]): Promise<GitPathScreen>
  diff(req: GitDiffRequest): Promise<GitDiffResult>
  identity(cwd: string, refresh?: boolean): Promise<GitRemoteIdentity | null>
  worktrees(cwd: string): Promise<WorktreeListing>
}

export interface WorktreeInfo {
  path: string
  head: string
  branch: string | null
  bare: boolean
  main: boolean
  locked: boolean
  prunable: boolean
  ours: boolean
}

export interface WorktreeListing {
  ok: boolean
  notRepository?: true
  repoRoot: string
  worktrees: WorktreeInfo[]
  error?: string
}

export interface PackageEntryView {
  source: string
  scope: 'user' | 'project'
  name: string
  version: string | null
  description: string | null
  repository: string | null
  license: string | null
  installed: boolean
  path: string | null
}

export interface PackageListingView {
  ok: boolean
  agentDir: string
  userSettings: string
  projectSettings: string
  entries: PackageEntryView[]
  error?: string
}

export interface PackageActionView {
  kind: 'install' | 'remove' | 'update'
  source: string
  local?: boolean
  cwd: string
  allowLifecycleScripts?: boolean
}

export interface PackageActionResultView {
  ok: boolean
  output?: string
  detail?: string
  error?: string
  listing?: PackageListingView
}

export interface PackagesBridge {
  search(query: string, offset?: number): Promise<import('./plugin-market').MarketSearchResult>
  catalog(refresh?: boolean): Promise<import('./plugin-catalog').PluginCatalogView>
  exportPlugin(id: string): Promise<import('./plugin-market').PluginExportResult>
  addMcp(id: string): Promise<import('./plugin-market').PluginExportResult>
  minecraft(action: 'status' | 'install' | 'remove' | 'enable-dev' | 'disable-dev' | 'enable' | 'disable', expectedRelease?: string, keepDev?: boolean): Promise<import('./plugin-market').MinecraftPluginResult>
  codegraphStatus(cwd: string): Promise<import('./plugin-market').CodegraphStatus>
  codegraphIndex(cwd: string): Promise<{ ok: boolean; error?: string; log?: string }>
  list(cwd: string): Promise<PackageListingView>
  action(req: PackageActionView): Promise<PackageActionResultView>
}

export interface CapabilitySkillSettingView {
  id: string
  title: string
  description: string
  origin?: 'session' | 'user' | 'pi' | 'bundled' | 'other'
  acquired?: boolean
  sourceUrl?: string
  location?: string
  enabled?: boolean
  manage?: { scope: 'yan' | 'pi'; dir: string }
}

export type ManagedSkillAction = 'enable' | 'disable' | 'trash'

export interface CapabilityMcpCheckView {
  at: number
  ok: boolean
  toolCount?: number
  error?: string
}

export interface CapabilityMcpServerSettingView {
  id: string
  title: string
  transport: 'stdio' | 'http'
  enabled: boolean
  effect: 'read' | 'write' | 'external-action' | 'unknown'
  projectScoped: boolean
  endpointOrigin?: string
  status: 'ready' | 'connecting' | 'disconnected' | 'needs-auth' | 'error'
  toolCount: number | null
  ownedBy?: 'pi' | 'inkstone'
  connectedSessions?: number
  lastCheck?: CapabilityMcpCheckView
}

export interface CapabilitySettingsSnapshot {
  skills: CapabilitySkillSettingView[]
  servers: CapabilityMcpServerSettingView[]
  nativeMcpAvailable?: boolean
  configWarning: boolean
}

export interface CapabilitySearchSourceView {
  sourceId: string
  ok: boolean
  pages: number
  candidateCount: number
}

export interface CapabilitySearchCandidateView {
  candidateId: string
  kind: 'skill' | 'mcp-server'
  title: string
  summary: string
  publisher?: string
  version?: string
  requirements: string[]
  verification: 'metadata-only' | 'source-checked' | 'smoke-passed'
  installKind: 'skill-files' | 'pi-package' | 'mcp-package' | 'remote'
  score: number
  scoreReasons: string[]
}

export interface CapabilitySearchResultView {
  query: string
  reason: 'unavailable' | 'no-candidates' | (string & {}) | null
  sources: CapabilitySearchSourceView[]
  candidates: CapabilitySearchCandidateView[]
}

export interface CapabilityVerificationStatus {
  operationId: string
  state: 'connecting' | 'ready' | 'error' | 'cancelled' | 'stale'
  toolCount?: number
  error?: string
}

export interface PromptTemplateDirectories {
  user: string
  project?: string
}

export interface CapabilitiesBridge {
  snapshot(expectedSessionId?: string | null): Promise<CapabilitySettingsSnapshot>
  readGlobalInstructions(): Promise<string | null>
  saveGlobalInstructions(content: string, original: string | null): Promise<void>
  promptDirectories(): Promise<PromptTemplateDirectories>
  openPromptDirectory(path: string): Promise<{ ok: boolean; error?: string }>
  createPromptTemplate(input: { name: string; content: string }): Promise<{ ok: boolean; path?: string; error?: string }>
  discover(queryText: string): Promise<CapabilitySearchResultView>
  sessionSkill(action: 'promote' | 'remove', name: string, expectedSessionId: string): Promise<{ ok: boolean; error?: string }>
  manageSkill(action: ManagedSkillAction, scope: 'yan' | 'pi', dir: string): Promise<{ ok: boolean; error?: string }>
  revealSkill(location: string): Promise<{ ok: boolean; error?: string }>
  verify(serverId: string): Promise<{ ok: boolean; operationId?: string; error?: string }>
  verification(operationId: string): Promise<CapabilityVerificationStatus | null>
  mcpServices(): Promise<McpSettingsSnapshot>
  changeMcpService(input: McpSettingsMutation): Promise<McpSettingsResult>
  applyMcpServices(input: { context: string; expectedSessionId: string }): Promise<McpSettingsResult>
}

export type SourceKindView = 'image' | 'file' | 'web'

export interface SourceRefView {
  sourceId: string
  sessionId: string
  kind: SourceKindView
  title: string
  ref: string
  fingerprint: string
  origin: string
  addedAt: number
  available: boolean
  error?: string
  size?: number
}

export interface SourceLinkView {
  sourceId: string
  messageId: string
  at: number
}

export interface SourcesBridge {
  list(sessionId: string): Promise<{ ok: boolean; images: SourceRefView[]; dir: string; links?: SourceLinkView[]; error?: string }>
  addImage(req: { sessionId: string; name: string; mimeType: string; base64: string }): Promise<SourceRefView | null>
  verifyFiles(req: { sessionId: string; entries: { path: string; name?: string; addedAt?: number }[] }): Promise<SourceRefView[]>
  link(req: { sessionId: string; sourceIds: string[]; messageId: string }): Promise<{ ok: boolean; added: number; skipped: number; error?: string }>
}

export interface WebSearchSourceView {
  title: string
  url: string
  domain: string
  snippet: string
  source: string
  readState?: 'discovered' | 'read' | 'partial'
  published?: string
  fetchedAt?: string
  cached?: boolean
}

export interface WebSearchPageView {
  title: string
  url: string
  domain: string
  excerpt: string
  fetchedAt?: string
  cached?: boolean
  truncated?: boolean
  sourceTruncated?: boolean
}

export type WebSearchOpView =
  | { ok: true; kind: 'search'; sources: WebSearchSourceView[] }
  | { ok: true; kind: 'fetch'; page: WebSearchPageView }
  | { ok: false; error: string }

export const SEARCH_OPS_READ_CHANNEL = 'yan:searchOps:read'
export const SEARCH_SITE_ICON_CHANNEL = 'yan:searchOps:siteIcon'

export interface SearchOpsBridge {
  read(operationId: string): Promise<WebSearchOpView>
  siteIcon(url: string): Promise<string | null>
}

export interface AttachmentUsage {
  files: number
  bytes: number
}

export interface SubagentStorageUsage {
  records: number
  recordBytes: number
  sessionBytes: number
  patchBytes: number
  untrackedBytes: number
  outputsBytes: number
  maxBytes: number
  outputsMaxBytes: number
}

export interface AttachmentPruneResult {
  removed: number
  bytes: number
  kept: number
}

export interface VisibleRunnerSession {
  focused?: boolean
  sessionId?: string
  sessionFile?: string
}

export type DeepLinkIntent =
  | { action: 'session'; sessionId: string; entryId?: string }
  | { action: 'new-session'; text?: string }
  | { action: 'settings'; section: string }

export interface PinnedNetworkStatus {
  guard: { status: 'idle' | 'starting' | 'ready' | 'system-proxy' | 'failed'; reason: string }
  routing: { direct: number; upstream: number; unsupported: number; lastUpstream: string }
}

export interface MarketBridge {
  overview(cwd?: string, refresh?: boolean): Promise<import('./market').MarketOverviewResult>
  search(request: import('./market').MarketSearchRequest): Promise<import('./market').MarketSearchResponse>
  inspectPi(source: string, cwd?: string): Promise<import('./market').MarketActionResult>
  adaptPi(request: import('./market').MarketAdaptPiRequest): Promise<import('./market').MarketActionResult>
  installMcp(request: import('./market').MarketInstallMcpRequest): Promise<import('./market').MarketActionResult>
  installArchive(spec: import('./market').MarketArchiveSpec, enabledFeatures?: string[]): Promise<import('./market').MarketActionResult>
  removeArchive(spec: import('./market').MarketArchiveSpec): Promise<import('./market').MarketActionResult>
  saveSources(config: import('./market').MarketSourcesConfig): Promise<import('./market').MarketSourcesConfig>
}

export interface PiCustomBridge {
  stack(cwd?: string): Promise<import('./pi-custom').PiEffectiveStackSnapshot>
  readInstruction(id: import('./pi-custom').PiInstructionSlotId, cwd?: string): Promise<{ ok: boolean; path?: string; content: string | null; error?: string }>
  saveInstruction(id: import('./pi-custom').PiInstructionSlotId, content: string, expectedOriginal: string | null, cwd?: string): Promise<import('./pi-custom').PiCustomActionResult>
  packageComponents(source: string, scope: 'user' | 'project', cwd?: string): Promise<import('./pi-custom').PiPackageComponentsView>
  savePackageComponents(request: import('./pi-custom').PiSavePackageComponentsRequest): Promise<import('./pi-custom').PiCustomActionResult>
  toggleLocalExtension(path: string, enable: boolean, cwd?: string): Promise<import('./pi-custom').PiCustomActionResult>
  createLocalExtension(request: import('./pi-custom').PiCreateLocalAssetRequest): Promise<import('./pi-custom').PiCustomActionResult>
  createLocalSkill(request: import('./pi-custom').PiCreateLocalAssetRequest): Promise<import('./pi-custom').PiCustomActionResult>
  openPath(targetPath: string, cwd?: string): Promise<import('./pi-custom').PiCustomActionResult>
  reloadSession(): Promise<import('./pi-custom').PiCustomActionResult>
  readProjectSettings(cwd?: string): Promise<import('./pi-custom').PiProjectSettingsView>
  saveProjectSettings(cwd: string, override: import('./pi-custom').PiProjectSettingsOverride): Promise<import('./pi-custom').PiCustomActionResult>
  saveProjectSettingsRaw(cwd: string, rawJson: string): Promise<import('./pi-custom').PiCustomActionResult>
  readModelsJson(): Promise<import('./pi-custom').PiModelsJsonView>
  saveCustomProvider(request: import('./pi-custom').PiSaveCustomProviderRequest): Promise<import('./pi-custom').PiCustomActionResult>
  removeCustomProvider(id: string): Promise<import('./pi-custom').PiCustomActionResult>
  listProfiles(cwd?: string): Promise<import('./pi-custom').PiProfilesView>
  saveProfile(profile: Omit<import('./pi-custom').PiAgentProfile, 'builtin'>): Promise<import('./pi-custom').PiCustomActionResult>
  deleteProfile(id: string): Promise<import('./pi-custom').PiCustomActionResult>
  applyProfile(id: string, scope: 'global' | 'project', cwd?: string): Promise<import('./pi-custom').PiCustomActionResult>
  cancelProfile(scope: 'global' | 'project', cwd?: string): Promise<import('./pi-custom').PiCustomActionResult>
}

export interface YanBridge {
  antigravity: import('./antigravity').AntigravityBridge<ExpectedRuntimeOwner>
  readonly probeMode: boolean
  readonly windowMaterial: string
  pinnedNetwork: {
    status(): Promise<PinnedNetworkStatus>
  }

  appUpdate: {
    status(): Promise<import('./app-update').AppUpdateStatus>
    check(): Promise<import('./app-update').AppUpdateStatus>
    automatic(enabled: boolean): Promise<import('./app-update').AppUpdateStatus>
    download(version: string): Promise<import('./app-update').AppUpdateStatus>
    whatsNew(): Promise<import('./app-update').AppUpdateWhatsNew | null>
    whatsNewSeen(version: string): Promise<void>
    install(version: string): Promise<{ ok: boolean; error?: string }>
    installLater(version: string, automatic: boolean): Promise<import('./app-update').AppUpdateStatus>
    hold(held: boolean): Promise<void>
  }
  selectSession(target: {
    sessionFile?: string
    sessionId?: string
    projectId?: string
    scope?: SessionScope
    cwd: string
    preview?: boolean
  }): Promise<{
    ok: boolean
    id?: string
    runId?: string
    sessionId?: string
    generation?: number
    via?: 'hit' | 'reuse' | 'new'
    deferred?: boolean
    deferredReason?: 'stopping' | 'limit' | 'preview'
    selection?: SessionSelection
    error?: string
  }>
  setVisibleRunnerSessions(sessions: VisibleRunnerSession[]): Promise<boolean>
  runnerStatuses(): Promise<RunnerStatus[]>
  runs: {
    snapshot(): Promise<{ revision: number; runs: import('./runs').RunSnapshot[] }>
    markSeen(runId: string): Promise<{ ok: boolean }>
  }
  sessionTransfer: import('./session-transfer').SessionTransferBridge
  start(): Promise<{ ok: boolean; error?: string; state?: SessionState }>
  send(text: string, images?: { data: string; mimeType: string }[], mode?: 'steer' | 'followUp', expectedRuntime?: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string }>
  steerQueued(queueId: string, expectedRuntime: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string }>
  removeQueued(queueId: string, expectedRuntime: ExpectedRuntimeOwner): Promise<{ ok: boolean; text?: string; images?: QueueItem['images']; error?: string }>
  queueEdit(arg: QueueState | QueueEditOp, expectedRuntime: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string; dropped?: QueueItem[] }>
  abort(expectedRuntime?: ExpectedRuntimeOwner): Promise<QueueSnapshot & { error?: string }>
  newSession(target?: { cwd?: string; projectId?: string; scope?: SessionScope; worktree?: boolean; setupId?: string; activate?: boolean }): Promise<{
    ok: boolean
    error?: string
    id?: string
    runId?: string
    sessionId?: string
    generation?: number
    worktree?: WorktreeSetupInfo
  }>
  moveSession(sessionId: string, projectId: string | null, cwd?: string): Promise<{
    ok: boolean
    error?: string
    entry?: SessionLayoutEntry
    cwdChanged?: boolean
  }>

  setSessionArchived(sessionId: string, archived: boolean): Promise<{ ok: boolean; error?: string }>
  translateText(text: string): Promise<TranslateResult>
  archivedCompression(run: boolean): Promise<{ supported: boolean; files: number; savedBytes: number }>
  setSessionPinned(sessionId: string, pinned: boolean): Promise<{ ok: boolean; error?: string }>
  setSessionSnoozed(sessionId: string, until: number | null): Promise<{ ok: boolean; error?: string }>
  setSessionMarkedUnread(sessionId: string, marked: boolean): Promise<{ ok: boolean; error?: string }>
  nativeSession(request: import('./native-session-host').NativeSessionHostRequest): Promise<import('./native-session-host').NativeSessionHostResult>
  compact(customInstructions: string | undefined, expected: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string }>
  compactionInfo(cwd: string, contextWindow: number): Promise<CompactionInfo | null>
  renameSession(name: string, expected: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string }>

  fork(entryId: string, expected: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string; text?: string }>
  clone(expected: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string; path?: string }>
  exportHtml(outputPath: string | undefined, expected: ExpectedRuntimeOwner): Promise<{ ok: boolean; path?: string; error?: string }>
  deleteSession(path: string, opts?: { forgetMemoryIds?: string[] }): Promise<{ ok: boolean; undoToken?: string; error?: string }>
  restoreSession(undoToken: string): Promise<{ ok: boolean; error?: string }>
  listArtifactLibrary(): Promise<ArtifactLibraryResult>
  saveInlineArtifact(input: SaveInlineArtifactInput): Promise<SaveInlineArtifactResult>

  runBash(command: string, options?: { excludeFromContext?: boolean }, expectedRuntime?: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string }>
  abortBash(expected: ExpectedRuntimeOwner): Promise<void>

  listModels(): Promise<ModelInfo[]>
  setModel(provider: string, modelId: string, expected: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string }>
  setThinking(level: string, expected: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string }>
  listThinkingLevels(): Promise<string[]>

  setAutoCompaction(enabled: boolean): Promise<{ ok: boolean; error?: string }>
  setAutoRetry(enabled: boolean): Promise<{ ok: boolean; error?: string }>
  piRuntimePrefs(): Promise<PiRuntimePrefs>
  piNativeSettings(): Promise<PiNativeSettingsResult>
  setPiNativeSettings(patch: Partial<PiNativeSettings>): Promise<PiNativeSettingsResult>

  answerApproval(id: string, choice: ApprovalChoice, identity?: ApprovalAnswerIdentity, feedback?: string): Promise<{ ok: boolean }>
  holdApproval(id: string, identity?: ApprovalAnswerIdentity): Promise<{ ok: boolean }>
  pendingApprovals(): Promise<ApprovalRequest[]>
  sessionGrants(sessionId: string): Promise<SessionGrantInfo[]>
  revokeSessionGrants(sessionId: string): Promise<{ ok: boolean }>
  pendingUiRequests(): Promise<MainPush[]>
  resyncView(request: ViewResyncRequest | string): Promise<{ ok: boolean }>
  setSteeringMode(mode: QueueMode): Promise<{ ok: boolean; error?: string }>
  setFollowUpMode(mode: QueueMode): Promise<{ ok: boolean; error?: string }>

  abortRetry(expected: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string }>
  cycleModel(expected: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string; to?: string }>
  cycleModelBack(expected: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string; to?: string }>
  cycleThinking(expected: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string; to?: string }>
  lastAssistantText(expected?: ExpectedRuntimeOwner): Promise<string | null>

  piInfo(): Promise<PiInfo>
  redetectPi(): Promise<PiInfo>

  listCommands(): Promise<SlashCommand[]>

  getState(): Promise<SessionState | null>
  agentStatus(): Promise<{ state: 'starting' | 'ready' | 'exited' | 'error'; detail: string }>
  getMessages(): Promise<UIMessage[]>
  getStats(): Promise<SessionStats | null>
  cachedTitles(): Promise<Record<string, string>>
  manualTitles(): Promise<Record<string, string>>
  setManualTitle(sessionId: string, name: string): Promise<{ ok: boolean; error?: string }>
  regenerateTitle(sessionId: string): Promise<{ ok: boolean; title?: string; error?: string }>
  refreshTodos(): Promise<SessionTodo[]>

  listSessions(): Promise<SessionSummary[]>
  /** 不受侧栏 200 条上限限制的全量会话，仅含删除项目所需字段 */
  listAllSessionRefs(): Promise<Array<Pick<SessionSummary, 'id' | 'path' | 'cwd' | 'projectId' | 'archivedAt'>>>
  checkpoints: {
    /** 不给 view 就列主进程激活的那个会话的 */
    list(view?: CheckpointView): Promise<CheckpointRecord[]>
    /** 给了 turn 就只撤那一轮，不动别的文件 */
    preview(recordId: string, turn?: TurnUndoScope): Promise<CheckpointPreview>
    restore(recordId: string, turn?: TurnUndoScope): Promise<CheckpointRestoreResult>
    undo(undoId: string): Promise<CheckpointRestoreResult>
    assess(cwd: string): Promise<WorkspaceFit | null>
    sessionChanges(): Promise<SessionChanges>
    fileDiff(path: string, version: string): Promise<SessionFileDiff>
    revertFile(path: string, version: string): Promise<SessionFileRevert>
  }
  searchSessions(query: string, limit?: number): Promise<SessionSearchResult>
  resolveSessionLink(sessionId: string): Promise<{ exists: true; sessionId: string; path: string; title: string; archived?: boolean } | { exists: false }>
  sessionExclusiveMemories(path: string): Promise<Array<{ id: string; text: string }>>
  usageStats(range: UsageRange): Promise<UsageStatsResult>
  setMagpieSync(on: boolean): Promise<MagpieResult>
  yearRecap(year: number): Promise<YearRecap | null>
  yearMaterial(year: number): Promise<YearMaterial | null>
  writeYearLetter(request: YearLetterRequest): Promise<YearLetterResult>
  cancelYearLetter(): Promise<void>
  usageRates(): Promise<import('./currency').LiveUsdRates | null>

  peekSession(path: string, opts?: PeekOptions): Promise<PeekResult | { unchanged: true } | null>

  authProviders(deep?: boolean): Promise<AuthProviderInfo[]>
  codexLogin(): Promise<CodexLoginResult>
  codexLoginCancel(): Promise<void>
  oauthAccounts(): Promise<OAuthAccountPools>
  oauthAccountSwitch(provider: string, key: string): Promise<{ ok: boolean; error?: string }>
  oauthAccountRemove(provider: string, key: string): Promise<{ ok: boolean; wasActive: boolean; error?: string }>
  oauthAccountRename(provider: string, key: string, label: string): Promise<{ ok: boolean; error?: string }>
  oauthLogin(provider: string): Promise<OAuthLoginResult>
  oauthLoginAnswer(provider: string, promptId: number, value: string): Promise<boolean>
  oauthLoginCancel(provider: string): Promise<void>
  onOAuthEvent(cb: (event: OAuthLoginEvent) => void): () => void
  clearAuth(provider: string): Promise<{ ok: boolean; error?: string }>
  apiKeys(): Promise<ApiKeyPools>
  addApiKey(provider: string, key: string, label?: string): Promise<{ ok: boolean; error?: string }>
  checkApiKey(provider: string, key: string): Promise<ApiKeyCheck>
  switchApiKey(provider: string, id: string): Promise<{ ok: boolean; error?: string }>
  renameApiKey(provider: string, id: string, label: string): Promise<{ ok: boolean; error?: string }>
  removeApiKey(provider: string, id: string): Promise<{ ok: boolean; wasActive: boolean; error?: string }>
  authFileInfo(): Promise<{ path: string; exists: boolean; count: number }>
  credentialBackups(): Promise<{ count: number; startsLeft: number; daysLeft: number }>
  removeCredentialBackups(): Promise<{ ok: boolean; removed: number; failed: number; skipped: number; error?: string }>
  portablePasswordState(): Promise<PortablePasswordState>
  setPortablePassword(): Promise<{ ok: boolean; error?: string }>
  accountQuota(): Promise<AccountQuotaReport>
  accountResetCredit(provider: string, key: string, creditId: string): Promise<ResetCreditResult>
  codexAccounts(): Promise<CodexAccountView[]>
  codexAccountSwitch(key: string): Promise<{ ok: boolean; error?: string }>
  codexAccountRemove(key: string): Promise<{ ok: boolean; wasActive: boolean; error?: string }>
  toolchainStatus(): Promise<ToolchainStatus>
  gitRuntimeStatus(): Promise<GitRuntimeStatus>
  gitRuntimeInstall(): Promise<{ ok: boolean; error?: string }>
  gitRuntimeCancel(): Promise<void>
  gitRuntimeRemove(): Promise<void>
  customProviders(): Promise<CustomProviderView[]>
  plugins: import('./bundled-plugins').BundledPluginsBridge
  saveCustomProvider(input: CustomProviderInput): Promise<CustomProviderResult>
  removeCustomProvider(id: string): Promise<CustomProviderResult>
  discoverCustomModels(input: Partial<CustomProviderInput>): Promise<CustomProviderDiscoverResult>
  syncCustomProviderModels(id: string): Promise<CustomProviderSyncResult>
  detectLocalModels(): Promise<LocalModelServer[]>
  localLaunchers(): Promise<LocalLauncherView[]>
  saveLocalLauncher(provider: string, input: LocalLauncherInput): Promise<LocalLauncherSaveResult>
  renameLocalModel(provider: string, modelId: string, name: string): Promise<LocalLauncherView[]>
  addLocalModel(provider: string, input: LocalModelInput): Promise<LocalLauncherSaveResult>
  removeLocalModel(provider: string, modelId: string): Promise<LocalLauncherView[]>
  pickLocalLauncher(current?: string): Promise<string | null>
  detectLocalLauncher(provider: string, modelId?: string): Promise<LocalLauncherDetectResult>
  testCustomProvider(
    id: string,
    mode: 'endpoint' | 'billable',
    modelId?: string
  ): Promise<CustomProviderTestResult>

  completePath(prefix: string, cwd?: string, context?: FileRequestContext): Promise<PathCompletionResult>

  pickImages(): Promise<Attachment[]>
  pickFilePaths(): Promise<string[]>

  projectMemory(change?: import('./project-memory').ProjectMemoryAction): Promise<import('./project-memory').ProjectMemoryView>
  getSettings(): Promise<AppSettings>
  patchSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  loginStartup(enabled?: boolean): Promise<boolean | null>
  /** 打开系统的代理设置；没有对应页面的系统返回 ok: false */
  openNetworkSettings(): Promise<{ ok: boolean }>
  removeGuardAllowRoot(path: string): Promise<AppSettings>
  changeProjectDirectory(request: ProjectDirectoryChange): Promise<ProjectDirectoryResult>
  pickCwd(): Promise<string | null>
  setCwd(cwd: string): Promise<{ ok: boolean; cwd?: string; error?: string }>

  respondUi(res: { id: string; value?: string; confirmed?: boolean; cancelled?: boolean }): Promise<{ ok: boolean; error?: string; code?: 'not_pending' | 'pi_down' | 'invalid' }>
  extendUi(id: string, extraMs?: number): Promise<{ ok: boolean; timeout?: number; deadline?: number; error?: string }>
  startUiTimer(id: string): Promise<{ ok: boolean; timeout?: number; deadline?: number; error?: string }>

  notifyAttention(n: AttentionNotify): Promise<{ shown: boolean; simulated?: boolean; error?: string }>

  openPath(p: string): Promise<{ ok: boolean; error?: string; outcome?: 'cancelled' | 'revealed' }>
  logsDir(): Promise<string>
  revealPath(p: string): Promise<{ ok: boolean }>
  exportHtmlImage(p: string): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>
  copyImage(dataUrl: string): Promise<{ ok: boolean; error?: string }>
  stashImages(images: Array<{ data: string; mimeType: string }>): Promise<string[]>
  saveImage(dataUrl: string, suggestedName?: string): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>
  backup(
    action: import('./data-backup').BackupAction,
    options?: import('./data-backup').BackupActionOptions
  ): Promise<import('./data-backup').BackupResult>
  autoBackups: {
    list(): Promise<import('./data-backup').AutoBackupEntry[]>
    trash(path: string): Promise<{ ok: boolean; error?: string }>
    restoreCore(path: string): Promise<{ ok: boolean; cancelled?: boolean; error?: string }>
  }
  storage: {
    info(): Promise<StorageInfoView>
    pick(): Promise<string | null>
    schedule(target: string, relaunch?: boolean): Promise<{ ok: boolean; error?: string }>
    cancel(): Promise<void>
    trashOldCopy(path: string): Promise<{ ok: boolean; error?: string }>
  }
  incompleteRestores: {
    list(): Promise<IncompleteRestoreView[]>
    trash(path: string): Promise<{ ok: boolean; error?: string }>
  }

  readonly isProbe: boolean

  win: {
    minimize(): void
    maximize(): void
    close(): void
    setAlwaysOnTop(v: boolean): Promise<boolean>
    requestExit(): Promise<{
      action: 'cancelled' | 'save-and-exit' | 'interrupt-exit' | 'already-exiting'
    }>
    lifecycle(): Promise<{ tray: boolean; visible: boolean; quitting: boolean }>
  }

  onPush(cb: (msg: MainPush) => void): () => void
  onFilesChanged(cb: (payload: { watchId: string; dir: string }) => void): () => void
  onHotkey(cb: (action: 'cycleModel' | 'cycleModelBack' | 'cycleThinking') => void): () => void
  onDeepLink(cb: (intent: DeepLinkIntent) => void): () => void
  setHotkeyGuard(paused: boolean): void
  setMotionPreference(reduced: boolean): void
  getZoom(): Promise<ZoomState>
  setUiScale(v: number): Promise<ZoomState>
  listDir(rel: string, showHidden?: boolean, context?: FileRequestContext): Promise<DirListing>
  pathForFile(file: File): string
  describeFiles(paths: string[]): Promise<FileRefInfo[]>
  savePastedText(text: string, name: string): Promise<import('./pasted-text').SavedPastedText>
  quoteSession(path: string, title: string): Promise<SessionQuoteResult>
  readFileText(path: string): Promise<FileTextResult>
  readPreview(path: string, line?: number, cwd?: string, lineEnd?: number): Promise<FilePreview>
  readPreviewBytes(path: string, cwd?: string): Promise<PreviewBytes>
  prepareHtmlArtifact(path: string, cwd?: string): Promise<HtmlArtifactPreviewResult>
  releaseHtmlArtifact(url: string): Promise<void>
  prepareHtmlWidget(html: string): Promise<HtmlArtifactPreviewResult>
  statPreview(path: string, cwd?: string): Promise<{ ok: boolean; abs: string; mtimeMs: number; size: number; error?: string; directory?: boolean }>
  watchDirs(watchId: string, dirs: string[], context: FileRequestContext): Promise<{ dirs: string[]; dropped: string[] }>
  searchFileContents(request: FileContentSearchRequest): Promise<FileContentSearchResult>
  readEditableFile(path: string, cwd?: string): Promise<EditableFileView>
  writeEditableFile(path: string, text: string, expectedHash: string | null, cwd?: string): Promise<EditableFileWriteResult>
  reportUnsavedFiles(paths: string[]): Promise<number>
  searchFileNames(request: FileNameSearchRequest): Promise<FileNameSearchResult>
  quotaResume(action: 'sync' | 'arm' | 'cancel', sessionId?: string, armedAt?: number): Promise<boolean>
  sessionTimer(action: 'sync' | 'now' | 'cancel', id?: string): Promise<boolean>
  providerQuota(provider: string, monthlyBudget?: number): Promise<ProviderQuota>

  attachments: {
    usage(): Promise<AttachmentUsage>
    read(url: string): Promise<{ ok: boolean; data?: string; mimeType?: string }>
    /** 文字连同图片写进系统剪贴板；历史图片只需给附件地址 */
    copyMessage(text: string, images: UIMessageImage[]): Promise<{ ok: boolean; error?: string }>
    prune(): Promise<AttachmentPruneResult>
  }

  canvas: {
    capture(rect: CanvasCaptureRect, scope?: CanvasCaptureRect): Promise<CanvasCaptureResult>
  }

  friction: {
    capture(request: import('./friction').FrictionCaptureRequest): Promise<import('./friction').FrictionCaptureResult>
    openFolder(): Promise<string>
  }

  telemetry: {
    status(): Promise<import('./telemetry').TelemetryStatus>
    reportError(report: import('./telemetry').TelemetryRendererError): Promise<void>
    feedback(request: import('./telemetry').TelemetryFeedbackRequest): Promise<import('./telemetry').TelemetryFeedbackResult>
    feedbackLog(): Promise<import('./telemetry').FeedbackLogPreview>
  }

  htmlEdit: {
    apply(request: HtmlEditRequest): Promise<HtmlEditResult>
    undo(request: HtmlEditUndoRequest): Promise<HtmlEditResult>
  }

  videoExport: VideoExportBridge

  subagents: SubagentBridge
  workflows: WorkflowBridge

  sources: SourcesBridge
  searchOps: SearchOpsBridge
  packages: PackagesBridge
  market: MarketBridge
  piCustom: PiCustomBridge
  image: {
    config(): Promise<ImageConfigView>
    update(patch: ImageConfigPatch): Promise<{ ok: boolean; error?: string }>
    setKey(service: ImageKeyService, key: string): Promise<{ ok: boolean; error?: string }>
    clearKey(service: ImageKeyService): Promise<{ ok: boolean; error?: string }>
  }
  search: {
    apiConfig(): Promise<SearchApiConfigView>
    setApiKey(provider: SearchProviderId, key: string): Promise<{ ok: boolean; error?: string }>
    clearApiKey(provider: SearchProviderId): Promise<{ ok: boolean; error?: string }>
    setApiHintDismissed(dismissed: boolean): Promise<void>
  }
  computerUse: {
    status(): Promise<ComputerUseStatusView>
    resolveInteraction(): Promise<ComputerUseStatusView>
    set(enabled: boolean): Promise<ComputerUseActionResult>
  }
  capabilities: CapabilitiesBridge
  git: GitBridge
  github: GithubBridge

  browser: {
    activateSession(sessionId: string): Promise<BrowserState>
    getState(sessionId?: string): Promise<BrowserState>
    open(url?: string, sessionId?: string): Promise<BrowserState>
    observe(): Promise<BrowserObservation>
    network(): Promise<BrowserNetworkSnapshot>
    newTab(url?: string, sessionId?: string): Promise<BrowserState | undefined>
    switchTab(id: string, sessionId?: string): Promise<BrowserState | undefined>
    closeTab(id?: string, sessionId?: string): Promise<BrowserState | undefined>
    close(sessionId?: string): Promise<BrowserState | undefined>
    navigate(url: string, sessionId?: string): Promise<{ ok: boolean; error?: string }>
    siteAccess(sessionId: string, url: string): Promise<{ decision: 'allow' | 'deny' | 'forbidden' | 'invalid' }>
    remoteImage(sessionId: string, url: string, prompt: boolean): Promise<RemoteImageResult>
    allowedSites(): Promise<string[]>
    addAllowedSite(value: string): Promise<{ result: BrowserSiteAddResult; list: string[]; origin?: string }>
    removeAllowedSite(value: string): Promise<{ removed: boolean; list: string[] }>
    clearAllowedSites(): Promise<string[]>
    siteAskAnswer(id: string, allowed: boolean): Promise<void>
    back(sessionId?: string): Promise<{ ok: boolean; error?: string }>
    forward(sessionId?: string): Promise<{ ok: boolean; error?: string }>
    reload(sessionId?: string): Promise<{ ok: boolean; error?: string }>
    stop(sessionId?: string): Promise<{ ok: boolean; error?: string }>
    openExternal(url?: string, sessionId?: string): Promise<{ ok: boolean; error?: string }>
    releaseUserControl(sessionId?: string): Promise<BrowserState>
    openExternalChrome(url?: string): Promise<{ ok: boolean; error?: string }>
    closeExternalChrome(): Promise<BrowserState | undefined>
    clearData(): Promise<void>
    loginImportSources(): Promise<BrowserLoginImportSources>
    importFirefoxLogin(profileId?: string): Promise<BrowserLoginImportStatus>
    startLoginImport(): Promise<BrowserLoginImportStart>
    showLoginImportExtension(): Promise<void>
    loginImportStatus(id: string): Promise<BrowserLoginImportStatus>
    cancelLoginImport(id: string): Promise<BrowserLoginImportStatus>
    userBrowserStatus(): Promise<UserBrowserStatusView>
    showUserBrowserExtension(): Promise<void>
    setPermission(permission: string, origin: string, allowed: boolean): Promise<{ ok: boolean; error?: string }>
    /** 不带 sessionId：整窗那一块右栏；带：分屏里那个会话自己的位置，几边可以同时显示 */
    setBounds(bounds: BrowserBounds, sessionId?: string): Promise<void>
    setVisible(visible: boolean, sessionId?: string): Promise<void>
    snapshot(sessionId?: string): Promise<string | null>
    setViewport(viewport: BrowserViewport, sessionId?: string): Promise<void>
    localServers(): Promise<LocalServerSnapshot>
    stopLocalServer(port: number): Promise<LocalServerStopResult>
  }
  office: {
    preview(path: string, cwd?: string): Promise<import('./office').OfficeDocumentView>
  }
  voice: {
    available(): Promise<boolean>
    prepare(): Promise<{ ok: boolean; error?: string }>
    status(): Promise<import('./voice-input').VoiceInputStatus | null>
    plan(
      target: import('./voice-input').VoiceDownloadPlan['target']
    ): Promise<{ ok: true; plan: import('./voice-input').VoiceDownloadPlan } | { ok: false; error: string }>
    download(planId: string): Promise<{ ok: boolean; error?: string }>
    cancel(): Promise<void>
    pick(kind: 'binary' | 'model'): Promise<import('./voice-input').VoiceInputStatus | null>
    transcribe(wav: Uint8Array, language?: import('./voice-input').VoiceLanguage, prompt?: string): Promise<import('./voice-input').VoiceTranscribeResult>
  }

  android: {
    status(): Promise<import('./android-sdk').AndroidSdkStatus>
    install(ids: import('./android-sdk').AndroidComponentId[]): Promise<{ ok: boolean; error?: string }>
    cancel(): Promise<void>
    openSdkDir(): Promise<string>
    devices(): Promise<import('./android-sdk').AndroidDevice[]>
    boot(avd: string): Promise<void>
    watch(serial: string | null): Promise<void>
    control(serial: string, action: import('./android-sdk').AndroidControl): Promise<void>
    onFrame(cb: (frame: import('./android-sdk').AndroidFrame) => void): () => void
  }

  remote: {
    status(): Promise<import('./remote-protocol').RemoteAccessStatus | null>
    configure(settings: import('./remote-protocol').RemoteAccessSettings): Promise<import('./remote-protocol').RemoteAccessStatus | null>
    cancelPairing(): Promise<import('./remote-protocol').RemoteAccessStatus | null>
    revoke(deviceId: string): Promise<import('./remote-protocol').RemoteAccessStatus | null>
    forget(deviceId: string): Promise<import('./remote-protocol').RemoteAccessStatus | null>
    /** 配对设备的「SSH 完全控制」附加开关；只改砚记的开关，系统里的 sshd 和授权文件由用户自己动 */
    setSsh(deviceId: string, on: boolean): Promise<import('./remote-protocol').RemoteAccessStatus | null>
    setDesktop(deviceId: string, on: boolean): Promise<import('./remote-protocol').RemoteAccessStatus | null>
    /** 一键配置或清理失败后重试 */
    sshRetry(deviceId: string): Promise<import('./remote-protocol').RemoteAccessStatus | null>
    /** Windows：经一次管理员确认放行当前监听地址和端口 */
    allowFirewall(): Promise<import('./remote-protocol').RemoteFirewallResult>
    /** Windows：打开「设置 → 系统 → 可选功能」，OpenSSH 装不上时手动添加 */
    openOptionalFeatures(): Promise<{ ok: boolean }>
    relayPair(): Promise<import('./remote-protocol').RemoteAccessStatus | null>
    relayCancel(): Promise<import('./remote-protocol').RemoteAccessStatus | null>
    relayRevoke(id: string): Promise<import('./remote-protocol').RemoteAccessStatus | null>
    relayForget(id: string): Promise<import('./remote-protocol').RemoteAccessStatus | null>
    resetIdentity(): Promise<{ ok: boolean; revokedDevices?: number; hostFingerprint?: string; error?: string }>
    /** 这台电脑当控制端时配对过的电脑（不含令牌） */
    computers(): Promise<import('./remote-control').RemoteComputerView[]>
    /** 粘贴对方「设置 → 手机与远程」里的配对链接；连上后自动交 SSH 公钥 */
    pairComputer(link: string): Promise<import('./remote-control').RemoteComputerPairResult>
    saveComputer(id: string, nickname: string, linuxHost?: string): Promise<void>
    refreshComputer(id: string): Promise<import('./remote-control').RemoteComputerView | null>
    /** 请对方吊销这台设备，再从本机删掉 */
    removeComputer(id: string): Promise<boolean>
    openComputerSsh(id: string): Promise<import('./remote-control').RemoteSshOpenResult>
    installSshClient(): Promise<import('./remote-control').RemoteSshClientInstallResult>
    /** 右栏面板显示这台电脑的进度和审批 */
    showControl(id: string): Promise<{ ok: boolean; error?: string }>
    /** 面板在主窗口里的位置（CSS 像素）；null 收起 */
    controlBounds(bounds: { x: number; y: number; width: number; height: number } | null): Promise<void>
    /** 控制端登记过的 SSH 别名（输入框 @ 菜单用） */
    sshTargets(): Promise<Array<{ alias: string; computer: string; nickname?: string }>>
  }

  sessionShare: {
    start(sessionId: string, title: string): Promise<import('./session-watch').SessionShareStartResult>
    get(sessionId: string): Promise<import('./session-watch').SessionShareView | null>
    stop(sessionId: string): Promise<void>
    removeViewer(sessionId: string, deviceId: string): Promise<import('./session-watch').SessionShareView | null>
  }

  watch: {
    join(invite: string): Promise<import('./session-watch').WatchJoinResult>
    list(): Promise<import('./session-watch').WatchView[]>
    refresh(id: string): Promise<void>
    leave(id: string): Promise<void>
  }

  terminal: {
    available(): Promise<TerminalAvailability>
    list(): Promise<TerminalSnapshot[]>
    start(request?: TerminalStartRequest): Promise<TerminalSnapshot | null>
    write(id: string, data: string): Promise<boolean>
    resize(id: string, cols: number, rows: number): Promise<boolean>
    kill(id: string): Promise<boolean>
    attach(id: string): Promise<TerminalSnapshot | null>
    clear(id: string): Promise<boolean>
    processes(id: string): Promise<TerminalProcessList>
    jobs(): Promise<import('./terminal-jobs').TerminalJob[]>
    stopJob(id: string): Promise<boolean>
    clearJobs(ids?: string[]): Promise<boolean>
  }

}

export interface ZoomState {
  uiScale: number
  effective: number
  scaleFactor: number
  autoScale: number
}

export interface DirEntryLink {
  state: 'ok' | 'external' | 'dangling' | 'cycle'
  target?: string
  targetKind?: 'dir' | 'file'
}

export interface DirEntry {  name: string
  dir: boolean
  size?: number
  link?: DirEntryLink
}

export interface FileRequestContext {
  cwd: string
  projectId?: string
  generation: number
}

export type FileListingStatus = 'ok' | 'empty' | 'missing' | 'permission' | 'invalid' | 'error'

export interface PathCompletionResult {
  paths: string[]
  truncated: boolean
  status: FileListingStatus
  request?: FileRequestContext
}

export interface FileSearchRequest extends FileRequestContext {
  requestId: string
  query: string
  limit?: number
}

export interface FileSearchEntry {
  path: string
  name: string
  dir: boolean
}

export interface FileSearchResult {
  request: FileSearchRequest
  entries: FileSearchEntry[]
  status: FileListingStatus | 'partial' | 'cancelled'
  truncated: boolean
  scannedDirs: number
  skippedDirs: number
}

export type EditableFileError = 'missing' | 'binary' | 'encoding' | 'too-large' | 'denied' | 'permission' | 'error'

export interface EditableFileView {
  ok: boolean
  abs: string
  name: string
  text: string
  hash: string
  size: number
  mtimeMs: number
  error?: EditableFileError
}

export interface EditableFileWriteResult {
  status: 'saved' | 'conflict' | 'denied' | 'failed'
  hash?: string
  currentHash?: string
  error?: string
}

export interface FileContentSearchRequest extends FileRequestContext {
  requestId: string
  query: string
  limit?: number
  matchCase?: boolean
  wholeWord?: boolean
  regexp?: boolean
}

export interface FileContentHit {
  path: string
  name: string
  line: number
  text: string
  column?: number
  ranges?: Array<[number, number]>
}

export type FileContentTruncation = 'result-limit' | 'scan-limit' | 'timeout' | 'long-line'

export interface FileContentSearchResult {
  request: FileContentSearchRequest
  hits: FileContentHit[]
  status: FileListingStatus | 'partial' | 'cancelled' | 'pattern'
  truncated: boolean
  truncation?: FileContentTruncation[]
  scannedFiles: number
  skippedFiles: number
}

export interface DirListing {
  path: string
  abs: string
  entries: DirEntry[]
  skipped: string[]
  truncated: boolean
  status?: FileListingStatus
  error?: string
  totalEntries?: number
  request?: FileRequestContext
  rootName?: string
}

export type FileRefKind = 'text' | 'image' | 'pdf' | 'binary' | 'other'

export interface FileRefInfo {
  ok: boolean
  input: string
  path: string
  name: string
  size: number
  mimeType: string
  kind: FileRefKind
  isDirectory?: boolean
  error?: string
}

export interface FileTextResult {
  ok: boolean
  text?: string
  truncated?: boolean
  size?: number
  error?: string
}

export interface FileSnapshotSide {
  exists: boolean
  size: number
  hash?: string
  tooLarge?: boolean
}

export interface FileDiff {
  path: string
  before: FileSnapshotSide
  after: FileSnapshotSide
  added: number
  removed: number
  patch: string
  status: 'created' | 'deleted' | 'modified' | 'unchanged' | 'unknown'
}

export interface WorkspaceChangeFile {
  path: string
  status: 'created' | 'deleted' | 'modified' | 'unknown'
  beforeSize: number
  afterSize: number
  added: number
  removed: number
  patch: string
}

export interface WorkspaceChanges {
  root: string
  files: WorkspaceChangeFile[]
  total: number
  scanned: number
  unknown?: 'concurrent' | 'truncated' | 'unreadable'
}

export interface FilePreview {
  ok: boolean
  path: string
  abs: string
  name: string
  size: number
  kind: FileRefKind
  text?: string
  truncated?: boolean
  totalLines?: number
  windowStart?: number
  windowEnd?: number
  mtimeMs?: number
  line?: number
  lineEnd?: number
  dir?: string
  error?: string
  issue?: FilePreviewIssue
  creatable?: boolean
  media?: FilePreviewMedia
  encoding?: FilePreviewEncoding
  outsideRoot?: boolean
}

export type RemoteImageResult =
  | { ok: true; dataUrl: string; bytes: number }
  | { ok: false; code: 'needs-consent' | 'denied' | 'bad-url' | 'private-host' | 'not-image' | 'too-large' | 'http' | 'timeout' | 'network'; error?: string }

export interface PreviewBytes {
  ok: boolean
  abs: string
  name: string
  size: number
  mtimeMs?: number
  bytes?: Uint8Array
  error?: string
  issue?: FilePreviewIssue
}

export type FilePreviewIssue =
  | 'outside_root'
  | 'missing'
  | 'directory'
  | 'not_file'
  | 'invalid'
  | 'unreadable'
  | 'too_large'
  | 'binary'
  | 'media'
  | 'encoding'

export type FilePreviewMedia = 'image' | 'video' | 'audio' | 'pdf'

export type FilePreviewEncoding = 'utf8' | 'utf8-bom' | 'utf16le' | 'utf16be' | 'gb18030' | 'unknown'
