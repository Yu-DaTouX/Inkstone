import { pick } from '../shared/ui-lang'
import { fastModeEnv, fastModeSupported, sessionSpeed, type FastMode } from '../shared/fast-mode'
import { resolveImageMime } from '../shared/image-mime'
import { ANTIGRAVITY_PROVIDER } from '../shared/antigravity'
import { AntigravityBackend, type AntigravityHost } from './antigravity-backend'
import { isRestoredReadonly, restoredReadonlyMessage } from './restored-readonly'
import { EventEmitter } from 'node:events'
import { dangerGuardPrefs, getSettings } from './settings'
import { randomUUID } from 'node:crypto'
import { runPluginCommand } from './plugin-commands'
import { createPrivateInstallInputs, INSTALL_COMMANDS, runInstallCommand, runMcpAddFor, type InstallCommandHost, type InstallServices } from './agent-commands/install-command'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { listManagedSkills, managedSkillOf, type ManagedSkillEntry } from './skill-manager'
import { acquiredUserSkillNames, listSessionSkills, promoteSessionSkill, removeSessionSkill } from './capabilities/acquired-skills'
import { runArtifactPreview } from './artifact-preview-command'
import { runConsentRequestCommand } from './agent-commands/consent-request'
import { runMcpCommand } from './agent-commands/mcp-command'
import { runOfficeReadCommand } from './agent-commands/office-read'
import { runSkillRead } from './agent-commands/skill-read'
import { runSkillSave } from './agent-commands/skill-save'
import { runDangerConfirmCommand, runDangerReviewCommand } from './agent-commands/danger-confirm'
import type { ModelReviewReceiptInput } from './approval-log'
import { runFileTrashCommand } from './agent-commands/file-trash'
import { runSessionMoveCommand } from './agent-commands/session-move'
import { runSessionSuggestCommand } from './agent-commands/session-suggest'
import { runSessionMessageCommand, type SessionMessenger } from './agent-commands/session-message'
import { runTimerCommand } from './agent-commands/timer-command'
import { sessionTimers } from './session-timers-link'
import { runQuotaCommand, type QuotaCommandDeps } from './agent-commands/quota-command'
import { runArtifactExportImageCommand, runArtifactExportVideoCommand } from './agent-commands/artifact-export'
import { PiRpc, resolvePi } from './protocol'
import { assistantModelIdentity } from '../shared/assistant-model'
import { continuationPrompt } from '../shared/continuation-prompt'
import { NativeSessionRuntime, type NavigateTreeResult, type ScopedModelsSnapshot, type ProjectTrustSnapshot } from './native-session-runtime'
import { nativeActiveBranch } from './native-session-history'
import { flattenNativeTree, type NativeTreeFlatNode } from '../shared/native-session'
import { allowTrust, revokeTrust, trustStatus } from './project-trust'
import { workspaceMutationInProgress } from './workspace-mutation'
import type { ExecuteAdmissionPort } from './session-send-guard'
import { SessionItemProjector, projectHistory } from './session-items/projector'
import { planSessionSync, planSessionSyncAgainst } from './session-sync-plan'
import { rememberSyncBaseline, takeSyncBaseline } from './sync-baseline'
import { messageSyncSignature } from '../shared/session-sync'
import { QueueCoordinator } from './queue-coordinator'
import { mergeToolDetails, type ToolResultPayload } from './session-items/tool-events'
import { StreamProjection, streamGenerationTiming, streamSpeed, type StreamingState } from './stream-projection'
import { GENERATION_MISMATCH_ERROR, SessionOperationGate, generationMatches, type SessionOperation } from './session-operation-gate'
import { apiKeyLooksUnusable, isOAuthRefreshFailure, isTransientModelError, modelErrorNotice, modelErrorText } from '../shared/model-errors'
import { isVisionRejectionError, sessionVisionRejections } from '../shared/vision-rejection'
import { recordQuickTrace } from './run-trace-store'
import { accountLogId, logMainEvent, logModelEvent, modelErrorLogFields } from './main-log'
import { isAuthBlip, providerUsesOAuth, waitAuthBlip } from './auth-blip'
import { failoverApiKey } from './api-key-pool'
import { settledTurnOutcome, type TurnOutcome } from '../shared/turn-outcome'
import { MemoryRun } from './memory/memory-run'
import type { ProjectMemory } from './memory/project-memory'
import { isQuotaWaitError, isRateLimitError } from '../shared/quota-resume'
import { isSubagentNotice, parseSubagentNotice } from '../shared/subagent-notice'
import { isMailedMessage, parseAgentMessage } from '../shared/session-message'
import { isHostTextNotice } from '../shared/host-notice-text'
import { mentionedSshAliases, mentionsComputerUse } from '../shared/computer-mention'
import { agentOwnedPiArgs, nativePiToolsSupported } from '../shared/agent-context'
import { piStartFailureText } from '../shared/pi-start-failure'
import { piExtensionSkipRetryFailure, type PiExtensionSkip } from '../shared/pi-extension-skip'
import { piExtensionSkipLaunch, type PiExtensionSkipLaunch } from './pi-extension-skip'
import type { CapabilityCommandResult, CapabilityHandlers, YanCliEnv } from './capability-server'
import { CapabilityCommandError, CapabilityServer } from './capability-server'
import type { ApprovalDecision, PermissionMode } from '../shared/approval'
import {
  type ConsentAnswer,
  type ConsentKeyParts,
  type ConsentVerdict
} from '../shared/tool-consent'
import { ensureYanLauncher } from './yan-cli'
import {
  assistantError,
  imagesOf,
  toUsage,
  entryMessage,
  type PiMessage
} from './normalize'
import { serverSearchCalls } from './server-search-calls'
import { SESSIONS_DIR, SESSIONS_DIR_IS_OVERRIDE } from './sessions'
import { snapshotQueue } from './queue-items'
import { planQueueEditOp, type QueueRewriteResult } from './queue-edit'
import { contextWindowAssumed } from './custom-providers'
import { attributeCompaction, clearStaleRunning, contextFromEntry, contextFromRun, EMPTY_COMPACTION_ORIGIN, EMPTY_COMPACTION_STATE, compactedContextEstimate, measuredAfterCompaction, needsCompactedEstimate, reduceCompaction, type CompactionOrigin, type CompactionState } from './compaction'
import { AUTO_COMPACT_WINDOW_RATIO, DEFAULT_AUTO_COMPACT_TOKENS } from '../shared/context-limits'
import { PI_AGENT_DIR, YAN_DIR } from './paths'
import { androidAgentEnv } from './android/android-paths'
import { projectPackageDirs } from './packages'
import { applyTurnTimings, readTurnTimings, timingKey } from './turn-timing-store'
import { mergeCommandDescriptors } from './command-registry'
import { cachedTitles, fallbackTitle, generateTitle, manualTitleOf, setManualTitle } from './title'
import { readSessionMessages, sessionResumeError, type ReadResult } from './session-reader'
import { SessionEntriesLite } from './session-entries-lite'
import { withTrailingEntryIds } from './live-entry-ids'
import { localizeImage } from './image-store'
import { todoSnapshotsFromEntries } from './todo-snapshots'
import { applyTaskPlanOperation, currentTaskPlan, readTaskPlanLog, TaskPlanStoreError } from './task-plan-store'
import { isSafeSessionId } from './session-id'

import { questionLog } from './question-log'
import { approvalLog } from './approval-log'
import { runQuestionCommand } from './agent-commands/question-command'
import { runImageCommand } from './agent-commands/image-command'
import { createStreamLoopDetector, type LoopHit } from '../shared/stream-loop-detector'
import { AutoContinueBudget, StreamLoopGuard, streamLoopGuardEnabled } from './stream-loop-guard'
import { skillsFromCommands, type RawSkillCommand } from './capabilities/skill-service'
import { CapabilityAcquisition } from './capabilities/acquisition-commands'
import { projectCapabilityDiscovery } from './capabilities/discovery-settings'

import { BrowserCommands } from './browser-commands'
import { TerminalAgentCommands } from './terminal-agent'
import { BackgroundBashCommands } from './background-bash'
import { TerminalNoticeDelivery } from './terminal-notice-delivery'
import { PhoneAgentCommands } from './phone-agent'
import { runRemoteCommand } from './agent-commands/remote-command'
import { projectForSession, sendProjectMessage } from './remote-project'
import { ProjectHandshakeTiming } from './project-handshake-timing'
import { terminalAgentHost } from './terminal-agent-host'
import { LookupCommands } from './lookup-commands'
import { TurnTimingTracker } from './turn-timing-tracker'
import { UiRequests, questionToolCallId, type HostUiResponse, type UiAnswerResult } from './ui-requests'
import { runSignalFromUiRequest, runSignalFromUiResolved, signalFromQueueUpdate, signalsFromPiEvent } from './runs/pi-events'
import type { RunModel, RunSignal } from '../shared/runs'
import { McpConnectionManager } from './mcp/connection-manager'
import { RunnerMcpConnections, type RunnerMcpSyncOptions } from './mcp/runner-connections'
import {
  captureNativeStartupWitness,
  newBootId,
  verifyNativeStartupWitness,
  type McpNativeBootWitness,
  type McpNativeConfigReader
} from './mcp/app-native-witness'
import type { McpServerStatus } from '../shared/mcp'
import type { ApprovalOwner } from '../shared/approval'
import { closingTask, endsWithQuestion, skippedTasks, taskPlanLogEntry, type TaskAction, type TaskPlanRequest } from '../shared/task-plan'
import { titleSampleImages, titleSamples, titleSampleText, type TitleSampleMessage } from '../shared/title-samples'
import { diskFlush, writesSession } from './disk-flush'
import { noteCommandChanged, noteFileWritten, noteTurnEnd } from './checkpoints'
import { beginWork, type WorkspaceWork } from './workspace-activity'
import { beginTreeSnapshot, endTreeSnapshot, isQuietTool, isShellTool, isWriteTool, snapshotAfter, snapshotBefore, writePathOf } from './snapshots'
import type { QueueEditOp } from '../shared/ipc'
import type { BrowserActionOptions, BrowserActionReceipt, BrowserObserveOptions } from './browser/receipt'
import { ArtifactStore } from './artifacts'
import { hasBash } from './git-runtime'
import {
  capabilitySnapshot,
  modelKeyOf,
  normalizeModelInfo,
  normalizeThinkingLevels,
  resolveThinkingLevels,
  supportedThinkingLevels
} from '../shared/model-capabilities'
import { attachModelPrice } from './models/price'
import type {
  ContextFrom,
  BrowserObservation,
  BrowserNetworkSnapshot,
  BrowserState,
  ExtensionUiRequest,
  MainPush,
  AssistantArtifact,
  ModelInfo,
  QueueItem,
  QueueSnapshot,
  QueueMode,
  RetryRun,
  QueueState,
  SessionState,
  SessionStats,
  TokenCounts,
  SessionTodo,
  SlashCommand,
  ResponseDetail,
  UIMessage,
  UIToolCall
} from '../shared/ipc'
import { hasUsageNumbers } from '../shared/turns'
import { nativeModelLabel } from '../shared/codex-provider'
import { listCodexAccounts } from './codex-accounts'
import type { SubagentForkSource } from './subagent-fork'
import { captureMoveContinuation, type SessionMoveAnswer, type SessionMovePrompt } from './session-move'
import { ensureLocalModelReady } from './local-model-launch'

const COMPACT_REQUEST_TIMEOUT_MS = 300_000
const COMPACTION_TO_RUN_MS = 10_000
// pi 单次摘要限时 180 秒
const IDLE_COMPACTION_TIMEOUT_MS = 240_000
const BASH_REQUEST_TIMEOUT_MS = 30 * 60_000
const STOP_ABORT_TIMEOUT_MS = 5_000
const STOP_ABORT_BASH_TIMEOUT_MS = 2_000
const STOP_TOTAL_BUDGET_MS = 12_000
const STARTUP_STDERR_LINES = 200
const READY_POLL_DELAYS_MS = [20, 40, 60, 100, 150] as const
const piPackageVersionCache = new Map<string, string | undefined>()

async function readPiPackageVersion(home: string | undefined): Promise<string | undefined> {
  if (!home) return undefined
  if (piPackageVersionCache.has(home)) return piPackageVersionCache.get(home)
  const version = await readFile(join(home, 'package.json'), 'utf8')
    .then((text) => JSON.parse(text).version as string)
    .catch(() => undefined)
  if (version) piPackageVersionCache.set(home, version)
  return version
}

async function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, ms))
  })
  try {
    await Promise.race([work.then(() => undefined, () => undefined), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

type Push = (msg: MainPush) => void
type ExtUiPush = Extract<MainPush, { ch: 'status' | 'widget' }>

function extUiKey(msg: ExtUiPush): string {
  return `${msg.ch}:${msg.payload.key}`
}

function extUiCleared(msg: ExtUiPush): boolean {
  return msg.ch === 'status' ? msg.payload.text === undefined : !msg.payload.lines?.length
}

function extUiRemoval(msg: ExtUiPush): ExtUiPush {
  return msg.ch === 'status'
    ? { ch: 'status', payload: { key: msg.payload.key } }
    : { ch: 'widget', payload: { key: msg.payload.key, ...(msg.payload.placement ? { placement: msg.payload.placement } : {}) } }
}

export interface RunObserverContext {
  generation?: number
  taskId?: string
  sessionId: string
  sessionPath?: string
  title?: string
  model?: RunModel
}

export type RunObserver = (ctx: RunObserverContext, signal: RunSignal) => void

type BrowserCommandResult = { ok: boolean; error?: string; code?: string }
type AutoContinueScope = { rpc: PiRpc; sessionId: string; generation?: number; runId?: string; version: number; reason?: 'model-error' | 'key-failover' | 'account-switch' | 'vision-fallback' }

export type BrowserObservationResult = BrowserCommandResult & { observation?: BrowserObservation; receipt?: BrowserActionReceipt }

export interface BrowserCommandHost {
  forSession?(sessionId: string): BrowserCommandHost
  runScript?(code: string, signal?: AbortSignal): Promise<unknown>
  guide?(): Promise<string>
  getState(): BrowserState
  setAutomationOwner?(owner?: string): void
  setAgentSession?(sessionId: string): void
  getOwnedDownload?(owner: string): BrowserState['lastDownload']
  pendingDownloads?(): string[]
  navigate(url: string): Promise<BrowserCommandResult>
  back(): Promise<BrowserCommandResult>
  forward(): Promise<BrowserCommandResult>
  reload(): Promise<BrowserCommandResult>
  newTab(url?: string): Promise<BrowserState>
  switchTab(id: string): Promise<BrowserState>
  closeTab(id?: string): Promise<BrowserState>
  openExternalChrome(url?: string): Promise<BrowserCommandResult>
  closeExternalChrome(): Promise<BrowserState>
  observe(options?: BrowserObserveOptions): Promise<BrowserObservation>
  text?(): Promise<{ text: string; url: string; title: string }>
  network(): Promise<BrowserNetworkSnapshot>
  click(ref: string, options?: BrowserActionOptions): Promise<BrowserObservationResult>
  type(ref: string, text: string, options?: BrowserActionOptions): Promise<BrowserObservationResult>
  select(ref: string, value: string, options?: BrowserActionOptions): Promise<BrowserObservationResult>
  press(key: string, options?: BrowserActionOptions): Promise<BrowserObservationResult>
  scroll(deltaX: number, deltaY: number): Promise<BrowserObservationResult>
  requestUserControl(request?: { reason?: string; sessionId?: string }): BrowserState | Promise<BrowserState>
  screenshot(): Promise<{ mimeType: string; data: Buffer }>
}

export interface SubagentCommandContext {
  fromAntigravity?: boolean
  model?: string
  cwd: string
  parentSessionId?: string
  parentSessionFile?: string
  parentRunId?: string
  parentGeneration?: number
  parentTaskId?: string
  parentMessageId?: string
  projectId?: string
  imagesBefore?: number
}

export interface SubagentCommandHost {
  run(
    command: string,
    params: Record<string, unknown>,
    context: SubagentCommandContext,
    signal?: AbortSignal
  ): Promise<{ data?: unknown; summary: Record<string, unknown> }>
}


export interface ExternalApiConfirmationRequest {
  provider: 'openai' | 'compatible' | 'google' | 'doubao' | 'local'
  endpoint: string
  model: string
  prompt: string
  cwd: string
}

export type CapabilityAuthorizationChoice = 'deny' | 'allow' | 'allow-with-lifecycle-scripts'
export interface DangerConfirmPrompt {
  sessionGrant?: false
  tool: string
  detail: string
  reasons: string[]
  cwd: string
  kind?: 'permission' | 'delete' | 'foreground'
  outsideDirs?: string[]
  outsideTruncated?: boolean
  owner?: ApprovalOwner
  taskId?: string
  toolCallId?: string
  signal?: AbortSignal
  timeoutMs?: number
  onTimeout?: 'review' | 'deny'
}

export interface ToolConsentPrompt {
  parts: ConsentKeyParts
  purpose: string
  verdict: ConsentVerdict
  cwd: string
  owner?: ApprovalOwner
  taskId?: string
  sessionGrant?: false
}
export type CapabilityAuthorizationPrompt = {
  kind: 'remote-mcp' | 'local-package'
  title: string
  source: string
  projectId: string
  cwd: string
  digest: string
  endpoint?: string
  // 本会话的应用内审批卡；有它时本地包授权在对话里问，不弹系统对话框
  ask?: (request: { title: string; message: string; options: string[]; placeholder: string; timeout: number }) => Promise<HostUiResponse>
}

function stateModelKey(data: unknown): string | undefined {
  return data && typeof data === 'object' ? modelKeyOf(normalizeModelInfo((data as Record<string, unknown>).model)) : undefined
}

function normalizeQueueMode(v: unknown): QueueMode | undefined {
  return v === 'all' || v === 'one-at-a-time' ? v : undefined
}

export interface CapabilityRunOptions {
  sessionId: string
  runnerGeneration: number
  projectId: string
  opsDir: string
  binDir: string
  artifactDir: string
  devResourcesDir?: string
  preserveResult?: (command: string, operationId: string, data: unknown) => void
  execution?: ExecuteAdmissionPort
  onBashSettled?: () => void
  hasRunningSubagents?: () => boolean
  trashItem?: (path: string) => Promise<void>
  previewHtml?: (htmlPath: string, root: string, options?: { at?: number[] }) => Promise<unknown>
  exportVideo?: (
    htmlPath: string,
    root: string,
    request: { fps?: number; scale?: number; outPath?: string; signal?: AbortSignal }
  ) => Promise<unknown>
  exportImage?: (
    htmlPath: string,
    root: string,
    request: { width?: number; height?: number; scale?: number; selector?: string; outPath?: string }
  ) => Promise<unknown>
  quota?: QuotaCommandDeps
}

async function projectPiPackageArgs(cwd: string): Promise<string[]> {
  const trusted = await trustStatus(cwd).then((status) => status.trusted, () => false)
  if (!trusted) return []
  return projectPackageDirs(cwd, PI_AGENT_DIR).flatMap((dir) => ['--extension', dir])
}

const EXECUTION_ADMISSION_GRACE_MS = 10_000

interface HydrateExpectation {
  sessionId?: string
  sessionFile?: string
  notSessionId?: string
  notSessionFile?: string
}

interface HydrateResult {
  ok: boolean
  error?: string
  changed?: boolean
}

function sameSessionPath(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return resolve(a).replace(/[\\/]+$/, '').toLowerCase() === resolve(b).replace(/[\\/]+$/, '').toLowerCase()
}

async function sameSessionFileIdentity(a: string | undefined, b: string | undefined): Promise<boolean> {
  if (!a || !b) return false
  if (sameSessionPath(a, b)) return true
  const [left, right] = await Promise.all([realpath(a).catch(() => null), realpath(b).catch(() => null)])
  if (left && right && sameSessionPath(left, right)) return true
  const [leftStat, rightStat] = await Promise.all([stat(a, { bigint: true }).catch(() => null), stat(b, { bigint: true }).catch(() => null)])
  return !!leftStat && !!rightStat && leftStat.isFile() && rightStat.isFile() && leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino
}

function sessionSwitchUnconfirmed(): string {
  return pick('没能确认已经切到目标会话，请重新打开这个会话', 'Could not confirm the switch to the target session; reopen this session')
}

export class AgentController extends EventEmitter {
  private rpc: PiRpc | null = null
  private nativeRuntime: NativeSessionRuntime | null = null
  private nativeBranchView = false
  private antigravityMcpScript?: string
  private hostToolTokenExtension?: string
  private push: Push
  private cwd: string
  private piBin?: string
  private codemodeExtension?: string
  private questionExtension?: string
  private branchSelectionExtension?: string
  private branchMarkerId?: string
  private memoryExtension?: string
  private readonly memory?: MemoryRun
  private promptSuggestionExtension?: string
  private shellFallbackExtension?: string
  private responseDetailExtension?: string
  private preambleExtension?: string
  private languageExtension?: string
  private userAddressExtension?: string
  private ultracodeExtension?: string
  private capabilityGuideExtension?: string
  private phoneToolsExtension?: string
  private computerToolsExtension?: string
  private nativeConfigReader?: McpNativeConfigReader
  private imageLabelsExtension?: string
  private repeatGuardExtension?: string
  private bundledSkills: string[] = []
  private userSkills?: () => Promise<string[]>
  private readHistory?: (sessionFile: string, liveRunId?: string, fullText?: boolean, leafId?: string | null) => Promise<ReadResult | null>
  private getResponseDetail?: () => ResponseDetail
  private getBrowserHost?: () => BrowserCommandHost | null
  private subagentHost?: SubagentCommandHost
  private installServices?: () => InstallServices
  private readonly installHost: InstallCommandHost = {
    privateInputs: createPrivateInstallInputs(),
    services: () => this.installServices?.(),
    requestApproval: (request) => this.requestApprovalChoice(request)
  }
  private confirmCapabilityAuthorization?: (
    request: CapabilityAuthorizationPrompt
  ) => Promise<CapabilityAuthorizationChoice>
  private readonly imageRequests = new Set<AbortController>()
  private confirmExternalApi?: (request: ExternalApiConfirmationRequest) => Promise<boolean>
  private confirmToolConsent?: (request: ToolConsentPrompt) => Promise<ConsentAnswer | null>
  private confirmDanger?: (request: DangerConfirmPrompt) => Promise<ApprovalDecision | null>
  private recordDangerReview?: (sessionId: string | undefined, review: ModelReviewReceiptInput) => void
  private cancelApprovals?: (owner: ApprovalOwner) => void
  private activateApprovals?: (owner: ApprovalOwner) => void
  private retireApprovals?: (owner: ApprovalOwner) => void
  private rpcInstanceId = ''
  private readonly operations = new SessionOperationGate()
  private getPermissionMode?: () => Promise<PermissionMode>
  private requestSessionMove?: (request: SessionMovePrompt) => Promise<SessionMoveAnswer>
  private sessionMessenger?: SessionMessenger
  private userSpoke?: (sessionId: string | undefined) => () => void
  private switchSpareAccount?: (provider: string, opts?: { quotaExhausted?: boolean; refreshFailed?: boolean; failedKey?: string }) => Promise<{ key?: string; label: string; switched: boolean; slot?: string } | null>
  private quotaResume?: Pick<import('./quota-resume').QuotaResumes, 'exhausted' | 'cancel'>
  private stoppedQuotaTask?: string
  private activeAccountKey?: (provider: string) => Promise<string | undefined>
  private dangerGuardExtension?: string
  private providerExtensions: string[] = []
  private yanCliEnv?: YanCliEnv
  private capabilityServer?: CapabilityServer
  private capabilityOpts?: CapabilityRunOptions
  private executionAdmissionToken?: number
  private executionRunObserved = false
  private executionAdmissionTimer?: ReturnType<typeof setTimeout>
  private runObserver?: RunObserver

  private capabilityChangeTail: Promise<void> = Promise.resolve()
  private readonly mcp = new RunnerMcpConnections({ projectId: () => this.capabilityOpts?.projectId })
  private readonly lookup = new LookupCommands({
    capabilityOpts: () => this.capabilityOpts,
    cwd: () => this.cwd,
    notifySearchApiMissing: () => this.push({ ch: 'search-api-hint', payload: {} })
  })
  private get commandHost() {
    return {
      cwd: () => this.cwd,
      rawCommands: () => this.rawCommands(),
      mcpConnectionManager: () => this.mcp.connectionManager(),
      mcpConfigError: () => this.mcp.configError(),
      permissionMode: async () => this.getPermissionMode?.(),
      confirmToolConsent: async (request: ToolConsentPrompt) => {
        if (!this.confirmToolConsent) return null
        const taskId = request.taskId ?? this.state?.taskId
        await this.releaseBeforeAsking()
        return this.confirmToolConsent(taskId ? { ...request, taskId } : request)
      },
      confirmDanger: async (request: DangerConfirmPrompt) => {
        if (!this.confirmDanger) return null
        const tools = this.turn.tools
        const taskId = request.taskId ?? this.state?.taskId
        await this.releaseBeforeAsking()
        if (taskId && taskId !== this.state?.taskId) return null
        const start = performance.now()
        const decision = await this.confirmDanger(taskId ? { ...request, taskId } : request)
        if (request.toolCallId) tools.approval(request.toolCallId, decision?.decision ?? 'cancelled', Math.round(performance.now() - start), decision?.approvalId)
        return decision
      },
      approvalOwner: () => this.approvalOwner(),
      computerUseRequested: () => !!this.computerRequest && this.computerRequest === this.state?.sessionId,
      computerAppNames: () => this.computerAppNames(),
      recordDangerReview: (review: ModelReviewReceiptInput) => {
        const taskId = review.taskId ?? this.state?.taskId
        return this.recordDangerReview?.(this.state?.sessionId, taskId ? { ...review, taskId } : review)
      },
      trashItem: () => this.capabilityOpts?.trashItem,
      session: () => ({ sessionId: this.state?.sessionId, sessionFile: this.state?.sessionFile }),
      sessionMover: () => this.requestSessionMove,
      sessionMessenger: () => this.sessionMessenger,
      releaseBeforeAsking: () => this.releaseBeforeAsking(),
      bundledSkills: () => this.bundledSkills,
      requestApproval: (request: { title: string; message: string; options: string[]; placeholder: string; timeout: number; autoAccept?: string }) => this.requestApprovalChoice(request)
    }
  }
  private readonly browserCommands = new BrowserCommands({
    browserHostOrNull: () => this.getBrowserHost?.() ?? null,
    capabilityOpts: () => this.capabilityOpts,
    conversationId: () => this.state?.sessionId,
    cwd: () => this.cwd,
    confirmToolConsent: (request) => this.commandHost.confirmToolConsent({ ...request, cwd: this.cwd, owner: this.approvalOwner() })
  })

  private terminalTurnStop = new AbortController()
  private computerRequest?: string
  private computerApps = { sessionId: '', names: new Map<string, string>() }

  private computerAppNames(): Map<string, string> {
    const sessionId = this.state?.sessionId ?? ''
    if (this.computerApps.sessionId !== sessionId) this.computerApps = { sessionId, names: new Map() }
    return this.computerApps.names
  }

  // Only called from user-facing send paths; host notices and model output never reach it.
  noteUserMessage(text: string): () => void {
    const previous = this.computerRequest
    const next = mentionsComputerUse(text) ? this.state?.sessionId : undefined
    this.computerRequest = next
    const sessionId = this.state?.sessionId
    const granted = sessionId ? (this.sshGrants.get(sessionId) ?? new Set<string>()) : null
    const added = granted ? mentionedSshAliases(text).filter((alias) => !granted.has(alias)) : []
    if (sessionId && granted && added.length) {
      for (const alias of added) granted.add(alias)
      this.sshGrants.set(sessionId, granted)
    }
    const silenced = this.userSpoke?.(sessionId)
    return () => {
      silenced?.()
      if (this.computerRequest === next) this.computerRequest = previous
      for (const alias of added) granted?.delete(alias)
    }
  }

  // 用户在本会话里 @ 过的 SSH 别名：经它交互登录或送脚本不再询问（危险命令照常问），直到会话结束
  private readonly sshGrants = new Map<string, Set<string>>()

  sshAllowed(): string[] {
    const sessionId = this.state?.sessionId
    return sessionId ? [...(this.sshGrants.get(sessionId) ?? [])] : []
  }

  private readonly terminalCommands = new TerminalAgentCommands(terminalAgentHost(), {
    ownerKeys: () => this.terminalOwnerKeys(),
    cwd: () => this.cwd,
    turnSignal: () => this.terminalTurnStop.signal,
    confirm: async (request) => {
      const result = await runDangerConfirmCommand(this.commandHost, { tool: 'terminal', detail: request.detail, reasons: request.reasons, outsideDirs: request.outsideDirs, ...(request.critical ? { critical: true } : {}) }, { cwd: request.cwd })
      const feedback = result.summary.feedback
      return { allowed: result.summary.allowed === true, ...(typeof feedback === 'string' && feedback ? { feedback } : {}) }
    },
    notify: (text, stillOwner, wake) => {
      void this.terminalNotices.deliver(text, stillOwner, wake)
    }
  })

  private readonly backgroundBash = new BackgroundBashCommands({
    ownerKeys: () => this.terminalOwnerKeys(),
    now: () => Date.now(),
    notify: (text, stillOwner, wake) => {
      void this.terminalNotices.deliver(text, stillOwner, wake)
    }
  })

  private readonly terminalNotices = new TerminalNoticeDelivery({
    session: () => {
      const state = this.state
      return {
        stopping: this.stopping,
        ready: !!this.rpc?.running && !!state && !state.isCompacting && !this.holdsNotices(),
        running: !!state && (state.isAgentRunning || state.isStreaming)
      }
    },
    ownerKeys: () => this.terminalOwnerKeys(),
    steer: (text) => this.steer(text),
    followUp: (text) => this.send(text, undefined, 'followUp'),
    seen: (text, since) => this.noticeSeen(text, since),
    submitHeld: async (text) => {
      if (!this.acp.connection) return this.queue.submit('steer', text, undefined, 'steering', this.queue.payload({ text }))
      return this.acp.holdNotice(text)
    }
  })

  private terminalOwnerKeys(): string[] {
    return [this.state?.sessionFile, this.state?.sessionId].filter((key): key is string => typeof key === 'string' && key.length > 0)
  }

  hasPendingTerminalWork(): boolean {
    return this.terminalNotices.hasPendingWork()
  }

  private readonly phoneCommands = new PhoneAgentCommands({ opsDir: () => this.capabilityOpts?.opsDir ?? join(YAN_DIR, 'ops') })

  private readonly acquisition = new CapabilityAcquisition({
    capabilityOpts: () => this.capabilityOpts,
    cwd: () => this.cwd,
    mcpConfigError: () => this.mcp.configError(),
    mcpConnectionManager: () => this.mcp.connectionManager(),
    rawCommands: () => this.rawCommands(),
    push: (msg) => this.push(msg),
    getState: () => this.getState(),
    confirmCapabilityAuthorization: () => {
      const confirm = this.confirmCapabilityAuthorization
      return confirm ? async (request) => {
        await this.releaseBeforeAsking()
        return confirm({ ...request, ask: (ask) => this.requestApprovalChoice(ask) })
      } : undefined
    },
    bundledSkills: () => this.bundledSkills,
    requestApproval: (request) => this.requestApprovalChoice(request),
    installMcp: (request) => runMcpAddFor(this.installHost, request)
  })

  private async requestApprovalChoice({ autoAccept, ...request }: { title: string; message: string; options: string[]; packageConsentIds?: string[]; placeholder: string; timeout: number; autoAccept?: string }): Promise<HostUiResponse> {
    const current = this.sessionReadCurrent()
    const sessionId = this.state?.sessionId
    if (autoAccept !== undefined) {
      const mode = await this.getPermissionMode?.()
      if (!current()) return { cancelled: true }
      if (mode === 'open') return { value: autoAccept, confirmed: true }
    }
    let response: HostUiResponse | undefined
    try {
      response = await this.ui.requestHostUi({ method: 'select', purpose: 'approval', ...request })
      if (!current()) response = { cancelled: true }
      return response
    } finally {
      const answer = request.packageConsentIds
        ? (response?.confirmed === true && !response.cancelled ? request.options[request.packageConsentIds.indexOf(response.value ?? '')] ?? null : null)
        : typeof response?.value === 'string' && response.value.trim() ? response.value.trim() : null
      const entries = questionLog.append(sessionId, {
        question: request.title,
        options: request.options,
        answer,
        cancelled: answer === null,
        at: Date.now()
      })
      if (entries && current()) this.pushQuestionLog()
    }
  }

  private readonly items = new SessionItemProjector((mimeType, data) => this.localizeHistoryImage(mimeType, data))
  private get messages(): UIMessage[] {
    return this.items.uiMessages()
  }
  private set messages(messages: UIMessage[]) {
    this.items.load(messages)
  }
  private suppressPush = false
  private afterScope: Array<() => void> = []
  private scopeDepth = 0
  private queueFollows = false
  private scopeChanged = false
  private extUi = new Map<string, ExtUiPush>()
  private extUiPending: Map<string, ExtUiPush> | null = null
  private readonly stream = new StreamProjection({
    items: this.items,
    push: (message) => this.push(message),
    modelId: () => this.state?.model?.id,
    turnStartedAt: () => this.turn.startedAt,
    idleBacklog: () => this.bash?.output.length ?? 0,
    checkDelta: (kind, delta) => this.checkStreamLoop(kind, delta)
  })
  private get streaming(): StreamingState | null {
    return this.stream.streaming
  }
  private set streaming(next: StreamingState | null) {
    this.stream.streaming = next
  }
  private readonly acp: AntigravityBackend<RunObserverContext> = new AntigravityBackend(this.antigravityHost())

  private antigravityHost(): AntigravityHost<RunObserverContext> {
    const agent = this
    return {
      get state() { return agent.state },
      set state(next) { agent.state = next },
      get compactionState() { return agent.compactionState },
      set compactionState(next) { agent.compactionState = next },
      get contextFrom() { return agent.contextFrom },
      set contextFrom(next) { agent.contextFrom = next },
      get runFromUser() { return agent.runFromUser },
      set runFromUser(next) { agent.runFromUser = next },
      get cwd() { return agent.cwd },
      get stopping() { return agent.stopping },
      get rpc() { return agent.rpc },
      get agentRunning() { return agent.agentRunning },
      get messages() { return agent.messages },
      get compactedSummary() { return agent.compactedSummary },
      get nativeRuntime() { return agent.nativeRuntime },
      get nativeBranchView() { return agent.nativeBranchView },
      get antigravityMcpScript() { return agent.antigravityMcpScript },
      get capabilityOpts() { return agent.capabilityOpts },
      get subagentHost() { return agent.subagentHost },
      get operations() { return agent.operations },
      get mcp() { return agent.mcp },
      get ui() { return agent.ui },
      get items() { return agent.items },
      get terminalNotices() { return agent.terminalNotices },
      get browserCommands() { return agent.browserCommands },
      get commandHost() { return agent.commandHost },
      push: (msg) => agent.push(msg),
      asyncOwner: () => agent.asyncOwner(),
      ownerCurrent: (owner) => agent.ownerCurrent(owner),
      executionActive: () => agent.executionActive(),
      piQueueEmpty: () => agent.queue.isEmpty(),
      claimExecutionAdmission: () => agent.claimExecutionAdmission(),
      confirmExecutionAdmission: () => agent.confirmExecutionAdmission(),
      settleExecutionAdmission: () => agent.settleExecutionAdmission(),
      withOperation: (op, expectGeneration, task) => agent.withOperation(op, expectGeneration, task),
      withExecutionAdmission: (task) => agent.withExecutionAdmission(task),
      enqueueCapabilityChange: (work) => agent.enqueueCapabilityChange(work),
      readHistoryOf: (sessionFile, fullText) => agent.readHistoryOf(sessionFile, fullText),
      hydrate: (expected) => agent.hydrate(expected),
      refreshState: () => agent.refreshState(),
      refreshStats: () => agent.refreshStats(),
      maybeGenerateTitle: (opts) => agent.maybeGenerateTitle(opts),
      readStreamLoopAutoContinue: () => agent.readStreamLoopAutoContinue(),
      setAgentRunning: (value) => agent.setAgentRunning(value),
      markStreaming: (value) => agent.markStreaming(value),
      runObserverContext: () => agent.runObserverContext(),
      observeRun: (ctx, signal) => agent.runObserver?.(ctx, signal),
      releaseComputerControl: () => agent.releaseComputerControl(),
      localizeHistoryImage: (mimeType, data) => agent.localizeHistoryImage(mimeType, data)
    }
  }
  private agentRunning = false
  private work: WorkspaceWork | null = null
  private settledTaskId?: string
  private runFromUser = false
  private liveItemEdits = 0
  private hydrateDeferred: { sessionId?: string; sessionFile?: string } | null = null
  private pendingAborts = 0
  private readonly loopGuard = new StreamLoopGuard()
  private readonly autoContinue = new AutoContinueBudget()
  private sessionMoveFailureVersion = 0
  private retrySeenThisRun = false
  private requestAccount?: { provider: string; key: Promise<string | undefined> }
  private pendingModelError?: { text: string; retried: boolean; failedAccount?: Promise<string | undefined> }
  private lastImagePrompt?: { text: string; sessionId?: string; provider?: string; modelId?: string }
  private pendingTruncated = false
  private quotaExhausted = false

  private readonly turn = new TurnTimingTracker()
  /** 最近一条模型回复开始的时刻（pi 的钟） */
  private replyAt?: number
  private pendingRequestMono?: number

  private state: SessionState | null = null
  private speedCheck?: { rpc: PiRpc; sessionId: string; id: string; until: number; supported: boolean }
  private compactionState: CompactionState = EMPTY_COMPACTION_STATE
  private compactionOrigin: CompactionOrigin = EMPTY_COMPACTION_ORIGIN
  private idlePending = false
  private idlePreparing: Promise<void> | null = null
  private retryRun: RetryRun | null = null
  private contextFrom: ContextFrom | undefined
  private compactedSummary: string | undefined
  private compactedEstimateCache: { key: string; value: number | undefined } | undefined
  private timingContinues = false
  private readonly assumedWindows = new Map<string, boolean>()

  private readonly entriesLite = new SessionEntriesLite()

  private sessionReadCurrent(): () => boolean {
    const rpc = this.rpc
    const sessionId = this.state?.sessionId
    const sessionFile = this.state?.sessionFile
    const generation = this.capabilityOpts?.runnerGeneration
    return () => !this.stopping && this.rpc === rpc && this.state?.sessionId === sessionId &&
      this.state?.sessionFile === sessionFile && this.capabilityOpts?.runnerGeneration === generation
  }

  private async sessionEntriesLite(): Promise<Record<string, unknown>[] | null> {
    const current = this.sessionReadCurrent()
    const rpc = this.rpc
    const lite = await this.entriesLite.entries(this.state?.sessionFile).catch(() => null)
    if (!current()) return null
    if (lite) return lite
    const res = await rpc?.command<{ entries?: Record<string, unknown>[] }>('get_entries')
    if (!current()) return null
    return res?.success ? (res.data?.entries ?? []) : null
  }

  private readonly ui = new UiRequests({
    push: (msg) => {
      if (msg.ch === 'ui-request') void this.releaseBeforeAsking()
      this.push(msg)
    },
    respondToPi: (res) => this.rpc?.respondUi(res)
  })

  private readonly localizeHistoryImage = (mimeType: string, data: string): string =>
    localizeImage(join(YAN_DIR, 'attachments'), mimeType, data)

  liveTimingRunId(): string | undefined {
    return this.agentRunning ? this.turn.runId : undefined
  }

  private async readHistoryOf(sessionFile: string, fullText?: boolean, leafId?: string | null): Promise<ReadResult | null> {
    if (this.readHistory) return this.readHistory(sessionFile, this.liveTimingRunId(), fullText, leafId).catch(() => null)
    return readSessionMessages(sessionFile, { localizeImage: this.localizeHistoryImage, fullText, leafId })
      .then(result => !result || fullText || leafId !== undefined ? result : { ...result, messages: structuredClone(result.messages) })
      .catch(() => null)
  }

  private bash: {
    reqId: string
    msgId: string
    command: string
    output: string
  } | null = null

  constructor(opts: {
    push: Push
    cwd: string
    piBin?: string
    codemodeExtension?: string
    questionExtension?: string
    branchSelectionExtension?: string
    memoryExtension?: string
    projectMemory?: ProjectMemory
    promptSuggestionExtension?: string
    shellFallbackExtension?: string
    responseDetailExtension?: string
    preambleExtension?: string
    languageExtension?: string
    userAddressExtension?: string
    ultracodeExtension?: string
    capabilityGuideExtension?: string
    phoneToolsExtension?: string
    computerToolsExtension?: string
    nativeConfigReader?: McpNativeConfigReader
    imageLabelsExtension?: string
    antigravityMcpScript?: string
    hostToolTokenExtension?: string
    repeatGuardExtension?: string
    bundledSkills?: string[]
    userSkills?: () => Promise<string[]>
    readHistory?: (sessionFile: string, liveRunId?: string, fullText?: boolean, leafId?: string | null) => Promise<ReadResult | null>
    getResponseDetail?: () => ResponseDetail
    browserHost?: () => BrowserCommandHost | null
    subagentHost?: SubagentCommandHost
    installServices?: () => InstallServices
    confirmCapabilityAuthorization?: (
      request: CapabilityAuthorizationPrompt
    ) => Promise<CapabilityAuthorizationChoice>
    confirmExternalApi?: (request: ExternalApiConfirmationRequest) => Promise<boolean>
    confirmToolConsent?: (request: ToolConsentPrompt) => Promise<ConsentAnswer | null>
    confirmDanger?: (request: DangerConfirmPrompt) => Promise<ApprovalDecision | null>
    recordDangerReview?: (sessionId: string | undefined, review: ModelReviewReceiptInput) => void
    cancelApprovals?: (owner: ApprovalOwner) => void
    activateApprovals?: (owner: ApprovalOwner) => void
    retireApprovals?: (owner: ApprovalOwner) => void
    getPermissionMode?: () => Promise<PermissionMode>
    requestSessionMove?: (request: SessionMovePrompt) => Promise<SessionMoveAnswer>
    sessionMessenger?: SessionMessenger
    /** 用户在这个会话里亲自发言；发送失败时调用返回的函数撤回 */
    userSpoke?: (sessionId: string | undefined) => () => void
    switchSpareAccount?: (provider: string, opts?: { quotaExhausted?: boolean; refreshFailed?: boolean; failedKey?: string }) => Promise<{ key?: string; label: string; switched: boolean; slot?: string } | null>
    quotaResume?: AgentController['quotaResume']
    activeAccountKey?: (provider: string) => Promise<string | undefined>
    dangerGuardExtension?: string
    providerExtensions?: string[]
    yanCliEnv?: YanCliEnv
    capability?: Omit<CapabilityRunOptions, 'runnerGeneration'> & { runnerGeneration?: number }
    observeRun?: RunObserver
  }) {
    super()
    const emit = opts.push
    this.push = (msg) => {
      if (msg.ch === 'status' || msg.ch === 'widget') {
        if (this.extUiPending) {
          this.extUiPending.set(extUiKey(msg), msg)
          return
        }
        this.recordExtUi(msg)
      } else if (this.suppressPush && msg.ch !== 'ui-request' && msg.ch !== 'ui-resolved' && msg.ch !== 'notify') return
      this.observeRunPush(msg)
      emit(msg)
    }
    this.cwd = opts.cwd
    this.piBin = opts.piBin
    this.codemodeExtension = opts.codemodeExtension
    this.questionExtension = opts.questionExtension
    this.branchSelectionExtension = opts.branchSelectionExtension
    this.memoryExtension = opts.memoryExtension
    if (opts.memoryExtension && opts.projectMemory) this.memory = new MemoryRun(opts.projectMemory)
    this.promptSuggestionExtension = opts.promptSuggestionExtension
    this.shellFallbackExtension = opts.shellFallbackExtension
    this.responseDetailExtension = opts.responseDetailExtension
    this.preambleExtension = opts.preambleExtension
    this.languageExtension = opts.languageExtension
    this.userAddressExtension = opts.userAddressExtension
    this.ultracodeExtension = opts.ultracodeExtension
    this.capabilityGuideExtension = opts.capabilityGuideExtension
    this.phoneToolsExtension = opts.phoneToolsExtension
    this.computerToolsExtension = opts.computerToolsExtension
    this.nativeConfigReader = opts.nativeConfigReader
    this.imageLabelsExtension = opts.imageLabelsExtension
    this.antigravityMcpScript = opts.antigravityMcpScript
    this.hostToolTokenExtension = opts.hostToolTokenExtension
    this.repeatGuardExtension = opts.repeatGuardExtension
    this.bundledSkills = opts.bundledSkills ?? []
    this.userSkills = opts.userSkills
    this.readHistory = opts.readHistory
    this.getResponseDetail = opts.getResponseDetail
    this.getBrowserHost = opts.browserHost
    this.subagentHost = opts.subagentHost
    this.installServices = opts.installServices
    this.confirmCapabilityAuthorization = opts.confirmCapabilityAuthorization
    this.confirmExternalApi = opts.confirmExternalApi
    this.confirmToolConsent = opts.confirmToolConsent
    this.confirmDanger = opts.confirmDanger
    this.recordDangerReview = opts.recordDangerReview
    this.cancelApprovals = opts.cancelApprovals
    this.activateApprovals = opts.activateApprovals
    this.retireApprovals = opts.retireApprovals
    this.getPermissionMode = opts.getPermissionMode
    this.requestSessionMove = opts.requestSessionMove
    this.sessionMessenger = opts.sessionMessenger
    this.userSpoke = opts.userSpoke
    this.switchSpareAccount = opts.switchSpareAccount
    this.quotaResume = opts.quotaResume
    this.activeAccountKey = opts.activeAccountKey
    this.dangerGuardExtension = opts.dangerGuardExtension
    this.providerExtensions = opts.providerExtensions ?? []
    this.yanCliEnv = opts.yanCliEnv
    this.capabilityOpts = opts.capability
      ? { ...opts.capability, runnerGeneration: opts.capability.runnerGeneration ?? 1 }
      : undefined
    this.runObserver = opts.observeRun
  }

  private capabilityStarting: Promise<void> | null = null

  private ensureCapability(): Promise<void> {
    const opts = this.capabilityOpts
    if (!opts || this.capabilityServer || this.yanCliEnv) return Promise.resolve()
    if (this.capabilityStarting) return this.capabilityStarting
    const task = (async () => {
      let server: CapabilityServer | undefined
      try {
        const handlers: CapabilityHandlers = {
          run: (command, params, _ctx, signal) => {
            if (command.startsWith('memory.') && this.memory) {
              return this.memory.command(command, params, {
                cwd: this.cwd,
                file: this.state?.sessionFile,
                sessionId: this.state?.sessionId,
                current: this.sessionReadCurrent(),
                recentUserMessages: async () => this.messages
                  .filter((m) => m.role === 'user' && !m.agent && typeof m.text === 'string' && m.text.trim().length > 0)
                  .slice(-3)
                  .map((m) => ({ entryId: m.entryId, text: m.text, at: m.timestamp }))
              }, this.agentRunning, signal)
            }
            this.memory?.markCommand(command)
            return this.turn.tools.host(questionToolCallId(params), () => this.runCapabilityCommand(command, params, signal))
          }
        }
        server = new CapabilityServer({
          opsDir: opts.opsDir,
          handlers,
          toolBacked: this.toolBackedCommands(),
          ...(opts.preserveResult ? { preserveResult: opts.preserveResult } : {})
        })
        const { url, token, toolToken } = await server.start({
          sessionId: opts.sessionId,
          projectId: opts.projectId
        })
        if (this.stopping) {
          server.stop()
          return
        }
        const launcher = ensureYanLauncher({
          packagedResourcesDir: process.resourcesPath,
          devResourcesDir: opts.devResourcesDir,
          execPath: process.execPath,
          binDir: opts.binDir,
          onNodeLauncherError: (error) => logMainEvent('yan-node', `yan-node launcher update failed: ${error instanceof Error ? error.message : String(error)}`)
        })
        if (!launcher) {
          server.stop()
          this.noteCapabilityProblem('找不到随包的 yan CLI（检查打包是否包含 resources/yan-cli）')
          return
        }
        this.capabilityServer = server
        this.yanCliEnv = {
          url,
          token,
          toolToken,
          sessionId: opts.sessionId,
          projectId: opts.projectId,
          binDir: launcher.binDir
        }
      } catch (err) {
        if (server && this.capabilityServer !== server) server.stop()
        this.noteCapabilityProblem(`能力服务启动失败：${err instanceof Error ? err.message : String(err)}`)
      }
    })().finally(() => {
      if (this.capabilityStarting === task) this.capabilityStarting = null
    })
    this.capabilityStarting = task
    return task
  }

  private projectRouter?: string
  private handshakeTiming?: ProjectHandshakeTiming

  remoteProjectReady(): boolean {
    return !!this.projectRouter && this.projectRouter === this.rpcInstanceId && !this.acp.connection
  }

  private toolBackedCommands(): Record<string, string> {
    return {
      ...(this.shellFallbackExtension && this.hostToolTokenExtension ? { 'remote.project': 'Use the native project tools.' } : {}),
      ...(this.memory ? { 'memory.use': 'Use the memory tool.' } : {}),
      ...(this.capabilityGuideExtension ? { 'tasks.apply': 'This session has the todos tool: call it to update the to-do list instead of yan tasks.', ...Object.fromEntries(['timer.set', 'timer.list', 'timer.cancel'].map((name) => [name, 'This session has the timer tool: call it instead of yan timer.'])) } : {}),
      ...(this.questionExtension ? { 'question.ask': 'This session has the question tool: call it to ask the user instead of yan question.' } : {})
    }
  }

  private noteCapabilityProblem(detail: string): void {
    this.push({ ch: 'proc', payload: { state: 'stderr', detail: `[能力服务] ${detail}` } })
  }

  get running(): boolean {
    return this.rpc?.running ?? false
  }

  get workingDirectory(): string {
    return this.cwd
  }

  private currentResponseDetail(): ResponseDetail {
    const value = this.getResponseDetail?.()
    return value === 'brief' || value === 'standard' || value === 'detailed' ? value : 'unknown'
  }

  private conn: 'starting' | 'ready' | 'exited' | 'error' = 'starting'
  private connDetail = ''

  private titleTried = new Set<string>()

  private lastTitle: string | undefined

  private readonly queue = new QueueCoordinator({
    owner: () => ({ rpc: this.rpc, sessionId: this.state?.sessionId, generation: this.capabilityOpts?.runnerGeneration }),
    push: (message) => this.push(message),
    pushAfterScope: (emit) => {
      if (this.suppressPush) this.afterScope.push(emit)
      else emit()
    },
    loopStopping: () => this.loopGuard.blocking,
    confirmAdmission: () => this.confirmExecutionAdmission(),
    compacting: () => this.compactionState.running !== null || Date.now() - (this.compactionState.last?.endedAt ?? 0) < COMPACTION_TO_RUN_MS
  })
  private titleLifecycle = 0
  private titleAbort = new AbortController()
  private stopping = false
  private spawnFailure: string | undefined
  private startupStderr: string[] = []
  private startupReady = false
  private pendingExtensionSkip: PiExtensionSkipLaunch | null = null
  private extensionSkipState: PiExtensionSkip | null = null
  private nativeWitnessPending: McpNativeBootWitness | null = null
  private nativeWitness: McpNativeBootWitness | null = null

  getConn(): { state: 'starting' | 'ready' | 'exited' | 'error'; detail: string } {
    return { state: this.conn, detail: this.connDetail }
  }

  extensionSkip(): PiExtensionSkip | null {
    return this.extensionSkipState
  }

  extensionSkipSource(): { skip: PiExtensionSkip; cwd: string } | null {
    return this.extensionSkipState ? { skip: this.extensionSkipState, cwd: this.cwd } : null
  }

  private setConn(state: 'starting' | 'ready' | 'exited' | 'error', detail = ''): void {
    this.conn = state
    this.connDetail = detail
    this.push({ ch: 'proc', payload: { state, detail } })
  }

  private startingTask: Promise<{ ok: boolean; error?: string; openedSessionFile?: string }> | null = null

  // queueFollows：调用方随后自己处理排队消息（restoreQueueSnapshot 或 reclaimSavedQueue），载入会话时不把存盘的那份退回输入框
  async start(opts?: { sessionFile?: string; queueFollows?: boolean }): Promise<{ ok: boolean; error?: string; openedSessionFile?: string }> {
    if (this.rpc?.running) return { ok: true }
    if (this.startingTask) return this.startingTask
    this.queueFollows = opts?.queueFollows === true
    const task = this.startImpl(opts).finally(() => {
      if (this.startingTask === task) this.startingTask = null
    })
    this.startingTask = task
    return task
  }

  private async startImpl(opts?: { sessionFile?: string }): Promise<{ ok: boolean; error?: string; openedSessionFile?: string }> {
    if (this.rpc?.running) return { ok: true }

    const initialSessionFile = opts?.sessionFile?.trim() || undefined
    this.stopping = false
    if (initialSessionFile) {
      const error = await sessionResumeError(initialSessionFile)
      if (error) return { ok: false, error }
    }
    this.queue.reset()
    this.loopGuard.clear()
    this.autoContinue.restart()
    const skipLaunch = this.pendingExtensionSkip
    this.pendingExtensionSkip = null
    this.extensionSkipState = null
    this.setConn('starting')
    this.nativeWitness = null
    this.nativeWitnessPending = null

    const probe = resolvePi({ override: this.piBin })
    const [, userSkillArgs, version, bashAvailable, desktopSettings, capture, directSessionFile] = await Promise.all([
      this.ensureCapability(),
      this.userSkills ? this.userSkills().catch(() => [] as string[]) : Promise.resolve([] as string[]),
      readPiPackageVersion(probe.home),
      hasBash(),
      getSettings().catch(() => null),
      captureNativeStartupWitness({
        agentDir: PI_AGENT_DIR,
        cwd: this.cwd,
        bootId: newBootId(),
        generation: this.capabilityOpts?.runnerGeneration ?? 1,
        projectId: this.capabilityOpts?.projectId ?? null,
        ...(this.nativeConfigReader ? { readNativeConfig: this.nativeConfigReader } : {})
      }),
      initialSessionFile
        ? stat(initialSessionFile).then((info) => (info.isFile() ? initialSessionFile : undefined), () => undefined)
        : Promise.resolve(undefined)
    ])
    if (this.stopping) {
      return { ok: false, error: pick('pi 启动在采集归属事实期间被取消', 'pi start was cancelled while collecting ownership facts') }
    }
    if (capture.ok) this.nativeWitnessPending = capture.witness ?? null
    const autoCompactTokens = desktopSettings?.autoCompactTokens ?? DEFAULT_AUTO_COMPACT_TOKENS
    const nativeTools = nativePiToolsSupported(version)
    const projectPackageArgs = nativeTools ? [] : await projectPiPackageArgs(this.cwd)
    const shellFallback = !bashAvailable
    const instanceId = randomUUID()
    this.projectRouter = undefined
    const androidEnv = androidAgentEnv()
    const baseArgs = skipLaunch ? skipLaunch.args : agentOwnedPiArgs([
      '--no-extensions',
      ...(this.hostToolTokenExtension ? ['--extension', this.hostToolTokenExtension] : []),
      ...(nativeTools && this.codemodeExtension ? ['--extension', this.codemodeExtension] : []),
      ...(this.questionExtension ? ['--extension', this.questionExtension] : []),
      ...(this.branchSelectionExtension ? ['--extension', this.branchSelectionExtension] : []),
      ...(this.memory && this.memoryExtension ? ['--extension', this.memoryExtension] : []),
      ...(this.shellFallbackExtension ? ['--extension', this.shellFallbackExtension] : []),
      ...(this.responseDetailExtension ? ['--extension', this.responseDetailExtension] : []),
      ...(this.preambleExtension ? ['--extension', this.preambleExtension] : []),
      ...(this.languageExtension ? ['--extension', this.languageExtension] : []),
      ...(this.userAddressExtension ? ['--extension', this.userAddressExtension] : []),
      ...(this.ultracodeExtension ? ['--extension', this.ultracodeExtension] : []),
      ...(this.capabilityGuideExtension
        ? ['--extension', this.capabilityGuideExtension]
        : []),
      ...(this.imageLabelsExtension ? ['--extension', this.imageLabelsExtension] : []),
      ...(this.repeatGuardExtension ? ['--extension', this.repeatGuardExtension] : []),
      ...(this.phoneToolsExtension ? ['--extension', this.phoneToolsExtension] : []),
      ...(this.computerToolsExtension ? ['--extension', this.computerToolsExtension] : []),
      ...(this.dangerGuardExtension ? ['--extension', this.dangerGuardExtension] : []),
      ...this.providerExtensions.flatMap((path) => ['--extension', path]),
      ...(this.promptSuggestionExtension ? ['--extension', this.promptSuggestionExtension] : []),
      ...this.bundledSkills.flatMap((skill) => ['--skill', skill]),
      ...userSkillArgs.flatMap((skill) => ['--skill', skill]),
      ...projectPackageArgs,
      ...(process.env.YAN_PROBE && process.env.YAN_PROBE_SKILL
        ? ['--skill', process.env.YAN_PROBE_SKILL]
        : []),
      ...(process.env.YAN_TEST_MODEL ? ['--model', process.env.YAN_TEST_MODEL] : []),
      ...(SESSIONS_DIR_IS_OVERRIDE ? ['--session-dir', SESSIONS_DIR] : [])
    ], nativeTools)
    const launchArgs = directSessionFile && !baseArgs.includes('--session')
      ? [...baseArgs, '--session', directSessionFile]
      : baseArgs
    const rpc = new PiRpc({
      cwd: this.cwd,
      piBin: this.piBin,
      trackTree: true,
      args: launchArgs,
      sessionCodex: await listCodexAccounts().then((accounts) => accounts.length > 0, () => false),
      env: {
        YAN_DATA_DIR: YAN_DIR,
        PI_CODING_AGENT_DIR: PI_AGENT_DIR,
        PI_RPC_COMPACT_EVENTS: '1',
        PI_RPC_TOOL_RESULT_REFS: '1',
        PI_COMPACTION_STRATEGY: 'fast',
        PI_COMPACTION_MAX_TOKENS: String(autoCompactTokens),
        PI_COMPACTION_WINDOW_RATIO: String(AUTO_COMPACT_WINDOW_RATIO),
        PI_COMPACTION_IDLE: desktopSettings?.idleCompaction === false ? '0' : '1',
        ...(process.env.YAN_COMPACT_REINJECT === '0' ? { PI_COMPACTION_REINJECT: '0' } : {}),
        PI_PROVIDER_DIAGNOSTICS: '1',
        PI_PROVIDER_PARALLEL_TOOL_CALLS: '1',
        PI_PROVIDER_CACHE_POLICY: 'auto',
        PI_PROVIDER_FAST_MODE: fastModeEnv(sessionSpeed(desktopSettings?.sessionSpeeds, this.capabilityOpts?.sessionId)),
        PI_PROVIDER_THINKING_DISPLAY: desktopSettings?.thinkingDisplay === 'updates' ? 'updates' : 'summarized',
        PI_PROVIDER_NATIVE_WEB_SEARCH: desktopSettings?.nativeWebSearch === true ? '1' : '0',
        ...(shellFallback ? { YAN_SHELL: 'powershell' } : {}),
        ...(this.yanCliEnv && this.hostToolTokenExtension && this.shellFallbackExtension && this.dangerGuardExtension
          ? { YAN_REMOTE_PROJECTS: instanceId } : {}),
        ...(this.capabilityOpts?.sessionId
          ? { YAN_SESSION_ID: this.capabilityOpts.sessionId }
          : {}),
        ...(this.capabilityOpts?.sessionId
          ? { YAN_RUNNER_ID: this.capabilityOpts.sessionId }
          : { YAN_RUNNER_ID: 'primary' }),
        YAN_RUNNER_EPOCH: String(this.capabilityOpts?.runnerGeneration ?? 1),
        ...(this.capabilityOpts?.projectId
          ? { YAN_PROJECT_ID: this.capabilityOpts.projectId }
          : {}),
        ...androidEnv,
        ...(this.yanCliEnv && Object.keys(this.toolBackedCommands()).length
          ? { YAN_TOOL_BACKED: Object.keys(this.toolBackedCommands()).map((name) => name.split('.')[0]).join(',') }
          : {}),
        ...(this.yanCliEnv
          ? {
              YAN_CLI_URL: this.yanCliEnv.url,
              YAN_CLI_TOKEN: this.yanCliEnv.token,
              ...(this.yanCliEnv.toolToken && this.hostToolTokenExtension && Object.keys(this.toolBackedCommands()).length ? { YAN_TOOL_TOKEN: this.yanCliEnv.toolToken } : {}),
              PATH: `${this.yanCliEnv.binDir}${delimiter}${androidEnv.PATH ?? process.env.PATH ?? ''}`
            }
          : {})
      }
    })
    this.lastImagePrompt = undefined
    this.rpc = rpc
    this.rpcInstanceId = instanceId
    this.turn.taskId = undefined
    this.activateApprovals?.(this.approvalOwner())
    this.nativeRuntime = new NativeSessionRuntime({
      command: (type, payload, options) => rpc.command(type, payload, options)
    })

    this.spawnFailure = undefined
    this.startupStderr = []
    rpc.on('stderr', (line) => {
      if (this.rpc === rpc && !this.startupReady) {
        this.startupStderr.push(line)
        if (this.startupStderr.length > STARTUP_STDERR_LINES) this.startupStderr.shift()
      }
      this.push({ ch: 'proc', payload: { state: 'stderr', detail: line } })
    })

    rpc.on('spawn-error', (err: Error) => {
      if (this.rpc !== rpc) return
      const raw = err instanceof Error ? err.message : String(err)
      this.spawnFailure = raw.slice(0, 300) || pick('未知启动错误', 'Unknown start error')
      logMainEvent('pi', `spawn-error cwd=${this.cwd} ${raw}`, 'error')
    })

    let exited = false
    rpc.on('exit', (code) => {
      if (exited) return
      exited = true
      handshakeTiming?.stop()
      if (this.rpc !== rpc) return
      logMainEvent('pi', `exit code=${code ?? 'null'} stopping=${this.stopping} ready=${this.startupReady} session=${this.state?.sessionId ?? '-'}`, code === 0 || this.stopping ? 'info' : 'error')
      const runCtx = this.runObserverContext()
      const taskId = this.state?.taskId
      const sessionId = this.state?.sessionId
      this.operations.reset()
      this.stream.flushNow()
      const interrupted = this.streaming
      if (interrupted?.thinkingLive) {
        interrupted.thinkingLive = false
        this.push({ ch: 'msg-update', payload: { id: interrupted.id, patch: { thinkingLive: false } } })
      }
      this.streaming = null
      for (const call of this.items.cancelUnfinishedTools(Date.now())) this.stream.pushTool(call)
      this.items.discardStreaming()
      this.settleCancelledBash()
      this.backgroundBash.dispose()
      this.agentRunning = false
      this.retryRun = null
      this.endWork()
      this.releaseExecutionAdmission()
      this.compactionState = EMPTY_COMPACTION_STATE
      this.contextFrom = undefined
      void this.acp.close()
      this.nativeRuntime?.dispose()
      this.ui.rejectPendingHostUi('pi 已退出，问题请求已取消')
      this.ui.discardPending()
      this.cancelApprovals?.(this.approvalOwner())
      this.retireApprovals?.(this.approvalOwner())
      this.releaseComputerControl()
      if (this.state) {
        const { retry: _retry, compaction: _compaction, ...state } = this.state
        this.state = { ...state, isAgentRunning: false, taskId: undefined, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }
        this.push({ ch: 'state', payload: this.state })
      }
      if (this.startupReady) this.setConn('exited', pick(`pi 已退出（code=${code ?? 'null'}）`, `pi exited (code=${code ?? 'null'})`))
      this.nativeWitness = null
      this.nativeWitnessPending = null
      if (!this.stopping && taskId && taskId === this.turn.taskId && taskId !== this.settledTaskId && this.turn.terminal !== 'stopped') {
        this.settledTaskId = taskId
        this.push({ ch: 'turn-settled', payload: { sessionId, taskId, outcome: 'failed' } })
      }
      const runSink = this.runObserver
      if (runSink && runCtx) {
        runSink(runCtx, this.stopping ? { type: 'stopped', by: 'host' } : { type: 'pi-exit', code: code ?? null, signal: null })
      }
    })

    rpc.on('ui', (req) => {
      if (this.rpc !== rpc) return
      this.ui.handleUi(req)
    })
    rpc.on('event', (evt) => {
      if (this.rpc !== rpc) return
      this.handleEvent(evt)
    })

    const handshakeTiming = rpc.launchOptions.env?.YAN_REMOTE_PROJECTS ? new ProjectHandshakeTiming() : undefined
    this.handshakeTiming?.stop()
    this.handshakeTiming = handshakeTiming
    rpc.spawn()

    this.startupReady = false
    const ready = await this.waitReady(20_000, rpc)
    if (!ready.ok) {
      if (!this.spawnFailure && !rpc.running && !exited) await Promise.race([new Promise((r) => rpc.once('exit', r)), new Promise((r) => setTimeout(r, 1_500))])
      const retry = !skipLaunch && !this.spawnFailure && !rpc.running && !this.stopping && this.rpc === rpc
        ? await piExtensionSkipLaunch({ stderr: this.startupStderr, args: rpc.launchOptions.args ?? [], userPaths: projectPackageArgs.filter((_, index) => index % 2 === 1), cwd: this.cwd, piBin: this.piBin }).catch(() => null)
        : null
      if (retry && this.rpc === rpc && !this.stopping) {
        this.pendingExtensionSkip = retry
        // 重试仍属于当前启动任务；再进 start 会等自己完成。
        return this.startImpl(opts)
      }
      const failure = piStartFailureText({ spawnFailure: this.spawnFailure, running: rpc.running, stderr: this.startupStderr })
      const msg = skipLaunch ? piExtensionSkipRetryFailure(skipLaunch.skip, failure) : failure
      logMainEvent('pi', `start-failed cwd=${this.cwd} ${msg}\n${this.startupStderr.slice(-20).join('\n')}`, 'error')
      this.setConn('error', msg)
      return { ok: false, error: msg }
    }
    this.startupReady = true
    this.extensionSkipState = skipLaunch?.skip ?? null
    const handshakePending = handshakeTiming?.pending()
    if (handshakePending) logMainEvent(pick('远程项目握手', 'Remote project handshake'), handshakePending, 'warn')

    this.setConn('ready')

    const pendingWitness = this.nativeWitnessPending
    this.nativeWitnessPending = null
    const verifyWitness = pendingWitness
      ? verifyNativeStartupWitness(pendingWitness, {
          ...(this.nativeConfigReader ? { readNativeConfig: this.nativeConfigReader } : {})
        }).then((confirmed) => {
          if (this.rpc === rpc && !this.stopping && confirmed.ok) this.nativeWitness = pendingWitness
        })
      : Promise.resolve()

    await Promise.all([
      verifyWitness,
      this.hydrate(undefined, ready.state)
    ])
    if (this.rpc !== rpc || this.stopping) {
      return { ok: false, error: pick('pi 启动在复核归属事实期间被取消', 'pi start was cancelled while rechecking ownership facts') }
    }
    if (this.rpc === rpc && this.state?.thinkingLevelsStatus === 'unknown') void this.listThinkingLevels().catch(() => undefined)
    let openedSessionFile: string | undefined
    if (directSessionFile && this.state?.sessionFile) {
      if (sameSessionPath(this.state.sessionFile, directSessionFile) || await sameSessionFileIdentity(this.state.sessionFile, directSessionFile)) {
        openedSessionFile = this.state.sessionFile
      }
    }
    return openedSessionFile ? { ok: true, openedSessionFile } : { ok: true }
  }

  private async waitReady(timeoutMs: number, rpc: PiRpc): Promise<{ ok: boolean; state?: Record<string, unknown> }> {
    const deadline = Date.now() + timeoutMs
    let attempt = 0
    while (Date.now() < deadline) {
      if (this.spawnFailure || this.rpc !== rpc || !rpc.running) return { ok: false }
      try {
        const res = await this.requireRpc().command('get_state')
        if (res.success) return { ok: true, state: res.data as Record<string, unknown> | undefined }
      } catch {
      }
      const delay = READY_POLL_DELAYS_MS[Math.min(attempt, READY_POLL_DELAYS_MS.length - 1)]
      attempt += 1
      await new Promise((r) => setTimeout(r, delay))
    }
    return { ok: false }
  }

  private asyncOwner(): { rpc: PiRpc | null; generation: number | undefined } {
    return { rpc: this.rpc, generation: this.capabilityOpts?.runnerGeneration }
  }

  private ownerCurrent(owner: { rpc: PiRpc | null; generation: number | undefined }): boolean {
    return !this.stopping && this.rpc === owner.rpc && this.capabilityOpts?.runnerGeneration === owner.generation
  }

  private async hydrate(expected?: HydrateExpectation, prefetchedState?: Record<string, unknown>): Promise<HydrateResult> {
    const syncedBefore = this.messages
    const scopeBefore = { sessionId: this.state?.sessionId, sessionFile: this.state?.sessionFile }
    const editsBefore = this.liveItemEdits
    const supersededByLive = (): boolean => {
      if (this.liveItemEdits === editsBefore) return false
      if (this.agentRunning) this.hydrateDeferred = { sessionId: this.state?.sessionId, sessionFile: this.state?.sessionFile }
      return true
    }
    const matches = (sessionId: string | undefined, sessionFile: string | undefined): boolean => {
      if (!expected) return true
      if (expected.sessionId !== undefined && sessionId !== expected.sessionId) return false
      if (expected.sessionFile !== undefined && !sameSessionPath(sessionFile, expected.sessionFile)) return false
      if (expected.notSessionId !== undefined && sessionId === expected.notSessionId) return false
      if (expected.notSessionFile !== undefined && sameSessionPath(sessionFile, expected.notSessionFile)) return false
      return true
    }
    const matchesExpected = (): boolean => matches(this.state?.sessionId, this.state?.sessionFile)
    const superseded = (): HydrateResult => ({ ok: false, changed: true })
    const outsideExpected = (): boolean => !!expected && !matchesExpected()
    const rpc = this.requireRpc()
    const stillStartingFrom = this.sessionReadCurrent()
    const state = prefetchedState !== undefined
      ? { success: true as const, data: prefetchedState }
      : await rpc.command('get_state').catch(() => null)
    if (!stillStartingFrom()) return superseded()
    if (expected && !state?.success) {
      return { ok: false, error: pick('读不到会话状态，没能确认当前会话；请重新打开这个会话', 'Could not read the session state, so the current session is unconfirmed. Reopen this session') }
    }
    if (expected && state?.success) {
      const data = state.data as Record<string, unknown>
      const sessionId = data.sessionId === undefined ? this.state?.sessionId : String(data.sessionId)
      const idMismatch =
        (expected.sessionId !== undefined && sessionId !== expected.sessionId) ||
        (expected.notSessionId !== undefined && sessionId === expected.notSessionId)
      if (idMismatch) {
        return { ok: false, changed: true, error: pick('会话状态与预期不一致，请重新打开这个会话', 'Session state does not match what was expected; reopen this session') }
      }
    }
    if (state?.success) this.setStateFrom(state.data as Record<string, unknown>)
    if (outsideExpected()) {
      return { ok: false, changed: true, error: pick('会话状态与预期不一致，请重新打开这个会话', 'Session state does not match what was expected; reopen this session') }
    }
    // 同一个 pi 进程可以切换会话，必须在恢复队列前按实际会话重设速度。
    const stillOwned = this.sessionReadCurrent()
    const speedId = this.state?.sessionId
    if (speedId && (speedId !== scopeBefore.sessionId || !expected)) {
      const mode = sessionSpeed((await getSettings()).sessionSpeeds, speedId)
      if (!stillOwned()) return superseded()
      if (fastModeEnv(mode) !== (rpc.launchOptions?.env?.PI_PROVIDER_FAST_MODE ?? '0')) {
        const result = await this.setProviderConfig({ fastMode: mode })
        if (!stillOwned()) return superseded()
        if (!result.ok) throw new Error(result.error || pick('切换速度失败', 'Speed change failed'))
      }
    }
    if (this.state?.sessionId && this.state.sessionId !== scopeBefore.sessionId && !this.queueFollows) await this.reclaimSavedQueue().catch(() => undefined)
    const sessionFile = this.state?.sessionFile
    if (!stillOwned()) return superseded()

    const selected = this.nativeBranchView && sessionFile ? await this.sessionEntries(undefined, 'leaf') : undefined
    if (!stillOwned()) return superseded()
    if (selected && !selected.ok) throw new Error(selected.error ?? pick('无法读取当前原生分支', 'Cannot read the current native branch'))
    const fromFile = sessionFile ? await this.readHistoryOf(sessionFile, undefined, selected ? selected.leafId ?? null : undefined) : null
    if (!stillOwned()) return superseded()
    let presentationReady = false
    let nextMessages: UIMessage[] = this.messages
    let nextContext: { value: ContextFrom | undefined } | null = null
    let nextSummary: string | undefined
    if (outsideExpected() || supersededByLive()) return superseded()
    if (this.nativeBranchView && !fromFile) {
      const snapshot = await this.sessionEntries()
      if (outsideExpected() || !stillOwned()) return superseded()
      if (!snapshot.ok) throw new Error(snapshot.error ?? pick('无法读取当前原生分支', 'Cannot read the current native branch'))
      const path = nativeActiveBranch(snapshot.entries ?? [], snapshot.leafId ?? null)
      const messageEntries = path.flatMap(entry => {
        const message = entryMessage(entry)
        return message ? [{ id: entry.id, message }] : []
      })
      const compactionEntry = path.findLast(entry => entry.type === 'compaction')
      nextContext = { value: compactionEntry ? contextFromEntry(compactionEntry) : undefined }
      const summary = (compactionEntry as { summary?: unknown } | undefined)?.summary
      nextSummary = typeof summary === 'string' ? summary : undefined
      const recent = sessionFile ? await this.readHistoryOf(sessionFile) : null
      if (outsideExpected() || !stillOwned() || supersededByLive()) return superseded()
      const previousSegments = recent?.messages.filter(message => message.id.startsWith('history:')) ?? []
      nextMessages = [...previousSegments, ...projectHistory(messageEntries.map(entry => entry.message),
        this.localizeHistoryImage,
        messageEntries.map(entry => typeof entry.id === 'string' ? entry.id : undefined))]
    } else if (fromFile && (selected || fromFile.messages.length)) {
      nextMessages = fromFile.messages
      nextContext = { value: fromFile.contextFrom ?? (selected ? undefined : contextFromRun(this.compactionState.last)) }
      nextSummary = fromFile.compaction?.summary
      presentationReady = this.readHistory !== undefined
    } else {
      const msgs = await rpc.command('get_messages').catch(() => null)
      if (outsideExpected() || !stillOwned()) return superseded()
      const raw = (msgs?.data as { messages?: unknown[] } | undefined)?.messages
      nextMessages = Array.isArray(raw)
        ? projectHistory(raw, this.localizeHistoryImage)
        : []
    }
    if (sessionFile && !presentationReady) {
      const hydrated = await new ArtifactStore(this.capabilityOpts?.artifactDir ?? join(YAN_DIR, 'artifacts'))
        .hydrateMessages(sessionFile, nextMessages)
      if (outsideExpected() || !stillOwned() || supersededByLive()) return superseded()
      nextMessages = hydrated
    }

    const timingBucket = presentationReady ? undefined : timingKey(sessionFile)
    if (timingBucket) {
      const records = await readTurnTimings(YAN_DIR, timingBucket, this.liveTimingRunId()).catch(() => [])
      if (records.length) nextMessages = applyTurnTimings(nextMessages, records)
    }

    if (outsideExpected() || !stillOwned() || supersededByLive()) return superseded()
    if (nextContext) {
      this.setContextFrom(nextContext.value)
      this.compactedSummary = nextSummary
    }
    this.messages = nextMessages
    this.stream.forgetPushed()

    this.pushSessionSync(scopeBefore, syncedBefore)
    this.pushQuestionLog()
    this.pushApprovalLog()
    // 统计卡片不阻塞会话激活，和用量事件共用读回后的归属校验。
    if (stillOwned()) void this.refreshStats()

    if (!stillOwned()) return superseded()
    void this.refreshTodos()

    const activeSessionId = this.state?.sessionId
    for (const id of [...this.titleTried]) {
      if (id !== activeSessionId) this.titleTried.delete(id)
    }
    this.lastTitle = undefined
    void this.maybeGenerateTitle()
    return { ok: true }
  }

  private pushSessionSync(
    scopeBefore: { sessionId?: string; sessionFile?: string },
    syncedBefore: readonly UIMessage[]
  ): void {
    const next = this.messages
    const sameSession =
      this.state?.sessionId === scopeBefore.sessionId && this.state?.sessionFile === scopeBefore.sessionFile
    const plan = sameSession
      ? planSessionSync(syncedBefore, next)
      : planSessionSyncAgainst(takeSyncBaseline(this.state?.sessionFile), next)
    rememberSyncBaseline(this.state?.sessionFile, next)
    if (plan.kind === 'none') {
      if (!sameSession && next.length) {
        const anchor = next[next.length - 1]
        this.push({ ch: 'sync-delta', payload: { anchorId: anchor.id, anchorIndex: next.length - 1, anchorSignature: messageSyncSignature(anchor), messages: [] } })
      }
      return
    }
    if (plan.kind === 'full') {
      this.push({ ch: 'sync', payload: next })
      return
    }
    this.push({
      ch: 'sync-delta',
      payload: {
        anchorId: plan.anchorId,
        anchorIndex: plan.anchorIndex,
        anchorSignature: plan.anchorSignature,
        messages: plan.messages
      }
    })
  }

  private async attachLiveEntryIds(): Promise<void> {
    const scope = { sessionId: this.state?.sessionId, sessionFile: this.state?.sessionFile }
    const entries = await this.sessionEntriesLite().catch(() => null)
    if (!entries || this.agentRunning) return
    if (this.state?.sessionId !== scope.sessionId || this.state?.sessionFile !== scope.sessionFile) return
    const before = this.messages
    const next = withTrailingEntryIds(before, entries)
    if (!next) return
    this.messages = next
    this.pushSessionSync(scope, before)
  }

  async refreshTodos(): Promise<SessionTodo[]> {
    if (this.acp.connection && this.acp.todos.length > 0) {
      const todos = [...this.acp.todos]
      this.push({ ch: 'todos', payload: todos })
      return todos
    }
    const current = this.sessionReadCurrent()
    const sessionId = this.state?.sessionId
    try {
      const entries = await this.sessionEntriesLite()
      if (!current() || !entries) return []
      const hostEntries = await this.taskPlanEntries(sessionId)
      if (!current()) return []
      const snaps = todoSnapshotsFromEntries([...entries, ...hostEntries])
      const latest = snaps.length ? snaps[snaps.length - 1].todos : []
      this.push({ ch: 'todos', payload: latest })
      this.push({ ch: 'todo-history', payload: snaps })
      return latest
    } catch {
      return []
    }
  }

  private async taskPlanEntries(sessionId = this.state?.sessionId): Promise<Record<string, unknown>[]> {
    if (!sessionId || !isSafeSessionId(sessionId)) return []
    try {
      return (await readTaskPlanLog(sessionId)).map(taskPlanLogEntry)
    } catch {
      return []
    }
  }

  private async runCapabilityCommand(
    command: string,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<CapabilityCommandResult> {
    if (command.startsWith('browser.')) {
      return this.browserCommands.runBrowserCommand(command.slice('browser.'.length), params, signal)
    }
    if (command.startsWith('terminal.')) {
      return this.terminalCommands.run(command.slice('terminal.'.length), params, signal)
    }
    if (command === 'shell.background') {
      return this.backgroundBash.run(params, signal)
    }
    if (command.startsWith('phone.')) {
      return this.phoneCommands.run(command.slice('phone.'.length), params, signal)
    }
    if (command === 'remote.project' && params.action === 'ready') {
      if (!this.rpcInstanceId || params.instance !== this.rpcInstanceId) throw new Error('Remote project runner changed')
      this.projectRouter = this.rpcInstanceId
      const report = this.handshakeTiming?.received(params.timing)
      if (report) logMainEvent(pick('远程项目握手', 'Remote project handshake'), report.text, report.slow ? 'warn' : 'info')
      return { summary: { ready: true } }
    }
    if (command.startsWith('remote.')) return runRemoteCommand(this.commandHost, command, params, signal)
    if (command.startsWith('subagent.') || command.startsWith('workflow.') || command.startsWith('model.')) {
      if (!this.subagentHost) {
        throw new CapabilityCommandError('subagent_unavailable', '子代理宿主入口当前不可用')
      }
      return this.subagentHost.run(command, params, {
        cwd: this.cwd,
        model: this.state?.model ? `${this.state.model.provider}/${this.state.model.id}` : undefined,
        parentSessionId: this.state?.sessionId || (this.capabilityOpts?.sessionId ? `pending:${this.capabilityOpts.sessionId}` : undefined),
        ...(this.state?.sessionFile ? { parentSessionFile: this.state.sessionFile } : {}),
        parentRunId: this.capabilityOpts?.sessionId,
        parentGeneration: this.capabilityOpts?.runnerGeneration,
        parentTaskId: this.state?.taskId,
        parentMessageId: this.latestAssistantMessageId(),
        projectId: this.capabilityOpts?.projectId
      }, signal)
    }
    if (command === 'capabilities.search') {
      return this.acquisition.runCapabilitiesSearch(params)
    }
    if (command === 'capabilities.discover') {
      return this.acquisition.runCapabilitiesDiscover(params)
    }
    if (command === 'capabilities.prepare') {
      return this.acquisition.runCapabilitiesPrepare(params)
    }
    if (command === 'capabilities.acquire') {
      return this.acquisition.runCapabilitiesAcquire(params)
    }
    if (command === 'skill.read') {
      return runSkillRead(this.commandHost, params)
    }
    if (command === 'skill.save') {
      return runSkillSave(this.commandHost, params)
    }
    if (INSTALL_COMMANDS.has(command)) {
      return runInstallCommand(this.installHost, command, params)
    }
    if (command.startsWith('mcp.')) {
      return runMcpCommand(this.commandHost, command.slice('mcp.'.length), params, signal)
    }
    if (command.startsWith('search.')) {
      return this.lookup.runSearchCommand(command.slice('search.'.length), params, signal)
    }
    if (command === 'image.generate') return this.runImageCommand(params)
    if (command === 'artifact.attach') return this.runArtifactAttachCommand(params)
    if (command === 'artifact.preview') return runArtifactPreview(this.capabilityOpts?.previewHtml, params.path, this.cwd, params.at)
    if (command === 'artifact.exportVideo') return runArtifactExportVideoCommand(this.cwd, this.capabilityOpts?.exportVideo, params, signal)
    if (command === 'artifact.exportImage') return runArtifactExportImageCommand(this.cwd, this.capabilityOpts?.exportImage, params)
    if (command === 'question.ask') return this.runQuestionCommand(params, signal)
    if (command === 'office.read') return runOfficeReadCommand(this.cwd, params)
    if (command === 'file.trash') return runFileTrashCommand(this.commandHost, params, signal)
    if (command === 'consent.request') return runConsentRequestCommand(this.commandHost, params)
    if (command === 'danger.confirm') return runDangerConfirmCommand(this.commandHost, params)
    if (command === 'danger.review') return runDangerReviewCommand(this.commandHost, params)
    if (command === 'danger.prefs') return { summary: { kind: 'danger-prefs', ...(await dangerGuardPrefs()), sshAllowed: this.sshAllowed() } }
    if (command === 'session.move') return runSessionMoveCommand(this.commandHost, params)
    if (command === 'session.suggest') return runSessionSuggestCommand(params)
    if (command.startsWith('session.')) return runSessionMessageCommand(this.commandHost, command, params)
    if (command === 'quota.show') {
      if (!this.capabilityOpts?.quota) throw new CapabilityCommandError('quota_unavailable', '当前运行环境未提供额度查询能力')
      return runQuotaCommand(this.capabilityOpts.quota, params)
    }
    if (command.startsWith('timer.')) return runTimerCommand(sessionTimers, this.state?.sessionId, command, params)
    switch (command) {
      case 'tasks.apply':
        return this.applyTaskPlan(params)
      default:
        return runPluginCommand(command, params, { cwd: this.cwd }, signal)
    }
  }

  latestAssistantMessageId(): string {
    if (this.streaming?.id) return this.streaming.id
    const messages = this.messages
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'assistant') return messages[i].id
    }
    return `artifact-${Date.now().toString(36)}`
  }

  private pushApprovalLog(): void {
    const sessionId = this.state?.sessionId
    if (!isSafeSessionId(sessionId)) return
    let entries
    try {
      entries = approvalLog.list(sessionId)
    } catch (error) {
      console.warn('[approval-log] 读取失败：', error instanceof Error ? error.message : error)
      return
    }
    this.push({ ch: 'approval-log', payload: { sessionId, entries } })
  }

  private pushQuestionLog(): void {
    const sessionId = this.state?.sessionId
    if (!isSafeSessionId(sessionId)) return
    this.push({ ch: 'question-log', payload: { sessionId, entries: questionLog.list(sessionId) } })
  }

  pushSessionLogs(): void {
    this.pushQuestionLog()
    this.pushApprovalLog()
  }

  private runQuestionCommand(
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ data?: unknown; summary: Record<string, unknown>; secrets?: Record<string, string> }> {
    return runQuestionCommand({
      sessionId: () => this.state?.sessionId,
      sessionReadCurrent: () => this.sessionReadCurrent(),
      requestHostUi: (request) => this.ui.requestHostUi(request),
      rememberSecrets: (secrets) => this.installHost.privateInputs.remember(secrets),
      pushQuestionLog: () => this.pushQuestionLog()
    }, params, signal)
  }

  startHostUiTimer(id: string): { ok: boolean; timeout?: number; deadline?: number; error?: string } {
    return this.ui.startHostUiTimer(id)
  }

  expireHostUiNow(id: string): boolean {
    return this.ui.expireHostUiNow(id)
  }

  extendHostUi(id: string, extraMs?: unknown): { ok: boolean; timeout?: number; deadline?: number; error?: string } {
    return this.ui.extendHostUi(id, extraMs)
  }

  private async attachArtifact(artifact: AssistantArtifact, messageId = this.latestAssistantMessageId(), sessionFile?: string): Promise<void> {
    if (sessionFile && this.state?.sessionFile !== sessionFile) return
    const message = this.messages.find((item) => item.id === messageId)
    if (!message || !messageId) return
    const existing = message.artifacts?.find((item) => item.id === artifact.id)
    if (existing && (existing.inline || !artifact.inline)) return
    message.artifacts = existing
      ? message.artifacts?.map((item) => item.id === artifact.id ? artifact : item)
      : [...(message.artifacts ?? []), artifact]
    this.push({ ch: 'artifact', payload: { messageId, artifact } })
  }

  async saveInlineArtifact(input: { sessionId: string; messageId: string; filename: string; content: string; sourceId: string }): Promise<AssistantArtifact> {
    const sessionFile = this.state?.sessionFile
    if (!sessionFile || this.state?.sessionId !== input.sessionId) throw new Error('session_mismatch')
    const messageId = input.messageId.split('#')[0]
    if (!this.messages.some((item) => item.id === messageId)) throw new Error('message_not_found')
    const artifact = await new ArtifactStore(this.capabilityOpts?.artifactDir ?? join(YAN_DIR, 'artifacts')).save({
      sessionFile,
      messageId,
      filename: input.filename,
      bytes: Buffer.from(input.content, 'utf8'),
      sourceId: input.sourceId
    })
    await this.attachArtifact(artifact, messageId, sessionFile)
    return artifact
  }

  private async runArtifactAttachCommand(params: Record<string, unknown>): Promise<{ data?: unknown; summary: Record<string, unknown> }> {
    const sourcePath = typeof params.path === 'string' ? params.path.trim() : ''
    if (!sourcePath) throw new CapabilityCommandError('artifact_path_missing', 'artifact.attach 需要 path')
    const sessionFile = this.state?.sessionFile
    if (!sessionFile) throw new CapabilityCommandError('session_not_saved', '当前会话尚未保存，暂时不能关联产物')
    const messageId = this.latestAssistantMessageId()
    const artifact = await new ArtifactStore(this.capabilityOpts?.artifactDir ?? join(YAN_DIR, 'artifacts')).attach({
      sessionFile,
      messageId,
      cwd: this.cwd,
      sourcePath,
      description: typeof params.description === 'string' ? params.description : undefined,
      inline: params.inline === true
    })
    await this.attachArtifact(artifact, messageId, sessionFile)
    return {
      data: { artifact },
      summary: { artifactId: artifact.id, filename: artifact.filename, kind: artifact.kind, bytes: artifact.bytes }
    }
  }

  private cancelImages(): void {
    for (const controller of this.imageRequests) controller.abort()
  }

  private runImageCommand(params: Record<string, unknown>): Promise<{ data?: unknown; summary: Record<string, unknown> }> {
    return runImageCommand({
      cwd: this.cwd,
      modelProvider: this.state?.model?.provider,
      artifactDir: this.capabilityOpts?.artifactDir ?? join(YAN_DIR, 'artifacts'),
      sessionFile: () => this.state?.sessionFile,
      latestAssistantMessageId: () => this.latestAssistantMessageId(),
      findMessage: (id) => this.messages.find((item) => item.id === id),
      imageRequests: this.imageRequests,
      confirmExternalApi: this.confirmExternalApi,
      attachArtifact: (artifact, messageId, sessionFile) => this.attachArtifact(artifact, messageId, sessionFile),
      push: (msg) => this.push(msg)
    }, params)
  }

  getLegacyMcpHolderSnapshot(): { services: Array<{ serverId: string; status: McpServerStatus }> } {
    return this.mcp.holderSnapshot()
  }

  async capabilitySettingsSnapshot() {
    const commands = await this.rawCommands()
    const pathKey = (path: string) => resolve(path).toLowerCase()
    const bundled = new Set(this.bundledSkills.map(pathKey))
    const acquiredUser = await acquiredUserSkillNames(YAN_DIR)
    const managed = await listManagedSkills().catch(() => [] as ManagedSkillEntry[])
    const byPath = new Map<string, ManagedSkillEntry>()
    for (const entry of managed) {
      const key = pathKey(entry.location)
      if (!byPath.has(key)) byPath.set(key, entry)
    }
    const managedView = (location: string, key: string) => {
      const owner = managedSkillOf(location)
      if (!owner) return null
      const entry = byPath.get(key)
      return {
        origin: owner.scope === 'yan' ? 'user' as const : 'pi' as const,
        enabled: entry?.enabled ?? true,
        manage: { scope: owner.scope, dir: owner.dirName },
        ...(owner.scope === 'yan' && acquiredUser.has(owner.dirName) ? { acquired: true } : {})
      }
    }
    const loadedPaths = new Set<string>()
    const loadedSkills = skillsFromCommands(commands).map(({ capability, location }) => {
      const key = pathKey(location)
      loadedPaths.add(key)
      const isBundled = bundled.has(key)
      const owned = isBundled ? null : managedView(location, key)
      return {
        id: capability.id,
        title: capability.title,
        description: capability.description,
        location,
        ...(owned ?? { origin: isBundled ? 'bundled' as const : 'other' as const })
      }
    })
    const unloadedSkills = managed
      .flatMap((entry) => {
        const key = pathKey(entry.location)
        if (loadedPaths.has(key)) return []
        const owned = managedView(entry.location, key)
        return owned
          ? [{ id: `${owned.manage.scope}:${owned.manage.dir}`, title: entry.name, description: entry.description, location: entry.location, ...owned }]
          : []
      })
    const loaded = [...loadedSkills, ...unloadedSkills]
    const sessionId = this.state?.sessionId
    const sessionSkills = sessionId
      ? (await listSessionSkills(YAN_DIR, sessionId)).map((skill) => ({
          id: `session:${skill.name}`,
          title: skill.name,
          description: skill.description,
          origin: 'session' as const,
          acquired: true,
          ...(skill.sourceUrl ? { sourceUrl: skill.sourceUrl } : {})
        }))
      : []
    const skills = [...sessionSkills, ...loaded]
    const servers = await this.mcp.settingsServers()
    const probe = resolvePi({ override: this.piBin })
    const version = probe.home ? await readFile(join(probe.home, 'package.json'), 'utf8').then(text => JSON.parse(text).version as string).catch(() => undefined) : undefined
    return { skills, servers, nativeMcpAvailable: nativePiToolsSupported(version) && commands.some(command => command.name === 'mcp'), configWarning: Boolean(this.mcp.configError()) }
  }

  async sessionSkillAction(action: 'promote' | 'remove', name: string): Promise<{ ok: boolean; error?: string }> {
    const sessionId = this.state?.sessionId
    if (!sessionId) return { ok: false, error: pick('当前没有会话', 'No active session') }
    try {
      if (action === 'remove') return { ok: await removeSessionSkill(YAN_DIR, sessionId, name) }
      await promoteSessionSkill(YAN_DIR, sessionId, name, this.bundledSkills.map((path) => basename(dirname(path))))
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async verifyCapabilityMcp(serverId: string) {
    return this.mcp.verify(serverId)
  }

  async disconnectCapabilityMcp(serverId: string): Promise<boolean> {
    return this.mcp.disconnect(serverId)
  }

  async discoverCapabilitiesForSettings(queryText: string) {
    const result = await this.acquisition.runCapabilitiesDiscover({ queryText })
    return projectCapabilityDiscovery(result.data)
  }

  private async currentUserRound(): Promise<number> {
    try {
      const entries = await this.sessionEntriesLite()
      if (!entries) return 1
      let userMsgs = 0
      for (const e of entries) {
        if (e.type !== 'message') continue
        const m = e.message as { role?: unknown } | undefined
        if (m?.role === 'user') userMsgs++
      }
      return Math.max(1, userMsgs)
    } catch {
      return 1
    }
  }

  private async applyTaskPlan(
    params: Record<string, unknown>
  ): Promise<{ data?: unknown; summary: Record<string, unknown> }> {
    const sessionId = this.state?.sessionId
    if (!sessionId || !isSafeSessionId(sessionId)) {
      throw new CapabilityCommandError(
        'session_not_ready',
        '当前还没有可写入的会话（任务清单按会话归属，请等会话就绪后再试）'
      )
    }

    const rawOperationId = typeof params.operationId === 'string' ? params.operationId.trim() : ''
    const request: TaskPlanRequest = {
      action: (params.action ?? 'update') as TaskAction,
      items: params.items,
      index: params.index,
      ...(typeof params.scope === 'string' ? { scope: params.scope } : {}),
      advance: params.advance,
      done: params.done,
      start: params.start,
      operationId: rawOperationId || randomUUID()
    }

    const round = await this.currentUserRound()
    const outcome = await applyTaskPlanOperation({ sessionId, round, request }).catch(
      (err: unknown): never => {
        if (err instanceof TaskPlanStoreError) {
          throw new CapabilityCommandError(err.code, err.message)
        }
        throw err
      }
    )

    if (!outcome.ok) {
      const current = await currentTaskPlan(sessionId).catch(() => null)
      throw new CapabilityCommandError(outcome.code, outcome.message, {
        revision: current?.state.revision ?? 0,
        todos: current?.state.todos ?? []
      })
    }

    await this.refreshTodos()
    const state = outcome.state
    return {
      data: {
        ok: true,
        action: request.action,
        operationId: state.operationId,
        revision: state.revision,
        replayed: outcome.replayed,
        changed: outcome.changed,
        ...(state.scope ? { scope: state.scope } : {}),
        skipped: skippedTasks(state.todos),
        todos: state.todos
      },
      summary: {
        kind: 'task-plan',
        action: request.action,
        revision: state.revision,
        replayed: outcome.replayed,
        items: state.todos.length,
        done: state.todos.filter((t) => t.done).length,
        changed: outcome.changed.length
      }
    }
  }

  /** 正常收尾就等于做完了最后一步。只认这一轮写过的清单；后面还有没做的、在问用户、后台还有活，都不替它打勾 */
  private async closeTaskPlan(): Promise<void> {
    const sessionId = this.state?.sessionId
    const closing = this.messages.findLast((message) => message.role === 'assistant')?.text ?? ''
    if (!sessionId || !isSafeSessionId(sessionId) || !closing.trim() || endsWithQuestion(closing)) return
    if (this.hasRunningBash() || this.hasPendingTerminalWork() || this.capabilityOpts?.hasRunningSubagents?.() || sessionTimers?.waiting(sessionId)) return
    const { state, record } = await currentTaskPlan(sessionId)
    if (!record || closingTask(state.todos) < 0 || record.round !== (await this.currentUserRound())) return
    const outcome = await applyTaskPlanOperation({ sessionId, round: record.round, request: { action: 'finish', revision: state.revision, operationId: randomUUID() } })
    if (outcome.ok && outcome.changed.length && this.state?.sessionId === sessionId) await this.refreshTodos()
  }

  private refreshCodexSpeed(model: ModelInfo, sessionId: string): void {
    const owner = this.asyncOwner()
    const { rpc } = owner
    if (!rpc || !fastModeSupported(model)) {
      this.speedCheck = undefined
      return
    }
    const last = this.speedCheck
    if (last?.rpc === rpc && last.sessionId === sessionId && last.id === model.id && this.state?.model?.provider === model.provider && last.until > Date.now()) {
      model.ultrafastSupported = last.supported
      return
    }
    const check = { rpc, sessionId, id: model.id, until: Date.now() + 30_000, supported: false }
    this.speedCheck = check
    void rpc.command<{ modelId?: string; supported: boolean }>('get_codex_ultrafast').then((res) => {
      if (!this.ownerCurrent(owner) || this.speedCheck !== check || this.state?.sessionId !== sessionId ||
        this.state.model?.provider !== model.provider || this.state.model.id !== check.id || res.data?.modelId !== check.id) return
      check.supported = res.success && res.data.supported === true
      if (check.supported) check.until = Date.now() + 300_000
      this.state = { ...this.state, model: { ...this.state.model, ultrafastSupported: check.supported } }
      this.push({ ch: 'state', payload: this.state })
    }).catch(() => undefined)
  }

  private setStateFrom(data: Record<string, unknown>): void {
    const sessionId = String(data.sessionId ?? '')
    this.acp.syncPreference(sessionId)
    const acp = this.acp.connection
    const external = acp?.model
    const nativeModel = this.withAssumedWindow(normalizeModelInfo(data.model))
    const model = external ?? nativeModel
    if (model) this.refreshCodexSpeed(model, sessionId)
    else this.speedCheck = undefined
    const acpCompacting = this.acp.compacting?.sessionId === sessionId
    const compacting = !!data.isCompacting || acpCompacting
    this.idlePending = data.idleCompactionPending === true && !acp
    this.compactionState = clearStaleRunning(this.compactionState, compacting)
    const previous = this.state
    const levels = resolveThinkingLevels(
      data,
      previous && previous.sessionId === sessionId
        ? {
            levels: previous.availableThinkingLevels,
            status: previous.thinkingLevelsStatus ?? 'unknown',
            modelKey: previous.capabilities?.modelKey ?? modelKeyOf(previous.model)
          }
        : undefined,
      modelKeyOf(model)
    )
    const availableThinkingLevels = acp ? acp.thinking?.options.map(({ id }) => id) ?? [] : levels.values
    const actualThinkingLevel = acp ? acp.thinking?.current ?? '' : String(data.thinkingLevel ?? 'off')
    const thinkingLevelsStatus = acp ? acp.thinking ? 'known' : acp.thinkingKnown ? 'unsupported' : 'unknown' : levels.status
    const kept = previous?.sessionId === String(data.sessionId ?? '') ? previous.pendingModelChange : undefined
    const pendingModelChange = kept && (modelKeyOf(kept.previousModel) !== modelKeyOf(model) || kept.previousThinkingLevel !== actualThinkingLevel) ? kept : undefined
    this.state = {
      sessionId: String(data.sessionId ?? ''),
      sessionFile: data.sessionFile ? String(data.sessionFile) : undefined,
      sessionName: data.sessionName ? String(data.sessionName) : undefined,
      model: model ?? undefined,
      ...this.acp.stateFields(),
      thinkingLevel: actualThinkingLevel,
      ...(pendingModelChange ? { pendingModelChange } : {}),
      availableThinkingLevels,
      thinkingLevelsStatus,
      capabilities: capabilitySnapshot(model, availableThinkingLevels, thinkingLevelsStatus),
      isStreaming: !!this.acp.turn || !!data.isStreaming || compacting,
      isAgentRunning: this.agentRunning,
      taskId: this.agentRunning && !this.acp.turn ? this.turn.taskId : undefined,
      runStartedAt: this.agentRunning ? this.acp.turn?.startedAt ?? this.turn.startedAt : undefined,
      isCompacting: compacting,
      compaction: this.compactionState.running ?? undefined,
      lastCompaction: this.compactionState.last ?? undefined,
      ...(this.retryRun ? { retry: this.retryRun } : {}),
      ...(this.contextFrom ? { contextFrom: this.contextFrom } : {}),
      messageCount: Number(data.messageCount ?? 0),
      pendingMessageCount: acp ? this.acp.pendingCount : Number(data.pendingMessageCount ?? 0),
      cwd: this.cwd,
      autoCompactionEnabled:
        data.autoCompactionEnabled === undefined ? undefined : !!data.autoCompactionEnabled,
      steeringMode: normalizeQueueMode(data.steeringMode),
      followUpMode: normalizeQueueMode(data.followUpMode)
    }
    this.push({ ch: 'state', payload: this.state })
    if (previous && previous.sessionId === this.state.sessionId && modelKeyOf(previous.model) !== modelKeyOf(this.state.model)) void this.refreshStats()
  }

  private runObserverContext(): RunObserverContext | null {
    const sessionId = this.state?.sessionId
    if (!sessionId || sessionId.startsWith('pending:')) return null
    const model = this.state?.model
    return {
      sessionId,
      generation: this.capabilityOpts?.runnerGeneration,
      ...(this.agentRunning && !this.acp.turn ? { taskId: this.turn.taskId } : {}),
      ...(this.state?.sessionFile ? { sessionPath: this.state.sessionFile } : {}),
      ...(this.state?.sessionName ? { title: this.state.sessionName } : {}),
      ...(model
        ? {
            model: {
              provider: model.provider,
              id: model.id,
              label: model.name,
              ...(this.state?.thinkingLevel ? { thinking: this.state.thinkingLevel } : {})
            }
          }
        : {})
    }
  }

  private emitRunSignals(evt: Record<string, unknown>, type: string, outcome?: TurnOutcome): void {
    const sink = this.runObserver
    if (!sink || this.suppressPush) return
    const ctx = this.runObserverContext()
    if (!ctx) return
    if (type === 'agent_start' || type === 'agent_settled') ctx.taskId = this.turn.taskId
    const now = Date.now()
    for (const signal of signalsFromPiEvent(evt, now)) {
      sink(ctx, signal.type === 'agent-settled' && outcome ? { ...signal, outcome } : signal)
    }
    if (type === 'queue_update') {
      const queued = signalFromQueueUpdate(evt)
      if (queued) sink(ctx, queued)
    }
  }

  private observeRunPush(msg: MainPush): void {
    const sink = this.runObserver
    if (!sink) return
    if (msg.ch === 'ui-request') {
      const signal = runSignalFromUiRequest(msg.payload as unknown as Record<string, unknown>)
      if (!signal) return
      const ctx = this.acp.turn?.runContext ?? this.runObserverContext()
      if (ctx) sink(ctx, signal)
      return
    }
    if (msg.ch === 'ui-resolved') {
      const ctx = this.acp.turn?.runContext ?? this.runObserverContext()
      if (ctx) sink(ctx, runSignalFromUiResolved(msg.payload.id))
      return
    }
    if (msg.ch === 'session-title' && msg.payload.sessionId) {
      sink(
        { sessionId: msg.payload.sessionId, title: msg.payload.title },
        { type: 'title', title: msg.payload.title }
      )
    }
  }

  private handleEvent(evt: Record<string, unknown>): void {
    const type = String(evt.type ?? '')
    if (type.startsWith('message_') || type.startsWith('tool_execution_')) this.liveItemEdits += 1
    // pi retries emit another agent_start before the same agent_settled.
    if (type === 'agent_start' && !this.agentRunning) this.turn.taskId = randomUUID()
    if (type === 'agent_settled' && this.turn.taskId) {
      if (this.settledTaskId === this.turn.taskId) return
      this.settledTaskId = this.turn.taskId
    }
    // Settle only after cancelApprovals has synchronously closed the outstanding requests.
    if (type !== 'agent_settled') this.emitRunSignals(evt, type)
    if (writesSession(type)) diskFlush.touch(this.state?.sessionFile)

    switch (type) {
      case 'message_start': {
        const m = evt.message as PiMessage | undefined
        if (m?.role === 'user') {
          const norm = this.items.previewLive(m)
          if (norm) {
            if (isSubagentNotice(norm.text) && this.turn.messageIds.length > 0) {
              this.finishTimingSegmentForNotice()
            }
            const added = this.items.commitLive(norm, m)
            this.push({ ch: 'msg-add', payload: added })
            const images = imagesOf(m.content) ?? []
            // 入队不等于消费；排队后撤回的消息不能成为当前轮的重试内容。
            this.lastImagePrompt = images.length
              ? { text: added.text, sessionId: this.state?.sessionId, provider: this.state?.model?.provider, modelId: this.state?.model?.id }
              : undefined
            this.queue.consume(added.text, images)
          }
        } else if (m?.role === 'custom') {
          const added = this.items.liveMessageStart(m, Date.now())
          if (added) this.push({ ch: 'msg-add', payload: added })
        } else if (m?.role === 'assistant') {
          const started = this.items.liveMessageStart(m, Date.now())
          if (!started) break
          const id = started.id
          const requestStartMono = this.pendingRequestMono
          this.pendingRequestMono = undefined
          this.streaming = {
            id,
            responseDetail: this.turn.responseDetail,
            startedAt: Date.now(),
            generationStartedMono: requestStartMono ?? performance.now(),
            ...(requestStartMono !== undefined ? { requestStartEvent: 'turn_start' as const } : {}),
            pushedText: 0,
            pushedThinking: 0
          }
          this.loopGuard.detector = createStreamLoopDetector()
          this.push({
            ch: 'msg-add',
            payload: { ...started, responseDetail: this.turn.responseDetail }
          })
          this.markStreaming(true)
        }
        break
      }

      case 'message_update':
        this.stream.messageUpdate(evt)
        break

      case 'message_end': {
        const m = evt.message as PiMessage | undefined
        if (m?.role === 'assistant') this.replyAt = m.timestamp
        if (m?.role !== 'assistant' || !this.streaming) break

        const s = this.streaming
        const id = s.id
        const endedMono = performance.now()
        this.stream.finishMessage()
        this.loopGuard.detector = null

        const finalUsage = toUsage(m.usage, m.model ?? this.state?.model?.id) ?? s.usage
        if (typeof finalUsage?.output === 'number' && finalUsage.output > 0) {
          this.turn.outputTokens = (this.turn.outputTokens ?? 0) + finalUsage.output
        }
        const sp = streamSpeed({ ...s, usage: finalUsage }, Date.now(), this.turn.startedAt)
        const genTiming = streamGenerationTiming(s, endedMono)
        const msg = this.settleStreaming(id, {
          thinkingMs: s.thinkingMs,
          thinkingLive: false,
          usage: finalUsage,
          speed: sp.speed,
          elapsedMs: sp.elapsedMs,
          ...(genTiming ? { generationTiming: genTiming } : {}),
          responseDetail: s.responseDetail,
          model: assistantModelIdentity(m),
          timestamp: m.timestamp ?? Date.now(),
          error: assistantError(m)
        }, serverSearchCalls(m as { yanWebSearch?: unknown; timestamp?: number }, id), m)
        this.turn.messageIds.push(id)
        this.backfillCompactionAfter()
        if (this.turn.startedMono !== undefined) {
          this.turn.elapsedMs = Math.max(1, Math.round(performance.now() - this.turn.startedMono))
        } else if (sp.elapsedMs !== undefined) {
          this.turn.elapsedMs = sp.elapsedMs
        }
        if (this.turn.elapsedMs !== undefined) msg.elapsedMs = this.turn.elapsedMs
        void this.persistTurnTiming(false)
        this.push({
          ch: 'msg-update',
          payload: { id, patch: msg }
        })
        if (m.stopReason === 'error' || m.stopReason === 'aborted') this.sessionMoveFailureVersion += 1
        this.pendingModelError = m.stopReason === 'error' ? { text: modelErrorText(m.errorMessage), retried: this.retrySeenThisRun, failedAccount: this.failedAccountOf(modelErrorText(m.errorMessage)) } : undefined
        this.pendingTruncated = m.stopReason === 'length'
        if (m.stopReason !== 'aborted') this.quotaExhausted = m.stopReason === 'error' && isQuotaWaitError(modelErrorText(m.errorMessage))
        if (m.stopReason === 'error') {
          logModelEvent('error', { ...modelErrorLogFields(m.errorMessage), provider: (m as { provider?: string }).provider ?? this.state?.model?.provider, model: (m as { model?: string }).model ?? this.state?.model?.id, session: this.state?.sessionId, afterRetry: this.retrySeenThisRun })
          this.push({
            ch: 'agent-error',
            payload: { message: modelErrorNotice(m.errorMessage), text: modelErrorText(m.errorMessage), source: 'stop-reason' }
          })
          this.turn.terminal = 'failed'
        } else if (m.stopReason === 'aborted' && this.turn.terminal === 'interrupted') {
          this.loopGuard.abortedMessage = this.loopGuard.abortSent
          this.push({
            ch: 'notify',
            payload: {
              id: `loop-guard-${Date.now()}`,
              method: 'notify',
              notifyType: 'warning',
              message: pick(`已按流式防护终止本次生成（${this.loopGuard.hit?.rule ?? 'stream-loop'}）。会话可继续，本次任务尚未完成。`, `Generation stopped by stream guard (${this.loopGuard.hit?.rule ?? 'stream-loop'}). The session can continue; this task is not finished.`)
            }
          })
          this.logStreamLoopGuard('settled', { rule: this.loopGuard.hit?.rule, stream: this.loopGuard.hit?.stream, outcome: 'aborted-stream' })
        } else if (m.stopReason === 'aborted' && this.turn.terminal !== 'stopped') {
          this.push({
            ch: 'agent-error',
            payload: { message: modelErrorNotice(m.errorMessage ?? 'Request aborted'), text: modelErrorText(m.errorMessage ?? 'Request aborted'), source: 'stop-reason' }
          })
        }
        this.markStreaming(false)
        break
      }

      case 'tool_execution_start': {
        const startedToolName = String(evt.toolName ?? 'tool')
        if (startedToolName === 'memory') this.memory?.tool(String(evt.toolCallId ?? ''), true)
        else this.memory?.markTool(startedToolName)
        const started = this.items.liveToolStart({
          toolCallId: String(evt.toolCallId ?? ''),
          toolName: String(evt.toolName ?? 'tool'),
          args: evt.args,
          parentToolCallId: typeof evt.parentToolCallId === 'string' ? evt.parentToolCallId : undefined
        }, Date.now())
        if (!started) break
        if (started.created) this.push({ ch: 'msg-add', payload: started.created })
        const call = started.call
        this.turn.tools.start(call.id, call.name)
        if (isWriteTool(call.name)) this.work?.noteWrite()
        else if (!isQuietTool(call.name)) this.work?.noteCommand()
        if (isWriteTool(call.name)) {
          const path = writePathOf(call.args)
          if (path) snapshotBefore(`${this.turn.taskId}:${call.id}`, path, isAbsolute(path) ? path : resolve(this.cwd, path), this.replyAt)
        } else if (isShellTool(call.name)) {
          void beginTreeSnapshot(call.id, this.cwd, this.state?.sessionId)
        }
        this.stream.pushTool(call)
        break
      }

      case 'tool_execution_update': {
        const call = this.items.liveToolUpdate(String(evt.toolCallId ?? ''), evt.partialResult as ToolResultPayload | undefined)
        if (!call) break
        this.stream.markToolOutput(call.id)
        break
      }

      case 'tool_execution_end': {
        this.memory?.tool(String(evt.toolCallId ?? ''), false)
        const call = this.items.liveToolEnd(String(evt.toolCallId ?? ''), {
          result: evt.result as ToolResultPayload | undefined,
          isError: evt.isError,
          cancelled: (evt as { cancelled?: boolean }).cancelled
        }, Date.now())
        if (!call) break
        const diff = isWriteTool(call.name)
          ? snapshotAfter(`${this.turn.taskId}:${call.id}`, (sides) => void noteFileWritten(this.cwd, this.checkpointKey(), sides).catch(() => undefined))
          : null
        if (isWriteTool(call.name)) {
          const path = writePathOf(call.args)
          if (path) diskFlush.touch(resolve(this.cwd, path))
        }
        if (diff) mergeToolDetails(call, { fileDiff: diff })
        const outcome = call.cancelled ? 'cancelled' : call.denied ? 'denied' : call.status === 'error' ? 'error' : 'ok'
        this.turn.tools.end(call.id, outcome, diff?.status)
        this.stream.pushTool(call)
        if (isShellTool(call.name)) this.attachWorkspaceChanges(call)
        break
      }

      case 'turn_start':
        this.turn.tools.attempt += 1
        this.clearPendingModelChange()
        this.pendingRequestMono = performance.now()
        this.noteRequestAccount()
        break

      case 'agent_start':
        this.turn.responseDetail = this.currentResponseDetail()
        if (!this.timingContinues || this.turn.startedMono === undefined) this.startTimingSegment()
        else if (this.turn.terminal === 'failed') this.turn.terminal = 'completed'
        if (this.pendingAborts > 0) this.turn.terminal = 'stopped'
        this.timingContinues = false
        this.pendingRequestMono = undefined
        this.markStreaming(true)
        this.setAgentRunning(true)
        break

      case 'agent_settled': {
        this.setRetryRun(null)
        this.cancelApprovals?.(this.approvalOwner())
        const continuation = this.loopGuard.abortSent && this.loopGuard.abortedMessage && this.rpc && this.state?.sessionId
          ? { rpc: this.rpc, sessionId: this.state.sessionId, generation: this.capabilityOpts?.runnerGeneration,
            runId: this.turn.runId, version: this.loopGuard.resumeVersion }
          : null
        const modelError = this.pendingModelError
        const settledSessionId = this.state?.sessionId
        const taskId = this.turn.taskId
        const outcome = settledTurnOutcome({ aborted: evt.aborted === true, terminal: this.turn.terminal, modelError: !!modelError || this.pendingTruncated })
        this.emitRunSignals(evt, type, outcome)
        if (evt.aborted === true || this.turn.terminal === 'stopped') {
          for (const call of this.items.cancelUnfinishedTools(Date.now())) this.stream.pushTool(call)
        }
        const errorContinuation = !continuation && modelError && !modelError.retried && isTransientModelError(modelError.text) &&
          this.rpc && this.state?.sessionId
          ? { rpc: this.rpc, sessionId: this.state.sessionId, generation: this.capabilityOpts?.runnerGeneration,
            runId: this.turn.runId, version: this.autoContinue.version, reason: 'model-error' as const }
          : null
        const failedProvider = this.requestAccount?.provider ?? this.state?.model?.provider
        const failedModelId = this.state?.model?.id
        const visionFallback = !continuation && !errorContinuation && modelError && this.lastImagePrompt &&
          isVisionRejectionError(modelError.text) && this.rpc && this.state?.sessionId &&
          this.lastImagePrompt.sessionId === this.state.sessionId
          ? {
              text: this.lastImagePrompt.text,
              provider: failedProvider ?? this.lastImagePrompt.provider,
              modelId: failedModelId ?? this.lastImagePrompt.modelId,
              scope: {
                rpc: this.rpc,
                sessionId: this.state.sessionId,
                generation: this.capabilityOpts?.runnerGeneration,
                runId: this.turn.runId,
                version: this.autoContinue.version,
                reason: 'vision-fallback' as const
              }
            }
          : null
        this.lastImagePrompt = undefined
        const authBlip = !continuation && !errorContinuation && !visionFallback && modelError && failedProvider &&
          isAuthBlip(modelError.text, { retried: !!modelError.retried, continued: this.autoContinue.spent }) && this.rpc && this.state?.sessionId
          ? { rpc: this.rpc, sessionId: this.state.sessionId, generation: this.capabilityOpts?.runnerGeneration,
            runId: this.turn.runId, version: this.autoContinue.version, reason: 'model-error' as const }
          : null
        const keyFailover = !continuation && !errorContinuation && modelError && failedProvider && apiKeyLooksUnusable(modelError.text) && this.rpc && this.state?.sessionId
          ? { provider: failedProvider, quota: isQuotaWaitError(modelError.text), scope: { rpc: this.rpc, sessionId: this.state.sessionId, generation: this.capabilityOpts?.runnerGeneration,
            runId: this.turn.runId, version: this.autoContinue.version, reason: 'key-failover' as const } }
          : null
        this.pendingModelError = undefined
        this.pendingTruncated = false
        this.retrySeenThisRun = false
        this.requestAccount = undefined
        if (this.loopGuard.hit) this.logStreamLoopGuard('settled', { rule: this.loopGuard.hit.rule, stream: this.loopGuard.hit.stream, outcome: 'agent-settled' })
        this.loopGuard.clear()
        this.markStreaming(false)
        this.setAgentRunning(false)
        if (this.turn.terminal === 'stopped' && this.turn.startedMono !== undefined) {
          this.turn.elapsedMs = Math.max(this.turn.elapsedMs ?? 0, Math.max(1, Math.round(performance.now() - this.turn.startedMono)))
        }
        const persisted = this.persistTurnTiming()
        this.turn.startedAt = undefined
        this.turn.startedMono = undefined
        this.pendingRequestMono = undefined
        this.timingContinues = false
        const deferredHydrate = this.hydrateDeferred
        this.hydrateDeferred = null
        if (deferredHydrate) void persisted.catch(() => undefined).then(() => this.hydrate(deferredHydrate)).then((refreshed) => {
          if (refreshed.ok || refreshed.changed) return
          this.push({
            ch: 'notify',
            payload: {
              id: `hydrate-${Date.now()}`,
              method: 'notify',
              notifyType: 'warning',
              message: pick('回合结束后刷新会话失败，请切一次会话或重新打开', 'Failed to refresh the session after the turn. Switch sessions or reopen it')
            }
          })
        }).catch(() => undefined)
        void this.refreshState()
        void this.refreshStats()
        void this.refreshTodos()
        void this.attachLiveEntryIds()
        void this.maybeGenerateTitle()
        const failover = keyFailover
          ? () => this.continueAfterKeyFailover(keyFailover.scope, keyFailover.provider)
            .then((ok) => ok || !keyFailover.quota ? ok : this.continueAfterQuota(keyFailover.scope, keyFailover.provider, modelError?.failedAccount))
          : undefined
        const task = continuation ? this.continueAfterLoopGuard(continuation)
          : errorContinuation ? this.continueAfterModelError(errorContinuation)
            : visionFallback ? this.continueAfterVisionRejection(visionFallback.scope, visionFallback.text, visionFallback.provider, visionFallback.modelId)
              : authBlip && failedProvider ? this.continueAfterAuthBlip(authBlip, failedProvider, !!modelError && isOAuthRefreshFailure(modelError.text), modelError?.failedAccount).then((ok) => ok || !failover ? ok : failover())
                : failover ? failover() : undefined
        const publishOutcome = (): void => {
          if (this.turn.taskId !== taskId || this.state?.sessionId !== settledSessionId) return
          if (outcome === 'completed') void this.closeTaskPlan().catch(() => undefined)
          if (outcome === 'completed') this.memory?.finish(async () => (await this.sessionEntries(undefined, 'leaf')).leafId)
          this.push({ ch: 'turn-settled', payload: { sessionId: settledSessionId, taskId, outcome } })
        }
        if (task) {
          this.loopGuard.continueTask = task
          void task.then((resumed) => {
            if (!resumed) publishOutcome()
          }).finally(() => {
            if (this.loopGuard.continueTask === task) this.loopGuard.continueTask = undefined
          }).catch(() => undefined)
        } else {
          publishOutcome()
        }
        break
      }

      case 'turn_end':
        void this.refreshStats()
        break

      case 'agent_end':
        this.pendingRequestMono = undefined
        if (evt.willRetry === true) this.timingContinues = true
        if (evt.willRetry !== true) {
          this.clearPendingModelChange()
          this.loopGuard.detector = null
          const terminal = this.turn.terminal
          if (terminal === 'stopped' && this.turn.startedMono !== undefined) {
            this.turn.elapsedMs = Math.max(this.turn.elapsedMs ?? 0, Math.max(1, Math.round(performance.now() - this.turn.startedMono)))
          }
          void this.persistTurnTiming()
          this.turn.terminal = terminal
          this.releaseComputerControl()
        }
        break

      case 'queue_update':
        const update = {
          steering: Array.isArray(evt.steering) ? (evt.steering as string[]) : [],
          followUp: Array.isArray(evt.followUp) ? (evt.followUp as string[]) : [],
          sessionId: this.state?.sessionId,
          generation: this.capabilityOpts?.runnerGeneration
        }
        this.queue.applyUpdate(update)
        break

      case 'bash_execution_update': {
        if (!this.bash) break
        const evtId = String(evt.id ?? '')
        if (evtId && evtId !== this.bash.reqId) break

        this.bash.output += String(evt.delta ?? '')
        const call = this.items.call(this.bash.msgId)
        if (call) call.output = this.bash.output
        this.stream.markToolOutput(this.bash.msgId)
        break
      }

      case 'compaction_start': {
        recordQuickTrace([['compact', '✓']], '✓')
        this.setCompaction(this.compactionState, evt)
        this.markStreaming(true)
        void this.refreshState()
        break
      }

      case 'compaction_end':
        this.operations.settle('compact')
        if (evt.willRetry === true && this.turn.startedMono !== undefined) this.timingContinues = true
        this.setCompaction(this.compactionState, evt)
        this.markStreaming(false)
        if (this.state?.isCompacting) this.state = { ...this.state, isCompacting: false }
        if (evt.willRetry !== true) this.settleExecutionAdmission()
        void this.refreshState()
        void this.refreshStats()
        void this.hydrate({ sessionId: this.state?.sessionId, sessionFile: this.state?.sessionFile }).then((refreshed) => {
          if (refreshed.ok || refreshed.changed) return
          console.warn('[agent] session refresh after compaction failed', refreshed.error)
          this.push({
            ch: 'notify',
            payload: {
              id: `hydrate-${Date.now()}`,
              method: 'notify',
              notifyType: 'warning',
              message: pick('压缩后刷新会话失败，请切一次会话或重新打开', 'Failed to refresh the session after compaction. Switch sessions or reopen it')
            }
          })
        }).catch((error) => {
          console.warn('[agent] session refresh after compaction failed', error)
          this.push({
            ch: 'notify',
            payload: {
              id: `hydrate-${Date.now()}`,
              method: 'notify',
              notifyType: 'warning',
              message: pick('压缩后刷新会话失败，请切一次会话或重新打开', 'Failed to refresh the session after compaction. Switch sessions or reopen it')
            }
          })
        })
        break

      case 'thinking_level_changed':
        void this.refreshState()
        break

      case 'model_select':
        void this.refreshStateWithThinkingLevels()
        break

      case 'session_info_changed': {
        const name = typeof evt.name === 'string' ? evt.name.trim() : ''
        const sessionId = this.state?.sessionId
        if (name && sessionId) this.push({ ch: 'session-title', payload: { sessionId, title: name } })
        void this.refreshState()
        break
      }

      case 'entry_appended': {
        const entry = evt.entry as { type?: unknown; id?: unknown; customType?: unknown; kind?: unknown } | undefined
        if (entry?.type === 'usage') void this.refreshStats()
        if (entry?.type === 'usage' && entry.kind === 'idle_compaction') void this.refreshState()
        if (entry?.type === 'custom' && entry.customType === 'inkstone.branch-selection' && typeof entry.id === 'string') {
          this.branchMarkerId = entry.id
        }
        break
      }

      case 'summarization_retry_scheduled': {
        const what = this.compactionState.running ? pick('压缩', 'Compaction') : pick('分支摘要', 'Branch summary')
        const seconds = Math.max(1, Math.round(Number(evt.delayMs ?? 0) / 1000))
        const reason = modelErrorText(evt.errorMessage)
        this.push({
          ch: 'notify',
          payload: {
            id: `summary-retry-${Date.now()}`,
            method: 'notify',
            notifyType: 'warning',
            message: pick(`${what}失败${reason ? `（${reason}）` : ''}，${seconds} 秒后第 ${Number(evt.attempt ?? 1)}/${Number(evt.maxAttempts ?? 1)} 次重试…`, `${what} failed${reason ? ` (${reason})` : ''}; retry ${Number(evt.attempt ?? 1)}/${Number(evt.maxAttempts ?? 1)} in ${seconds}s…`)
          }
        })
        break
      }

      case 'auto_retry_start': {
        if (this.loopGuard.abortSent) {
          this.push({
            ch: 'notify',
            payload: {
              id: `retry-loop-guard-${Date.now()}`,
              method: 'notify',
              notifyType: 'warning',
              message: pick('已按流式防护停止本次生成，不再自动重试。', 'Generation stopped by stream guard; no further auto-retry.')
            }
          })
          void this.abortRetry()
          break
        }
        const retryError = modelErrorText(evt.errorMessage ?? evt.error)
        logModelEvent('retry', { ...modelErrorLogFields(retryError), attempt: Number(evt.attempt ?? 1), max: Number(evt.maxAttempts ?? evt.attempt ?? 1), delayMs: Number(evt.delayMs ?? 0), provider: this.state?.model?.provider, model: this.state?.model?.id, session: this.state?.sessionId })
        if (isQuotaWaitError(retryError)) {
          this.push({
            ch: 'notify',
            payload: {
              id: `retry-quota-${Date.now()}`,
              method: 'notify',
              notifyType: 'warning',
              message: pick(`模型额度已到限，已停止自动重试。${modelErrorNotice(retryError)}`, `Model quota reached; auto-retry stopped. ${modelErrorNotice(retryError)}`)
            }
          })
          void this.abortRetry()
          break
        }
        this.retrySeenThisRun = true
        if (this.pendingModelError) this.pendingModelError.retried = true
        this.setRetryRun({
          attempt: Number(evt.attempt ?? 1),
          maxAttempts: Number(evt.maxAttempts ?? evt.attempt ?? 1),
          delayMs: Math.max(0, Number(evt.delayMs ?? 0)),
          at: Date.now(),
          ...(retryError ? { error: retryError } : {})
        })
        if (isRateLimitError(retryError)) this.push({ ch: 'quota-wait', payload: { ifWindowFull: true } })
        break
      }

      case 'auto_retry_end':
        this.setRetryRun(null)
        logModelEvent('retry-end', { success: typeof evt.success === 'boolean' ? evt.success : 'unknown', attempt: Number(evt.attempt ?? 0) || undefined, ...(evt.success === false ? modelErrorLogFields(evt.finalError) : {}), provider: this.state?.model?.provider, model: this.state?.model?.id, session: this.state?.sessionId })
        if (evt.success === true) {
          this.retrySeenThisRun = false
          this.pendingModelError = undefined
        }
        if (evt.success === false) {
          const finalError = modelErrorText(evt.finalError)
          this.push({
            ch: 'agent-error',
            payload: { message: modelErrorNotice(finalError), text: finalError, source: 'auto-retry' }
          })
        }
        break

      case 'extension_error':
        this.push({
          ch: 'notify',
          payload: {
            id: `ext-${Date.now()}`,
            method: 'notify',
            notifyType: 'error',
            message: pick(`扩展出错：${String(evt.error ?? evt.message ?? '未知')}`, `Extension error: ${String(evt.error ?? evt.message ?? 'unknown')}`)
          }
        })
        break

      default:
        break
    }
  }

  private settleStreaming(id: string, meta: Partial<UIMessage>, extraCalls: UIToolCall[] = [], final?: PiMessage): UIMessage {
    return this.items.liveMessageEnd(meta, extraCalls, final) ?? this.items.appendMessage({ id, role: 'assistant', text: '', ...meta, ...(extraCalls.length ? { toolCalls: extraCalls } : {}) })
  }

  private attachWorkspaceChanges(call: UIToolCall): void {
    const msgId = this.stream.ownerOf(call)
    const rpc = this.rpc
    const generation = this.capabilityOpts?.runnerGeneration
    const sessionId = this.state?.sessionId
    const key = this.checkpointKey()
    const cwd = this.cwd
    const ran = { from: call.startedAt ?? Date.now(), to: call.endedAt ?? Date.now() }
    const ownsCall = (): boolean =>
      !this.stopping && this.rpc === rpc && this.capabilityOpts?.runnerGeneration === generation && this.state?.sessionId === sessionId
    void endTreeSnapshot(call.id)
      .then((changes) => {
        if (!changes || (!changes.files.length && !changes.unknown)) return
        for (const file of changes.files) if (file.status !== 'deleted') diskFlush.touch(resolve(changes.root, file.path))
        if (!changes.unknown) void noteCommandChanged(cwd, key, ran, changes.files.map((file) => resolve(changes.root, file.path))).catch(() => undefined)
        if (!ownsCall()) return
        mergeToolDetails(call, { workspaceChanges: changes })
        const owner = this.stream.ownerOf(call) ?? msgId
        if (!owner) return
        this.stream.pushToolTo(owner, call)
      })
      .catch(() => null)
  }


  private startTimingSegment(): void {
    this.turn.startedAt = Date.now()
    this.turn.startedMono = performance.now()
    this.turn.messageIds = []
    this.turn.terminal = 'completed'
    this.turn.elapsedMs = undefined
    this.turn.outputTokens = undefined
    this.turn.persisted = false
    this.turn.resetTools()
    this.turn.runSeq += 1
    this.turn.runId = `run-${this.turn.runSeq}-${Date.now().toString(36)}`
  }

  private finishTimingSegmentForNotice(): void {
    void this.persistTurnTiming()
    this.startTimingSegment()
    if (this.state && this.agentRunning) {
      this.state = { ...this.state, runStartedAt: this.turn.startedAt }
      this.push({ ch: 'state', payload: this.state })
    }
  }

  private async persistTurnTiming(final = true): Promise<void> {
    const messages = this.messages
    const sourceIds = this.turn.messageIds
    const elapsedMs = this.turn.elapsedMs
    const last = final && elapsedMs !== undefined ? messages.findLast(m => sourceIds.includes(m.id)) : undefined
    if (last && elapsedMs !== undefined) {
      const startedAt = this.turn.startedAt ?? Date.now() - elapsedMs
      const patch = { turnTiming: { logicalTurnId: sourceIds[0], startedAt, endedAt: startedAt + elapsedMs, elapsedMs, terminalReason: this.turn.terminal } }
      Object.assign(last, patch)
      this.push({ ch: 'msg-update', payload: { id: last.id, patch } })
    }
    await this.turn.persist(final, this.state?.sessionFile, messages)
  }

  private checkpointKey(): string | undefined {
    return this.state?.conversationId ?? this.state?.sessionId
  }

  private endWork(): void {
    const work = this.work
    this.work = null
    const key = this.checkpointKey()
    if (!work?.end(key) || this.stopping) return
    const cwd = this.cwd
    void getSettings().then((settings) => settings.checkpointsEnabled !== false && noteTurnEnd(cwd, key)).catch(() => undefined)
  }

  private setAgentRunning(v: boolean): void {
    if (this.agentRunning === v) return
    this.agentRunning = v
    if (v) this.work = beginWork(this.checkpointKey() ?? '', this.cwd, !!this.acp.turn)
    else this.endWork()
    if (!v) this.runFromUser = false
    if (v) this.executionRunObserved = true
    if (!this.state) return
    this.state = { ...this.state, isAgentRunning: v, taskId: v && !this.acp.turn ? this.turn.taskId : undefined, runStartedAt: v ? this.acp.turn?.startedAt ?? this.turn.startedAt : undefined }
    this.push({ ch: 'state', payload: this.state })
    if (!v && this.pendingAborts === 0 && this.state.isStreaming !== true && this.state.isCompacting !== true &&
      this.queue.isEmpty()) {
      this.releaseExecutionAdmission()
    }
  }

  private executionActive(): boolean {
    return this.pendingAborts > 0 || this.agentRunning || this.state?.isStreaming === true || this.state?.isCompacting === true || this.bash != null || !!this.acp.compacting
  }

  private claimExecutionAdmission(): { ok: true } | { ok: false; error: string } {
    // 进程正从这条会话换到另一条，换完前 state 还是旧会话；这时送进去会落到新会话里，或被旧会话一起丢掉
    if (this.scopeDepth > 0) return { ok: false, error: pick('正在切换会话，这次没有执行，请稍后再试', 'Switching sessions; nothing was run. Try again shortly') }
    if (this.pendingAborts > 0) return { ok: false, error: pick('正在等待停止确认，请稍后执行', 'Waiting for stop confirmation. Try again shortly') }
    if (workspaceMutationInProgress(this.cwd)) return { ok: false, error: pick('项目正在保存或回退代码，请稍后执行', 'The project is saving or reverting code. Try again shortly') }
    const port = this.capabilityOpts?.execution
    if (!port) return { ok: true }
    if (this.executionAdmissionToken !== undefined) return { ok: true }
    const claim = port.claim()
    if (!claim.ok) return claim
    this.executionAdmissionToken = claim.token
    this.executionRunObserved = false
    return { ok: true }
  }

  private confirmExecutionAdmission(): boolean {
    const port = this.capabilityOpts?.execution
    const token = this.executionAdmissionToken
    if (!port || token === undefined) return true
    return port.confirm(token)
  }

  private releaseExecutionAdmission(): void {
    if (this.pendingAborts > 0) return
    const token = this.executionAdmissionToken
    this.executionAdmissionToken = undefined
    if (this.executionAdmissionTimer) {
      clearTimeout(this.executionAdmissionTimer)
      this.executionAdmissionTimer = undefined
    }
    if (token !== undefined) this.capabilityOpts?.execution?.release(token)
  }

  private settleExecutionAdmission(): void {
    if (this.executionAdmissionToken === undefined) return
    if (this.executionActive()) return
    if (this.executionRunObserved && this.queue.isEmpty()) {
      this.releaseExecutionAdmission()
      return
    }
    if (this.executionAdmissionTimer) clearTimeout(this.executionAdmissionTimer)
    this.executionAdmissionTimer = setTimeout(() => {
      this.executionAdmissionTimer = undefined
      if (!this.executionActive()) this.releaseExecutionAdmission()
    }, EXECUTION_ADMISSION_GRACE_MS)
    this.executionAdmissionTimer.unref?.()
  }

  private markStreaming(v: boolean): void {
    if (!this.state) return
    if (this.state.isStreaming === v) return
    this.state = { ...this.state, isStreaming: v }
    this.push({ ch: 'state', payload: this.state })
  }

  private setCompaction(cur: CompactionState, raw: Record<string, unknown>): void {
    const attributed = attributeCompaction(this.compactionOrigin, raw)
    this.compactionOrigin = attributed.origin
    const next = reduceCompaction(cur, attributed.evt)
    if (!next) return
    this.compactionState = next
    if (next.last !== cur.last) this.contextFrom = contextFromRun(next.last) ?? this.contextFrom
    if (!this.state) return
    this.state = { ...this.state, compaction: next.running ?? undefined, lastCompaction: next.last ?? undefined, ...(this.contextFrom ? { contextFrom: this.contextFrom } : {}) }
    this.push({ ch: 'state', payload: this.state })
  }

  private withAssumedWindow(model: ModelInfo | undefined): ModelInfo | undefined {
    const key = modelKeyOf(model)
    if (!model || !key) return model
    const known = this.assumedWindows.get(key)
    if (known === undefined) {
      this.assumedWindows.set(key, false)
      void contextWindowAssumed(model.provider, model.id).then((assumed) => {
        if (!assumed) return
        this.assumedWindows.set(key, true)
        if (!this.state?.model || modelKeyOf(this.state.model) !== key) return
        this.state = { ...this.state, model: { ...this.state.model, contextWindowAssumed: true } }
        this.push({ ch: 'state', payload: this.state })
      }).catch(() => undefined)
    }
    return known ? { ...model, contextWindowAssumed: true } : model
  }

  private backfillCompactionAfter(): void {
    const measured = measuredAfterCompaction(this.compactionState.last, this.messages)
    if (!measured) return
    this.compactionState = { ...this.compactionState, last: measured }
    if (!this.state) return
    this.state = { ...this.state, lastCompaction: measured }
    this.push({ ch: 'state', payload: this.state })
  }

  private setContextFrom(next: ContextFrom | undefined): void {
    this.contextFrom = next
    if (!this.state) return
    const { contextFrom: _previous, ...rest } = this.state
    this.state = next ? { ...rest, contextFrom: next } : rest
    this.push({ ch: 'state', payload: this.state })
  }

  private checkStreamLoop(kind: 'thinking' | 'text', delta: string): void {
    const detector = this.loopGuard.detector
    if (!detector || !delta) return
    if (this.loopGuard.engaged) return
    if (!streamLoopGuardEnabled()) return
    const hit = kind === 'thinking' ? detector.onThinking(delta) : detector.onText(delta)
    if (!hit) return
    if (this.streaming?.toolOpen) {
      this.logStreamLoopGuard('break-suppressed', {
        rule: hit.rule, stream: kind, emittedChars: hit.emittedChars, repeatedChars: hit.repeatedChars,
        reason: 'tool-block-open', outcome: 'suppressed'
      })
      return
    }
    this.loopGuard.stopTask = this.stopForLoopGuard(hit, kind)
  }

  private async stopForLoopGuard(hit: LoopHit, stream: 'thinking' | 'text'): Promise<void> {
    const target = this.streaming
    const rpc = this.rpc
    const sessionId = this.state?.sessionId
    const generation = this.capabilityOpts?.runnerGeneration
    const runId = this.turn.runId
    const messageId = target?.id
    if (!target || !rpc || !sessionId || this.loopGuard.engaged) return
    const record = (event: string, fields: Record<string, unknown>) =>
      this.logStreamLoopGuard(event, { sessionId, generation, runId, ...fields })
    this.loopGuard.trip(hit, stream, this.autoContinue.version)
    record('break-requested', {
      rule: hit.rule, stream, emittedChars: hit.emittedChars, repeatedChars: hit.repeatedChars,
      messageId, action: 'clear-queue-then-abort', outcome: 'pending'
    })

    const ownsRun = () => this.rpc === rpc && this.state?.sessionId === sessionId &&
      this.capabilityOpts?.runnerGeneration === generation && this.turn.runId === runId
    const canStop = () => ownsRun() && this.streaming === target && this.turn.terminal !== 'stopped'
    this.loopGuard.stopping = true
    try {
      await this.queue.run(async () => {
        if (!canStop()) return
        const original = this.queue.state
        const queuedImages = [...original.steering, ...original.followUp].some(item => item.images?.length)
        if (queuedImages) {
          record('queue-kept', { rule: hit.rule, stream, messageId, outcome: 'kept-with-images' })
        } else {
          const result = await rpc.command<{ steering?: string[]; followUp?: string[] }>('clear_queue')
          if (!result.success || !result.data || !Array.isArray(result.data.steering) || !Array.isArray(result.data.followUp)) {
            throw new Error(result.error || 'clear_queue 未返回可确认的队列快照')
          }
          const reclaimed = snapshotQueue({
            steering: this.queue.reconcile(result.data.steering, original.steering),
            followUp: this.queue.reconcile(result.data.followUp, original.followUp)
          })
          if (ownsRun()) {
            this.queue.reset(true)
            this.queue.clearSaved()
          }
          if (reclaimed.steering.length || reclaimed.followUp.length) {
            this.push({ ch: 'queue-reclaimed', payload: { ...reclaimed, sessionId } })
            record('queue-reclaimed', { rule: hit.rule, stream, messageId, outcome: 'reclaimed' })
          }
        }
        if (!canStop()) {
          record('stale-before-abort', { rule: hit.rule, stream, messageId, outcome: 'stale' })
          return
        }
        this.loopGuard.abortSent = true
        this.turn.terminal = 'interrupted'
        this.push({ ch: 'notify', payload: {
          id: `loop-guard-${Date.now()}`, method: 'notify', notifyType: 'warning',
          message: pick(`检测到模型输出重复（${hit.rule}），正在终止本次生成；会话可继续，本次任务尚未完成。`, `Repeated model output detected (${hit.rule}); stopping this generation. The session can continue; this task is not finished.`)
        } })
        const response = await rpc.command('abort')
        if (!response.success) throw new Error(response.error || 'abort 失败')
        record('abort-acknowledged', { rule: hit.rule, stream, messageId, outcome: this.agentRunning ? 'pending-settle' : 'settled-before-ack' })
      }, true)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      record('stop-failed', { rule: hit.rule, stream, messageId, detail, outcome: 'unconfirmed' })
      if (ownsRun()) {
        this.push({ ch: 'notify', payload: {
          id: `loop-guard-${Date.now()}`, method: 'notify', notifyType: 'error',
          message: pick(`检测到模型输出重复（${hit.rule}），但未能确认终止（${detail}）。请手动决定，不会自动续跑。`, `Repeated model output detected (${hit.rule}) but the stop was not confirmed (${detail}). Decide manually; it will not auto-continue.`)
        } })
        this.loopGuard.abortSent = false
        this.autoContinue.invalidate()
        if (this.turn.terminal === 'interrupted') this.turn.terminal = 'failed'
      }
    } finally {
      if (ownsRun()) this.loopGuard.stopping = false
    }
  }

  private async readStreamLoopAutoContinue(): Promise<boolean> {
    return (await getSettings()).streamLoopAutoContinue !== false
  }

  private canAutoContinue(scope: {
    rpc: PiRpc; sessionId: string; generation?: number; runId?: string; version: number
  }): boolean {
    return !this.stopping && this.rpc === scope.rpc && this.state?.sessionId === scope.sessionId &&
      this.capabilityOpts?.runnerGeneration === scope.generation && this.turn.runId === scope.runId &&
      this.autoContinue.version === scope.version && !this.agentRunning && !this.streaming &&
      !this.state?.isCompacting && !this.loopGuard.stopping && !this.loopGuard.abortSent &&
      this.queue.isEmpty()
  }

  private async continueAfterLoopGuard(scope: {
    rpc: PiRpc; sessionId: string; generation?: number; runId?: string; version: number
  }): Promise<boolean> {
    try {
      await this.loopGuard.stopTask
      if (!this.canAutoContinue(scope) || !(await this.readStreamLoopAutoContinue())) return false
      if (!this.canAutoContinue(scope)) return false
      if (this.autoContinue.spent) {
        this.logStreamLoopGuard('auto-continue-limit', { sessionId: scope.sessionId, runId: scope.runId, outcome: 'not-resumed' })
        this.push({ ch: 'notify', payload: { id: `loop-continue-${Date.now()}`, method: 'notify', notifyType: 'warning',
          message: pick('自动继续后再次检测到循环，已停止；同一任务最多自动续一次，请手动决定。', 'A loop was detected again after auto-continue and it stopped. A task auto-continues once at most; decide manually.') } })
        return false
      }
      const prompt = continuationPrompt('loop')
      const result = await this.send(prompt, undefined, undefined, scope)
      if (!result.ok && this.autoContinue.version === scope.version) {
        this.logStreamLoopGuard('auto-continue-failed', { sessionId: scope.sessionId, runId: scope.runId, detail: result.error, outcome: 'not-resumed' })
        this.push({ ch: 'notify', payload: { id: `loop-continue-${Date.now()}`, method: 'notify', notifyType: 'error',
          message: pick(`未能自动继续（${result.error ?? '发送失败'}），请手动决定。`, `Could not auto-continue (${result.error ?? 'send failed'}). Decide manually.`) } })
      }
      return result.ok
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.logStreamLoopGuard('auto-continue-failed', { sessionId: scope.sessionId, runId: scope.runId, detail, outcome: 'not-resumed' })
      if (this.canAutoContinue(scope)) {
        this.push({ ch: 'notify', payload: { id: `loop-continue-${Date.now()}`, method: 'notify', notifyType: 'error',
          message: pick(`未能自动继续（${detail}），请手动决定。`, `Could not auto-continue (${detail}). Decide manually.`) } })
      }
      return false
    }
  }

  private async continueAfterKeyFailover(scope: AutoContinueScope, provider: string): Promise<boolean> {
    try {
      if ((await getSettings()).apiKeyFailover !== true) return false
      if (!this.canAutoContinue(scope) || !(await this.readStreamLoopAutoContinue()) || this.autoContinue.spent) return false
      const moved = await failoverApiKey(provider)
      logModelEvent('key-failover', { provider, outcome: moved ? (moved.switched ? 'switched' : 'recent') : 'none', from: moved?.from, to: moved?.to, session: scope.sessionId })
      if (!moved || !this.canAutoContinue(scope)) return false
      this.quotaExhausted = false
      this.push({ ch: 'quota-wait', payload: { cancel: true } })
      this.push({ ch: 'notify', payload: { id: `key-failover-${Date.now()}`, method: 'notify', notifyType: 'info',
        message: moved.switched
          ? pick(`${moved.from ?? '当前 Key'} 不可用，已切到 ${moved.to} 继续`, `${moved.from ?? 'The current key'} is unusable; continuing with ${moved.to}`)
          : pick(`继续使用刚切换的 ${moved.to}`, `Continuing with ${moved.to}, switched just now`) } })
      const result = await this.send(continuationPrompt('key-failover'), undefined, undefined, scope)
      return result.ok
    } catch (error) {
      this.push({ ch: 'log', payload: { level: 'error', text: `[key-failover] ${error instanceof Error ? error.message : String(error)}` } })
      return false
    }
  }

  private async continueAfterQuota(scope: AutoContinueScope, provider: string, failedAccount?: Promise<string | undefined>): Promise<boolean> {
    if (!this.canAutoContinue(scope) || (this.stoppedQuotaTask && this.stoppedQuotaTask === this.turn.taskId)) return false
    scope = { ...scope, reason: 'account-switch' }
    const failedKey = await failedAccount
    if (!this.canAutoContinue(scope)) return false
    let account = !this.autoContinue.spent ? await this.switchSpareAccount?.(provider, { quotaExhausted: true, failedKey }).catch(() => null) : null
    if (account?.slot) {
      const model = this.state?.model
      if (!this.canAutoContinue(scope) || model?.provider !== provider) return false
      if (!(await this.applyModel(account.slot, model.id)).ok) account = null
    }
    if (!this.autoContinue.spent) logModelEvent('account-switch', { provider, reason: 'quota', outcome: account ? (account.switched ? 'switched' : 'recent') : 'none', to: accountLogId(account?.key), session: scope.sessionId })
    if (!account || !this.canAutoContinue(scope)) {
      if (this.canAutoContinue(scope) && this.state?.model?.provider === provider) {
        const errorAt = this.messages.findLast(m => m.role === 'assistant')?.timestamp
        this.quotaResume?.exhausted(scope.sessionId, provider, errorAt ?? Date.now())
        this.push({ ch: 'quota-wait', payload: { provider } })
      }
      return false
    }
    this.quotaExhausted = false
    this.push({ ch: 'quota-wait', payload: { cancel: true } })
    this.push({ ch: 'notify', payload: { id: `account-switch-${Date.now()}`, method: 'notify', notifyType: 'info',
      message: account.switched
        ? pick(`额度用完，已换到 ${account.label} 继续`, `Quota exhausted; continuing on ${account.label}`)
        : pick(`继续使用刚切换的 ${account.label}`, `Continuing with ${account.label}, switched just now`) } })
    try {
      const result = await this.send(continuationPrompt('account-switch'), undefined, undefined, scope)
      return result.ok
    } catch (error) {
      this.push({ ch: 'log', payload: { level: 'error', text: `[account-switch] ${error instanceof Error ? error.message : String(error)}` } })
      return false
    }
  }

  private failedAccountOf(errorText: string): Promise<string | undefined> | undefined {
    const provider = this.state?.model?.provider
    if (!provider || (!isOAuthRefreshFailure(errorText) && !isQuotaWaitError(errorText)) || this.requestAccount?.provider !== provider) return undefined
    return this.requestAccount.key
  }

  private noteRequestAccount(): void {
    const provider = this.state?.model?.provider
    this.requestAccount = provider && this.activeAccountKey ? { provider, key: this.activeAccountKey(provider).catch(() => undefined) } : undefined
  }

  private async continueAfterAuthBlip(scope: AutoContinueScope, provider: string, refreshFailed = false, failedAccount?: Promise<string | undefined>): Promise<boolean> {
    if (!(await providerUsesOAuth(provider))) return false
    if (refreshFailed) {
      const failedKey = await failedAccount
      const account = failedKey ? await this.switchSpareAccount?.(provider, { refreshFailed: true, failedKey }).catch(() => null) : null
      logModelEvent('account-switch', { provider, reason: 'oauth-refresh', outcome: account ? (account.switched ? 'switched' : 'recent') : 'none', to: accountLogId(account?.key), session: scope.sessionId })
      // 凭证要重新登录才能恢复，没有别的账号可用时续跑只会再报一次同样的错
      if (!account) return false
      if (account.switched && this.canAutoContinue(scope)) {
        this.push({ ch: 'notify', payload: { id: `account-switch-${Date.now()}`, method: 'notify', notifyType: 'info',
          message: pick(`当前账号登录已失效，已换到 ${account.label} 继续`, `The current account's sign-in expired; continuing on ${account.label}`) } })
        return this.continueAfterModelError(scope)
      }
    }
    await waitAuthBlip()
    return this.continueAfterModelError(scope)
  }

  private async continueAfterVisionRejection(
    scope: AutoContinueScope,
    text: string,
    provider: string | undefined,
    modelId: string | undefined
  ): Promise<boolean> {
    // 不能续跑也要记住，否则下一条带图消息还会被拒一次；按会话记，过期的续跑不会串到别处
    sessionVisionRejections.remember(scope.sessionId, provider, modelId)
    if (!this.canAutoContinue(scope) || this.autoContinue.spent) return false
    recordQuickTrace([['turn', '✓'], ['provider', '!'], ['vision-strip', '✓']], '✓')
    const label = [provider, modelId].filter(Boolean).join('/') || pick('当前模型', 'current model')
    this.push({
      ch: 'notify',
      payload: {
        id: `vision-fallback-${Date.now()}`,
        method: 'notify',
        notifyType: 'info',
        message: pick(
          `${label} 端点拒收图片输入，已记住并在本次会话改为纯文本重试。`,
          `${label} rejected image input; remembered for this session and retrying as text only.`
        )
      }
    })
    // 历史里的图由 vision-rejection.mjs 摘掉；只发了图片时补一句，空消息发不出去
    const retry = text.trim() ? text : pick('（图片没能发出：当前模型端点不接受图片）', '(The image could not be sent: this model endpoint does not accept images)')
    try {
      const result = await this.send(retry, undefined, undefined, scope)
      return result.ok
    } catch {
      return false
    }
  }

  private async continueAfterModelError(scope: AutoContinueScope): Promise<boolean> {
    try {
      if (!this.canAutoContinue(scope) || !(await this.readStreamLoopAutoContinue())) return false
      if (!this.canAutoContinue(scope) || this.autoContinue.spent) return false
      const prompt = continuationPrompt('model-error')
      const result = await this.send(prompt, undefined, undefined, scope)
      if (!result.ok && this.autoContinue.version === scope.version) {
        this.push({ ch: 'notify', payload: { id: `error-continue-${Date.now()}`, method: 'notify', notifyType: 'error',
          message: pick(`未能自动继续（${result.error ?? '发送失败'}），请手动决定。`, `Could not auto-continue (${result.error ?? 'send failed'}). Decide manually.`) } })
      }
      return result.ok
    } catch (error) {
      if (this.canAutoContinue(scope)) {
        this.push({ ch: 'notify', payload: { id: `error-continue-${Date.now()}`, method: 'notify', notifyType: 'error',
          message: pick(`未能自动继续（${error instanceof Error ? error.message : String(error)}），请手动决定。`, `Could not auto-continue (${error instanceof Error ? error.message : String(error)}). Decide manually.`) } })
      }
      return false
    }
  }

  private logStreamLoopGuard(event: string, fields: Record<string, unknown>): void {
    const failed = event === 'stop-failed' || event === 'auto-continue-failed'
    this.push({
      ch: 'log',
      payload: {
        level: failed ? 'error' : 'info',
        text: JSON.stringify({
          type: 'stream-loop-guard',
          event,
          sessionId: this.state?.sessionId,
          generation: this.capabilityOpts?.runnerGeneration,
          runId: this.turn.runId,
          ...fields
        })
      }
    })
  }

  pendingUiRequests(): ExtensionUiRequest[] {
    return this.ui.pendingUiRequests()
  }

  async answerUiRemotely(
    id: Parameters<UiRequests['answerUiRemotely']>[0],
    answer: Parameters<UiRequests['answerUiRemotely']>[1]
  ): Promise<Awaited<ReturnType<UiRequests['answerUiRemotely']>>> {
    return await this.ui.answerUiRemotely(id, answer)
  }

  respondUi(res: HostUiResponse & { id: string }, by: 'desktop' | 'remote' = 'desktop'): void {
    void Promise.resolve(this.ui.respondUi(res, by)).catch(() => undefined)
  }

  async respondUiResult(res: HostUiResponse & { id: string }, by: 'desktop' | 'remote' = 'desktop'): Promise<UiAnswerResult> {
    return await this.ui.respondUi(res, by)
  }

  async reclaimSavedQueue(): Promise<void> {
    this.queueFollows = false
    await this.queue.reclaimSaved()
  }

  private requireRpc(): PiRpc {
    return this.queue.requireRpc()
  }

  private async withOperation<T extends { ok: boolean; error?: string }>(
    op: SessionOperation,
    expectGeneration: number | undefined,
    task: () => Promise<T>
  ): Promise<T | { ok: false; error: string }> {
    if (!generationMatches(expectGeneration, this.capabilityOpts?.runnerGeneration)) return { ok: false, error: GENERATION_MISMATCH_ERROR }
    return this.operations.run<T | { ok: false; error: string }>(op, this.capabilityOpts?.runnerGeneration, task, (error) => ({ ok: false, error }))
  }

  sendQuickAsk(text: string): Promise<{ ok: boolean; error?: string }> {
    return sendProjectMessage(this, text, () => this.send(text))
  }

  async send(
    text: string,
    images?: { data: string; mimeType: string }[],
    mode?: 'steer' | 'followUp',
    autoContinue?: AutoContinueScope,
    expectGeneration?: number,
    expectedTaskId?: string,
    quotaClaim?: () => boolean
  ): Promise<{ ok: boolean; error?: string; quotaRejected?: boolean }> {
    if (expectedTaskId && this.state?.taskId !== expectedTaskId) return { ok: false, error: GENERATION_MISMATCH_ERROR }
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (!autoContinue) this.autoContinue.invalidate()
    const session = this.state?.sessionId
    if (!quotaClaim && session && generationMatches(expectGeneration, this.capabilityOpts?.runnerGeneration)) this.quotaResume?.cancel(session)
    if (session && !this.remoteProjectReady() && projectForSession(session)) {
      return { ok: false, error: pick('远程项目工具不可用，已阻止本地执行。', 'Remote project tools unavailable. Local execution blocked.') }
    }
    const normalizedImages = images?.map((i) => ({ data: i.data, mimeType: resolveImageMime(i.mimeType, i.data) }))
    const sendToPi = (): Promise<{ ok: boolean; error?: string }> => {
      const sessionId = this.state?.sessionId
      return this.withOperation('send', expectGeneration, () => this.withReadyLocalModel(sessionId,
        () => this.withExecutionAdmission(() => this.sendAdmitted(text, normalizedImages, mode, autoContinue, expectedTaskId, quotaClaim))))
    }
    if (this.acp.connection) {
      if (autoContinue || quotaClaim) return { ok: false, error: pick('Antigravity 不支持流式自动续跑。', 'Antigravity does not support automatic stream continuation.') }
      return this.acp.route(mode === 'steer' ? 'steering' : 'followUp', text, normalizedImages, expectGeneration, sendToPi)
    }
    return sendToPi()
  }

  private async withReadyLocalModel(
    sessionId: string | undefined,
    send: () => Promise<{ ok: boolean; error?: string }>
  ): Promise<{ ok: boolean; error?: string }> {
    const currentModel = (): ModelInfo | undefined => this.state?.model
    const model = currentModel()
    const onReady = () => {
      if (isRestoredReadonly()) return Promise.resolve({ ok: false, error: restoredReadonlyMessage() })
      if (this.acp.connection || this.state?.sessionId !== sessionId || modelKeyOf(currentModel()) !== modelKeyOf(model)) {
        return Promise.resolve({ ok: false, error: pick('会话或模型已切换，消息未发送，草稿已保留', 'The session or model changed; message not sent, draft kept') })
      }
      return send()
    }
    if (!model?.provider || !model.id) return onReady()
    return ensureLocalModelReady(model.provider, model.id, {
      onReady,
      onStarting: (name) => this.push({ ch: 'notify', payload: { id: `local-model-start-${Date.now()}`, method: 'notify', notifyType: 'info',
        message: pick(`正在启动本地模型「${name}」，就绪后自动发送…`, `Starting local model "${name}"; the message will be sent once it is ready…`) } }),
      onSwitching: (name) => this.push({ ch: 'notify', payload: { id: `local-model-switch-${Date.now()}`, method: 'notify', notifyType: 'info',
        message: pick(`正在切换本地模型到「${name}」，就绪后自动发送…`, `Switching local model to "${name}"; the message will be sent once it is ready…`) } })
    }).catch((error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
  }

  hasLocalModelActivity(): boolean {
    return this.executionAdmissionToken !== undefined || this.executionActive() || this.getPendingUiCount() > 0
  }

  private async withExecutionAdmission(task: () => Promise<{ ok: boolean; error?: string }>): Promise<{ ok: boolean; error?: string }> {
    const admission = this.claimExecutionAdmission()
    if (!admission.ok) return { ok: false, error: admission.error }
    let started = false
    try {
      const result = await task()
      started = result.ok
      return result
    } finally {
      if (started) this.settleExecutionAdmission()
      else this.releaseExecutionAdmission()
    }
  }

  private async sendAdmitted(
    text: string,
    images?: { data: string; mimeType: string }[],
    mode?: 'steer' | 'followUp',
    autoContinue?: AutoContinueScope,
    expectedTaskId?: string,
    quotaClaim?: () => boolean
  ): Promise<{ ok: boolean; error?: string; quotaRejected?: boolean }> {
    if (this.acp.connection) return { ok: false, error: pick('会话模型已切换，请重新发送。', 'The session model changed. Send the message again.') }
    if (!autoContinue) {
      this.autoContinue.restart()
    }
    if (text.trimStart().startsWith('/__inkstone_native')) return { ok: false, error: pick('原生内部命令只能通过桌面操作面板调用', 'Native internal commands can only be run from the desktop action panel') }
    if (this.loopGuard.blocking) return { ok: false, error: pick('正在按流式防护终止本次生成，请稍候再发送', 'Stream guard is stopping generation. Try sending again shortly') }
    const payload: Record<string, unknown> = { message: text }
    const modelProvider = this.state?.model?.provider
    const modelId = this.state?.model?.id
    let effectiveImages = images
    if (effectiveImages?.length && sessionVisionRejections.has(this.state?.sessionId, modelProvider, modelId)) {
      effectiveImages = undefined
      recordQuickTrace([['turn', '✓'], ['vision-strip', '✓']], '✓')
      this.push({
        ch: 'notify',
        payload: {
          id: `vision-skip-${Date.now()}`,
          method: 'notify',
          notifyType: 'info',
          message: pick(
            '当前模型端点在本会话已拒收图片，已自动仅发送文本。',
            'This model endpoint rejected images earlier in this session; sending text only.'
          )
        }
      })
    }
    if (effectiveImages?.length) {
      payload.images = effectiveImages.map((i) => ({ type: 'image', data: i.data, mimeType: resolveImageMime(i.mimeType, i.data) }))
    }

    return this.queue.run(async () => {
      if (autoContinue && ((autoContinue.reason !== 'account-switch' && autoContinue.reason !== 'vision-fallback' && !(await this.readStreamLoopAutoContinue())) || !this.canAutoContinue(autoContinue) || this.autoContinue.spent)) {
        return { ok: false, error: pick('自动继续已取消或运行归属改变', 'Auto-continue was cancelled or the run owner changed') }
      }
      if (this.pendingAborts > 0) return { ok: false, error: pick('正在等待停止确认，请稍后执行', 'Waiting for stop confirmation. Try again shortly') }
      if (workspaceMutationInProgress(this.cwd)) return { ok: false, error: pick('项目正在回退代码，请稍后发送', 'The project is reverting code. Try sending again shortly') }
      payload.streamingBehavior = mode ?? 'followUp'
      const automated = !!autoContinue || isSubagentNotice(text) || isHostTextNotice(text) || isMailedMessage(text)
      if (automated) payload.automated = true
      const rpc = this.rpc
      const sessionId = this.state?.sessionId
      const generation = this.capabilityOpts?.runnerGeneration
      if (!rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
      const titleOnSend = !autoContinue && !isMailedMessage(text) && !this.state?.sessionName && !this.messages.some((m) => m.role === 'user')
      if (autoContinue) {
        this.autoContinue.consume()
        if (autoContinue.reason === 'model-error') {
          this.push({ ch: 'notify', payload: { id: `error-continue-${Date.now()}`, method: 'notify', notifyType: 'info',
            message: pick('模型请求因暂时性错误中断且未自动重试，正在同一会话自动继续（1/1）。', 'The model request was interrupted by a temporary error without auto-retry; continuing in the same session (1/1).') } })
        } else if (autoContinue.reason !== 'key-failover' && autoContinue.reason !== 'account-switch' && autoContinue.reason !== 'vision-fallback') {
          this.logStreamLoopGuard('auto-continue-requested', { sessionId: autoContinue.sessionId, runId: autoContinue.runId, count: 1, limit: 1, outcome: 'sending' })
          this.push({ ch: 'notify', payload: { id: `loop-continue-${Date.now()}`, method: 'notify', notifyType: 'info',
            message: pick('已安全中止循环，正在同一会话自动继续（1/1）；不会执行收回的排队草稿。', 'Loop aborted safely; continuing in the same session (1/1). Withdrawn queued drafts will not run.') } })
        }
      }
      await this.terminalNotices.flushHeld()
      if (expectedTaskId && this.state?.taskId !== expectedTaskId) return { ok: false, error: GENERATION_MISMATCH_ERROR }
      if (isSubagentNotice(text) && this.agentRunning && !expectedTaskId) return { ok: false, error: GENERATION_MISMATCH_ERROR }
      if (quotaClaim && (this.stopping || this.executionActive() || !this.queue.isEmpty() || !quotaClaim())) return { ok: false, error: GENERATION_MISMATCH_ERROR }
      if (!this.executionActive()) this.runFromUser = !automated
      const res = await this.queue.submit('prompt', text, effectiveImages, mode === 'steer' ? 'steering' : 'followUp', payload)
      // 只有 prompt 预检的否定回执能证明未接收；超时、断连和发送后刷新失败均不能重投。
      if (quotaClaim && res.success === false) return { ok: false, error: res.error, quotaRejected: true }
      if (!res.success) return { ok: false, error: res.error }
      if (this.rpc !== rpc || this.state?.sessionId !== sessionId || this.capabilityOpts?.runnerGeneration !== generation) return { ok: false, error: pick('会话已切换，发送结果未应用到当前会话', 'Session changed; the send result was not applied to the current session') }
      if (titleOnSend) void this.maybeGenerateTitle({ prompt: { text: parseAgentMessage(text)?.body ?? text, images: effectiveImages } })
      await this.refreshState()
      return { ok: true }
    })
  }

  userRunActive(): boolean {
    return this.agentRunning && this.runFromUser
  }

  noticeSeen(text: string, since: number): boolean {
    const wanted = parseSubagentNotice(text)
    const messages = this.messages
    if (!messages.some((message) => message.timestamp !== undefined)) return false
    let start = 0
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const at = messages[i].timestamp
      if (at !== undefined && at < since) {
        start = i + 1
        break
      }
    }
    return messages.slice(start).some((message) => {
      if (message.role !== 'user') return false
      if (!wanted) return message.text.trim() === text.trim()
      const seen = parseSubagentNotice(message.text)
      return !!seen && seen.id === wanted.id && seen.status === wanted.status
    })
  }

  async steerIntoUserRun(text: string): Promise<{ ok: boolean; idle?: boolean; error?: string }> {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (this.loopGuard.blocking || !this.userRunActive()) return { ok: false, idle: true }
    let entered = false
    try {
      return await this.steerIntoUserRunQueued(text, () => { entered = true })
    } catch (error) {
      if (!entered) return { ok: false, idle: true }
      throw error
    }
  }

  private steerIntoUserRunQueued(text: string, enter: () => void): Promise<{ ok: boolean; idle?: boolean; error?: string }> {
    const taskId = this.state?.taskId
    return this.queue.run(async () => {
      enter()
      if (taskId !== this.state?.taskId || !this.userRunActive()) return { ok: false, idle: true }
      if (this.acp.connection) {
        if (!this.acp.turn) return { ok: false, idle: true }
        const res = this.acp.enqueue('steering', text)
        return res.ok ? { ok: true } : { ok: false, error: res.error }
      }
      const rpc = this.rpc, sessionId = this.state?.sessionId, generation = this.capabilityOpts?.runnerGeneration
      if (!rpc) return { ok: false, idle: true }
      const res = await this.queue.submit('steer', text, undefined, 'steering', { ...this.queue.payload({ text }), automated: true })
      if (!res.success) return { ok: false, error: res.error }
      if (this.rpc !== rpc || this.state?.sessionId !== sessionId || this.capabilityOpts?.runnerGeneration !== generation) return { ok: false, error: pick('会话已切换', 'Session changed') }
      return { ok: true }
    })
  }

  async steer(text: string, images?: QueueItem['images'], expectGeneration?: number, expectedTaskId?: string): Promise<{ ok: boolean; error?: string }> {
    if (expectedTaskId && this.state?.taskId !== expectedTaskId) return { ok: false, error: GENERATION_MISMATCH_ERROR }
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (this.state?.sessionId && generationMatches(expectGeneration, this.capabilityOpts?.runnerGeneration)) this.quotaResume?.cancel(this.state.sessionId)
    const steerPi = () => this.withOperation('send', expectGeneration, () => this.withExecutionAdmission(() => this.steerAdmitted(text, images, expectedTaskId)))
    if (this.acp.connection) return this.acp.route('steering', text, images, expectGeneration, steerPi)
    return steerPi()
  }

  private async steerAdmitted(text: string, images?: QueueItem['images'], expectedTaskId?: string): Promise<{ ok: boolean; error?: string }> {
    this.autoContinue.restart()
    if (this.loopGuard.blocking) return { ok: false, error: pick('正在按流式防护终止本次生成，请稍候再插话', 'Stream guard is stopping generation. Try interjecting again shortly') }
    return this.queue.run(async () => {
      if (workspaceMutationInProgress(this.cwd)) return { ok: false, error: pick('项目正在回退代码，请稍后插话', 'The project is reverting code. Try interjecting again shortly') }
      const rpc = this.rpc, sessionId = this.state?.sessionId, generation = this.capabilityOpts?.runnerGeneration
      if (!rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
      if (expectedTaskId && this.state?.taskId !== expectedTaskId) return { ok: false, error: GENERATION_MISMATCH_ERROR }
      const res = await this.queue.submit('steer', text, images, 'steering', this.queue.payload({ text, images }))
      if (!res.success) return { ok: false, error: res.error }
      if (this.rpc !== rpc || this.state?.sessionId !== sessionId || this.capabilityOpts?.runnerGeneration !== generation) return { ok: false, error: pick('会话已切换，插话结果未应用到当前会话', 'Session changed; the interjection was not applied to the current session') }
      await this.refreshState()
      return { ok: true }
    })
  }

  async followUp(text: string, images?: QueueItem['images'], expectedTaskId?: string): Promise<{ ok: boolean; error?: string }> {
    if (expectedTaskId && this.state?.taskId !== expectedTaskId) return { ok: false, error: GENERATION_MISMATCH_ERROR }
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (this.state?.sessionId) this.quotaResume?.cancel(this.state.sessionId)
    if (this.acp.connection) return this.acp.turn ? this.acp.enqueue('followUp', text, images) : this.acp.admitSend(text, images)
    return this.withOperation('send', undefined, () => this.withExecutionAdmission(() => this.followUpAdmitted(text, images, expectedTaskId)))
  }

  private async followUpAdmitted(text: string, images?: QueueItem['images'], expectedTaskId?: string): Promise<{ ok: boolean; error?: string }> {
    this.autoContinue.restart()
    if (this.loopGuard.blocking) return { ok: false, error: pick('正在按流式防护终止本次生成，请稍候再排队', 'Stream guard is stopping generation. Try queueing again shortly') }
    return this.queue.run(async () => {
      if (workspaceMutationInProgress(this.cwd)) return { ok: false, error: pick('项目正在回退代码，请稍后排队', 'The project is reverting code. Try queueing again shortly') }
      const rpc = this.rpc, sessionId = this.state?.sessionId, generation = this.capabilityOpts?.runnerGeneration
      if (!rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
      if (expectedTaskId && this.state?.taskId !== expectedTaskId) return { ok: false, error: GENERATION_MISMATCH_ERROR }
      const res = await this.queue.submit('follow_up', text, images, 'followUp', this.queue.payload({ text, images }))
      if (!res.success) return { ok: false, error: res.error }
      if (this.rpc !== rpc || this.state?.sessionId !== sessionId || this.capabilityOpts?.runnerGeneration !== generation) return { ok: false, error: pick('会话已切换，排队结果未应用到当前会话', 'Session changed; the queued message was not applied to the current session') }
      await this.refreshState()
      return { ok: true }
    })
  }

  hasSessionOperationInFlight(): boolean {
    return this.operations.hasInFlight()
  }

  needsQueueSaveCheck(): boolean {
    return this.queue.needsSaveCheck()
  }

  flushQueue(): Promise<void> {
    return this.queue.flush()
  }

  queueSnapshot(): QueueSnapshot {
    if (this.acp.connection) return this.acp.queueSnapshot()
    return this.queue.snapshot()
  }

  queueItems(): QueueState {
    if (this.acp.connection) return this.acp.queueItems()
    return { steering: [...this.queue.state.steering], followUp: [...this.queue.state.followUp] }
  }

  async restoreQueueSnapshot(snapshot: QueueSnapshot): Promise<{ ok: boolean; error?: string }> {
    this.queueFollows = false
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (this.acp.connection) return this.acp.restoreSnapshot(snapshot)
    return this.queue.restoreSnapshot(snapshot)
  }

  async steerQueued(queueId: string, guard?: (state: QueueState) => string | null): Promise<{ ok: boolean; error?: string }> {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (this.acp.connection) return this.acp.editQueueItem(queueId, true, guard)
    return this.queue.editItem(queueId, true, guard)
  }

  async removeQueued(queueId: string, guard?: (state: QueueState) => string | null): Promise<{ ok: boolean; text?: string; images?: QueueItem['images']; error?: string }> {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (this.acp.connection) return this.acp.editQueueItem(queueId, false, guard)
    return this.queue.editItem(queueId, false, guard)
  }

  async planQueue(plan: (state: QueueState) => { next: QueueState } | { error: string }): Promise<QueueRewriteResult> {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (this.acp.connection) return this.acp.planQueue(plan)
    return this.queue.rewriteWith(plan)
  }

  async rewriteQueue(next: QueueState): Promise<QueueRewriteResult> {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (this.acp.connection) return this.acp.rewriteQueue(next)
    return this.queue.rewrite(next)
  }

  async editQueue(op: QueueEditOp): Promise<QueueRewriteResult> {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (op.op === 'clear' && op.expected) {
      const { taskId } = op.expected
      return this.planQueue(state => this.state?.taskId === taskId
        ? planQueueEditOp(state, op)
        : { error: GENERATION_MISMATCH_ERROR })
    }
    if (this.acp.connection) return this.acp.editQueue(op)
    return this.queue.edit(op)
  }

  async abort(expectGeneration?: number, expectedTaskId?: string): Promise<QueueSnapshot & { error?: string }> {
    if (expectedTaskId && this.state?.taskId !== expectedTaskId) return { steering: [], followUp: [], error: GENERATION_MISMATCH_ERROR }
    if (!generationMatches(expectGeneration, this.capabilityOpts?.runnerGeneration)) return { steering: [], followUp: [], error: GENERATION_MISMATCH_ERROR }
    this.stoppedQuotaTask = this.turn.taskId
    if (this.state?.sessionId) this.quotaResume?.cancel(this.state.sessionId)
    if (this.acp.stopTarget) return this.acp.abort()
    this.pendingAborts += 1
    try {
      return await this.abortCurrent()
    } finally {
      this.pendingAborts -= 1
      this.settleExecutionAdmission()
    }
  }

  private async abortCurrent(): Promise<QueueSnapshot & { error?: string }> {
    // 刚发出的消息还在开跑前的压缩里：清队列要排在那次发送后面，不先叫停就得等压缩做完、还会接着开跑
    if (!this.agentRunning && this.queue.promptInFlight() && this.rpc) {
      const stopped = await this.rpc.command('abort').catch((error: unknown) => ({ success: false, error: error instanceof Error ? error.message : String(error) }))
      if (!stopped.success) return { steering: [], followUp: [], error: stopped.error ?? pick('会话停止尚未确认', 'Session stop not confirmed yet') }
    }
    const taskId = this.turn.taskId
    this.autoContinue.invalidate()
    if (this.loopGuard.blocking) {
      await this.loopGuard.stopTask
      if (this.turn.taskId !== taskId) return { steering: [], followUp: [], error: GENERATION_MISMATCH_ERROR }
      if (this.loopGuard.abortSent || !this.agentRunning) return { steering: [], followUp: [] }
    }
    this.cancelImages()
    this.cancelApprovals?.(this.approvalOwner())
    this.releaseComputerControl()
    this.terminalTurnStop.abort()
    this.terminalTurnStop = new AbortController()
    this.turn.terminal = 'stopped'
    const stoppingActive = this.streaming !== null || this.agentRunning || this.turn.startedMono !== undefined
    const stoppedAt = Date.now()
    const stoppedElapsed = this.turn.startedMono !== undefined
      ? Math.max(1, Math.round(performance.now() - this.turn.startedMono))
      : this.turn.elapsedMs
    const stoppedAnchor = [...this.messages].reverse().find((m) => m.role === 'user' && /^m\d+$/.test(m.id))?.id
    const stoppedMessageId = this.streaming?.id ?? (stoppingActive ? this.turn.messageIds.at(-1) : undefined)
    const stoppedMeta = (id: string): Pick<UIMessage, 'turnTiming' | 'elapsedMs'> => stoppedElapsed === undefined
      ? {}
      : {
          elapsedMs: stoppedElapsed,
          turnTiming: { logicalTurnId: stoppedAnchor ?? id, startedAt: stoppedAt - stoppedElapsed, endedAt: stoppedAt, elapsedMs: stoppedElapsed, terminalReason: 'stopped' }
        }
    const rpc = this.rpc
    const generation = this.capabilityOpts?.runnerGeneration
    const sessionId = this.state?.sessionId
    const current = () => this.rpc === rpc && this.capabilityOpts?.runnerGeneration === generation && this.state?.sessionId === sessionId && this.turn.taskId === taskId
    let cleared: QueueSnapshot = { steering: [], followUp: [] }
    try {
      cleared = await this.queue.clearForStop()
    } catch {
    }

    if (!current()) return { ...cleared, error: GENERATION_MISMATCH_ERROR }
    try {
      if (this.bash && rpc) {
        const result = await rpc.command('abort_bash')
        if (!current()) return { ...cleared, error: GENERATION_MISMATCH_ERROR }
        if (!result.success) return { ...cleared, error: result.error ?? pick('命令停止尚未确认', 'Command stop not confirmed yet') }
      }
      if (!this.loopGuard.abortSent && rpc) {
        const result = await rpc.command('abort')
        if (!current()) return { ...cleared, error: GENERATION_MISMATCH_ERROR }
        if (!result.success) return { ...cleared, error: result.error ?? pick('会话停止尚未确认', 'Session stop not confirmed yet') }
      }
    } catch (error) {
      return { ...cleared, error: error instanceof Error ? error.message : String(error) }
    }

    const stoppedTime = Date.now()
    for (const call of this.items.cancelUnfinishedTools(stoppedTime)) this.stream.pushTool(call)
    const settledId = this.streaming ? null : stoppedMessageId ?? (this.agentRunning ? this.turn.messageIds.at(-1) : undefined)
    if (settledId) {
      const settled = this.messages.find((m) => m.id === settledId)
      const patch = stoppedMeta(settledId)
      if (settled && patch.turnTiming) {
        Object.assign(settled, patch)
        this.push({ ch: 'msg-update', payload: { id: settledId, patch } })
      }
    }

    if (this.streaming) {
      const s = this.streaming
      this.streaming = null
      const msg = this.settleStreaming(s.id, {
        thinkingLive: false,
        model: this.state?.model ? `${this.state.model.provider}/${this.state.model.id}` : undefined,
        timestamp: stoppedAt,
        ...stoppedMeta(s.id)
      })
      this.stream.settledCalls(msg.toolCalls ?? [])
      this.push({ ch: 'msg-update', payload: { id: s.id, patch: msg } })
    }

    this.settleCancelledBash()

    this.markStreaming(false)
    this.setAgentRunning(false)
    void this.refreshState()

    return cleared
  }

  private settleCancelledBash(): void {
    const b = this.bash
    if (!b) return
    this.bash = null
    void endTreeSnapshot(b.msgId).catch(() => null)
    const endedAt = Date.now()
    this.items.settleBash(b.msgId, { bash: { command: b.command, exitCode: null, cancelled: true } }, { status: 'error', output: b.output, endedAt })
    this.push({
      ch: 'msg-update',
      payload: {
        id: b.msgId,
        patch: {
          bash: { command: b.command, exitCode: null, cancelled: true },
          toolCalls: [
            {
              id: b.msgId,
              name: 'bash',
              args: { command: b.command },
              status: 'error',
              output: b.output,
              endedAt
            }
          ]
        }
      }
    })
  }

  async runBash(command: string, options?: { excludeFromContext?: boolean }): Promise<{ ok: boolean; error?: string }> {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (this.acp.connection) return { ok: false, error: pick('请先切回 Pi 再使用输入框的终端模式。', 'Switch back to Pi to use the composer terminal mode.') }
    return this.withExecutionAdmission(async () => {
      // 用户自己敲的命令，不算哪一轮改的
      const work = beginWork(`typed:${this.checkpointKey() ?? ''}`, this.cwd, true)
      return this.runBashAdmitted(command, options).finally(() => work.end())
    })
  }

  private async runBashAdmitted(command: string, options?: { excludeFromContext?: boolean }): Promise<{ ok: boolean; error?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const cmd = command.trim()
    if (!cmd) return { ok: false, error: pick('命令为空', 'Command is empty') }
    if (this.bash) return { ok: false, error: pick('已有一条命令在跑', 'A command is already running') }

    const reqId = `yan-bash-${randomUUID()}`
    const msgId = `bash-${reqId}`
    this.bash = { reqId, msgId, command: cmd, output: '' }
    const snapshotReady = beginTreeSnapshot(msgId, this.cwd, this.state?.sessionId)

    const msg: UIMessage = {
      id: msgId,
      role: 'bash',
      text: cmd,
      bash: { command: cmd, exitCode: null, cancelled: false },
      toolCalls: [
        { id: msgId, name: 'bash', args: { command: cmd }, status: 'running', output: '', startedAt: Date.now() }
      ],
      timestamp: Date.now()
    }
    this.items.appendMessage(msg)
    this.push({ ch: 'msg-add', payload: msg })

    try {
      await snapshotReady
      if (this.bash?.reqId !== reqId) {
        await endTreeSnapshot(msgId)
        return { ok: false, error: pick('bash 请求已被停止或会话已切换', 'The bash request was stopped or the session changed') }
      }
      const payload: Record<string, unknown> = { command: cmd }
      if (options?.excludeFromContext !== undefined) payload.excludeFromContext = options.excludeFromContext
      const res = await this.requireRpc().command<{
        output?: string
        exitCode?: number
        cancelled?: boolean
        truncated?: boolean
        fullOutputPath?: string
      }>('bash', payload, { id: reqId, timeoutMs: BASH_REQUEST_TIMEOUT_MS })

      const b = this.bash?.reqId === reqId ? this.bash : undefined
      if (b) this.bash = null
      if (!b) {
        await endTreeSnapshot(msgId)
        return { ok: false, error: pick('bash 请求已被停止或会话已切换', 'The bash request was stopped or the session changed') }
      }

      if (!res.success) {
        await this.finishBash(msgId, cmd, b?.output ?? '', null, true, res.error)
        return { ok: false, error: res.error }
      }

      const d = res.data ?? {}
      const output = d.output && d.output.length > (b?.output.length ?? 0) ? d.output : (b?.output ?? '')
      await this.finishBash(msgId, cmd, output, d.exitCode ?? null, !!d.cancelled, undefined, d.truncated, d.fullOutputPath)
      return { ok: true }
    } catch (e) {
      const b = this.bash?.reqId === reqId ? this.bash : undefined
      if (b) this.bash = null
      const err = e instanceof Error ? e.message : String(e)
      if (!b) {
        await endTreeSnapshot(msgId)
        return { ok: false, error: pick('bash 请求已被停止或会话已切换', 'The bash request was stopped or the session changed') }
      }
      await this.finishBash(msgId, cmd, b.output, null, true, err)
      return { ok: false, error: err }
    }
  }

  private async finishBash(
    msgId: string,
    command: string,
    output: string,
    exitCode: number | null,
    cancelled: boolean,
    error?: string,
    truncated?: boolean,
    fullOutputPath?: string
  ): Promise<void> {
    const failed = cancelled || exitCode === null || exitCode !== 0
    const changes = await endTreeSnapshot(msgId).catch(() => null)
    const details: Record<string, unknown> = {}
    if (truncated) {
      details.truncated = truncated
      details.fullOutputPath = fullOutputPath
    }
    if (changes && (changes.files.length > 0 || changes.unknown)) details.workspaceChanges = changes
    this.stream.settledOutput(msgId, output.length)
    const endedAt = Date.now()
    const detailsPatch = Object.keys(details).length ? details : undefined
    this.items.settleBash(msgId, { text: command, bash: { command, exitCode, cancelled }, error }, { status: failed ? 'error' : 'ok', output, details: detailsPatch, endedAt })
    this.push({
      ch: 'msg-update',
      payload: {
        id: msgId,
        patch: {
          text: command,
          bash: { command, exitCode, cancelled },
          error,
          toolCalls: [
            {
              id: msgId,
              name: 'bash',
              args: { command },
              status: failed ? 'error' : 'ok',
              output,
              details: detailsPatch,
              endedAt
            }
          ]
        }
      }
    })
    this.capabilityOpts?.onBashSettled?.()
  }

  async abortBash(): Promise<void> {
    if (!this.rpc) throw new Error(pick('pi 尚未就绪', 'pi is not ready'))
    const result = await this.rpc.command('abort_bash')
    if (!result.success) throw new Error(result.error || pick('pi 尚未就绪', 'pi is not ready'))
  }

  hasRunningBash(): boolean {
    return this.bash !== null
  }

  private assertSessionIdle(): void {
    if (this.executionActive() || this.state?.pendingMessageCount || this.ui.pending.size) throw new Error(pick('当前会话尚未空闲', 'The session is not idle yet'))
  }

  private releaseComputerControl(): void {
    void this.releaseComputerControlNow()
  }

  private async releaseComputerControlNow(): Promise<void> {
    await this.mcp?.current()?.releaseComputerControl().catch(() => undefined)
  }

  private async releaseBeforeAsking(): Promise<void> {
    const own = this.mcp?.current()
    await own?.releaseComputerControl({ afterInput: true }).catch(() => undefined)
    await McpConnectionManager.releaseHeldComputerControl(own).catch(() => undefined)
  }

  private resetSessionScope(): void {
    this.lastImagePrompt = undefined
    this.memory?.reset()
    this.installHost.privateInputs.clear()
    this.acp.resetScope()
    this.releaseComputerControl()
    this.clearPendingModelChange()
    this.autoContinue.restart()
    if (this.bash) void endTreeSnapshot(this.bash.msgId).catch(() => null)
    this.bash = null
    this.streaming = null
    this.items.discardStreaming()
    this.markStreaming(false)
    this.setAgentRunning(false)
    this.queue.reset()
    this.operations.reset()
    this.compactionState = EMPTY_COMPACTION_STATE
    this.contextFrom = undefined
    this.compactedSummary = undefined
    this.compactedEstimateCache = undefined
    this.nativeBranchView = false
  }

  statusText(key: string): string | undefined {
    const msg = this.extUi.get(`status:${key}`)
    return msg?.ch === 'status' ? msg.payload.text : undefined
  }

  private recordExtUi(msg: ExtUiPush): void {
    if (extUiCleared(msg)) this.extUi.delete(extUiKey(msg))
    else this.extUi.set(extUiKey(msg), msg)
  }

  private setRetryRun(next: RetryRun | null): void {
    if (!next && !this.retryRun) return
    this.retryRun = next
    if (!this.state) return
    const { retry: _previous, ...rest } = this.state
    this.state = next ? { ...rest, retry: next } : rest
    this.push({ ch: 'state', payload: this.state })
  }

  private async changeSessionScope<T>(run: (changed: () => void) => Promise<T>): Promise<T> {
    this.scopeDepth += 1
    if (this.scopeDepth === 1) {
      this.scopeChanged = false
      this.suppressPush = true
      this.extUiPending = new Map()
    }
    try {
      return await run(() => {
        this.scopeChanged = true
        this.retryRun = null
      })
    } finally {
      this.scopeDepth -= 1
      if (this.scopeDepth === 0) {
        const pending = this.extUiPending ?? new Map<string, ExtUiPush>()
        this.extUiPending = null
        this.suppressPush = false
        if (this.scopeChanged) {
          const previous = [...this.extUi.entries()]
          this.extUi.clear()
          for (const [key, msg] of previous) if (!pending.has(key)) this.push(extUiRemoval(msg))
        }
        this.scopeChanged = false
        for (const msg of pending.values()) this.push(msg)
        for (const emit of this.afterScope.splice(0)) {
          try {
            emit()
          } catch (error) {
            console.warn('[agent] push after session switch failed', error)
          }
        }
      }
    }
  }

  async newSession(parentSession?: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const payload: Record<string, unknown> = typeof parentSession === 'string' && parentSession ? { parentSession } : {}
    return this.changeSessionScope(async (changed) => {
      const previous = { sessionId: this.state?.sessionId, sessionFile: this.state?.sessionFile }
      try {
        const res = await this.requireRpc().command('new_session', payload)
        if (!res.success) return { ok: false, error: res.error }
        if ((res.data as { cancelled?: boolean } | undefined)?.cancelled) {
          return { ok: false, error: pick('会话切换被扩展取消', 'Session switch was cancelled by an extension') }
        }
        changed()
        const hydrated = await this.confirmBranchSwitch({
          ...(previous.sessionId ? { notSessionId: previous.sessionId } : {}),
          ...(previous.sessionFile ? { notSessionFile: previous.sessionFile } : {})
        })
        return hydrated.ok ? { ok: true } : { ok: false, error: hydrated.error ?? sessionSwitchUnconfirmed() }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
  }

  async switchSession(path: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    return this.changeSessionScope(async (changed) => {
      const error = await sessionResumeError(path)
      if (error) return { ok: false, error }
      const res = await this.requireRpc().command('switch_session', { sessionPath: path })
      if (!res.success) return { ok: false, error: res.error }
      if ((res.data as { cancelled?: boolean } | undefined)?.cancelled) {
        return { ok: false, error: pick('会话切换被扩展取消', 'Session switch was cancelled by an extension') }
      }
      changed()
      return this.confirmBranchSwitch({ sessionFile: path })
    })
  }

  async renameSession(name: string, sessionId?: string): Promise<{ ok: boolean; error?: string }> {
    if (sessionId && this.state?.sessionId !== sessionId) return { ok: false, error: pick('要改名的会话已不是当前会话，请重新打开后再试', 'The session to rename is no longer current. Reopen it and try again') }
    const trimmed = name.trim()
    if (!trimmed) {
      return { ok: false, error: pick('名字不能为空（pi 不支持清除会话名）', 'Name cannot be empty (pi cannot clear a session name)') }
    }
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const res = await this.rpc.command('set_session_name', { name: trimmed })
    if (res.success) await this.refreshState()
    return res.success ? { ok: true } : { ok: false, error: res.error }
  }

  async regenerateTitle(): Promise<{ ok: boolean; title?: string; error?: string }> {
    const sessionId = this.state?.sessionId
    if (!sessionId) return { ok: false, error: pick('当前还没有可重生成标题的会话', 'No session to regenerate a title for') }
    if (this.titleTried.has(sessionId)) return { ok: false, error: pick('标题正在生成，请稍候', 'Title is being generated. Wait a moment') }
    this.titleTried.add(sessionId)
    try {
      const manual = await manualTitleOf(sessionId)
      const title = await this.maybeGenerateTitle({ force: true, candidate: !!manual, lockHeld: true, sessionId })
      return title ? { ok: true, title } : { ok: false, error: pick('标题生成失败，已保留原标题', 'Title generation failed; kept the original title') }
    } finally {
      this.titleTried.delete(sessionId)
    }
  }

  private async confirmBranchSwitch(expected: HydrateExpectation): Promise<HydrateResult> {
    this.resetSessionScope()
    this.ui.cancelPending()
    // resetSessionScope released the original operation. Keep sends out until
    // pi confirms the new identity, or an explicit reopen resets the scope.
    return this.operations.run<HydrateResult>('fork', this.capabilityOpts?.runnerGeneration, async lease => {
      const owner = this.asyncOwner()
      const failed = () => ({ ok: false, error: sessionSwitchUnconfirmed() })
      let result = await this.hydrate(expected).catch(failed)
      const file = this.state?.sessionFile
      if (!result.ok && expected.sessionFile && file && this.ownerCurrent(owner) &&
          await sameSessionFileIdentity(file, expected.sessionFile) && this.ownerCurrent(owner)) {
        result = await this.hydrate({ sessionFile: file }).catch(failed)
      }
      if (result.ok && this.state?.sessionId) return result
      this.operations.markUnknown(lease)
      return { ok: false, error: result.error ?? sessionSwitchUnconfirmed() }
    }, error => ({ ok: false, error }))
  }

  async fork(entryId: string): Promise<{ ok: boolean; error?: string; text?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    return this.withOperation('fork', undefined, () => this.changeSessionScope(async (changed) => {
      const owner = this.asyncOwner()
      const previous = { notSessionId: this.state?.sessionId, notSessionFile: this.state?.sessionFile }
      const res = await this.requireRpc().command<{ text?: string; cancelled?: boolean }>('fork', { entryId })
      if (!res.success) return { ok: false, error: res.error }
      if (res.data?.cancelled) return { ok: false, error: pick('分叉被扩展取消', 'Fork was cancelled by an extension') }
      if (!this.ownerCurrent(owner)) return { ok: false, error: sessionSwitchUnconfirmed() }
      changed()
      const confirmed = await this.confirmBranchSwitch(previous)
      if (!confirmed.ok) return { ok: false, error: confirmed.error }
      return { ok: true, text: res.data?.text }
    }))
  }

  async clone(): Promise<{ ok: boolean; error?: string; path?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    return this.withOperation('fork', undefined, () => this.changeSessionScope(async (changed) => {
      const owner = this.asyncOwner()
      const previous = { notSessionId: this.state?.sessionId, notSessionFile: this.state?.sessionFile }
      const res = await this.requireRpc().command<{ cancelled?: boolean }>('clone')
      if (!res.success) return { ok: false, error: res.error }
      if (res.data?.cancelled) return { ok: false, error: pick('复制被扩展取消', 'Copy was cancelled by an extension') }
      if (!this.ownerCurrent(owner)) return { ok: false, error: sessionSwitchUnconfirmed() }
      changed()
      const confirmed = await this.confirmBranchSwitch(previous)
      if (!confirmed.ok) return { ok: false, error: confirmed.error }
      return { ok: true, path: this.state?.sessionFile }
    }))
  }

  async sessionEntries(since?: string, view?: 'preview' | 'compaction' | 'leaf'): Promise<{
    ok: boolean
    entries?: Record<string, unknown>[]
    leafId?: string | null
    error?: string
  }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const current = this.sessionReadCurrent()
    const expectedSessionId = this.state?.sessionId
    const payload = { ...(since ? { since } : {}), ...(view ? { view } : {}), ...(expectedSessionId ? { expectedSessionId } : {}) }
    try {
      const res = await this.requireRpc().command<{
        entries?: Record<string, unknown>[]
        leafId?: string | null
      }>('get_entries', payload)
      if (!current()) return { ok: false, error: sessionSwitchUnconfirmed() }
      if (!res.success) return { ok: false, error: res.error }
      return { ok: true, entries: res.data?.entries ?? [], leafId: res.data?.leafId ?? null }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async sessionTree(): Promise<{
    ok: boolean
    tree?: NativeTreeFlatNode[]
    leafId?: string | null
    error?: string
  }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    try {
      const rpc = this.requireRpc()
      const current = this.sessionReadCurrent()
      const sessionId = this.state?.sessionId
      const light = sessionId ? await this.nativeRuntime?.readTree(sessionId) : null
      if (!current()) return { ok: false, error: sessionSwitchUnconfirmed() }
      if (light) return { ok: true, ...light }
      const res = await rpc.command<{
        tree?: Record<string, unknown>[]
        leafId?: string | null
      }>('get_tree')
      if (!current()) return { ok: false, error: sessionSwitchUnconfirmed() }
      if (!res.success) return { ok: false, error: res.error }
      return { ok: true, tree: flattenNativeTree(res.data?.tree ?? []), leafId: res.data?.leafId ?? null }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async exportHtml(outputPath?: string): Promise<{ ok: boolean; path?: string; error?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const payload: Record<string, unknown> = typeof outputPath === 'string' && outputPath ? { outputPath } : {}
    try {
      const res = await this.rpc.command<{ path?: string }>('export_html', payload)
      if (!res.success) return { ok: false, error: res.error }
      return { ok: true, path: res.data?.path }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async compact(customInstructions?: string): Promise<{ ok: boolean; error?: string }> {
    this.autoContinue.invalidate()
    if (this.acp.connection) return this.acp.compact('manual', customInstructions)
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const trimmed = typeof customInstructions === 'string' ? customInstructions.trim() : ''
    const payload: Record<string, unknown> = trimmed ? { customInstructions: trimmed } : {}
    const admission = this.operations.acquire('compact', this.capabilityOpts?.runnerGeneration)
    if (!admission.ok) return { ok: false, error: admission.error }
    const execution = this.claimExecutionAdmission()
    if (!execution.ok) {
      this.operations.release(admission.lease)
      return execution
    }
    let res: Awaited<ReturnType<PiRpc['command']>>
    this.compactionOrigin = { ...this.compactionOrigin, manualRequests: this.compactionOrigin.manualRequests + 1 }
    try {
      res = await this.requireRpc().command('compact', payload, { timeoutMs: COMPACT_REQUEST_TIMEOUT_MS })
    } catch (err) {
      if (this.rpc?.running) this.operations.markUnknown(admission.lease)
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      this.compactionOrigin = { ...this.compactionOrigin, manualRequests: Math.max(0, this.compactionOrigin.manualRequests - 1) }
      this.operations.release(admission.lease)
      this.settleExecutionAdmission()
    }
    return res.success ? { ok: true } : { ok: false, error: res.error }
  }

  async confirmNativeOperation(prompt: { title: string; message: string; acceptLabel: string; surface?: 'trust' }): Promise<boolean> {
    const response = await this.ui.requestHostUi({
      method: 'select', purpose: 'approval', sensitive: true, title: prompt.title, message: prompt.message,
      nativeConfirmation: prompt.surface ?? 'inline', options: [prompt.acceptLabel, pick('取消', 'Cancel')], timeout: 180_000
    })
    return !response.cancelled && response.confirmed === true
  }

  async nativeNavigate(entryId: string, options?: { summarize?: boolean }): Promise<NavigateTreeResult> {
    if (!this.nativeRuntime) throw new Error(pick('pi 原生桥尚未就绪', 'The pi native bridge is not ready'))
    this.assertSessionIdle()
    const admission = this.operations.acquire('rewind', this.capabilityOpts?.runnerGeneration)
    if (!admission.ok) throw new Error(admission.error)
    try {
      this.branchMarkerId = undefined
      const expected = { sessionId: this.state?.sessionId, sessionFile: this.state?.sessionFile }
      const result = await this.nativeRuntime.navigateTree(entryId, options)
      if (!result.cancelled) {
        this.nativeBranchView = true
        if (this.acp.connection) await this.acp.forgetContext()
        this.queue.reset()
        this.ui.cancelPending()
        const refreshed = await this.hydrate(expected)
        if (!refreshed.ok) throw new Error(refreshed.error ?? sessionSwitchUnconfirmed())
        // 校验回退目标时返回逻辑叶子；磁盘与后续消息仍以刚追加的持久化标记为父节点。
        if (result.leafId && this.branchMarkerId === result.leafId && result.branchIds.at(-1) === result.leafId) {
          const branchIds = result.branchIds.slice(0, -1)
          return { ...result, branchIds, leafId: branchIds.at(-1) ?? null }
        }
      }
      return result
    } finally {
      this.branchMarkerId = undefined
      this.operations.release(admission.lease)
    }
  }

  async nativeSetLabel(entryId: string, label: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.nativeRuntime) throw new Error(pick('pi 原生桥尚未就绪', 'The pi native bridge is not ready'))
    this.assertSessionIdle()
    await this.nativeRuntime.setLabel(entryId, label)
    return { ok: true }
  }

  async nativeReload(): Promise<void> {
    if (!this.nativeRuntime) throw new Error(pick('pi 原生桥尚未就绪', 'The pi native bridge is not ready'))
    this.assertSessionIdle()
    const admission = this.operations.acquire('reload', this.capabilityOpts?.runnerGeneration)
    if (!admission.ok) throw new Error(admission.error)
    const rpc = this.rpc
    const identity = this.state?.sessionId
    try {
      const capture = await captureNativeStartupWitness({
        agentDir: PI_AGENT_DIR, cwd: this.cwd, bootId: newBootId(),
        generation: this.capabilityOpts?.runnerGeneration ?? 1,
        projectId: this.capabilityOpts?.projectId ?? null,
        ...(this.nativeConfigReader ? { readNativeConfig: this.nativeConfigReader } : {})
      })
      if (this.rpc !== rpc || this.stopping || this.state?.sessionId !== identity) throw new Error(pick('会话已切换，重新加载已取消', 'Session changed; reload cancelled'))
      this.nativeWitness = null
      await this.nativeRuntime.reload()
      if (this.rpc !== rpc || this.stopping || this.state?.sessionId !== identity) throw new Error(pick('会话已切换，请检查当前工具状态', 'Session changed; check the current tool state'))
      if (capture.ok && capture.witness) {
        const confirmed = await verifyNativeStartupWitness(capture.witness, {
          ...(this.nativeConfigReader ? { readNativeConfig: this.nativeConfigReader } : {})
        })
        if (this.rpc === rpc && !this.stopping && confirmed.ok) this.nativeWitness = capture.witness
      }
      await this.refreshState()
      await this.refreshStats()
    } finally {
      this.operations.release(admission.lease)
    }
  }

  async nativeScopedModels(): Promise<ScopedModelsSnapshot> {
    if (!this.nativeRuntime) throw new Error(pick('pi 原生桥尚未就绪', 'The pi native bridge is not ready'))
    return this.nativeRuntime.getScopedModels()
  }

  async nativeSetScopedModels(modelIds: string[]): Promise<void> {
    if (!this.nativeRuntime) throw new Error(pick('pi 原生桥尚未就绪', 'The pi native bridge is not ready'))
    await this.nativeRuntime.saveScopedModels([...new Set(modelIds.map(nativeModelLabel))])
  }

  async nativeProjectTrust(): Promise<ProjectTrustSnapshot> {
    if (!this.nativeRuntime) throw new Error(pick('pi 原生桥尚未就绪', 'The pi native bridge is not ready'))
    return this.nativeRuntime.getProjectTrust()
  }

  async nativeSetProjectTrust(trusted: boolean): Promise<void> {
    if (!this.nativeRuntime) throw new Error(pick('pi 原生桥尚未就绪', 'The pi native bridge is not ready'))
    const result = trusted ? await allowTrust(this.cwd) : await revokeTrust(this.cwd)
    if (!result.ok) throw new Error(result.error ?? pick('项目信任保存失败', 'Failed to save project trust'))
    this.acp.markMcpChanged('config')
  }

  private enqueueCapabilityChange<T>(work: () => Promise<T>): Promise<T | { ok: false; error: string }> {
    const rpc = this.rpc, sessionId = this.state?.sessionId, generation = this.capabilityOpts?.runnerGeneration
    const guarded = async (): Promise<T | { ok: false; error: string }> => rpc === this.rpc && this.scopeDepth === 0 && sessionId === this.state?.sessionId && generation === this.capabilityOpts?.runnerGeneration
      ? work()
      : { ok: false as const, error: pick('会话已切换，设置已取消', 'Session changed; settings change cancelled') }
    const next = this.capabilityChangeTail.then(guarded, guarded)
    this.capabilityChangeTail = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async applyModel(provider: string, modelId: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    let res: Awaited<ReturnType<PiRpc['command']>>
    try {
      res = await this.rpc.command('set_model', { provider, modelId })
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (!res.success) return { ok: false, error: res.error }
    await this.refreshStateWithThinkingLevels()
    await this.refreshStats()
    return { ok: true }
  }

  private async refreshStateWithThinkingLevels(): Promise<void> {
    const rpc = this.rpc
    if (!rpc) return
    const owner = this.asyncOwner()
    const sessionId = this.state?.sessionId
    const current = (): boolean => this.ownerCurrent(owner) && (sessionId === undefined || this.state?.sessionId === sessionId)
    try {
      const before = await rpc.command('get_state')
      if (!current()) return
      const levels = await rpc.command<{ levels?: string[] }>('get_available_thinking_levels')
      if (!current()) return
      const state = await rpc.command('get_state')
      if (!current() || !state.success) return
      const data = { ...(state.data as Record<string, unknown>) }
      const sameModel = before.success && stateModelKey(before.data) === stateModelKey(state.data)
      if (levels.success && sameModel && !Object.prototype.hasOwnProperty.call(data, 'availableThinkingLevels')) {
        data.availableThinkingLevels = levels.data?.levels
      }
      this.setStateFrom(data)
    } catch {
    }
  }

  async providerEndpoint(provider: string): Promise<{ baseUrl: string; api?: string; headers?: unknown } | null> {
    if (!this.rpc) return null
    const res = await this.rpc.command<{ models?: unknown[] }>('get_available_models')
    if (!res.success) return null
    for (const raw of res.data?.models ?? []) {
      if (!raw || typeof raw !== 'object') continue
      const model = raw as Record<string, unknown>
      if (model.provider !== provider || typeof model.baseUrl !== 'string' || !model.baseUrl) continue
      return {
        baseUrl: model.baseUrl,
        ...(typeof model.api === 'string' ? { api: model.api } : {}),
        ...(model.headers && typeof model.headers === 'object' ? { headers: model.headers } : {})
      }
    }
    return null
  }

  async listModels(): Promise<ModelInfo[]> {
    if (!this.rpc) return []
    const res = await this.rpc.command<{ models?: ModelInfo[] }>('get_available_models')
    if (!res.success) return []
    return (res.data?.models ?? [])
      .map((raw): ModelInfo | undefined => {
        const model = attachModelPrice(normalizeModelInfo(raw), raw)
        return model && { ...model, ...(raw.accountDefault ? { accountDefault: true } : {}), thinkingLevels: supportedThinkingLevels(raw) }
      })
      .filter((model): model is ModelInfo => model !== undefined)
  }

  async setModel(provider: string, modelId: string): Promise<{ ok: boolean; error?: string }> {
    this.autoContinue.invalidate()
    if (this.state?.sessionId && this.state.model?.provider !== provider) this.quotaResume?.cancel(this.state.sessionId)
    return this.enqueueCapabilityChange(async () => {
      if (provider === ANTIGRAVITY_PROVIDER || this.acp.connection) {
        if (this.executionActive() || this.state?.pendingMessageCount) return { ok: false, error: pick('等当前回复和队列结束后再切换运行后端。', 'Wait for the current reply and queue to finish before switching backends.') }
        if (provider === ANTIGRAVITY_PROVIDER) return this.withOperation('reload', undefined, () => this.acp.select(modelId))
        return this.withOperation('reload', undefined, () => this.acp.leaveFor(() => this.applyModel(provider, modelId)))
      }
      if (this.executionActive()) return this.applyWhileRunning({ provider, modelId })
      return this.applyModel(provider, modelId)
    })
  }

  // pi 每次模型请求前读取 agent.state 的模型与档位，运行中直接设置即从下一次请求起生效（含工具结果之后那次）；正在流式的请求不受影响。
  private async applyWhileRunning(change: { provider?: string; modelId?: string; thinkingLevel?: string }): Promise<{ ok: boolean; error?: string }> {
    const rpc = this.rpc
    const before = this.state
    if (!rpc || !before?.sessionId) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const current = this.sessionReadCurrent()
    const previous = before.pendingModelChange ?? { previousModel: before.model, previousThinkingLevel: before.thinkingLevel }
    const apply = async (): Promise<{ ok: boolean; error?: string }> => {
      if (!current()) return { ok: false, error: GENERATION_MISMATCH_ERROR }
      try {
        if (change.provider && change.modelId) {
          const res = await rpc.command('set_model', { provider: change.provider, modelId: change.modelId })
          if (!current()) return { ok: false, error: GENERATION_MISMATCH_ERROR }
          if (!res.success) return { ok: false, error: res.error }
        }
        if (change.thinkingLevel) {
          const res = await rpc.command('set_thinking_level', { level: change.thinkingLevel })
          if (!current()) return { ok: false, error: GENERATION_MISMATCH_ERROR }
          if (!res.success) return { ok: false, error: res.error }
        }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
      // 只有模型循环在跑时才会有 turn_start / agent_end 来清提示；单独的 ! 命令或手动压缩不标记。
      if (this.agentRunning && this.state) {
        this.state = { ...this.state, pendingModelChange: previous }
        this.push({ ch: 'state', payload: this.state })
      }
      return { ok: true }
    }
    // 本地模型要先起好服务再切，否则下一次请求会打到未启动的端点。
    const result = change.provider && change.modelId
      ? await ensureLocalModelReady(change.provider, change.modelId, {
          onReady: apply,
          onStarting: (name) => this.push({ ch: 'notify', payload: { id: `local-model-start-${Date.now()}`, method: 'notify', notifyType: 'info',
            message: pick(`正在启动本地模型「${name}」，就绪后切换…`, `Starting local model "${name}"; switching once it is ready…`) } }),
          onSwitching: (name) => this.push({ ch: 'notify', payload: { id: `local-model-switch-${Date.now()}`, method: 'notify', notifyType: 'info',
            message: pick(`正在切换本地模型到「${name}」，就绪后切换…`, `Switching local model to "${name}"; switching once it is ready…`) } })
        }).catch((error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      : await apply()
    if (!result.ok) return { ok: false, error: result.error }
    if (!current()) return { ok: false, error: GENERATION_MISMATCH_ERROR }
    await this.refreshStateWithThinkingLevels()
    void this.refreshStats()
    return { ok: true }
  }

  private clearPendingModelChange(): void {
    if (!this.state?.pendingModelChange) return
    const { pendingModelChange: _, ...current } = this.state
    this.state = current
    this.push({ ch: 'state', payload: this.state })
  }

  async setThinking(level: string): Promise<{ ok: boolean; error?: string }> {
    // 同一会话的 Antigravity 连接会在首次拉起进程或重连时整体替换，只按会话比对，不按对象身份
    const antigravity = this.acp.connection?.sessionId
    return this.enqueueCapabilityChange(async () => {
      if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
      if (antigravity !== this.acp.connection?.sessionId) return { ok: false, error: GENERATION_MISMATCH_ERROR }
      if (this.acp.connection) return this.withOperation('reload', undefined, () => this.acp.updateConfig('thinking', level))
      if (this.executionActive()) return this.applyWhileRunning({ thinkingLevel: level })
      const res = await this.rpc.command('set_thinking_level', { level })
      if (res.success) await this.refreshState()
      return res.success ? { ok: true } : { ok: false, error: res.error }
    })
  }

  setAntigravityMode(mode: string): Promise<{ ok: boolean; error?: string }> {
    return this.acp.setMode(mode)
  }

  reloadAntigravityMcp(): Promise<{ ok: boolean; error?: string }> {
    return this.acp.reloadMcp()
  }

  async listThinkingLevels(): Promise<string[]> {
    if (this.acp.connection) return this.acp.connection.thinking?.options.map(({ id }) => id) ?? []
    const owner = this.asyncOwner()
    const rpc = owner.rpc
    const sessionId = this.state?.sessionId
    const modelKey = modelKeyOf(this.state?.model)
    if (!rpc || !sessionId || !modelKey) return []
    const current = () => this.ownerCurrent(owner) && !this.acp.connection && this.state?.sessionId === sessionId && modelKeyOf(this.state.model) === modelKey
    const res = await rpc.command<{ levels?: string[] }>('get_available_thinking_levels').catch(() => undefined)
    if (!current()) return []
    const normalized = normalizeThinkingLevels(res?.data?.levels, res?.success === true)
    if (normalized.status === 'unknown') return this.state?.availableThinkingLevels ?? []
    const state = await rpc.command<{ sessionId?: string }>('get_state').catch(() => undefined)
    if (!current() || !this.state || !state?.success || state.data?.sessionId !== sessionId || stateModelKey(state.data) !== modelKey) return []
    this.state = {
      ...this.state,
      availableThinkingLevels: normalized.values,
      thinkingLevelsStatus: normalized.status,
      capabilities: capabilitySnapshot(this.state.model, normalized.values, normalized.status)
    }
    this.push({ ch: 'state', payload: this.state })
    return normalized.values
  }

  async setAutoCompaction(enabled: boolean): Promise<{ ok: boolean; error?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const res = await this.rpc.command('set_auto_compaction', { enabled })
    if (res.success) await this.refreshState()
    return res.success ? { ok: true } : { ok: false, error: res.error }
  }

  async setCompactionConfig(compaction: {
    maxTokens?: number | null
    windowRatio?: number | null
    strategy?: 'classic' | 'fast'
    reinjectFiles?: boolean
    historySnapshot?: boolean
    idle?: boolean
  }): Promise<{ ok: boolean; error?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const res = await this.rpc.command('set_runtime_config', { compaction })
    if (res.success && compaction.idle !== undefined) await this.refreshState()
    return res.success ? { ok: true } : { ok: false, error: res.error }
  }

  // 长会话的缓存还没过期、又没备过摘要：这时关掉进程或换去别的会话，回来就要按原价重算整段上下文
  idleCompactionPending(): boolean {
    return this.idlePreparing !== null || (this.idlePending && this.conn === 'ready')
  }

  preparingIdleCompaction(): boolean {
    return this.idlePreparing !== null
  }

  prepareIdleCompaction(): Promise<void> {
    if (this.idlePreparing) return this.idlePreparing
    const rpc = this.rpc
    if (!rpc || !this.idlePending || this.stopping) return Promise.resolve()
    const work = rpc.command('prepare_idle_compaction', {}, { timeoutMs: IDLE_COMPACTION_TIMEOUT_MS })
      .then((res) => res.success, () => false)
      .then(async (ok) => {
        // 先清掉再推状态：宿主靠状态推送重算要不要保持唤醒
        this.idlePreparing = null
        this.idlePending = false
        if (ok && this.rpc === rpc) await this.refreshState()
        else if (this.state) this.push({ ch: 'state', payload: this.state })
      })
    this.idlePreparing = work
    return work
  }

  async setProviderConfig(provider: {
    diagnostics?: boolean
    parallelToolCalls?: boolean
    fastMode?: FastMode
    thinkingDisplay?: 'summarized' | 'updates'
    nativeWebSearch?: boolean
    cacheRetentionPolicy?: 'default' | 'auto'
  }): Promise<{ ok: boolean; error?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const rpc = this.rpc
    const res = await rpc.command('set_runtime_config', { provider })
    // Fork launches copy the parent's environment, not its live RPC configuration.
    if (res.success && provider.fastMode !== undefined && rpc.launchOptions.env) {
      rpc.launchOptions.env.PI_PROVIDER_FAST_MODE = fastModeEnv(provider.fastMode)
    }
    return res.success ? { ok: true } : { ok: false, error: res.error }
  }

  async setAutoRetry(enabled: boolean): Promise<{ ok: boolean; error?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const res = await this.rpc.command('set_auto_retry', { enabled })
    return res.success ? { ok: true } : { ok: false, error: res.error }
  }

  async setSteeringMode(mode: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const res = await this.rpc.command('set_steering_mode', { mode })
    if (res.success) await this.refreshState()
    return res.success ? { ok: true } : { ok: false, error: res.error }
  }

  async setFollowUpMode(mode: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const res = await this.rpc.command('set_follow_up_mode', { mode })
    if (res.success) await this.refreshState()
    return res.success ? { ok: true } : { ok: false, error: res.error }
  }

  async abortRetry(): Promise<{ ok: boolean; error?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    const res = await this.rpc.command('abort_retry')
    return res.success ? { ok: true } : { ok: false, error: res.error }
  }

  async cycleModel(): Promise<{ ok: boolean; error?: string; to?: string }> {
    return this.cycleModelBy(1)
  }

  async cycleModelBack(): Promise<{ ok: boolean; error?: string; to?: string }> {
    return this.cycleModelBy(-1)
  }

  private async cycleModelBy(dir: 1 | -1): Promise<{ ok: boolean; error?: string; to?: string }> {
    return this.enqueueCapabilityChange(() => this.cycleModelNow(dir))
  }

  private async nativeCycleLength(): Promise<number> {
    const models = await this.listModels()
    if (!this.nativeRuntime) return models.length
    const scoped = await this.nativeRuntime.getScopedModels()
    if (!scoped.scopedModels.length) return models.length
    const available = new Set(models.map(model => `${model.provider}/${model.id}`))
    return scoped.scopedModels.filter(item => available.has(item.key)).length
  }

  private async cycleModelNow(dir: 1 | -1): Promise<{ ok: boolean; error?: string; to?: string }> {
    if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
    if (this.executionActive() || this.rpc.hasCodexInstances) return this.cycleModelWhileRunning(dir)
    const current = this.sessionReadCurrent()
    const steps = dir === 1 ? 1 : (await this.nativeCycleLength()) - 1
    if (!current()) return { ok: false, error: GENERATION_MISMATCH_ERROR }
    if (steps < 1) return { ok: false, error: pick('只有一个可用模型', 'Only one model is available') }
    this.autoContinue.invalidate()
    let landed: { name?: string; id?: string } | undefined
    for (let i = 0; i < steps; i += 1) {
      const res = await this.requireRpc().command<{ model?: { name?: string; id?: string } } | null>('cycle_model')
      if (!current()) return { ok: false, error: GENERATION_MISMATCH_ERROR }
      if (!res.success) return { ok: false, error: res.error }
      if (!res.data?.model) return { ok: false, error: pick('只有一个可用模型', 'Only one model is available') }
      landed = res.data.model
    }
    await this.refreshStateWithThinkingLevels()
    await this.refreshStats()
    return { ok: true, to: landed?.name || landed?.id }
  }

  private async cycleModelWhileRunning(dir: 1 | -1): Promise<{ ok: boolean; error?: string; to?: string }> {
    const current = this.sessionReadCurrent()
    const models = await this.listModels()
    if (!current()) return { ok: false, error: GENERATION_MISMATCH_ERROR }
    const scoped = this.nativeRuntime ? (await this.nativeRuntime.getScopedModels()).scopedModels : []
    if (!current()) return { ok: false, error: GENERATION_MISMATCH_ERROR }
    const available = new Map(models.map(model => [`${model.provider}/${model.id}`, model]))
    const cycle = scoped.length
      ? scoped.flatMap(item => {
          const exact = available.get(item.key)
          return (exact ? [exact] : models.filter((m) => nativeModelLabel(modelKeyOf(m)!) === item.key))
            .map((model) => ({ model, thinkingLevel: item.thinkingLevel }))
        })
      : models.map(model => ({ model, thinkingLevel: undefined as string | undefined }))
    const index = cycle.findIndex(item => modelKeyOf(item.model) === modelKeyOf(this.state?.model))
    if (!cycle.length || (index !== -1 && cycle.length === 1)) return { ok: false, error: pick('只有一个可用模型', 'Only one model is available') }
    const next = cycle[index === -1 ? (dir === 1 ? 0 : cycle.length - 1) : (index + dir + cycle.length) % cycle.length]!
    this.autoContinue.invalidate()
    const res = await this.applyWhileRunning({ provider: next.model.provider, modelId: next.model.id, ...(next.thinkingLevel ? { thinkingLevel: next.thinkingLevel } : {}) })
    return res.ok ? { ok: true, to: next.model.name || next.model.id } : res
  }

  private async cycleThinkingWhileRunning(): Promise<{ ok: boolean; error?: string; to?: string }> {
    const state = this.state
    const levels = state?.availableThinkingLevels ?? []
    if (!state?.model?.reasoning || !levels.length) return { ok: false, error: pick('当前模型不支持思考', 'The current model does not support thinking') }
    const next = levels[(levels.indexOf(state.thinkingLevel) + 1) % levels.length]!
    this.autoContinue.invalidate()
    const res = await this.applyWhileRunning({ thinkingLevel: next })
    return res.ok ? { ok: true, to: next } : res
  }

  async cycleThinking(): Promise<{ ok: boolean; error?: string; to?: string }> {
    return this.enqueueCapabilityChange(async () => {
      if (!this.rpc) return { ok: false, error: pick('pi 尚未就绪', 'pi is not ready') }
      if (this.executionActive()) return this.cycleThinkingWhileRunning()
      const res = await this.rpc.command<{ level?: string } | null>('cycle_thinking_level')
      if (!res.success) return { ok: false, error: res.error }
      const level = res.data?.level
      if (!level) return { ok: false, error: pick('当前模型不支持思考', 'The current model does not support thinking') }
      this.autoContinue.invalidate()
      await this.refreshState()
      return { ok: true, to: level }
    })
  }

  async lastAssistantText(): Promise<string | null> {
    if (!this.rpc) return null
    const res = await this.rpc.command<{ text?: string | null }>('get_last_assistant_text')
    if (!res.success) return null
    return res.data?.text ?? null
  }

  async listCommands(): Promise<SlashCommand[]> {
    if (!this.rpc) return mergeCommandDescriptors([])
    try {
      const res = await this.rpc.command<{ commands?: unknown[] }>('get_commands')
      return mergeCommandDescriptors(res.success ? res.data?.commands : [])
    } catch {
      return mergeCommandDescriptors([])
    }
  }

  private async rawCommands(): Promise<RawSkillCommand[]> {
    if (!this.rpc) return []
    try {
      const res = await this.rpc.command<{ commands?: unknown[] }>('get_commands')
      return res.success ? ((res.data?.commands ?? []) as RawSkillCommand[]) : []
    } catch {
      return []
    }
  }

  get capabilityProjectId(): string | null {
    return this.capabilityOpts?.projectId ?? null
  }

  async runtimePackagePaths(): Promise<string[]> {
    const rpc = this.rpc
    const sessionFile = this.state?.sessionFile
    const current = (): boolean => this.rpc === rpc && this.state?.sessionFile === sessionFile
    const nativePaths = await this.nativeRuntime?.packageResourcePaths().catch(() => [])
    if (!current()) return []
    if (nativePaths) return nativePaths
    const paths = new Set<string>()
    for (const command of await this.rawCommands()) {
      if (typeof command.path === 'string' && command.path.trim()) paths.add(command.path.trim())
      if (typeof command.location === 'string' && command.location.trim()) paths.add(command.location.trim())
      if (command.sourceInfo && typeof command.sourceInfo === 'object') {
        const path = (command.sourceInfo as { path?: unknown }).path
        if (typeof path === 'string' && path.trim()) paths.add(path.trim())
      }
    }
    return current() ? [...paths] : []
  }

  flushLiveOutput(): void {
    this.stream.flushNow()
    this.stream.flushTools()
  }

  getStreamingMessage(): UIMessage | null {
    return this.acp.turn ? this.acp.turn.messages.at(-1) ?? null : this.items.streamingMessage()
  }

  async getMessages(opts: { includeStreaming?: boolean } = {}): Promise<UIMessage[]> {
    const list = this.messages
    if (!opts.includeStreaming) return list
    if (this.acp.turn) return [...list, ...this.acp.turn.messages]
    const live = this.items.streamingMessage()
    return live ? [...list, live] : list
  }

  async refreshState(): Promise<SessionState | null> {
    const rpc = this.rpc
    const generation = this.capabilityOpts?.runnerGeneration
    const sessionId = this.state?.sessionId
    try {
      const res = await rpc?.command('get_state')
      if (res?.success && !this.stopping && this.rpc === rpc && this.capabilityOpts?.runnerGeneration === generation && this.state?.sessionId === sessionId) this.setStateFrom(res.data as Record<string, unknown>)
    } catch {
    }
    return this.state
  }

  async refreshStats(opts: { expectGeneration?: number } = {}): Promise<SessionStats | null> {
    try {
      if (!generationMatches(opts.expectGeneration, this.capabilityOpts?.runnerGeneration)) return null
      const current = this.sessionReadCurrent()
      if (this.acp.connection) {
        const stats = this.acp.stats()
        this.push({ ch: 'stats', payload: stats })
        return stats
      }
      const res = await this.rpc?.command<SessionStats & { sessionId?: string }>('get_session_stats')
      if (res?.success && res.data) {
        if (!current() || this.acp.connection) return null
        if (res.data.sessionId && res.data.sessionId !== this.state?.sessionId) return null
        const stats = await this.withOverheadUsage(await this.withCompactedEstimate(this.statsForCurrentModel(res.data)))
        if (!current() || this.acp.connection) return null
        this.push({ ch: 'stats', payload: stats })
        return stats
      }
    } catch { }
    return null
  }

  private async maybeGenerateTitle(
    opts: { force?: boolean; candidate?: boolean; lockHeld?: boolean; sessionId?: string; prompt?: TitleSampleMessage } = {}
  ): Promise<string | null> {
    const st = this.state
    const rpc = this.rpc
    const titleLifecycle = this.titleLifecycle
    if (!st || !rpc || this.stopping || (opts.sessionId && st.sessionId !== opts.sessionId)) return null
    if (!opts.lockHeld && this.titleTried.has(st.sessionId)) return null
    const automatic = !opts.force && !opts.candidate
    if (automatic && st.sessionName) {
      await this.adoptExternalTitle(st.sessionId, st.sessionName)
      return null
    }

    const users: TitleSampleMessage[] = this.messages.filter(
      (m) => m.role === 'user' && (m.text.trim() || m.images?.length)
    )
    const titleModel = this.acp.connection?.sessionId === st.sessionId ? this.acp.connection.model : st.model
    const agy = titleModel?.provider === ANTIGRAVITY_PROVIDER
    if ((agy || !users.length) && opts.prompt && titleSampleText(opts.prompt)) users.push(opts.prompt)
    if (users.length === 0) return null

    const samples = titleSamples(users)
    const titleImages = titleSampleImages(users)

    if (!opts.lockHeld) this.titleTried.add(st.sessionId)
    const sessionId = st.sessionId

    const signal = this.titleAbort.signal
    try {
      const generated = await generateTitle({
        sessionId,
        samples,
        images: titleImages,
        cwd: this.cwd,
        piBin: this.piBin,
        ...(titleModel ? { model: `${titleModel.provider}/${titleModel.id}` } : {}),
        signal,
        extensions: this.providerExtensions,
        force: opts.force,
        allowManual: opts.candidate,
        persist: !opts.candidate,
        instructions: (await getSettings().catch(() => null))?.titleInstructions
      })
      if (agy && (signal.aborted || this.state?.sessionId !== sessionId || this.rpc !== rpc || this.stopping)) return null
      if (agy && automatic && await manualTitleOf(sessionId)) return null
      const res = generated ?? (opts.prompt && !this.stopping ? await fallbackTitle(sessionId, samples[0]) : null)
      if (!res?.title || this.stopping || this.rpc !== rpc || this.titleLifecycle !== titleLifecycle) return null

      if (opts.candidate) return res.title

      const stillSameSession = (): boolean => !this.stopping && this.rpc === rpc && this.titleLifecycle === titleLifecycle && this.state?.sessionId === sessionId
      if (stillSameSession() && automatic) {
        const fresh = await rpc.command('get_state').catch(() => null)
        const data = fresh?.success ? fresh.data as { sessionId?: unknown; sessionName?: unknown } | undefined : undefined
        if (data?.sessionId !== undefined && data.sessionId !== sessionId) return null
        const current = String(data?.sessionName ?? '').trim()
        if (current && current !== res.title) {
          if (stillSameSession()) await this.adoptExternalTitle(sessionId, current)
          return null
        }
      }
      if (stillSameSession() && this.lastTitle !== res.title) {
        this.lastTitle = res.title
        const ok = await rpc.command('set_session_name', { name: res.title })
        if (ok?.success && stillSameSession()) await this.refreshState()
      }
      if (this.stopping || this.rpc !== rpc || this.titleLifecycle !== titleLifecycle) return null
      this.push({ ch: 'session-title', payload: { sessionId, title: res.title } })
      return res.title
    } catch (e) {
      console.error('[agent] 标题生成失败：', e)
      return null
    } finally {
      if (!opts.lockHeld) this.titleTried.delete(sessionId)
    }
  }

  private async adoptExternalTitle(sessionId: string, name: string): Promise<void> {
    const trimmed = name.trim()
    if (!trimmed) return
    try {
      if ((await manualTitleOf(sessionId)) === trimmed) return
      if ((await cachedTitles())[sessionId] === trimmed) return
      await setManualTitle(sessionId, trimmed)
    } catch (e) {
      console.error('[agent] 记录外部标题失败：', e)
    }
  }

  getState(): SessionState | null {
    return this.state
  }

  holdsNotices(): boolean {
    return this.quotaExhausted
  }

  /** 运行器可能已经切到别的会话，对不上就不给，免得拿错图 */
  messagesOfSession(sessionId: string | undefined): readonly UIMessage[] | undefined {
    const own = this.state?.sessionId
    return !own || own === sessionId || sessionId?.startsWith('pending:') ? this.messages : undefined
  }

  forkSource(): SubagentForkSource | string {
    const rpc = this.rpc
    if (!rpc?.running) return '来源会话没有在运行，不能派 fork 子代理'
    const state = this.state
    if (!state?.sessionFile) return '来源会话还没有保存，不能派 fork 子代理'
    if (!state.model) return '来源会话没有选定模型，不能派 fork 子代理'
    const acp = this.acp.connection
    if (acp && state.model.provider === ANTIGRAVITY_PROVIDER) {
      const acpSessionId = acp.session?.acpSessionId || acp.acpSessionId
      if (!acpSessionId) return pick('Antigravity 会话还没有建立对话，不能派 fork 子代理', 'Start a conversation in this Antigravity session before forking a subagent.')
      const ctx = acp.session?.context
      const options = rpc.launchOptions
      return {
        cwd: options.cwd,
        piBin: options.piBin,
        args: [...(options.args ?? [])],
        env: Object.fromEntries(Object.entries(options.env ?? {}).filter(([key]) => key !== 'YAN_TOOL_TOKEN')),
        sessionFile: state.sessionFile,
        model: `${state.model.provider}/${state.model.id}`,
        thinkingLevel: state.thinkingLevel || undefined,
        contextTokens: ctx?.used,
        contextWindow: ctx?.size || undefined,
        antigravitySessionId: acpSessionId
      }
    }
    const usage = [...this.messages].reverse().find((msg) => msg.role === 'assistant' && hasUsageNumbers(msg.usage))?.usage
    const options = rpc.launchOptions
    return {
      cwd: options.cwd,
      piBin: options.piBin,
      args: [...(options.args ?? [])],
      env: Object.fromEntries(Object.entries(options.env ?? {}).filter(([key]) => key !== 'YAN_TOOL_TOKEN')),
      sessionFile: state.sessionFile,
      model: `${state.model.provider}/${state.model.id}`,
      thinkingLevel: state.thinkingLevel || undefined,
      contextTokens: usage ? usage.input + usage.cacheRead + usage.cacheWrite : undefined,
      contextWindow: state.model.contextWindow || undefined
    }
  }

  captureSessionMoveContinuation(): (afterHostStop?: boolean) => boolean {
    return captureMoveContinuation(() => ({
      sessionId: this.state?.sessionId,
      sessionFile: this.state?.sessionFile,
      generation: this.capabilityOpts?.runnerGeneration,
      version: this.autoContinue.version,
      failureVersion: this.sessionMoveFailureVersion,
      rpc: this.rpc,
      ready: this.conn === 'ready' && this.rpc?.running === true,
      stopped: this.stopping,
      idle: !this.agentRunning && !this.streaming && !this.bash && !this.state?.isCompacting &&
        this.ui.pending.size === 0 && this.queue.isEmpty()
    }))
  }

  nativeBootWitness(): McpNativeBootWitness | null {
    if (!this.nativeWitness) return null
    return {
      ...this.nativeWitness,
      generation: this.capabilityOpts?.runnerGeneration ?? this.nativeWitness.generation
    }
  }

  setRunnerGeneration(generation: number): void {
    if (this.capabilityOpts && Number.isSafeInteger(generation) && generation > 0) {
      const changed = this.capabilityOpts.runnerGeneration !== generation
      if (changed) {
        this.memory?.reset()
        this.releaseExecutionAdmission()
      }
      this.capabilityOpts.runnerGeneration = generation
      if (changed && this.rpc) this.activateApprovals?.(this.approvalOwner())
    }
  }

  approvalOwner(): ApprovalOwner {
    return { instanceId: this.rpcInstanceId, generation: this.capabilityOpts?.runnerGeneration ?? 1 }
  }

  private async withOverheadUsage(stats: SessionStats): Promise<SessionStats> {
    if (stats.overheadUsage) return stats
    const entries = await this.sessionEntriesLite().catch(() => null)
    if (!entries) return stats
    const sum: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    let found = false
    for (const e of entries) {
      if (e.type !== 'compaction' && e.type !== 'branch_summary' && e.type !== 'usage') continue
      const u = e.usage as Partial<Record<keyof TokenCounts, unknown>> | undefined
      if (!u) continue
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
        const v = u[key]
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
          sum[key] += v
          found = true
        }
      }
    }
    return found ? { ...stats, overheadUsage: sum } : stats
  }

  private async withCompactedEstimate(stats: SessionStats): Promise<SessionStats> {
    const usage = stats.contextUsage
    if (!usage || !needsCompactedEstimate(usage.tokens, this.compactionState.last)) return stats
    // 没压缩过但最后一条回复中止/出错的长会话同样是 null；消息不变时复用结果，避免每次刷新统计都拉全量 get_messages
    const key = `${this.state?.sessionId ?? ''}:${this.messages.length}:${this.compactedSummary?.length ?? -1}`
    let compactedEstimate = this.compactedEstimateCache?.key === key ? this.compactedEstimateCache.value : undefined
    if (this.compactedEstimateCache?.key !== key) {
      const res = await this.rpc?.command('get_messages').catch(() => null)
      compactedEstimate = compactedContextEstimate((res?.data as { messages?: unknown } | undefined)?.messages)
      if (res) this.compactedEstimateCache = { key, value: compactedEstimate }
    }
    return compactedEstimate === undefined ? stats : { ...stats, contextUsage: { ...usage, compactedEstimate } }
  }

  private statsForCurrentModel(stats: SessionStats): SessionStats {
    const modelKey = modelKeyOf(this.state?.model)
    let costEstimated = 0
    let costCatalog = 0
    let countedUntil: number | null = null
    for (const msg of this.messages) {
      if (msg.usage?.costEstimated) costEstimated += msg.usage.cost
      else if (msg.usage?.costCatalog) costCatalog += msg.usage.cost
      if (msg.role === 'assistant' && hasUsageNumbers(msg.usage) && typeof msg.timestamp === 'number') {
        countedUntil = Math.max(countedUntil ?? msg.timestamp, msg.timestamp)
      }
    }
    const priced = costEstimated > 0 || costCatalog > 0 ? { cost: (stats.cost ?? 0) + costEstimated, costEstimated: costEstimated + costCatalog } : {}
    if (!stats.contextUsage) return { ...stats, ...priced, countedUntil }
    return {
      ...stats,
      ...priced,
      countedUntil,
      contextUsage: {
        ...stats.contextUsage,
        ...(modelKey ? { modelKey } : {}),
        availability: typeof stats.contextUsage.tokens === 'number' ? 'known' : 'unknown',
        estimated: false
      }
    }
  }

  getPendingUiCount(): number {
    return this.ui.pending.size
  }

  async reloadMcpServers(options?: RunnerMcpSyncOptions): Promise<void> {
    this.nativeWitness = null
    this.nativeWitnessPending = null
    await this.mcp.syncChanged(options)
    this.acp.markMcpChanged('config')
  }

  processId(): number | undefined {
    return this.rpc?.pid
  }

  async stop(options: { keepDescendants?: boolean } = {}): Promise<void> {
    const stopDeadline = Date.now() + STOP_TOTAL_BUDGET_MS
    const stopRemaining = (): number => Math.max(0, stopDeadline - Date.now())
    if (this.acp.turn || this.acp.compacting) await settleWithin(this.abort(), stopRemaining())
    this.stopping = true
    await this.acp.close()
    this.releaseExecutionAdmission()
    this.autoContinue.invalidate()
    this.cancelApprovals?.(this.approvalOwner())
    this.retireApprovals?.(this.approvalOwner())
    const liveRpc = this.rpc
    if (liveRpc?.running && (this.agentRunning || this.state?.isStreaming || this.bash)) {
      if (this.turn.terminal === 'completed') this.turn.terminal = 'stopped'
      await liveRpc.command('abort', {}, { timeoutMs: Math.max(1, Math.min(STOP_ABORT_TIMEOUT_MS, stopRemaining())) }).catch(() => null)
      await liveRpc.command('abort_bash', {}, { timeoutMs: Math.max(1, Math.min(STOP_ABORT_BASH_TIMEOUT_MS, stopRemaining())) }).catch(() => null)
    }
    this.nativeRuntime?.dispose()
    this.nativeRuntime = null
    this.titleLifecycle += 1
    this.titleAbort.abort()
    this.titleAbort = new AbortController()
    this.cancelImages()
    this.backgroundBash.dispose()
    this.capabilityServer?.stop()
    this.capabilityServer = undefined
    this.yanCliEnv = undefined
    this.nativeWitness = null
    this.nativeWitnessPending = null
    const mcpClosing = this.mcp.close()
    this.stream.reset()
    this.bash = null
    this.ui.rejectPendingHostUi('会话已关闭，问题请求已取消')
    this.ui.discardPending()
    await settleWithin(mcpClosing, stopRemaining())
    await this.rpc?.close({ killTree: !options.keepDescendants })
    const runSink = this.runObserver
    const runCtx = this.runObserverContext()
    if (runSink && runCtx) runSink(runCtx, { type: 'stopped', by: 'host' })
    this.rpc = null
    await this.queue.flush()
    await this.turn.writeTail.catch(() => undefined)
    this.items.reset()
    this.queue.reset()
  }
}

export type { SlashCommand }
