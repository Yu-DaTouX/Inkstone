import { FORWARDED_MSG_PREFIX } from '../shared/host-notice-text'
import { pick, toModelText } from '../shared/ui-lang'
import { ANTIGRAVITY_PROVIDER } from '../shared/antigravity'
import { AntigravitySubagentRpc } from './antigravity-subagent-rpc'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { readFile, readdir, rm, stat } from 'node:fs/promises'
import { localizeSubagentImage, SubagentHistory, type SubagentHistoryRecord } from './subagent-history'
import { NO_IMAGE_INPUT_CODE, noImageInputError, type SubagentImage } from './subagent-images'
import { launchDigest, persistableForkLaunch, readSessionHeader, resolveResumeLaunch, restoreForkSource, sessionNeedsRelocation, subagentResumability, type ResumeLaunch, type ResumeMeta } from './subagent-resume'
import { isRestoredReadonly } from './restored-readonly'
import { pruneSubagentArchive, pruneSubagentOutputs } from './subagent-prune'
import { delimiter, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { PI_AGENT_DIR, YAN_DIR } from './paths'
import { checkSubagentMemory, subagentMemoryEstimate, subagentMemoryRoom, SUBAGENT_MEMORY_ERROR_CODE } from './subagent-memory'
import { reserveWorkspaceMutation, workspaceMutationInProgress } from './workspace-mutation'
import type { ClearedSubagentUsage, QuotaWindow, SubagentEndReason, SubagentPatch, SubagentRecovery, SubagentRun as SharedSubagentRun, SubagentStopResult, UIMessage } from '../shared/ipc'
import type { UIMessageImage } from '../shared/ui-message'
import { blockedQuotaWindows, decideQuotaResume, isQuotaWaitError, isRateLimitError, QUOTA_RESUME_POLL_MS } from '../shared/quota-resume'
import { subagentActiveMs, subagentQuotaProvider } from '../shared/subagent-run'
import { continuationPrompt, SUBAGENT_QUOTA_RESUME_PROMPT } from '../shared/continuation-prompt'
import { normalizeMessage, toUsage, type PiMessage } from './normalize'
import { SessionItemProjector } from './session-items/projector'
import { accumulateUsage, ingestUsageSnapshot, normalizeSubagentContextUsage, type SubagentUsageTotals, type UsageSnapshots } from '../shared/subagent-usage'
import {
  briefPrompt,
  parseSubagentBrief,
  summarizeSubagentRun,
  type SubagentBrief
} from '../shared/subagent-brief'
import { PiRpc, resolvePi } from './protocol'
import { CapabilityServer, type CapabilityCommandResult } from './capability-server'
import { BackgroundBashCommands } from './background-bash'
import { nativePiToolsSupported } from '../shared/agent-context'
import type { PiExtensionSkip } from '../shared/pi-extension-skip'
import { reapplyPiExtensionSkip, resolvePiExtensions } from './pi-extension-skip'
import { isTransientModelError, modelErrorNotice, modelErrorText } from '../shared/model-errors'
import { AUTH_BLIP_RETRY_MS, isAuthBlip, isAuthBlipRecoverable, providerOfModelLabel, providerUsesOAuth, waitAuthBlip } from './auth-blip'
import { logModelEvent, modelErrorLogFields } from './main-log'
import { diskFlush, writesSession } from './disk-flush'
import { isWriteTool, snapshotAfter, snapshotBefore, writePathOf } from './snapshots'
import { noteFileWritten } from './checkpoints'
import { beginWork, type WorkspaceWork } from './workspace-activity'
import { redactCredentialShapes, redactDiagnosticText } from '../shared/redact-diagnostic'
import { subagentPiArgs } from '../shared/subagent-pi-launch'
import { fastModeEnv, fastModeFromEnv, fastModeSupported, type FastMode } from '../shared/fast-mode'
import { THINKING_LEVELS } from '../shared/thinking-levels'
import { confirmRegisteredModel } from './subagents/registered-model'
import { workflowIdOfAnchor } from '../shared/workflows'
import { subagentEndedAbnormally } from '../shared/subagent-outcome'
import { forkPiArgs, forkPrompt, sideQuestionPrompt, writeForkSession, type SubagentForkSource } from './subagent-fork'
import { runArtifactPreview, type PreviewHtml } from './artifact-preview-command'
import { runArtifactExportImageCommand, runArtifactExportVideoCommand } from './agent-commands/artifact-export'
import type { CapabilityRunOptions } from './agent'
import { dangerReviewOf } from './agent-commands/danger-confirm'
import { AUTO_COMPACT_WINDOW_RATIO, DEFAULT_AUTO_COMPACT_TOKENS } from '../shared/context-limits'
import type { ModelReviewReceiptInput } from './approval-log'
import type { PermissionMode } from '../shared/approval'
import {
  applyPatch,
  cleanupWorkspace as removeWorkspace,
  collectDiff,
  outputBytesText,
  prepareWorkspace,
  preserveIgnoredOutputs,
  recoverWorktree,
  savedOutputsDir,
  verifyKeptWorktree,
  type PreparedWorkspace,
  type PreservedOutputs,
  type SkippedOutput
} from './subagent-isolation'

export type SubagentReviewResult = { ok: boolean; error?: string; warning?: string; cleanupPending?: boolean; outputs?: PreservedOutputs }
export interface SubagentDiscardOptions { dropOutputs?: boolean }
const MOVE_OVERFLOW = { moveOverflow: true }

// 只管手动派的子代理；工作流子代理不计入，由工作流名额闸按内存余量节流
const MAX_CONCURRENT = 24
const STALL_TIMEOUT_MS = 10 * 60 * 1000
const BACKGROUND_NOTICE_GRACE_MS = 15_000
const GRACE_MS = 75 * 1000
const TOOL_RUNNING_STALL_FACTOR = 6
const DIALOG_UI_METHODS = new Set(['select', 'confirm', 'input', 'editor'])
const PROGRESS_EVENTS = new Set(['agent_start', 'turn_start', 'turn_end', 'message_start', 'message_update', 'message_end',
  'tool_execution_start', 'tool_execution_update', 'tool_execution_end', 'compaction_start', 'compaction_end',
  'agent_end', 'auto_retry_start', 'auto_retry_end'])

function envMs(name: string): number | undefined {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : undefined
}
function limitsFor(brief: SubagentBrief): { totalMs?: number; idleMs: number; graceMs: number } {
  const total = envMs('YAN_SUBAGENT_TIMEOUT_MS') ?? (brief.timeoutMinutes ? brief.timeoutMinutes * 60_000 : undefined)
  return { totalMs: total, idleMs: envMs('YAN_SUBAGENT_IDLE_MS') ?? STALL_TIMEOUT_MS, graceMs: envMs('YAN_SUBAGENT_GRACE_MS') ?? GRACE_MS }
}

function spanText(ms: number): string {
  if (ms >= 60_000) return pick(`${Math.round(ms / 60_000)} 分钟`, `${Math.round(ms / 60_000)} min`)
  if (ms >= 1_000) return pick(`${Math.round(ms / 1000)} 秒`, `${Math.round(ms / 1000)} s`)
  return pick(`${ms} 毫秒`, `${ms} ms`)
}
const overtimeText = (ms: number): string => pick(`已超过设定的 ${spanText(ms)}，已告知主会话，继续运行`, `Past the ${spanText(ms)} limit; the main agent was told and it keeps running`)
const stallTimeoutText = (ms: number): string => pick(`停滞超时（超过 ${spanText(ms)}未收到模型输出或工具事件）`, `Stalled (no model output or tool events for over ${spanText(ms)})`)

function wrapUpMessage(text: string): string {
  return `【宿主提示】${text}。不要再调用任何工具，立刻用已有的资料交出结论：先说已确认的结论，再说明哪些部分没来得及核实。`
}
const MAX_TRANSCRIPT = 200
// pi 收下消息前要先压缩、切分图片
const IMAGE_PROMPT_TIMEOUT_MS = 60_000
const promptTimeout = (images: readonly SubagentImage[] | undefined): number => images?.length ? IMAGE_PROMPT_TIMEOUT_MS : 10_000
const imagePayload = (images: readonly SubagentImage[] | undefined): Record<string, unknown> =>
  images?.length ? { images: images.map(({ data, mimeType }) => ({ type: 'image', data, mimeType })) } : {}

function shownImages(images: readonly SubagentImage[]): UIMessageImage[] {
  return images.map(({ data, mimeType }) => {
    try { return { mimeType, data: '', url: localizeSubagentImage(mimeType, data) } } catch { return { mimeType, data: '' } }
  })
}
const MAX_FINISHED_IN_MEMORY = 200
const MIN_FINISHED_IN_MEMORY = 8
const MAX_FINISHED_TRANSCRIPT_CHARS = 4 * 1024 * 1024
const ABORT_TIMEOUT_MS = 5_000
const DAY_MS = 24 * 60 * 60 * 1000
const WORKTREE_KEEP_DAYS = 7

function worktreeKeepDays(): number {
  const value = Number(process.env.YAN_SUBAGENT_WORKTREE_KEEP_DAYS)
  return Number.isFinite(value) && value > 0 ? value : WORKTREE_KEEP_DAYS
}

const interruptedActivity = (): string => pick('应用退出时中断；可续派接着做', 'Interrupted when the app quit; send a message to resume it')
const keptWorktreeNote = (): string => pick('工作树已保留，可以继续派信息让它原地续接，也可以合并或放弃它的改动', 'Worktree kept. Send a message to resume it in place, or merge or discard its changes')

async function cleanupWorkspace(workspace: PreparedWorkspace): Promise<{ ok: boolean; errors: string[] }> {
  const result = await removeWorkspace(workspace)
  for (const error of result.errors) console.warn(`[subagent] ${error}`)
  return result
}
const DRAIN_CONCURRENCY = 4

const MAX_STDERR_LINES = 20
const MAX_STDERR_LINE_CHARS = 400

export function redactLocalDiagnostic(text: string, max = MAX_STDERR_LINE_CHARS): string | undefined {
  return redactDiagnosticText(redactCredentialShapes(text), max) ?? undefined
}

export function sanitizeStderrLine(line: string): string | undefined {
  return redactLocalDiagnostic(line, MAX_STDERR_LINE_CHARS)
}

export function describeProcessExit(
  info: { code?: number | null; signal?: string | null; spawnError?: string },
  stderrTail: readonly string[]
): string {
  const facts: string[] = []
  if (info.spawnError) {
    facts.push(pick(`无法启动 pi：${redactLocalDiagnostic(info.spawnError, 300) ?? info.spawnError}`, `Could not start pi: ${redactLocalDiagnostic(info.spawnError, 300) ?? info.spawnError}`))
  } else {
    const bits: string[] = []
    if (info.code !== undefined) bits.push(`code=${info.code ?? 'null'}`)
    if (info.signal !== undefined) bits.push(`signal=${info.signal ?? 'null'}`)
    if (bits.length) facts.push(pick(`pi 子进程提前退出（${bits.join('，')}）`, `pi subprocess exited early (${bits.join(', ')})`))
  }
  const tail = stderrTail.length ? pick(`；stderr：${stderrTail.join(' | ')}`, `; stderr: ${stderrTail.join(' | ')}`) : ''
  return `${facts.join('；') || pick('pi 子进程提前退出', 'pi subprocess exited early')}${tail}`
}
const STREAM_PUSH_MS = 33
const BACKGROUND_STREAM_PUSH_MS = 250
export interface SubagentRpc {
  readonly running: boolean
  on(event: string, listener: (...args: never[]) => void): unknown
  spawn(): void
  command(
    type: string,
    payload?: Record<string, unknown>,
    opts?: { timeoutMs?: number }
  ): Promise<{ success: boolean; error?: string; data?: unknown }>
  close(): Promise<void>
  hasBackgroundWork?(): boolean
}

interface QuotaRecovery {
  provider: string
  failedAccount: Promise<string | undefined>
}

export type SubagentRun = SharedSubagentRun

function supportsFastMode(label?: string): boolean {
  const [provider, id] = modelWithoutThinking(label ?? '').split('/')
  return fastModeSupported({ provider, id })
}

function forkFastModeError(): string {
  return pick('fork 子代理沿用来源会话的快速模式，不能传 --fast 或 --no-fast。', 'Fork subagents inherit fast mode; omit --fast and --no-fast.')
}

function fastModeError(model?: string): string {
  return pick(`模型 ${model ?? '未知'} 不支持快速模式，请去掉 --fast 或选择支持的模型。`, `Model ${model ?? 'unknown'} does not support fast mode; omit --fast or choose a supported model.`)
}

// 历史摘要按白名单重建 run；续接元数据保存进程开关，换模型后再判断是否生效。
function savedFastMode(record?: SubagentHistoryRecord): FastMode | undefined {
  const resume: (ResumeMeta & { fastMode?: FastMode }) | undefined = record?.resume
  return typeof resume?.fastMode === 'boolean' || resume?.fastMode === 'ultrafast' ? resume.fastMode : undefined
}

async function providerEnv(ctx: SubagentOptions, fork?: SubagentForkSource): Promise<Record<string, string>> {
  const env = fork ? {} : await ctx.providerProtocolEnv?.(ctx.parentSessionId) ?? {}
  // 普通子代理默认标准速度，须显式传 --fast 才开启；fork 子代理沿用父会话前缀速度以保缓存。
  const fastMode = fork ? fastModeFromEnv(fork.env?.PI_PROVIDER_FAST_MODE) : (ctx.fastMode ?? false)
  return { ...env, PI_PROVIDER_FAST_MODE: fastModeEnv(fastMode) }
}

interface Run extends SubagentRun {
  rpc: SubagentRpc
  archived?: boolean
  transcriptChars?: number
  antigravitySessionId?: string
  timer: NodeJS.Timeout
  pushTimer?: NodeJS.Timeout
  lastProgressAt: number
  activeSince: number
  activation: number
  resumed?: boolean
  baseUsage?: SubagentUsageTotals
  runningTools: Set<string>
  writeTargets?: Map<string, string>
  totalMs?: number
  idleMs: number
  graceMs: number
  settled: boolean
  retryAttempt?: number
  retryMaxAttempts?: number
  lastModelErrorText?: string
  quotaBounces?: number
  quotaAccount?: Promise<string | undefined>
  quotaRecovery?: QuotaRecovery
  overtimeNoticed?: boolean
  workspace: PreparedWorkspace
  outputsOverflow?: { skipped: string[]; skippedSizes?: SkippedOutput[] }
  finalizing?: Promise<void>
  settling?: Promise<void>
  worktreeDone?: boolean
  notified?: boolean
  reviewDecided?: boolean
  msgSeq: number
  streamingId?: string
  streamProjector?: SessionItemProjector
  resultKey?: string
  stopReason?: string
  usageSnapshots: UsageSnapshots
  queued?: QueuedMessage[]
  contextRevision?: number
  contextRefresh?: Promise<void>
  brief: SubagentBrief
  stderrTail: string[]
  forkSource?: SubagentForkSource
  parentSessionFile?: string
  userMessages: string[]
  pendingMessages: string[]
  launch?: ResumeLaunch
  exitInfo?: { code: number | null; signal: string | null; spawnError?: string }
  awaitingBackground?: boolean
  resumeRollback?: Pick<Run, 'isolation' | 'cwd' | 'workspace' | 'review' | 'resultPath' | 'diff' | 'worktreeNeedsReview' | 'worktreeDone' | 'savedOutputsPath' | 'outputsOverflow' | 'pendingOutputs' | 'status' | 'endReason' | 'endedAt' | 'stopReason' | 'activeMs' | 'activeSince'>
}

export interface SubagentApprovalOrigin { sessionId?: string; runId?: string; subagentId?: string }
const READ_ONLY_HOST_COMMANDS = ['search.query', 'search.fetch', 'search.docs']

export interface SubagentDangerAnswer { decision: 'allow' | 'deny' | 'no-answer' | 'timeout'; feedback?: string }

const NO_APPROVAL_ANSWER: SubagentDangerAnswer = { decision: 'no-answer' }

export function dangerConfirmSummary(answer: boolean | SubagentDangerAnswer | undefined): { allowed: boolean; decision: SubagentDangerAnswer['decision']; feedback?: string } {
  if (answer === undefined || typeof answer === 'boolean') return { allowed: answer === true, decision: answer === true ? 'allow' : answer === false ? 'deny' : 'no-answer' }
  return { allowed: answer.decision === 'allow', decision: answer.decision, ...(answer.decision === 'deny' && answer.feedback ? { feedback: answer.feedback } : {}) }
}

export function awaitApprovalAnswer(
  pending: Promise<boolean | SubagentDangerAnswer>,
  signals: readonly (AbortSignal | undefined)[]
): Promise<boolean | SubagentDangerAnswer> {
  const live = signals.filter((signal): signal is AbortSignal => !!signal)
  if (!live.length) return pending
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      for (const signal of live) signal.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      cleanup()
      resolve(NO_APPROVAL_ANSWER)
    }
    for (const signal of live) {
      if (signal.aborted) {
        onAbort()
        return
      }
    }
    for (const signal of live) signal.addEventListener('abort', onAbort, { once: true })
    pending.then(
      (answer) => {
        cleanup()
        resolve(answer)
      },
      (error) => {
        cleanup()
        reject(error)
      }
    )
  })
}

export interface SubagentContext {
  cwd: string
  launchSignal?: AbortSignal
  parentSessionId?: string
  parentSessionFile?: string
  parentRunId?: string
  parentGeneration?: number
  parentTaskId?: string
  parentMessageId?: string
  projectId?: string
  fastMode?: FastMode
  thinkingLevel?: string
  modelPinned?: boolean
  extensionSkip?: SubagentExtensionSkip
  memoryConfirmed?: boolean
  mcp?: boolean
  images?: readonly SubagentImage[]
}

export interface SubagentExtensionSkip {
  skip: PiExtensionSkip
  cwd: string
}

export type SubagentSendMode = 'steer' | 'followUp'
export type SubagentSendFrom = 'parent' | 'user'
interface QueuedMessage { text: string; images?: readonly SubagentImage[]; mode: SubagentSendMode; from: SubagentSendFrom }
export interface SubagentSendOptions { images?: readonly SubagentImage[]; fastMode?: boolean; parentSessionId?: string; from?: SubagentSendFrom; model?: string; thinkingLevel?: string; memoryConfirmed?: boolean; mcp?: boolean; isolation?: 'worktree' | 'shared-cwd' }
export interface SubagentSendResult { ok: boolean; error?: string; code?: string; run?: SubagentRun; delivery?: 'queued' | 'started' | 'resumed' }
export interface SubagentModelResult { ok: boolean; error?: string; run?: SubagentRun; applied?: 'live' | 'next-resume' }

export interface SubagentOptions {
  cwd: string
  freeMemory?: () => number
  mcp?: boolean
  launchSignal?: AbortSignal
  piBin?: string
  fastMode?: FastMode
  thinkingLevel?: string
  modelPinned?: boolean
  parentSessionId?: string
  parentSessionFile?: string
  parentRunId?: string
  parentGeneration?: number
  parentTaskId?: string
  parentMessageId?: string
  projectId?: string
  extensionSkip?: SubagentExtensionSkip
  archiveDir?: string
  previewHtml?: PreviewHtml
  exportVideo?: CapabilityRunOptions['exportVideo']
  exportImage?: CapabilityRunOptions['exportImage']
  confirmDanger?(
    params: Record<string, unknown>,
    cwd: string,
    origin?: SubagentApprovalOrigin,
    signal?: AbortSignal
  ): Promise<boolean | SubagentDangerAnswer>
  approveAntigravity?(request: { detail: string; title: string }, cwd: string, origin: SubagentApprovalOrigin, signal: AbortSignal): Promise<boolean>
  dangerPrefs?(): Promise<{ mode: PermissionMode; outsideWrites: boolean; allowRoots: string[]; sshHosts?: string[] | null }>
  recordDangerReview?(review: ModelReviewReceiptInput, origin?: SubagentApprovalOrigin): void
  resolveModelApi?(label: string, origin: { sessionId?: string; runId?: string }): Promise<string | undefined>
  pruneHistory?(): boolean | Promise<boolean>
  autoCompactTokens?(): number | Promise<number>
  providerProtocolEnv?(parentSessionId?: string): Record<string, string> | Promise<Record<string, string>>
  extensions?: string[]
  readOnlyExtension?: string
  runReadOnlyCommand?(command: string, params: Record<string, unknown>, cwd: string, signal?: AbortSignal, ownerId?: string): Promise<CapabilityCommandResult>
  appendSystemPrompt?: string
  quotaWatch?: SubagentQuotaWatch
  authBlipDelayMs?: number
  onChange: (run: SubagentRun, patch?: SubagentPatch) => void
  onPatch?: (payload: SubagentPatch) => void
  onRemove?: (id: string) => void
  onFinished?: (run: SubagentRun, activation: number) => void
  /** 派它的会话和同时派出去的都停了，项目文件不会再动 */
  onWorkEnd?: (cwd: string, sessionId: string) => void
  onRecovered?: (run: SubagentRun) => void
  onOvertime?: (run: SubagentRun, minutes: number) => void
  onEvent?: (runId: string, evt: Record<string, unknown>, run: SubagentRun) => void
  createRpc?: (opts: { cwd: string; piBin?: string; args: string[]; protocolEnv: Record<string, string> }) => SubagentRpc
  resolveExtensions?: typeof resolvePiExtensions
  prepare?: (rootCwd: string, id: string, isolation: 'worktree' | 'controlled-cwd' | 'shared-cwd') => Promise<PreparedWorkspace>
}

export interface SubagentQuotaWatch {
  activeAccount?(provider: string): Promise<string | undefined>
  switchAccount?(run: SubagentRun, failedKey?: string): Promise<string | { slot: string; label: string } | null>
  check(model: string): Promise<{ windows: QuotaWindow[]; accounts: number } | null>
  waiting(run: SubagentRun): void
}

const QUOTA_BOUNCE_LIMIT = 3
export const QUOTA_SWITCH_AFTER_MS = 15 * 60_000
export const QUOTA_GIVE_UP_AFTER_MS = 30 * 60_000
const ignoredOnlyNote = () => pick('子 Agent只写了被 .gitignore 忽略的文件', 'Subagent only wrote files ignored by .gitignore')
const pathList = (paths: readonly string[]): string => `${paths.slice(0, 5).join(pick('、', ', '))}${paths.length > 5 ? pick(' 等', ', …') : ''}`
const nestedOutputsNote = (saved: { nested?: string[]; path?: string }) => pick(`子模块或内嵌仓库里的改动没法放进补丁，不会随合并进项目${saved.path ? `，已另存到 ${saved.path}` : ''}：${pathList(saved.nested ?? [])}`, `Changes inside submodules or embedded repositories cannot go into the patch and are not merged into the project${saved.path ? `; saved to ${saved.path}` : ''}: ${pathList(saved.nested ?? [])}`)
const sizeList = (sizes: readonly SkippedOutput[]): string => `${sizes.slice(0, 5).map((item) => pick(`${item.path}（约 ${outputBytesText(item.bytes)}${item.partial ? ' 以上' : ''}）`, `${item.path} (about ${outputBytesText(item.bytes)}${item.partial ? '+' : ''})`)).join(pick('、', ', '))}${sizes.length > 5 ? pick(' 等', ' and more') : ''}`
const skippedSizesOf = (saved: { skipped?: string[]; skippedSizes?: SkippedOutput[] }): SkippedOutput[] => saved.skippedSizes ?? (saved.skipped ?? []).map((path) => ({ path, bytes: 0, partial: true }))
const skippedOutputsNote = (saved: { skipped?: string[]; skippedSizes?: SkippedOutput[] }, tree = '') =>
  pick(`被忽略的产物超出 200MB 另存上限，又没能整体搬到另存目录（多半跨盘或文件被占用）：${sizeList(skippedSizesOf(saved))}；工作树已保留，没有删除：${tree}`, `Ignored outputs exceeded the 200MB save limit and could not be moved to the saved-outputs folder (usually another drive or files in use): ${sizeList(skippedSizesOf(saved))}. The worktree was kept, not deleted: ${tree}`)
const overflowMergeWarning = (tree = '') => pick(`补丁已合并；被忽略的产物超出另存上限又没能搬走，工作树已保留：${tree}。闲置超期后会再试搬走并清理；也可以挪走需要的产物后再次 merge，只清理工作树（不会重复应用补丁）`, `The patch is merged; ignored outputs exceeded the save limit and could not be moved, so the worktree was kept: ${tree}. Idle cleanup will retry later; or move the outputs you need and merge again to clean up the worktree only (the patch is not applied twice)`)
const overflowDiscardError = (id: string, tree: string, saved: { skipped?: string[]; skippedSizes?: SkippedOutput[] }) => pick(`被忽略的产物超出另存上限又没能搬走，工作树已保留，改动仍未放弃：${tree}。没另存的：${sizeList(skippedSizesOf(saved))}。${confirmDropHint(id)}`, `Ignored outputs exceeded the save limit and could not be moved; the worktree was kept and the changes were not discarded: ${tree}. Not saved: ${sizeList(skippedSizesOf(saved))}. ${confirmDropHint(id)}`)
const overflowMergedDiscardError = (id: string, tree: string, saved: { skipped?: string[]; skippedSizes?: SkippedOutput[] }) => pick(`补丁早已合并；被忽略的产物超出另存上限又没能搬走，工作树已保留：${tree}。没另存的：${sizeList(skippedSizesOf(saved))}。${confirmDropHint(id)}；确认后只清理工作树，状态仍是已合并`, `The patch was already merged; ignored outputs exceeded the save limit and could not be moved, so the worktree was kept: ${tree}. Not saved: ${sizeList(skippedSizesOf(saved))}. ${confirmDropHint(id)} It then only cleans up the worktree and the state stays merged`)
const confirmDropHint = (id: string) => pick(`先把这些路径和大小告诉用户，得到用户明确同意丢弃这些产物后，才用 yan subagent discard --id ${id} --drop-outputs；用户只说「放弃改动」不算同意丢弃产物，不要自行加这个参数`, `Tell the user these paths and sizes first; only after the user explicitly agrees to drop these outputs, run yan subagent discard --id ${id} --drop-outputs. A plain "discard the changes" is not consent to drop the outputs, so do not add this flag on your own.`)
const strandedOutputsNote = (saved: { moved?: string[]; path?: string }) => saved.moved?.length ? pick(`这些产物已移到另存目录、没能搬回工作树，续派时工作树里找不到它们，要用时到 ${saved.path ?? ''} 取：${saved.moved.slice(0, 5).join('、')}`, `These outputs were moved to the saved-outputs folder and could not be moved back, so a resumed subagent will not find them in the worktree; get them from ${saved.path ?? ''}: ${saved.moved.slice(0, 5).join(', ')}`) : undefined
const KEPT_NOTE_MARKS = ['又没能整体搬到另存目录', '又没能搬到另存目录', '没能搬回工作树', 'could not be moved to the saved-outputs folder', 'could not be moved back']
function withoutKeptNotes(error: string | undefined): string | undefined {
  if (!error) return error
  const marks = KEPT_NOTE_MARKS
  const lines = error.split(String.fromCharCode(10)).filter((line) => line && !marks.some((mark) => line.includes(mark)))
  return lines.length ? lines.join(String.fromCharCode(10)) : undefined
}
const droppedOutputsNote = (saved: { skipped?: string[]; skippedSizes?: SkippedOutput[] }) => pick(`按确认丢弃了没另存的被忽略产物：${sizeList(skippedSizesOf(saved))}`, `Unsaved ignored outputs were dropped as confirmed: ${sizeList(skippedSizesOf(saved))}`)
const mergedNoCleanupNote = () => pick('补丁早已合并，无需再次清理工作树', 'The patch was already merged. No further worktree cleanup is needed.')
const mergedDiscardNote = () => pick('补丁早已合并，这次只清理了工作树，状态仍是已合并', 'The patch was already merged; only the worktree was cleaned up and the state stays merged')

function withNote(error: string | undefined, note: string): string {
  const lines = (error ?? '').split(String.fromCharCode(10)).filter(Boolean)
  return lines.includes(note) ? lines.join(String.fromCharCode(10)) : [...lines, note].join(String.fromCharCode(10))
}

export interface SubagentHostCommands {
  onlyCommands: string[]
  handle(command: string, params: Record<string, unknown>, cwd: string, signal?: AbortSignal, ownerId?: string): Promise<CapabilityCommandResult | undefined>
}

export function subagentHostCommands(opts: {
  readOnlyHost?: SubagentOptions['runReadOnlyCommand']
  previewHtml?: PreviewHtml
  exportVideo?: CapabilityRunOptions['exportVideo']
  exportImage?: CapabilityRunOptions['exportImage']
}): SubagentHostCommands {
  const onlyCommands = [
    'danger.confirm',
    'danger.prefs',
    'danger.review',
    ...(opts.readOnlyHost ? READ_ONLY_HOST_COMMANDS : []),
    ...(opts.previewHtml ? ['artifact.preview'] : []),
    ...(opts.exportVideo ? ['artifact.exportVideo'] : []),
    ...(opts.exportImage ? ['artifact.exportImage'] : [])
  ]
  return {
    onlyCommands,
    handle: async (command, params, cwd, signal, ownerId) => {
      if (opts.readOnlyHost && READ_ONLY_HOST_COMMANDS.includes(command)) return opts.readOnlyHost(command, params, cwd, signal, ownerId)
      if (command === 'artifact.preview') return runArtifactPreview(opts.previewHtml, params.path, cwd, params.at)
      if (command === 'artifact.exportVideo') return runArtifactExportVideoCommand(cwd, opts.exportVideo, params, signal)
      if (command === 'artifact.exportImage') return runArtifactExportImageCommand(cwd, opts.exportImage, params)
      return undefined
    }
  }
}

function mergeCleanupPending(run: Run): string {
  const detail = run.error ?? run.workspace.worktreePath ?? ''
  return pick(`补丁已合并，但工作树没能清理，可再次 merge 只重试清理（不会重复应用补丁）：${detail}`, `The patch is merged, but the worktree could not be cleaned up; merge again retries the cleanup only (the patch is not applied twice): ${detail}`)
}

function workspaceBusy(): { ok: false; error: string } {
  return { ok: false, error: pick('这个文件夹正在回退代码，稍后再合并', 'This folder is restoring a checkpoint; merge again shortly') }
}

async function applyPatchExclusive(cwd: string, patchPath: string, owner: string): ReturnType<typeof applyPatch> {
  const release = reserveWorkspaceMutation(cwd)
  if (!release) return workspaceBusy()
  // 合进来的改动算派它出去的那个会话的，别算到正在跑的别的会话头上
  const work = beginWork(owner, cwd, true)
  try {
    return await applyPatch(cwd, patchPath)
  } finally {
    work.end()
    release()
  }
}

export class SubagentController {
  private runs = new Map<string, Run>()
  private readonly working = new Map<string, WorkspaceWork>()
  private authBlipRuns = new Set<number>()
  private pushedTranscript = new Map<string, { length: number; firstId: string; lastId: string; lastText: string; lastThinking: string }>()
  private watched = new Set<string>()
  private preparing = new Map<symbol, number>()
  private workflowPreparing = new Set<symbol>()
  private launchGeneration = 0
  private pendingLaunches = new Set<Promise<void>>()
  private resuming = new Map<string, { cancelled: boolean }>()
  private reviewing = new Set<string>()
  private retiring = new Set<string>()
  private staleOwners = new Set<string>()
  // 仅本次进程亲历的清理可以转正，不能用重启后复用的运行标识认领旧账。
  private pendingCleared = new Map<string, { runId: string; generation: number }>()
  private activationSeq = 0
  private stoppingAll?: Promise<void>
  private opts: SubagentOptions
  private history: SubagentHistory

  constructor(opts: SubagentOptions) {
    this.opts = opts
    this.history = new SubagentHistory(opts.archiveDir ?? join(YAN_DIR, 'subagents'))
  }

  async loadHistory(): Promise<void> {
    await this.history.load()
    for (const { run } of this.history.list()) if (run.parentSessionId?.startsWith('pending:')) this.staleOwners.add(run.id)
    if (isRestoredReadonly()) return
    await this.recoverInterruptedWorktrees()
    void this.pruneIdleWorktrees().then(() => this.pruneArchive())
  }

  parentOwns(id: string, sessionId: string | undefined): boolean {
    return !!sessionId && !this.staleOwners.has(id) && this.get(id)?.parentSessionId === sessionId
  }

  async pruneIdleWorktrees(options: { now?: number; keepDays?: number } = {}): Promise<string[]> {
    const now = options.now ?? Date.now()
    const maxIdleMs = (options.keepDays ?? worktreeKeepDays()) * DAY_MS
    const retired: string[] = []
    for (const record of this.history.list()) {
      const { run } = record
      if (run.isolation !== 'worktree' || (run.review !== 'pending' && run.review !== 'conflict' && run.review !== 'merged')) continue
      if (run.review !== 'merged' && (run.worktreeNeedsReview || subagentEndedAbnormally(run))) continue
      if (now - Math.max(run.endedAt ?? 0, run.startedAt) <= maxIdleMs) continue
      if (this.runs.has(run.id) || this.resuming.has(run.id) || this.reviewing.has(run.id) || this.stoppingAll) continue
      const workspace = keptWorktreeOf(record)
      if (!workspace) continue
      this.reviewing.add(run.id)
      this.retiring.add(run.id)
      let settle: () => void = () => {}
      const task = new Promise<void>((resolve) => { settle = resolve })
      this.pendingLaunches.add(task)
      try {
        if (await this.retireWorktree(run.id, workspace, maxIdleMs, now)) retired.push(run.id)
      } catch (error) {
        console.warn('[subagent] 清理闲置工作树失败', run.id, error)
      } finally {
        this.reviewing.delete(run.id)
        this.retiring.delete(run.id)
        this.pendingLaunches.delete(task)
        settle()
      }
    }
    return retired
  }

  private async keepIdleWorktree(record: SubagentHistoryRecord, note: string): Promise<false> {
    const current = this.history.get(record.run.id)
    if (current !== record || this.runs.has(record.run.id)) return false
    const lines = (record.run.error ?? '').split(String.fromCharCode(10)).filter(Boolean)
    const added = note.split(String.fromCharCode(10)).filter((line) => line && !lines.includes(line))
    if (!added.length) return false
    const next: SubagentRun = { ...record.run, error: [...lines, ...added].join(String.fromCharCode(10)) }
    await this.history.save(next, record.rootCwd)
    const updated = this.history.get(record.run.id)
    if (updated) this.opts.onChange(this.historic(updated))
    console.warn('[subagent] 闲置工作树没有自动清理', record.run.id, note)
    return false
  }

  private async retireWorktree(id: string, workspace: PreparedWorkspace, maxIdleMs: number, now: number): Promise<boolean> {
    const record = this.history.get(id)
    if (!record || this.runs.has(id) || (record.run.review !== 'pending' && record.run.review !== 'conflict' && record.run.review !== 'merged')) return false
    const merged = record.run.review === 'merged'
    const untrusted = await verifyKeptWorktree(id, workspace)
    if (untrusted) return this.keepIdleWorktree(record, idleKeptNote(untrusted))
    await this.history.assertReadable(id)
    const archiveDir = this.opts.archiveDir ?? join(YAN_DIR, 'subagents')
    const previous = record.run.diff
    const exitPatch = previous?.patchPath
    const exitPatchStat = exitPatch ? await stat(exitPatch).catch(() => null) : null
    const baselineFresh = previous ? merged || (previous.files === 0 ? !exitPatch : !!exitPatchStat && exitPatchStat.mtimeMs >= (record.run.endedAt ?? 0) - 1000) : false
    const freshName = `${id}-idle-${new Date(now).toISOString().replace(/\D/g, '').slice(0, 14)}`
    const collected = await collectDiff(workspace, archiveDir, id, { patchName: freshName })
    const dropFresh = async (): Promise<void> => { if (collected.patchPath) await rm(collected.patchPath, { force: true }).catch(() => undefined) }
    if (collected.summary.files > 0 && !collected.patchPath) return this.keepIdleWorktree(record, idleKeptNote(pick('改动没能存成补丁', 'Changes could not be saved as a patch')))
    if (collected.summary.skippedLinkCount) {
      await dropFresh()
      return this.keepIdleWorktree(record, idleKeptNote(pick(`工作树里有 ${collected.summary.skippedLinkCount} 个联接或目录链接（${(collected.summary.skippedLinks ?? []).slice(0, 5).join(', ')}）`, `The worktree has ${collected.summary.skippedLinkCount} junction(s) or directory link(s) (${(collected.summary.skippedLinks ?? []).slice(0, 5).join(', ')})`)))
    }
    const oldRemoved = exitPatchStat && exitPatch ? countRemovedFiles(await readFile(exitPatch, 'utf8').catch(() => '')) : 0
    const moreRemoved = !!previous && ((collected.removedFiles ?? 0) > oldRemoved || collected.summary.deletions > previous.deletions)
    if (moreRemoved) {
      await dropFresh()
      return this.keepIdleWorktree(record, idleKeptNote(pick(`工作树里的删除比上次保存的补丁多（删除文件 ${oldRemoved} → ${collected.removedFiles ?? 0}，删除行 ${previous?.deletions ?? 0} → ${collected.summary.deletions}），可能被系统清理过临时文件`, `The worktree has more deletions than the last saved patch (deleted files ${oldRemoved} → ${collected.removedFiles ?? 0}, deleted lines ${previous?.deletions ?? 0} → ${collected.summary.deletions}); temporary files may have been cleaned up by the system`)))
    }
    let patchPath = collected.patchPath
    let diff: SubagentRun['diff'] & object = collected.summary
    if (baselineFresh && previous) {
      const same = previous.files === collected.summary.files && previous.additions === collected.summary.additions && previous.deletions === collected.summary.deletions &&
        previous.paths.join(String.fromCharCode(0)) === collected.summary.paths.join(String.fromCharCode(0))
      await dropFresh()
      if (!same) return this.keepIdleWorktree(record, idleKeptNote(pick('工作树在上次结束后又有改动，与保存的补丁不一致', 'The worktree changed after its last run and no longer matches the saved patch')))
      patchPath = exitPatch
      diff = previous
    }
    const saved = await preserveIgnoredOutputs(workspace, archiveDir, id, undefined, MOVE_OVERFLOW)
    if (!saved.ok) return this.keepIdleWorktree(record, idleKeptNote(pick(`被忽略的产物没能另存：${saved.error}`, `Ignored outputs could not be saved: ${saved.error}`)))
    if (saved.skipped?.length) return this.keepIdleWorktree(record, [idleKeptNote(pick(`被忽略的产物超出另存上限又没能搬到另存目录（${sizeList(skippedSizesOf(saved))}）`, `Ignored outputs exceeded the save limit and could not be moved to the saved-outputs folder (${sizeList(skippedSizesOf(saved))})`)), strandedOutputsNote(saved)].filter(Boolean).join(String.fromCharCode(10)))
    if (saved.links?.length) return this.keepIdleWorktree(record, idleKeptNote(pick(`被忽略的产物里有穿过链接的路径，没有另存（${saved.links.slice(0, 5).join(', ')}）`, `Some ignored outputs pass through links and were not saved (${saved.links.slice(0, 5).join(', ')})`)))
    if (this.stoppingAll || this.runs.has(id) || this.history.get(id) !== record) return false
    const cleaned = await removeWorkspace(workspace)
    const days = Math.round(maxIdleMs / DAY_MS * 10) / 10
    const notes = [cleaned.ok ? withoutKeptNotes(record.run.error) : record.run.error, ...outputNotes(saved), ...(cleaned.ok ? [] : cleaned.errors)].filter(Boolean)
    if (cleaned.ok) this.afterMove(saved)
    const next: SubagentRun = {
      ...record.run,
      review: cleaned.ok && !merged ? 'archived' : record.run.review,
      diff: patchPath ? { ...diff, patchPath } : diff,
      resultPath: cleaned.ok ? patchPath ?? saved.path ?? workspace.worktreePath : workspace.worktreePath,
      ...(saved.path ? { savedOutputsPath: saved.path } : {}),
      latestActivity: cleaned.ok
        ? merged
          ? pick(`合并后保留的工作树闲置超过 ${days} 天，已清理`, `The worktree kept after merging was idle for over ${days} days and has been removed`)
          : pick(`闲置超过 ${days} 天无人处置，工作树已清理；改动已存成补丁，仍可合并`, `Idle for over ${days} days without being handled; worktree removed, changes kept as a patch that can still be merged`)
        : record.run.latestActivity,
      ...(notes.length ? { error: notes.join(String.fromCharCode(10)) } : {})
    }
    if (cleaned.ok) delete next.pendingOutputs
    await this.history.save(next, record.rootCwd, { patchPath, resume: { ...record.resume, workspace: cleaned.ok ? undefined : workspace } })
    const updated = this.history.get(id)
    if (updated) this.opts.onChange(this.historic(updated))
    return cleaned.ok
  }

  private async recoverInterruptedWorktrees(): Promise<void> {
    const archiveDir = this.opts.archiveDir ?? join(YAN_DIR, 'subagents')
    for (const record of this.history.list()) {
      const { run } = record
      if (run.isolation !== 'worktree' || run.status !== 'cancelled' || run.endReason !== 'interrupted' || ((run.review ?? 'none') !== 'none' && !((run.review === 'pending' || run.review === 'conflict') && !run.diff)) || run.diff?.patchPath || this.runs.has(run.id)) continue
      try {
        const workspace = record.resume?.workspace ?? await recoverWorktree(run.cwd, record.rootCwd)
        if (!workspace?.worktreePath || !existsSync(workspace.worktreePath)) continue
        const untrusted = await verifyKeptWorktree(run.id, workspace)
        if (untrusted) {
          console.warn('[subagent] interrupted worktree failed verification; diff not collected', run.id, untrusted)
          continue
        }
        const collected = await collectDiff(workspace, archiveDir, run.id, { patchName: `${run.id}-recovered-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}` }).catch((error: unknown) => {
          console.warn('[subagent] Could not collect changes from interrupted run; worktree kept', run.id, error)
          return undefined
        })
        const next: SubagentRun = {
          ...run,
          worktreeNeedsReview: true,
          review: collected ? 'pending' : 'conflict',
          diff: collected?.summary,
          resultPath: workspace.worktreePath,
          ...(collected?.ignoredOutputs?.length ? { pendingOutputs: { path: savedOutputsDir(archiveDir, run.id), files: collected.ignoredOutputs } } : {}),
          latestActivity: `${interruptedActivity()}${pick('；', '; ')}${keptWorktreeNote()}`
        }
        await this.history.save(next, record.rootCwd, { patchPath: collected?.patchPath, resume: { ...record.resume, workspace } })
        const saved = this.history.get(run.id)
        if (saved) {
          try {
            this.opts.onRecovered?.(this.historic(saved))
          } catch {
          }
        }
      } catch (error) {
        console.warn('[subagent] 恢复中断的 worktree 子代理失败', run.id, error)
      }
    }
  }

  private async pruneArchive(): Promise<void> {
    try {
      if (this.opts.pruneHistory && !(await this.opts.pruneHistory())) return
      const dir = this.opts.archiveDir ?? join(YAN_DIR, 'subagents')
      const removed = await pruneSubagentArchive(dir, { liveIds: new Set(this.runs.keys()), protect: (id) => this.pendingCleared.has(id) || this.outputsInUse(id) })
      if (removed.length) await this.history.forget(removed)
      await this.pruneOutputs({ gated: true })
    } catch (error) {
      console.warn('[subagent] 清理旧子代理记录失败', error)
    }
  }

  async pruneOutputs(options: { now?: number; gated?: boolean } = {}): Promise<string[]> {
    try {
      if (!options.gated && this.opts.pruneHistory && !(await this.opts.pruneHistory())) return []
      const dir = this.opts.archiveDir ?? join(YAN_DIR, 'subagents')
      const { removed } = await pruneSubagentOutputs(dir, { protect: (id) => this.outputsInUse(id), ...(options.now !== undefined ? { now: options.now } : {}) })
      return removed
    } catch (error) {
      console.warn('[subagent] pruning saved outputs failed', error)
      return []
    }
  }

  busyIds(): ReadonlySet<string> {
    return new Set([...this.runs.keys(), ...this.resuming.keys(), ...this.reviewing, ...this.retiring])
  }

  private outputsInUse(id: string): boolean {
    if (this.runs.has(id) || this.resuming.has(id) || this.reviewing.has(id) || this.retiring.has(id)) return true
    const record = this.history.get(id)
    if (!record) return false
    return record.run.review === 'pending' || record.run.review === 'conflict' || !!keptWorktreeOf(record)
  }

  private afterMove(saved: PreservedOutputs | undefined): void {
    if (saved?.ok && saved.moved?.length) void this.pruneOutputs()
  }

  setContext(context: SubagentContext): void {
    const { cwd, parentSessionId, parentSessionFile, parentRunId, parentGeneration, parentTaskId, parentMessageId, projectId } = context
    this.opts = { ...this.opts, cwd, parentSessionId, parentSessionFile, parentRunId, parentGeneration, parentTaskId, parentMessageId, projectId }
  }

  adoptParentSession(input: {
    parentRunId: string
    parentGeneration?: number
    fromSessionId: string
    toSessionId: string
    onClearedAdopted?: () => void
  }): SubagentRun[] {
    const { parentRunId, parentGeneration, fromSessionId, toSessionId } = input
    if (!parentRunId || !fromSessionId || !toSessionId) return []
    if (parentGeneration === undefined) return []
    if (fromSessionId !== `pending:${parentRunId}`) return []
    if (fromSessionId === toSessionId || toSessionId.startsWith('pending:')) return []
    const changed: SubagentRun[] = []
    for (const run of this.runs.values()) {
      if (run.parentRunId !== parentRunId) continue
      if (run.parentGeneration !== parentGeneration) continue
      if (run.parentSessionId !== fromSessionId) continue
      run.parentSessionId = toSessionId
      this.emit(run)
      void this.writeMetadata(run)
      changed.push(this.snapshot(run))
    }
    let adopted = false
    for (const [id, owner] of this.pendingCleared) {
      if (owner.runId !== parentRunId || owner.generation !== parentGeneration) continue
      this.pendingCleared.delete(id)
      void this.history.adoptHidden(id, fromSessionId, toSessionId).catch(error => console.warn('[subagent] adopt hidden', error))
      adopted = true
    }
    if (adopted) input.onClearedAdopted?.()
    return changed
  }

  private snapshot(run: Run): SubagentRun {
    return {
      id: run.id,
      task: run.task,
      ...(run.images?.length ? { images: run.images } : {}),
      ...(run.followUp ? { followUp: run.followUp } : {}),
      ...(run.userMessages.length ? { userMessages: [...run.userMessages] } : {}),
      ...(run.pendingMessages.length && (run.status === 'starting' || run.status === 'running') ? { pendingMessages: [...run.pendingMessages] } : {}),
      ...(run.quotaWait ? { quotaWait: run.quotaWait } : {}),
      ...(run.worktreeNeedsReview ? { worktreeNeedsReview: true } : {}),
      cwd: run.cwd,
      parentSessionId: run.parentSessionId,
      parentRunId: run.parentRunId,
      parentGeneration: run.parentGeneration,
      parentTaskId: run.parentTaskId,
      parentMessageId: run.parentMessageId,
      ...(run.parentMessageIds?.length ? { parentMessageIds: run.parentMessageIds } : {}),
      ...(run.anchoredAt ? { anchoredAt: run.anchoredAt } : {}),
      projectId: run.projectId,
      isolation: run.isolation,
      ...(run.fork ? { fork: true } : {}),
      ...(run.forkSource?.sideQuestion ? { sideQuestion: true } : {}),
      resultPath: run.resultPath,
      ...(run.savedOutputsPath ? { savedOutputsPath: run.savedOutputsPath } : {}),
      ...(run.pendingOutputs ? { pendingOutputs: run.pendingOutputs } : {}),
      model: run.model,
      ...(run.modelPinned ? { modelPinned: true } : {}),
      ...(run.mcp ? { mcp: true } : {}),
      thinkingLevel: run.thinkingLevel,
      fastMode: supportsFastMode(run.model) ? run.fastMode ?? false : false,
      contextUsage: run.contextUsage,
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      activeSince: run.activeSince,
      ...(run.activeMs ? { activeMs: run.activeMs } : {}),
      endReason: run.endReason,
      ...(run.launchFailed ? { launchFailed: true } : {}),
      dismissedAt: run.dismissedAt,
      toolCalls: run.toolCalls,
      wrapUp: run.wrapUp,
      recovery: run.recovery,
      latestActivity: run.latestActivity,
      progressWarning: run.progressWarning,
      transcript: run.transcript,
      diff: run.diff,
      review: run.review,
      error: run.error,
      usage: run.usage,
      brief: run.brief,
      result: this.resultFor(run),
      resumable: subagentResumability({
        status: run.status, isolation: run.isolation, review: run.review, fork: run.fork, launchFailed: run.launchFailed,
        model: run.model, live: true, worktreeAlive: worktreeAlive(run), mergedCleanupPending: run.review === 'merged' && !run.worktreeDone && !!run.workspace.worktreePath && existsSync(run.workspace.worktreePath), forkLaunchSaved: !!run.forkSource, antigravitySessionSaved: !!antigravitySessionOf(run)
      })
    }
  }

  /** 直接在项目里改文件的子代理，改的算派它出去的那个会话的 */
  private trackWork(run: Run): void {
    const working = run.isolation === 'shared-cwd' && (run.status === 'running' || run.status === 'starting')
    const work = this.working.get(run.id)
    if (working && !work) this.working.set(run.id, beginWork(run.parentSessionId ?? run.id, run.cwd, true))
    if (working || !work) return
    this.working.delete(run.id)
    if (work.end(run.parentSessionId) && run.parentSessionId) this.opts.onWorkEnd?.(run.cwd, run.parentSessionId)
  }

  private emit(run: Run): void {
    clearTimeout(run.pushTimer)
    run.pushTimer = undefined
    if (this.runs.get(run.id) !== run) return
    this.trackWork(run)
    try {
      const snapshot = this.snapshot(run)
      const live = run.status === 'running' || run.status === 'starting'
      const patch = live && this.opts.onPatch ? this.deltaFor(run, snapshot) : null
      this.opts.onChange(snapshot, patch ?? undefined)
    } catch (error) {
      console.warn('[subagent] 推送子代理状态失败', error)
    }
    this.rememberPushedTranscript(run)
  }

  private resultFor(run: Run): NonNullable<SubagentRun['result']> {
    const result = this.resultOf(run)
    return run.status === 'running' || run.status === 'starting' ? { ...result, fullText: '' } : result
  }

  private resultOf(run: Run): NonNullable<SubagentRun['result']> {
    const last = run.transcript[run.transcript.length - 1]
    const key = [
      run.transcript.length,
      last?.id ?? '',
      last?.text.length ?? 0,
      last?.toolCalls?.length ?? 0,
      run.diff?.files ?? 0,
      run.diff?.patchPath ?? '',
      run.resultPath ?? '',
      run.error ?? ''
    ].join('|')
    if (run.resultKey !== key || !run.result) {
      run.resultKey = key
      run.result = summarizeSubagentRun(
        {
          transcript: run.transcript,
          diffPaths: run.diff?.paths,
          resultPath: run.resultPath,
          error: run.error,
          status: run.status
        },
        run.endedAt ?? run.startedAt
      )
    }
    return run.result
  }

  private rememberPushedTranscript(run: Run): void {
    const transcript = run.transcript
    if (!transcript.length) {
      this.pushedTranscript.delete(run.id)
      return
    }
    const last = transcript[transcript.length - 1]
    this.pushedTranscript.set(run.id, {
      length: transcript.length,
      firstId: transcript[0].id,
      lastId: last.id,
      lastText: last.text ?? '',
      lastThinking: last.thinking ?? ''
    })
  }

  private deltaFor(run: Run, snapshot: SubagentRun): SubagentPatch | null {
    const previous = this.pushedTranscript.get(run.id)
    const transcript = run.transcript
    const sameBase =
      previous !== undefined &&
      previous.length > 0 &&
      previous.length <= transcript.length &&
      transcript[0]?.id === previous.firstId &&
      transcript[previous.length - 1]?.id === previous.lastId
    if (!sameBase) return null
    const transcriptFrom = previous.length - 1
    const changed = transcript.slice(transcriptFrom)
    const base = changed[0]
    const text = base.text ?? ''
    const thinking = base.thinking ?? ''
    const textFrom = previous.lastText && text.startsWith(previous.lastText) ? previous.lastText.length : undefined
    const thinkingFrom = previous.lastThinking && thinking.startsWith(previous.lastThinking) ? previous.lastThinking.length : undefined
    if (textFrom !== undefined || thinkingFrom !== undefined) {
      changed[0] = {
        ...base,
        ...(textFrom !== undefined ? { text: text.slice(textFrom) } : {}),
        ...(thinkingFrom !== undefined ? { thinking: thinking.slice(thinkingFrom) } : {})
      }
    }
    return {
      id: run.id,
      run: { ...snapshot, transcript: changed },
      transcriptFrom,
      ...(textFrom !== undefined ? { textFrom } : {}),
      ...(thinkingFrom !== undefined ? { thinkingFrom } : {})
    }
  }

  private emitDelta(run: Run): void {
    const onPatch = this.opts.onPatch
    const patch = onPatch ? this.deltaFor(run, this.snapshot(run)) : null
    if (!patch || !onPatch) {
      this.emit(run)
      return
    }
    clearTimeout(run.pushTimer)
    run.pushTimer = undefined
    try {
      onPatch(patch)
    } catch (error) {
      console.warn('[subagent] 推送子代理增量失败', error)
      return
    }
    this.rememberPushedTranscript(run)
  }

  private emitStream(run: Run): void {
    if (run.pushTimer) return
    run.pushTimer = setTimeout(() => {
      run.pushTimer = undefined
      if (this.runs.get(run.id) === run) this.emitDelta(run)
    }, this.watched.has(run.id) ? STREAM_PUSH_MS : BACKGROUND_STREAM_PUSH_MS)
  }

  watch(ids: readonly string[]): void {
    const next = new Set(ids)
    const added = [...next].filter((id) => !this.watched.has(id))
    this.watched = next
    for (const id of added) {
      const run = this.runs.get(id)
      if (run?.pushTimer) this.emitDelta(run)
    }
  }

  hasActiveWriter(cwd: string): boolean {
    const root = resolve(cwd)
    for (const run of this.runs.values()) {
      if (run.isolation === 'shared-cwd' && (run.status === 'starting' || run.status === 'running') && resolve(run.workspace?.rootCwd ?? run.cwd) === root) return true
    }
    return false
  }

  list(): SubagentRun[] {
    const historical = this.history.list().filter(({ run }) => !this.runs.has(run.id)).map((record) => this.historic(record))
    return [...historical, ...[...this.runs.values()].map((r) => this.snapshot(r))].sort((a, b) => a.startedAt - b.startedAt)
  }

  clearedUsage(): ClearedSubagentUsage[] {
    return this.history.clearedUsage(this.runs)
  }

  get(id: string): SubagentRun | undefined {
    const run = this.runs.get(id)
    if (run) return this.snapshot(run)
    const record = this.history.get(id)
    return record ? this.historic(record) : undefined
  }

  async getFull(id: string): Promise<SubagentRun | undefined> {
    const run = this.runs.get(id)
    if (run) return this.snapshot(run)
    const record = await this.history.full(id)
    const resumed = this.runs.get(id)
    if (resumed) return this.snapshot(resumed)
    return record ? this.historic(record) : undefined
  }

  private emitHistoric(run: SubagentRun): void {
    const record = this.history.get(run.id)
    this.opts.onChange(record ? this.historic(record) : run)
  }

  private historic(record: SubagentHistoryRecord): SubagentRun {
    const { run } = record
    const userMessages = run.userMessages?.length
      ? run.userMessages
      : record.resume?.userMessages?.length
        ? record.resume.userMessages
        : undefined
    const { pendingMessages: _pending, ...clean } = run
    const fastMode = savedFastMode(record)
    return {
      ...clean,
      ...(fastMode !== undefined ? { fastMode: supportsFastMode(run.model) ? fastMode : false } : {}),
      ...(userMessages ? { userMessages } : {}),
      resumable: subagentResumability({
        status: run.status, isolation: run.isolation, review: run.review, fork: run.fork, launchFailed: run.launchFailed,
        model: run.model, live: false, worktreeAlive: (run.review === 'pending' || run.review === 'conflict') && !!keptWorktreeOf(record), mergedCleanupPending: run.review === 'merged' && !!keptWorktreeOf(record), forkLaunchSaved: !!record.resume?.forkLaunch, antigravitySessionSaved: !!record.resume?.antigravitySessionId
      })
    }
  }

  hasActiveParentRun(sessionId: string | undefined, runId: string): boolean {
    const matches = (run: { parentSessionId?: string; parentRunId?: string }): boolean =>
      (!!sessionId && run.parentSessionId === sessionId) || run.parentRunId === runId
    for (const run of this.runs.values()) {
      if ((run.status === 'starting' || run.status === 'running' || !run.notified) && matches(run)) return true
    }
    for (const [id, ticket] of this.resuming) {
      if (ticket.cancelled) continue
      const run = this.runs.get(id) ?? this.history.get(id)?.run
      if (run && matches(run)) return true
    }
    return false
  }

  runningSiblings(input: { parentSessionId?: string; parentRunId?: string }): number {
    const { parentSessionId, parentRunId } = input
    if (!parentSessionId && !parentRunId) return 0
    let count = 0
    for (const run of this.runs.values()) {
      if (run.status !== 'running' && run.status !== 'starting') continue
      if ((!!parentSessionId && run.parentSessionId === parentSessionId) || (!!parentRunId && run.parentRunId === parentRunId)) count += 1
    }
    return count
  }

  get runningCount(): number {
    const live = [...this.runs.values()].filter((r) => r.status === 'running' || r.status === 'starting').length
    return live + this.preparing.size
  }

  private get manualRunningCount(): number {
    const live = [...this.runs.values()].filter((r) => (r.status === 'running' || r.status === 'starting') && workflowIdOfAnchor(r.parentMessageId) === null).length
    return live + [...this.preparing.keys()].filter((key) => !this.workflowPreparing.has(key)).length
  }

  private get unallocated(): number[] {
    const estimates = [...this.preparing.values()]
    for (const run of this.runs.values()) {
      if (run.status === 'starting') estimates.push(subagentMemoryEstimate(run.mcp || run.fork))
    }
    return estimates
  }

  private reservePreparing(mcp: boolean, workflow = false): () => void {
    const key = Symbol()
    this.preparing.set(key, subagentMemoryEstimate(mcp))
    if (workflow) this.workflowPreparing.add(key)
    return () => {
      this.preparing.delete(key)
      this.workflowPreparing.delete(key)
    }
  }

  private memoryError(confirmed: boolean | undefined, mcp: boolean): string | null {
    return checkSubagentMemory(this.unallocated, confirmed, this.opts.freeMemory, mcp)
  }

  memoryRoom(): ReturnType<typeof subagentMemoryRoom> {
    return subagentMemoryRoom(this.unallocated, this.opts.freeMemory)
  }

  async clearFinished(ids?: readonly string[]): Promise<void> {
    const only = ids ? new Set(ids) : null
    for (const run of [...this.runs.values()]) {
      if (only && !only.has(run.id)) continue
      if (run.status === 'running' || run.status === 'starting') continue
      if (run.settling) { try { await run.settling } catch { } }
      if (run.finalizing) { try { await run.finalizing } catch { } }
    }
    for (const run of this.list()) {
      if (only && !only.has(run.id)) continue
      if (run.status === 'running' || run.status === 'starting' || this.resuming.has(run.id)) continue
      if (run.review === 'pending' || run.review === 'conflict') continue
      const live = this.runs.get(run.id)
      if (live && (!live.reviewDecided || !live.worktreeDone)) continue
      const rootCwd = live?.workspace.rootCwd ?? this.history.get(run.id)?.rootCwd ?? run.cwd
      const activation = live?.activation
      await this.history.hide(run, rootCwd)
      const current = this.runs.get(run.id)
      if (current !== live || this.resuming.has(run.id) || (live && (live.status === 'running' || live.status === 'starting' || live.activation !== activation))) {
        await this.history.unhide(current ? this.snapshot(current) : run, rootCwd).catch((error: unknown) => console.warn('[subagent] 恢复子代理记录失败', error))
        continue
      }
      if (live?.parentRunId && live.parentGeneration !== undefined && run.parentSessionId === 'pending:' + live.parentRunId) {
        if (live.parentSessionId && live.parentSessionId !== run.parentSessionId) {
          void this.history.adoptHidden(run.id, run.parentSessionId, live.parentSessionId).catch(error => console.warn('[subagent] adopt hidden', error))
        } else {
          this.pendingCleared.set(run.id, { runId: live.parentRunId, generation: live.parentGeneration })
        }
      }
      clearTimeout(live?.pushTimer)
      this.runs.delete(run.id)
      this.pushedTranscript.delete(run.id)
      this.opts.onRemove?.(run.id)
    }
  }

  async dismiss(id: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const live = this.runs.get(id)
      if (live?.settling) await live.settling
      if (live?.finalizing) await live.finalizing
      const entry = this.history.get(id)
      const run = this.runs.get(id)
      const snapshot = run ? this.snapshot(run) : entry?.run
      if (!snapshot) return { ok: false, error: pick('找不到这个子 Agent', 'Subagent not found') }
      if (snapshot.status !== 'error') return { ok: false, error: pick('只能对已失败的子 Agent选择不再处理', 'Only failed subagents can be dismissed') }
      if (snapshot.review === 'pending' || snapshot.review === 'conflict' || (run && !run.reviewDecided)) {
        return { ok: false, error: pick('请先审阅并合并或明确放弃该子 Agent的改动', 'Review and merge or discard this subagent\'s changes first') }
      }
      if (typeof snapshot.dismissedAt === 'number' && Number.isFinite(snapshot.dismissedAt)) return { ok: true }
      const activation = run?.activation
      const next = { ...snapshot, dismissedAt: Date.now() }
      await this.history.save(next, run?.workspace.rootCwd ?? entry?.rootCwd ?? snapshot.cwd, {
        ...(run ? { limits: { totalMs: run.totalMs, stallTimeoutMs: run.idleMs, graceMs: run.graceMs } } : {}),
        patchPath: snapshot.diff?.patchPath
      })
      if (this.runs.get(id) !== run || run?.activation !== activation) return { ok: true }
      if (run) {
        run.dismissedAt = next.dismissedAt
        this.emit(run)
      } else {
        const saved = this.history.get(id)?.run
        if (saved) this.opts.onChange(saved)
      }
      return { ok: true }
    } catch (error) {
      return { ok: false, error: pick(`未能保存处理标记：${error instanceof Error ? error.message : String(error)}`, `Could not save the dismissal: ${error instanceof Error ? error.message : String(error)}`) }
    }
  }

  async start(
    task: string,
    model?: string,
    isolation: 'worktree' | 'controlled-cwd' | 'shared-cwd' = 'shared-cwd',
    briefInput?: unknown,
    fork?: SubagentForkSource,
    context?: SubagentContext
  ): Promise<{ ok: boolean; error?: string; code?: string; run?: SubagentRun }> {
    if (fork && isolation !== 'shared-cwd') return { ok: false, error: pick('fork 子 Agent只能在当前目录运行', 'Fork subagents can only run in the current folder') }
    if (this.stoppingAll) return { ok: false, error: pick('子 Agent正在停止清理，请稍后重试', 'Subagents are being stopped; try again shortly') }
    const text = task.trim()
    if (!text) return { ok: false, error: pick('任务描述为空', 'Task is empty') }
    const fromWorkflow = workflowIdOfAnchor(context?.parentMessageId) !== null
    if (!fromWorkflow && this.manualRunningCount >= MAX_CONCURRENT) {
      return { ok: false, error: pick(`同时最多运行 ${MAX_CONCURRENT} 个子 Agent（当前 ${this.manualRunningCount} 个），先等一个结束或停掉它`, `At most ${MAX_CONCURRENT} subagents can run at once (${this.manualRunningCount} running); wait for one to finish or stop it`) }
    }
    // 原图只用来发第一条消息；留在 ctx 里会被派发闭包引用到子代理结束
    const { images, ...from } = context ?? {}
    const ctx: SubagentOptions = { ...this.opts, ...from }
    if (fork && ctx.fastMode !== undefined) return { ok: false, error: forkFastModeError() }
    if (ctx.fastMode && model?.includes('/') && !supportsFastMode(model)) return { ok: false, error: fastModeError(model) }
    const mcp = !!(fork || ctx.mcp)
    const memoryError = this.memoryError(context?.memoryConfirmed, mcp)
    if (memoryError) return { ok: false, error: memoryError, code: SUBAGENT_MEMORY_ERROR_CODE }
    const parsed = parseSubagentBrief(briefInput, text)
    if (!parsed.ok) return { ok: false, error: parsed.error }

    const generation = this.launchGeneration
    const releasePreparing = this.reservePreparing(mcp, fromWorkflow)
    let settleLaunch: () => void = () => {}
    const pendingLaunch = new Promise<void>((resolve) => { settleLaunch = () => resolve() })
    this.pendingLaunches.add(pendingLaunch)
    try {
      return await this.launch(ctx, text, fork?.model ?? model, isolation, parsed.brief, releasePreparing, generation, fork, images)
    } finally {
      releasePreparing()
      this.pendingLaunches.delete(pendingLaunch)
      settleLaunch()
    }
  }

  private async launch(
    ctx: SubagentOptions,
    text: string,
    model: string | undefined,
    isolation: 'worktree' | 'controlled-cwd' | 'shared-cwd',
    brief: SubagentBrief,
    releasePreparing: () => void,
    generation: number,
    fork?: SubagentForkSource,
    images?: readonly SubagentImage[]
  ): Promise<{ ok: boolean; error?: string; code?: string; run?: SubagentRun }> {
    const id = `sub-${randomBytes(4).toString('hex')}`
    const invalidated = (): boolean => generation !== this.launchGeneration || ctx.launchSignal?.aborted === true
    let workspace: PreparedWorkspace
    try {
      const prepare = ctx.prepare ?? prepareWorkspace
      workspace = await prepare(ctx.cwd, id, isolation)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (invalidated()) {
      await cleanupWorkspace(workspace)
      return { ok: false, error: pick('子 Agent在启动期间已停止', 'Subagent stopped during startup') }
    }

    let rpc: SubagentRpc
    let protocolEnv: Record<string, string>
    try {
      protocolEnv = await providerEnv(ctx, fork)
      rpc = await this.createRpc(ctx, protocolEnv, workspace.cwd, model, isolation, id, undefined, fork)
    } catch (error) {
      await cleanupWorkspace(workspace)
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (invalidated()) {
      try { await rpc.close() } catch { }
      await cleanupWorkspace(workspace)
      return { ok: false, error: pick('子 Agent在启动期间已停止', 'Subagent stopped during startup') }
    }

    const run: Run = {
      id,
      task: text,
      ...(images?.length ? { images: shownImages(images) } : {}),
      cwd: workspace.cwd,
      parentSessionId: ctx.parentSessionId,
      parentRunId: ctx.parentRunId,
      parentGeneration: ctx.parentGeneration,
      parentTaskId: ctx.parentTaskId,
      parentMessageId: ctx.parentMessageId,
      projectId: ctx.projectId,
      isolation: workspace.isolation,
      ...(fork ? { fork: true, forkSource: fork } : {}),
      parentSessionFile: fork ? (fork.parentSessionFile ?? fork.sessionFile) : ctx.parentSessionFile,
      userMessages: [],
      pendingMessages: [],
      launch: { appendSystemPrompt: ctx.appendSystemPrompt, extensions: ctx.extensions, readOnlyExtension: ctx.readOnlyExtension },
      model,
      fastMode: fastModeFromEnv(protocolEnv.PI_PROVIDER_FAST_MODE),
      ...(ctx.modelPinned ? { modelPinned: true } : {}),
      ...(ctx.mcp && !fork ? { mcp: true } : {}),
      status: 'starting',
      startedAt: Date.now(),
      activeSince: Date.now(),
      activation: ++this.activationSeq,
      latestActivity: pick('启动中…', 'Starting…'),
      transcript: [],
      review: 'none',
      usageSnapshots: {},
      brief,
      stderrTail: [],
      rpc,
      workspace,
      settled: false,
      msgSeq: 0,
      toolCalls: 0,
      lastProgressAt: Date.now(),
      runningTools: new Set(),
      ...limitsFor(brief),
      timer: setTimeout(() => undefined, 0)
    }
    clearTimeout(run.timer)
    this.armWatch(run)
    this.wireRpc(run, rpc)

    this.runs.set(id, run)
    releasePreparing()
    const activation = run.activation
    const current = () => this.runs.get(id) === run && run.rpc === rpc && run.activation === activation
    await this.writeMetadata(run)
    if (!current()) return this.startupAbort(run)
    this.emit(run)

    try {
      if (!current() || run.status !== 'starting') return this.startupAbort(run)
      rpc.spawn()
      const ready = await this.waitReady(rpc, 20_000)
      if (!current() || run.status !== 'starting') return this.startupAbort(run)
      if (!ready.ok) {
        await this.fail(id, pick('子 Agent启动超时', 'Subagent startup timed out'), 'startup')
        return { ok: false, error: this.runs.get(id)?.error ?? pick('子 Agent启动超时', 'Subagent startup timed out') }
      }
      if (model && ready.model && modelMismatch(model, ready.model)) {
        const message = pick(`指定的模型 ${model} 没有生效（pi 实际使用 ${ready.model}），请核对模型名与登录状态后重试，不要改用其他模型`, `Model ${model} was not applied (pi used ${ready.model}); check the model name and sign-in, then retry without switching models`)
        await this.fail(id, message, 'startup')
        return { ok: false, error: message }
      }
      if (model && ready.model) {
        const expectedApi = await ctx.resolveModelApi?.(ready.model, { sessionId: ctx.parentSessionId, runId: ctx.parentRunId })
        if (!current() || run.status !== 'starting') return this.startupAbort(run)
        const selectionError = await confirmRegisteredModel(rpc, ready.model, { readOnly: isolation === 'controlled-cwd', expectedApi })
        if (!current() || run.status !== 'starting') return this.startupAbort(run)
        if (selectionError) {
          await this.fail(id, selectionError, 'startup')
          return { ok: false, error: selectionError }
        }
      }
      if (ready.model) run.model = ready.model
      if (images?.length && ready.blind) {
        const error = noImageInputError(run.model)
        await this.fail(id, error, 'startup')
        return { ok: false, error, code: NO_IMAGE_INPUT_CODE }
      }
      if (ctx.fastMode && !supportsFastMode(run.model)) {
        const error = fastModeError(run.model)
        await this.fail(id, error, 'startup')
        return { ok: false, error }
      }
      if (ready.thinkingLevel) run.thinkingLevel = ready.thinkingLevel
      run.status = 'running'
      run.latestActivity = pick('已启动', 'Started')
      await this.writeMetadata(run)
      if (!current() || run.status !== 'running') return this.startupAbort(run)
      if (invalidated()) { await this.fail(id, pick('派发已取消', 'Delegation was cancelled'), 'startup'); return this.startupAbort(run) }
      this.emit(run)

      this.noteQuotaAccount(run)
      const res = await rpc.command('prompt', { message: fork?.sideQuestion ? sideQuestionPrompt(text) : fork ? forkPrompt(briefPrompt(brief, text)) : briefPrompt(brief, text), ...imagePayload(images) }, images?.length ? { timeoutMs: IMAGE_PROMPT_TIMEOUT_MS } : undefined)
      if (!current() || this.runs.get(id)?.status === 'cancelled') return this.startupAbort(run)
      if (!res.success) {
        await this.fail(id, res.error ?? pick('启动任务失败', 'Could not start the task'))
        return { ok: false, error: res.error ?? pick('启动任务失败', 'Could not start the task') }
      }
      return { ok: true, run: this.snapshot(run) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!current()) return this.startupAbort(run)
      const realReason = run.status === 'error' && run.endReason === 'exited' ? run.error : undefined
      if (!realReason) await this.fail(id, message)
      return { ok: false, error: realReason ?? message }
    }
  }

  private wireRpc(run: Run, rpc: SubagentRpc): void {
    const current = (): boolean => run.rpc === rpc
    rpc.on('event', (evt: Record<string, unknown>) => { if (current()) this.handleEvent(run, evt) })
    rpc.on('stderr', (line: string) => {
      if (!current()) return
      const safe = sanitizeStderrLine(line)
      if (!safe) return
      run.stderrTail.push(safe)
      if (run.stderrTail.length > MAX_STDERR_LINES) run.stderrTail.shift()
    })
    rpc.on('spawn-error', (err: Error) => {
      if (!current()) return
      const raw = err instanceof Error ? err.message : String(err)
      run.exitInfo = { code: null, signal: null, spawnError: redactLocalDiagnostic(raw, 300) ?? pick('未知启动错误', 'Unknown startup error') }
      this.handleProcessGone(run)
    })
    rpc.on('exit', (code: number | null, signal: string | null) => {
      if (!current()) return
      run.exitInfo = { ...(run.exitInfo ?? {}), code, signal }
      this.handleProcessGone(run)
    })
  }

  private sessionDir(id: string): string {
    return join(this.opts.archiveDir ?? join(YAN_DIR, 'subagents'), 'sessions', id)
  }

  private async createRpc(
    ctx: SubagentOptions,
    protocolEnv: Record<string, string>,
    cwd: string,
    model: string | undefined,
    isolation: 'worktree' | 'controlled-cwd' | 'shared-cwd',
    id: string,
    sessionFile?: string,
    fork?: SubagentForkSource,
    antigravitySessionId?: string,
    relocateSession?: boolean,
    grantWriteTools?: boolean
  ): Promise<SubagentRpc> {
    if (model?.startsWith(`${ANTIGRAVITY_PROVIDER}/`)) {
      // 续接时 antigravitySessionId 是子代理自己的会话，fork 来源只剩旁问等标记，不能再按「非 Antigravity 来源」拒绝
      const forkSessionId = !antigravitySessionId ? fork?.antigravitySessionId : undefined
      if (sessionFile || (fork && !antigravitySessionId && !forkSessionId)) {
        throw new Error(pick('Antigravity 子代理不能续接 Pi 会话，也不能从非 Antigravity 会话 fork。', 'Antigravity subagents cannot resume a Pi session or fork from a non-Antigravity session.'))
      }
      // 旁问的禁工具扩展只对 pi 生效；Antigravity 改用规划档并拒绝所有审批，避免旁问改文件或跑命令
      const sideQuestion = fork?.sideQuestion === true
      return new AntigravitySubagentRpc(
        cwd,
        model.slice(ANTIGRAVITY_PROVIDER.length + 1),
        (request, signal) => sideQuestion ? Promise.resolve(false) : ctx.approveAntigravity?.(request, cwd, { sessionId: ctx.parentSessionId, runId: ctx.parentRunId, subagentId: id }, signal) ?? Promise.resolve(false),
        {
          thinkingLevel: ctx.thinkingLevel,
          readOnly: isolation === 'controlled-cwd' || sideQuestion,
          ...(antigravitySessionId ? { resumeSessionId: antigravitySessionId } : {}),
          ...(forkSessionId ? { forkSessionId } : {})
        }
      )
    }
    if (fork) return this.createForkRpc(ctx, protocolEnv, id, fork, sessionFile)
    let version: string | undefined
    try { const probe = resolvePi({ override: ctx.piBin }); if (probe.home) version = JSON.parse(readFileSync(join(probe.home, 'package.json'), 'utf8')).version } catch { }
    const baseArgs = subagentPiArgs({ sessionDir: join(ctx.archiveDir ?? join(YAN_DIR, 'subagents'), 'sessions', id), sessionFile, relocateSession, native: nativePiToolsSupported(version), readOnly: isolation === 'controlled-cwd', model: model ?? process.env.YAN_TEST_MODEL, systemPrompt: ctx.appendSystemPrompt, extensions: ctx.extensions, readOnlyExtension: ctx.readOnlyExtension, thinkingLevel: ctx.thinkingLevel, mcp: ctx.mcp, grantWriteTools })
    const skip = ctx.extensionSkip
    const args = skip && !baseArgs.includes('--no-extensions')
      ? reapplyPiExtensionSkip({ args: baseArgs, skip: skip.skip, resolved: await (ctx.resolveExtensions ?? resolvePiExtensions)({ cwd, piBin: ctx.piBin }), sourceCwd: skip.cwd, targetCwd: cwd })
      : baseArgs
    if (ctx.createRpc) return ctx.createRpc({ cwd, piBin: ctx.piBin, args, protocolEnv })
    const rawCap = ctx.autoCompactTokens ? await ctx.autoCompactTokens() : DEFAULT_AUTO_COMPACT_TOKENS
    const compactionCap = typeof rawCap === 'number' && Number.isFinite(rawCap) && rawCap > 0 ? Math.floor(rawCap) : DEFAULT_AUTO_COMPACT_TOKENS
    return this.spawnWithApproval(ctx, id, cwd, ctx.piBin, args, { PI_CODING_AGENT_DIR: PI_AGENT_DIR, YAN_DATA_DIR: YAN_DIR, YAN_RUNNER_KIND: 'subagent', PI_COMPACTION_STRATEGY: 'fast', PI_COMPACTION_MAX_TOKENS: String(compactionCap), PI_COMPACTION_WINDOW_RATIO: String(AUTO_COMPACT_WINDOW_RATIO), ...(process.env.YAN_COMPACT_REINJECT === '0' ? { PI_COMPACTION_REINJECT: '0' } : {}), PI_PROVIDER_DIAGNOSTICS: '1', PI_PROVIDER_PARALLEL_TOOL_CALLS: '1', PI_PROVIDER_CACHE_POLICY: 'auto', ...protocolEnv, ...(ctx.parentSessionFile ? { YAN_PARENT_SESSION_FILE: ctx.parentSessionFile } : {}), ...(isolation === 'controlled-cwd' ? { YAN_READ_ONLY_SUBAGENT: '1' } : {}) }, ctx.runReadOnlyCommand)
  }

  private async createForkRpc(ctx: SubagentOptions, protocolEnv: Record<string, string>, id: string, fork: SubagentForkSource, sessionFile?: string): Promise<SubagentRpc> {
    const sessionDir = join(ctx.archiveDir ?? join(YAN_DIR, 'subagents'), 'sessions', id)
    const file = sessionFile ?? (await writeForkSession(fork.sessionFile, sessionDir, new Date(), { signal: ctx.launchSignal })).file
    const args = forkPiArgs(fork.args, { sessionDir, sessionFile: file, model: fork.model, thinkingLevel: fork.thinkingLevel })
    const piBin = fork.piBin ?? ctx.piBin
    if (ctx.createRpc) return ctx.createRpc({ cwd: fork.cwd, piBin, args, protocolEnv })
    let parentSessionFile = fork.parentSessionFile ?? (sessionFile ? undefined : fork.sessionFile)
    if (!parentSessionFile && sessionFile) {
      const header = readSessionHeader(sessionFile)
      if (header && typeof header.parentSession === 'string' && header.parentSession && header.parentSession !== sessionFile && (!ctx.parentSessionId || header.id === ctx.parentSessionId)) {
        parentSessionFile = header.parentSession
      }
    }
    const env: Record<string, string | undefined> = { ...fork.env, ...protocolEnv, YAN_RUNNER_ID: id, YAN_RUNNER_KIND: 'fork' }
    if (parentSessionFile) env.YAN_PARENT_SESSION_FILE = parentSessionFile
    else delete env.YAN_PARENT_SESSION_FILE
    return this.spawnWithApproval(ctx, id, fork.cwd, piBin, args, env, ctx.runReadOnlyCommand)
  }

  private async spawnWithApproval(
    ctx: SubagentOptions,
    id: string,
    cwd: string,
    piBin: string | undefined,
    args: string[],
    env: Record<string, string | undefined>,
    readOnlyHost?: SubagentOptions['runReadOnlyCommand']
  ): Promise<SubagentRpc> {
    const stopApprovals = new AbortController()
    const readOnly = env.YAN_READ_ONLY_SUBAGENT === '1'
    const host = subagentHostCommands({
      readOnlyHost,
      previewHtml: ctx.previewHtml,
      ...(readOnly ? {} : { exportVideo: ctx.exportVideo, exportImage: ctx.exportImage })
    })
    let live: PiRpc | null = null
    const background = new BackgroundBashCommands({
      ownerKeys: () => [id],
      now: () => Date.now(),
      notify: (text) => { void live?.command('prompt', { message: text, streamingBehavior: 'steer' }, { timeoutMs: 10_000 }).catch(() => undefined) },
      onIdle: () => this.backgroundIdle(id)
    })
    const approval = new CapabilityServer({
      opsDir: join(ctx.archiveDir ?? join(YAN_DIR, 'subagents'), 'approvals', id),
      onlyCommands: [...host.onlyCommands, 'shell.background'],
      handlers: {
        run: async (command, params, _context, signal) => {
          if (command === 'shell.background') return background.run(params, signal)
          const handled = await host.handle(command, params, cwd, signal, id)
          if (handled) return handled
          if (command === 'danger.prefs') {
            const liveRun = this.runs.get(id)
            const userMessages = liveRun?.userMessages ?? []
            return {
              summary: {
                kind: 'danger-prefs',
                ...(await ctx.dangerPrefs?.() ?? { mode: 'danger', outsideWrites: true, allowRoots: [] }),
                subagentUserMessages: userMessages,
                subagentUserTurn: userMessages.length
              }
            }
          }
          const origin = approvalOriginFor(this.runs.get(id), ctx, id)
          if (command === 'danger.review') {
            const review = dangerReviewOf(params)
            if (review) ctx.recordDangerReview?.({ ...review, subagentId: id }, origin)
            return { summary: { kind: 'danger-review', recorded: !!review } }
          }
          const answer = ctx.confirmDanger && !signal?.aborted && !stopApprovals.signal.aborted
            ? await awaitApprovalAnswer(ctx.confirmDanger(params, cwd, origin, signal), [signal, stopApprovals.signal])
            : undefined
          return { summary: { kind: 'danger-confirm', ...dangerConfirmSummary(answer) } }
        }
      }
    })
    const halt = (): void => {
      if (!stopApprovals.signal.aborted) stopApprovals.abort()
      approval.stop()
      background.dispose()
    }
    try {
      const endpoint = await approval.start({ sessionId: id, projectId: ctx.projectId ?? id })
      const rpc = new PiRpc({
        cwd, piBin, args, trackTree: true,
        env: { ...env,
          PI_RPC_COMPACT_EVENTS: '1',
          PATH: `${join(YAN_DIR, 'bin')}${delimiter}${env.PATH ?? process.env.PATH ?? ''}`,
          YAN_CLI_URL: endpoint.url, YAN_CLI_TOKEN: endpoint.token,
          YAN_SESSION_ID: id, YAN_PROJECT_ID: ctx.projectId ?? id,
          YAN_SUBAGENT_COMMANDS: host.onlyCommands.join(',') }
      })
      rpc.on('exit', () => halt())
      rpc.on('ui', (req: Record<string, unknown>) => {
        const requestId = typeof req.id === 'string' ? req.id : ''
        if (requestId && DIALOG_UI_METHODS.has(String(req.method ?? ''))) rpc.respondUi({ id: requestId, cancelled: true })
      })
      const close = rpc.close.bind(rpc)
      rpc.close = async () => { halt(); await close() }
      live = rpc
      return Object.assign(rpc, { hasBackgroundWork: () => background.busy() })
    } catch (error) {
      halt()
      throw error
    }
  }

  private validateModelSwitch(snapshot: SubagentRun, model: string | undefined): string | undefined {
    if (!model || model === snapshot.model) return undefined
    if (snapshot.model?.startsWith(`${ANTIGRAVITY_PROVIDER}/`) || model.startsWith(`${ANTIGRAVITY_PROVIDER}/`)) {
      return pick('Antigravity 子代理不支持切换模型；请新派子代理并带上上次结论。', 'Antigravity subagents do not support switching models; start a new subagent with the prior result.')
    }
    if (snapshot.fork) {
      return pick('fork 子代理沿用来源会话的模型，不支持换模型续接；需要别的模型时请新派普通子代理。', 'Fork subagents stay on the parent model and cannot switch models; start a regular subagent instead.')
    }
    return undefined
  }

  private activeRunGuard(run: Run): () => boolean {
    // 续派会原地复用 Run，不能只比较对象或任务编号。
    const { activation, rpc } = run
    return () => this.runs.get(run.id) === run && run.activation === activation && run.rpc === rpc &&
      run.status === 'running' && !run.settled && !run.settling
  }

  private async applyLiveModelChange(
    live: Run,
    model: string | undefined,
    thinkingLevel: string | undefined,
    current: () => boolean
  ): Promise<{ ok: boolean; error?: string }> {
    if (model && model !== live.model) {
      const expectedApi = await this.opts.resolveModelApi?.(model, { sessionId: live.parentSessionId, runId: live.parentRunId })
      if (!current()) return { ok: false, error: pick('子 Agent在切换模型期间已结束，请重试', 'Subagent ended while switching models; retry') }
      const selectionError = await confirmRegisteredModel(live.rpc, model, { readOnly: live.isolation === 'controlled-cwd', expectedApi })
      if (!current()) return { ok: false, error: pick('子 Agent在切换模型期间已结束，请重试', 'Subagent ended while switching models; retry') }
      if (selectionError) return { ok: false, error: selectionError }
      live.model = model
      live.quotaAccount = undefined
      this.noteQuotaAccount(live)
    }
    if (thinkingLevel && thinkingLevel !== live.thinkingLevel) {
      const res = await live.rpc.command('set_thinking_level', { level: thinkingLevel }, { timeoutMs: 2_000 })
      if (!current()) return { ok: false, error: pick('子 Agent在切换思考档期间已结束，请重试', 'Subagent ended while switching thinking level; retry') }
      if (!res.success) return { ok: false, error: res.error ?? pick('切换思考档失败', 'Failed to switch thinking level') }
      live.thinkingLevel = thinkingLevel
    }
    return { ok: true }
  }

  async setModel(
    id: string,
    options: { model?: string; thinkingLevel?: string; parentSessionId?: string; from?: SubagentSendFrom } = {}
  ): Promise<SubagentModelResult> {
    const model = options.model?.trim() || undefined
    const thinkingLevel = options.thinkingLevel?.trim().toLowerCase() || undefined
    if (!model && !thinkingLevel) return { ok: false, error: pick('请提供要切换的 model 或 thinkingLevel', 'Provide model or thinkingLevel to switch') }
    const from = options.from ?? 'parent'
    const live = this.runs.get(id)
    const snapshot = live ? this.snapshot(live) : this.history.get(id)?.run
    if (!snapshot) return { ok: false, error: pick('找不到这个子 Agent', 'Subagent not found') }
    if (from === 'parent' && this.staleOwners.has(id)) return { ok: false, error: staleOwnerError() }
    if (from === 'parent' && !this.parentOwns(id, options.parentSessionId)) {
      return { ok: false, error: pick('只能修改本会话派出的子 Agent模型', 'Models can only be changed on subagents started from this session') }
    }
    if (this.resuming.has(id) || live?.status === 'starting') return { ok: false, error: pick('子 Agent正在启动，稍后再切换模型', 'Subagent is starting; switch models shortly') }
    const switchError = this.validateModelSwitch(snapshot, model)
    if (switchError) return { ok: false, error: switchError }

    if (live && live.status === 'running' && !live.settled) {
      if (live.wrapUp || live.settling || live.finalizing) return { ok: false, error: pick('子 Agent正在收尾，等它结束后再切换模型即可', 'Subagent is wrapping up; switch models after it finishes') }
      if (live.quotaRecovery) return { ok: false, error: pick('子 Agent正在等待额度恢复，请先停止后再换模型续派', 'Subagent is waiting for quota recovery; stop it first or resume with a new model') }
      const activation = live.activation
      const current = (): boolean => this.runs.get(id) === live && live.activation === activation && live.status === 'running' && !live.settled && !live.settling
      try {
        const switched = await this.applyLiveModelChange(live, model, thinkingLevel, current)
        if (!switched.ok) return switched
        live.latestActivity = model ? pick(`已切换模型：${model}`, `Switched model: ${model}`) : pick(`已切换思考档：${thinkingLevel}`, `Switched thinking level: ${thinkingLevel}`)
        await this.writeMetadata(live)
        this.emit(live)
        return { ok: true, run: this.snapshot(live), applied: 'live' }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    if (this.retiring.has(id)) return { ok: false, error: retiringError() }
    if (this.reviewing.has(id)) return { ok: false, error: pick('这个子 Agent的改动正在合并或放弃，请处理完再切换模型', 'This subagent\'s changes are being merged or discarded; try again afterwards') }
    const entry = this.history.get(id)
    const record = live ? entry : await this.history.full(id)
    if (!live && (this.runs.has(id) || this.resuming.has(id) || this.reviewing.has(id) || this.retiring.has(id) || this.history.get(id) !== entry)) {
      return { ok: false, error: pick('子 Agent状态已变化，请重新切换模型', 'Subagent state changed; switch models again') }
    }
    const target = live ? this.snapshot(live) : record?.run
    if (!target) return { ok: false, error: pick('找不到这个子 Agent', 'Subagent not found') }
    if (target.resumable && !target.resumable.ok) {
      return { ok: false, error: target.resumable.reason ?? pick('这个子 Agent已不能续接，无法切换模型', 'This subagent cannot be resumed, so its model cannot be switched') }
    }
    const nextModel = model ?? target.model
    const nextThinking = thinkingLevel ?? (model && model !== target.model ? undefined : target.thinkingLevel)
    if (live) {
      live.model = nextModel
      live.thinkingLevel = nextThinking
      await this.writeMetadata(live)
      this.emit(live)
      return { ok: true, run: this.snapshot(live), applied: 'next-resume' }
    }
    if (!record) return { ok: false, error: pick('找不到这个子 Agent', 'Subagent not found') }
    const nextRun: SubagentRun = { ...record.run, model: nextModel, ...(nextThinking ? { thinkingLevel: nextThinking } : { thinkingLevel: undefined }) }
    await this.history.save(nextRun, record.rootCwd, { ...(record.run.diff?.patchPath ? { patchPath: record.run.diff.patchPath } : {}), ...(record.resume ? { resume: record.resume } : {}) })
    const updated = this.history.get(id)
    const view = updated ? this.historic(updated) : nextRun
    this.emitHistoric(view)
    return { ok: true, run: view, applied: 'next-resume' }
  }

  async send(
    id: string,
    message: string,
    mode: SubagentSendMode = 'steer',
    origin: SubagentSendOptions = {}
  ): Promise<SubagentSendResult> {
    const text = message.trim()
    if (!text) return { ok: false, error: pick('追加内容为空', 'Message is empty') }
    const from = origin.from ?? 'parent'
    const model = origin.model?.trim() || undefined
    const thinkingLevel = origin.thinkingLevel?.trim().toLowerCase() || undefined
    const live = this.runs.get(id)
    const snapshot = live ? this.snapshot(live) : this.history.get(id)?.run
    if (!snapshot) return { ok: false, error: pick('找不到这个子 Agent', 'Subagent not found') }
    if (from === 'parent' && this.staleOwners.has(id)) return { ok: false, error: staleOwnerError() }
    if (from === 'parent' && !this.parentOwns(id, origin.parentSessionId)) {
      return { ok: false, error: pick('只能向本会话派出的子 Agent追加信息', 'Messages can only be sent to subagents started from this session') }
    }
    if (this.resuming.has(id) || live?.status === 'starting') return { ok: false, error: pick('子 Agent正在启动，稍后再发', 'Subagent is starting; send again shortly') }
    const switchError = this.validateModelSwitch(snapshot, model)
    if (switchError) return { ok: false, error: switchError }
    if (origin.fastMode !== undefined && snapshot.fork) return { ok: false, error: forkFastModeError() }
    if (origin.fastMode && !supportsFastMode(model ?? snapshot.model)) return { ok: false, error: fastModeError(model ?? snapshot.model) }
    if (origin.isolation) {
      if (snapshot.isolation !== 'controlled-cwd') return { ok: false, error: pick('只有只读子 Agent需要切换成可写，它已经可以修改文件', 'Only read-only subagents need switching to writable; this one can already modify files') }
      if (live && live.status === 'running' && !live.settled) return { ok: false, error: pick('运行中的只读子 Agent不能切换成可写；等它结束或先停止后再发', 'A running read-only subagent cannot switch to writable; wait for it to finish or stop it, then send again') }
    }
    if (!live || live.status !== 'running' || live.settled) return this.resume(id, text, from, { ...origin, model, thinkingLevel })
    if (origin.fastMode !== undefined && origin.fastMode !== live.fastMode) {
      return { ok: false, error: pick('快速模式在启动时生效，请等子代理结束或停止后再用 send 续接切换。', 'Fast mode is set at startup. Wait for the subagent to finish or stop it, then resume with send.') }
    }
    if (live.wrapUp || live.settling || live.finalizing) return { ok: false, error: pick('子 Agent正在收尾，等它结束后再发即可续接', 'Subagent is wrapping up; send again after it finishes to resume it') }
    const current = this.activeRunGuard(live)
    const changed = () => ({ ok: false as const, error: pick('子 Agent状态已变化，请重新发送', 'Subagent state changed; resend the message') })
    const recovery = live.quotaRecovery
    if (recovery) {
      if ((model && model !== live.model) || (thinkingLevel && thinkingLevel !== live.thinkingLevel)) {
        return { ok: false, error: pick('子 Agent正在等待额度恢复，暂不能在排队时切换模型；请先停止后再换模型续派', 'Subagent is waiting for quota recovery and cannot switch models while queued; stop it first and resume with the new model') }
      }
      if (from === 'user') {
        recordDirectUserMessage(live, text)
        await this.writeMetadata(live)
        if (!current() || live.quotaRecovery !== recovery) return changed()
      }
      const queued = live.queued ?? (live.queued = [])
      queued.push({ text, mode, from, ...(origin.images?.length ? { images: origin.images } : {}) })
      live.pendingMessages.push(text)
      if (mode === 'followUp') live.followUp = text
      live.latestActivity = pick(`额度等待中：已收下这条追加信息（共 ${queued.length} 条），额度恢复后一起处理`, `Waiting for quota: message queued (${queued.length} in total); handled together once quota is restored`)
      this.emit(live)
      return { ok: true, run: this.snapshot(live), delivery: 'queued' }
    }
    try {
      if (model || thinkingLevel) {
        const switched = await this.applyLiveModelChange(live, model, thinkingLevel, current)
        if (!switched.ok) return switched
        await this.writeMetadata(live)
        if (!current() || live.quotaRecovery) return changed()
      }
      if (from === 'user') {
        recordDirectUserMessage(live, text)
        await this.writeMetadata(live)
      }
      if (!current() || live.quotaRecovery) return changed()
      const beforeSeq = live.msgSeq
      const res = await live.rpc.command('prompt', { message: forwardedMessage(text, mode, from), ...imagePayload(origin.images), streamingBehavior: mode }, { timeoutMs: promptTimeout(origin.images) })
      if (!res.success) return { ok: false, error: res.error ?? pick('追加信息没有送达', 'Message was not delivered') }
      if (!current()) return { ok: false, error: pick('子 Agent在发送期间已结束，这条信息可能没有被处理；请再发一次以续接', 'Subagent ended while sending; the message may not have been handled. Send again to resume') }
      const disposition = (res.data as { disposition?: unknown } | undefined)?.disposition
      const delivery = disposition === 'queued' ? 'queued' : 'started'
      if (!hasDeliveredUserMessage(live, beforeSeq, text)) live.pendingMessages.push(text)
      live.lastProgressAt = Date.now()
      if (mode === 'followUp') live.followUp = text
      live.latestActivity = delivery === 'queued'
        ? (mode === 'steer' ? pick('已收到追加信息，当前工具结束后处理', 'Message received; handled after the current tool') : pick('已收到追加信息，当前任务做完后处理', 'Message received; handled after the current task'))
        : pick('已收到追加信息', 'Message received')
      this.armWatch(live)
      this.emit(live)
      return { ok: true, run: this.snapshot(live), delivery }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private async resume(
    id: string,
    text: string,
    from: SubagentSendFrom,
    overrides: SubagentSendOptions = {}
  ): Promise<SubagentSendResult> {
    if (this.retiring.has(id)) return { ok: false, error: retiringError() }
    if (this.reviewing.has(id)) return { ok: false, error: pick('这个子 Agent的改动正在合并或放弃，不能同时续接；处理完再发', 'This subagent\'s changes are being merged or discarded; send again afterwards') }
    if (this.stoppingAll) return { ok: false, error: pick('子 Agent正在停止清理，请稍后重试', 'Subagents are being stopped; try again shortly') }
    const resumed = this.runs.get(id) ?? this.history.get(id)?.run
    const fromWorkflow = workflowIdOfAnchor(resumed?.parentMessageId) !== null
    if (!fromWorkflow && this.manualRunningCount >= MAX_CONCURRENT) return { ok: false, error: pick(`同时最多运行 ${MAX_CONCURRENT} 个子 Agent（当前 ${this.manualRunningCount} 个），先等一个结束或停掉它`, `At most ${MAX_CONCURRENT} subagents can run at once (${this.manualRunningCount} running); wait for one to finish or stop it`) }
    const mcp = !!(overrides.mcp || resumed?.mcp || resumed?.fork)
    const memoryError = this.memoryError(overrides.memoryConfirmed, mcp)
    if (memoryError) return { ok: false, error: memoryError, code: SUBAGENT_MEMORY_ERROR_CODE }
    const ticket = { cancelled: false }
    const generation = this.launchGeneration
    const callerOpts: SubagentOptions = { ...this.opts }
    this.resuming.set(id, ticket)
    const release = this.reservePreparing(mcp, fromWorkflow)
    let settleLaunch: () => void = () => {}
    const pendingLaunch = new Promise<void>((resolve) => { settleLaunch = () => resolve() })
    this.pendingLaunches.add(pendingLaunch)
    const previous = this.runs.get(id)
    const abandoned = (): boolean =>
      ticket.cancelled || generation !== this.launchGeneration ||
      (previous ? this.runs.get(id) !== previous : !this.history.get(id))
    const abandonedError = (): SubagentSendResult => ({ ok: false, error: ticket.cancelled ? pick('续接已被停止', 'Resume was stopped') : pick('子 Agent已被停止或清理，没有续接', 'Subagent was stopped or cleaned up; not resumed') })
    try {
      if (previous?.settling) await previous.settling.catch(() => undefined)
      if (previous?.finalizing) await previous.finalizing.catch(() => undefined)
      if (abandoned()) return abandonedError()
      let record: SubagentHistoryRecord | undefined
      try {
        record = previous ? this.history.get(id) : await this.history.forResume(id)
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
      if (abandoned()) return abandonedError()
      const snapshot: SubagentRun | undefined = previous ? this.snapshot(previous) : record?.run
      if (!snapshot) return { ok: false, error: pick('找不到这个子 Agent', 'Subagent not found') }
      if (snapshot.status === 'running' || snapshot.status === 'starting') {
        if (previous) return { ok: false, error: pick('子 Agent仍在运行，请再发一次', 'Subagent is still running; send again') }
        return { ok: false, error: pick('这个子 Agent上次运行被中断，不能续接；需要继续时重新派一个，并在任务里附上它的结论', 'This subagent\'s last run was interrupted and cannot be resumed; start a new one and include its findings') }
      }
      const keptWorkspace = !previous && snapshot.isolation === 'worktree' && (snapshot.review === 'pending' || snapshot.review === 'conflict') ? keptWorktreeOf(record) : undefined
      if (keptWorkspace) {
        const untrusted = await verifyKeptWorktree(id, keptWorkspace)
        if (abandoned()) return abandonedError()
        if (untrusted) return { ok: false, error: pick(`保留的工作树没通过核对，不续接：${untrusted}`, `The kept worktree failed verification; not resuming: ${untrusted}`) }
      }
      const aliveWorktree = !!keptWorkspace || !!(previous && worktreeAlive(previous) && existsSync(previous.workspace.cwd))
      // 已合并的 worktree 已清理，续接时从主目录当前状态（HEAD + 未提交改动快照）新建工作树
      const rebased = snapshot.isolation === 'worktree' && !aliveWorktree && snapshot.review === 'merged'
      if (rebased) {
        const stale = previous ? previous.workspace : keptWorktreeOf(record)
        if (stale?.worktreePath && existsSync(stale.worktreePath)) {
          return { ok: false, error: pick('上次合并后工作树没能清理干净；先 merge 一次重试清理，再续接', 'The worktree was not fully cleaned up after the last merge; run merge once to retry the cleanup, then resume') }
        }
      }
      if (snapshot.isolation === 'worktree' && !aliveWorktree && !rebased) {
        return { ok: false, error: pick('worktree 子 Agent的工作树已合并、放弃或归档清理，不能在原工作树续改；需要继续时重新派一个，并在任务里附上它的结论', 'This worktree subagent\'s worktree was merged, discarded or archived and cannot be resumed; start a new one and include its findings') }
      }
      if (snapshot.launchFailed) return { ok: false, error: pick('这个子 Agent没有成功启动过，不能续接，请重新派一个', 'This subagent never started successfully and cannot be resumed; start a new one') }
      const switchError = this.validateModelSwitch(snapshot, overrides.model)
      if (switchError) return { ok: false, error: switchError }
      const nextModel = overrides.model ?? snapshot.model
      const nextThinking = overrides.thinkingLevel ?? (overrides.model && overrides.model !== snapshot.model ? undefined : snapshot.thinkingLevel)
      const viaAntigravity = !!nextModel?.startsWith(`${ANTIGRAVITY_PROVIDER}/`)
      const antigravitySessionId = viaAntigravity ? antigravitySessionOf(previous) ?? record?.resume?.antigravitySessionId : undefined
      if (viaAntigravity && !antigravitySessionId) return { ok: false, error: pick('Antigravity 子代理已结束。请新派任务并带上上次结论。', 'The Antigravity subagent ended. Delegate a new task with its prior result.') }
      const sessionFile = viaAntigravity ? undefined : await latestSessionFile(this.sessionDir(id))
      if (abandoned()) return abandonedError()
      if (!sessionFile && !viaAntigravity) return { ok: false, error: pick('找不到它的会话记录，不能续接；需要继续时重新派一个，并在任务里附上它的结论', 'Its session record was not found, so it cannot be resumed; start a new one and include its findings') }
      const savedFork = record?.resume?.forkLaunch
      const forkSessionFile = sessionFile ?? (viaAntigravity ? savedFork?.parentSessionFile : undefined)
      const forkSource = previous?.forkSource ?? (snapshot.fork && savedFork && forkSessionFile ? restoreForkSource(savedFork, forkSessionFile) : undefined)
      if (snapshot.fork && !forkSource) return { ok: false, error: pick('这个 fork 子 Agent没有保存来源信息，砚重启后不能续接；需要继续时重新派一个', 'This fork subagent has no saved source and cannot be resumed after a restart; start a new one') }

      const rootCwd = previous?.workspace.rootCwd ?? record?.rootCwd ?? snapshot.cwd
      let workspace: PreparedWorkspace = previous?.workspace ?? keptWorkspace ?? { isolation: snapshot.isolation, rootCwd, cwd: snapshot.cwd }
      const switched = !!overrides.isolation && snapshot.isolation === 'controlled-cwd'
      const originalWorkspace = workspace
      if ((switched && overrides.isolation) || rebased) {
        try {
          workspace = await (this.opts.prepare ?? prepareWorkspace)(rootCwd, id, rebased ? 'worktree' : overrides.isolation!, rebased ? { fromWorkingTree: true } : undefined)
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        if (abandoned()) {
          await cleanupWorkspace(workspace)
          return abandonedError()
        }
      }
      const storedLaunch = previous?.launch ?? record?.resume?.launch
      const resolvedLaunch = resolveResumeLaunch(
        storedLaunch ? { launch: storedLaunch, digest: record?.resume?.launchDigest ?? launchDigest(storedLaunch) } : undefined,
        { appendSystemPrompt: callerOpts.appendSystemPrompt, extensions: callerOpts.extensions, readOnlyExtension: callerOpts.readOnlyExtension },
        existsSync
      )
      const stale = this.staleOwners.has(id)
      const parentSessionFile = previous?.parentSessionFile ?? record?.resume?.parentSessionFile ?? (snapshot.parentSessionId && snapshot.parentSessionId === callerOpts.parentSessionId ? callerOpts.parentSessionFile : undefined)
      const restoredUserMessages = previous?.userMessages ?? (Array.isArray(record?.resume?.userMessages) ? record.resume.userMessages.filter((item): item is string => typeof item === 'string' && !!item.trim()) : [])
      const ctx: SubagentOptions = { ...callerOpts, ...resolvedLaunch.launch, parentSessionId: snapshot.parentSessionId, parentSessionFile, parentRunId: stale ? undefined : snapshot.parentRunId, parentGeneration: stale ? undefined : snapshot.parentGeneration, parentMessageId: snapshot.parentMessageId, projectId: snapshot.projectId, thinkingLevel: nextThinking, fastMode: overrides.fastMode ?? previous?.fastMode ?? savedFastMode(record) ?? snapshot.fastMode, mcp: !!(overrides.mcp || snapshot.mcp) }
      let brief: SubagentBrief
      let protocolEnv: Record<string, string>
      let rpc: SubagentRpc
      try {
        brief = previous?.brief ?? resumeBrief(snapshot)
        const relocate = !!sessionFile && !forkSource && sessionNeedsRelocation(sessionFile, workspace.cwd)
        protocolEnv = await providerEnv(ctx, forkSource)
        rpc = await this.createRpc(ctx, protocolEnv, workspace.cwd, nextModel, workspace.isolation, id, sessionFile, forkSource, antigravitySessionId, relocate, switched)
      } catch (error) {
        if (switched || rebased) await cleanupWorkspace(workspace)
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
      if (abandoned()) {
        await rpc.close().catch(() => undefined)
        if (switched || rebased) await cleanupWorkspace(workspace)
        return abandonedError()
      }

      const now = Date.now()
      const activation = ++this.activationSeq
      const run: Run = previous ?? {
        ...snapshot,
        ...(stale ? { parentRunId: undefined, parentGeneration: undefined } : {}),
        rpc,
        timer: setTimeout(() => undefined, 0),
        lastProgressAt: now,
        activeSince: now,
        activation,
        runningTools: new Set(),
        ...limitsFor(brief),
        settled: false,
        workspace,
        msgSeq: lastMessageSeq(snapshot.transcript),
        usageSnapshots: {},
        baseUsage: snapshot.usage,
        brief,
        stderrTail: [],
        parentSessionFile,
        userMessages: [...restoredUserMessages],
        pendingMessages: [],
        ...(forkSource ? { forkSource } : {})
      }
      if (parentSessionFile) run.parentSessionFile = parentSessionFile
      if (from === 'user') recordDirectUserMessage(run, text)
      run.pendingMessages = [text]
      run.launch = resolvedLaunch.launch
      clearTimeout(run.timer)
      const resumedIn = from === 'parent' && callerOpts.parentMessageId && callerOpts.parentSessionId === run.parentSessionId ? callerOpts.parentMessageId : undefined
      const earlier = [...(run.parentMessageIds ?? []), ...(run.parentMessageId ? [run.parentMessageId] : [])]
      // 新工作树里还没发过消息，启动阶段失败就删掉它并退回原记录，原记录可再次续接
      const resumeRollback: Run['resumeRollback'] = switched || rebased
        ? { isolation: run.isolation, cwd: run.cwd, workspace: originalWorkspace, review: run.review, resultPath: run.resultPath, diff: run.diff, worktreeNeedsReview: run.worktreeNeedsReview, worktreeDone: run.worktreeDone, savedOutputsPath: run.savedOutputsPath, outputsOverflow: run.outputsOverflow, pendingOutputs: run.pendingOutputs, status: run.status, endReason: run.endReason, endedAt: run.endedAt, stopReason: run.stopReason, activeMs: snapshot.activeMs, activeSince: snapshot.activeSince ?? snapshot.startedAt }
        : undefined
      const priorActiveMs = subagentActiveMs(snapshot, now)
      Object.assign(run, {
        resumeRollback,
        ...(resumedIn ? { parentTaskId: callerOpts.parentTaskId } : {}),
        ...(resumedIn && resumedIn !== run.parentMessageId ? { parentMessageId: resumedIn, parentMessageIds: [...new Set(earlier)].slice(-20), anchoredAt: now } : {}),
        ...(switched || rebased ? { isolation: workspace.isolation, cwd: workspace.cwd, workspace } : {}),
        ...(rebased ? { review: 'pending', savedOutputsPath: undefined, outputsOverflow: undefined, pendingOutputs: undefined } : {}),
        fastMode: fastModeFromEnv(protocolEnv.PI_PROVIDER_FAST_MODE),
        model: nextModel, thinkingLevel: nextThinking, mcp: ctx.mcp && !snapshot.fork ? true : undefined,
        rpc, activation, status: 'starting', settled: false, awaitingBackground: false, resumed: true, activeSince: now, activeMs: priorActiveMs, lastProgressAt: now, followUp: text, quotaWait: undefined, queued: undefined,
        latestActivity: pick('正在续接…', 'Resuming…'), stderrTail: [], runningTools: new Set<string>(),
        contextRevision: (run.contextRevision ?? 0) + 1, diff: undefined, resultPath: undefined,
        ...(workspace.isolation === 'worktree' && (snapshot.worktreeNeedsReview || subagentEndedAbnormally(snapshot)) ? { worktreeNeedsReview: true, review: 'none' } : {}),
        settling: undefined, finalizing: undefined, notified: false, reviewDecided: false, worktreeDone: false,
        endedAt: undefined, endReason: undefined, error: undefined, stopReason: undefined, wrapUp: undefined,
        progressWarning: undefined, recovery: undefined, retryAttempt: undefined, retryMaxAttempts: undefined,
        lastModelErrorText: undefined, quotaBounces: undefined, quotaAccount: undefined, quotaRecovery: undefined, overtimeNoticed: undefined, exitInfo: undefined, streamingId: undefined, dismissedAt: undefined
      })
      if (antigravitySessionId) run.antigravitySessionId = antigravitySessionId
      this.runs.set(id, run)
      release()
      this.wireRpc(run, rpc)
      this.armWatch(run)
      this.emit(run)

      const current = (status: SubagentRun['status']): boolean => run.rpc === rpc && run.activation === activation && run.status === status
      const stoppedError = (): SubagentSendResult => ({ ok: false, error: run.error ?? pick('子 Agent在续接期间已停止，这条信息没有被处理', 'Subagent stopped while resuming; the message was not handled') })
      try {
        rpc.spawn()
        const ready = await this.waitReady(rpc, 20_000)
        if (!current('starting')) return stoppedError()
        if (ticket.cancelled || generation !== this.launchGeneration) {
          await this.stopRun(run, false)
          return abandonedError()
        }
        if (!ready.ok) {
          await this.fail(id, pick('子 Agent续接超时', 'Subagent resume timed out'), 'startup')
          return { ok: false, error: this.runs.get(id)?.error ?? pick('子 Agent续接超时', 'Subagent resume timed out') }
        }
        if (nextModel && ready.model && modelMismatch(nextModel, ready.model)) {
          const error = pick(`续接时模型 ${nextModel} 没有生效（pi 实际使用 ${ready.model}），请核对登录状态后重试`, `Model ${nextModel} was not applied on resume (pi used ${ready.model}); check sign-in and retry`)
          await this.fail(id, error, 'startup')
          return { ok: false, error }
        }
        if (nextModel && ready.model) {
          const expectedApi = await ctx.resolveModelApi?.(ready.model, { sessionId: ctx.parentSessionId, runId: ctx.parentRunId })
          if (!current('starting')) return stoppedError()
          const selectionError = await confirmRegisteredModel(rpc, ready.model, { readOnly: workspace.isolation === 'controlled-cwd', expectedApi })
          if (!current('starting')) return stoppedError()
          if (selectionError) {
            await this.fail(id, selectionError, 'startup')
            return { ok: false, error: selectionError }
          }
          run.model = ready.model
        }
        if (overrides.images?.length && ready.blind) {
          const error = noImageInputError(run.model)
          await this.fail(id, error, 'startup')
          return { ok: false, error, code: NO_IMAGE_INPUT_CODE }
        }
        if (ready.thinkingLevel) run.thinkingLevel = ready.thinkingLevel
        run.status = 'running'
        run.resumed = false
        run.resumeRollback = undefined
        run.latestActivity = resolvedLaunch.prefixChanged ? pick('已续接（系统提示或扩展已变，首轮缓存需要重建）', 'Resumed (system prompt or extensions changed; first-turn cache will rebuild)') : pick('已续接', 'Resumed')
        await this.writeMetadata(run)
        if (!current('running')) return stoppedError()
        this.emit(run)
        this.noteQuotaAccount(run)
        const rebasedNote = rebased ? toModelText(pick(`宿主说明：你原来的工作树在上次合并后已清理；新的工作目录是 ${workspace.cwd}，内容是主项目目录当前的最新状态（已包含你上次合并的改动，以及之后别人做的改动）。之前被 .gitignore 忽略的产物（构建输出、依赖、报告等）不在新目录里，需要的话请重新生成。\n\n`, `Host note: your previous worktree was cleaned up after the last merge. Your new working directory is ${workspace.cwd}; it holds the latest state of the main project folder (including the changes you merged earlier and anything others changed since). Files ignored by .gitignore (build output, dependencies, reports) from before are not there; regenerate them if needed.\n\n`)) : ''
        const writableNote = rebasedNote || (!switched ? '' : workspace.isolation === 'worktree'
          ? toModelText(pick(`宿主已把你从只读切换为可写，工作目录换成独立的 worktree：${workspace.cwd}（从 HEAD 开始，不含未提交的改动）；现在可以修改文件，修改范围以下面的消息为准。\n\n`, `The host switched you from read-only to writable in a separate worktree: ${workspace.cwd} (starts from HEAD, without uncommitted changes). You can now modify files; the message below sets the scope.\n\n`))
          : toModelText(pick(`宿主已把你从只读切换为可写，工作目录不变：${workspace.cwd}；现在可以修改文件，修改范围以下面的消息为准。\n\n`, `The host switched you from read-only to writable in the same folder: ${workspace.cwd}. You can now modify files; the message below sets the scope.\n\n`)))
        const res = await rpc.command('prompt', { message: forwardedMessage(writableNote + text, snapshot.endReason === 'interrupted' ? 'interrupted' : subagentEndedAbnormally(snapshot) ? 'incomplete' : 'resume', from), ...imagePayload(overrides.images) }, { timeoutMs: promptTimeout(overrides.images) })
        if (!current('running')) return stoppedError()
        if (!res.success) {
          await this.fail(id, res.error ?? pick('续接后发送信息失败', 'Could not send the message after resuming'))
          return { ok: false, error: res.error ?? pick('续接后发送信息失败', 'Could not send the message after resuming') }
        }
        return { ok: true, run: this.snapshot(run), delivery: 'resumed' }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (run.activation === activation && (run.status === 'starting' || run.status === 'running')) await this.fail(id, message)
        return { ok: false, error: run.error ?? message }
      }
    } finally {
      release()
      if (this.resuming.get(id) === ticket) this.resuming.delete(id)
      this.pendingLaunches.delete(pendingLaunch)
      settleLaunch()
    }
  }

  async stop(id: string): Promise<SubagentStopResult> {
    const ticket = this.resuming.get(id)
    if (ticket) ticket.cancelled = true
    const run = this.runs.get(id)
    if (!run) return ticket || this.history.get(id) ? { ok: true } : { ok: false, error: pick('找不到这个子 Agent', 'Subagent not found') }
    if (run.status !== 'running' && run.status !== 'starting') return { ok: true, noop: true, before: run.status }
    await this.stopRun(run, false)
    return { ok: true }
  }

  private async stopRun(run: Run, cleanupReview: boolean, interrupted = false): Promise<void> {
    if (run.settling) {
      try { await run.settling } catch { }
      if (run.status !== 'running' && run.status !== 'starting') {
        if (cleanupReview) await this.finalize(run, true)
        return
      }
    }
    const endReason: SubagentEndReason = interrupted ? 'interrupted' : 'stopped'
    run.quotaRecovery = undefined
    run.status = 'cancelled'
    run.awaitingBackground = false
    run.endReason = endReason
    run.error = undefined
    const settling = (async () => {
      try {
        await run.rpc.command('abort', undefined, { timeoutMs: ABORT_TIMEOUT_MS })
      } catch {
      }
      clearTimeout(run.timer)
      await run.rpc.close()
      run.status = 'cancelled'
      run.endReason = endReason
      run.wrapUp = undefined
      run.quotaWait = undefined
      run.queued = undefined
      run.endedAt = Date.now()
      run.latestActivity = interrupted ? interruptedActivity() : pick('已停止', 'Stopped')
      this.emit(run)
      await this.finalize(run, cleanupReview)
    })()
    run.settling = settling
    await settling
  }

  stopAll(): Promise<void> {
    if (this.stoppingAll) return this.stoppingAll
    this.launchGeneration += 1
    const task = Promise.resolve().then(() => this.drainAll())
    this.stoppingAll = task
    void task.finally(() => { if (this.stoppingAll === task) this.stoppingAll = undefined }).catch(() => {})
    return task
  }

  private async drainAll(): Promise<void> {
    const pending = [...this.pendingLaunches]
    const runs = [...this.runs.values()]
    let next = 0
    let failure: unknown
    const settleRun = async (run: Run): Promise<void> => {
      if (run.status === 'running' || run.status === 'starting') await this.stopRun(run, true, true)
      else {
        if (run.settling) await run.settling
        else await run.rpc.close()
        await this.finalize(run, true)
      }
    }
    const worker = async (): Promise<void> => {
      while (next < runs.length) {
        const run = runs[next]
        next += 1
        try {
          await settleRun(run)
        } catch (error) {
          failure ??= error
        }
      }
    }
    const width = Math.min(DRAIN_CONCURRENCY, runs.length)
    await Promise.all(Array.from({ length: width }, worker))
    await Promise.all(pending)
    if (failure) throw failure
  }

  private handleProcessGone(run: Run): void {
    if (run.status !== 'running' && run.status !== 'starting') return
    clearTimeout(run.timer)
    if (run.status === 'starting' && !run.resumed) run.launchFailed = true
    run.status = 'error'
    run.endReason = 'exited'
    run.wrapUp = undefined
    run.quotaRecovery = undefined
    run.quotaWait = undefined
    run.queued = undefined
    run.error = run.error ?? describeProcessExit(run.exitInfo ?? {}, run.stderrTail)
    run.endedAt = Date.now()
    this.emit(run)
    void this.finalize(run, false).catch((error) => console.warn('[subagent] 收尾失败', error))
  }

  private startupAbort(run: Run): { ok: false; error: string } {
    return { ok: false, error: run.status === 'error' && run.error ? run.error : pick('子 Agent在启动期间已停止', 'Subagent stopped during startup') }
  }

  private async fail(id: string, message: string, reason: SubagentEndReason = 'failed'): Promise<void> {
    const run = this.runs.get(id)
    if (!run) return
    if (run.status === 'done' || run.status === 'error' || run.settling) return
    clearTimeout(run.timer)
    if (run.status === 'starting' && !run.resumed) run.launchFailed = true
    const cancelled = run.status === 'cancelled'
    run.status = cancelled ? 'cancelled' : 'error'
    run.endReason = cancelled ? (run.endReason === 'interrupted' ? 'interrupted' : 'stopped') : reason
    run.wrapUp = undefined
    run.quotaRecovery = undefined
    run.quotaWait = undefined
    run.progressWarning = undefined
    if (cancelled) {
      run.queued = undefined
      run.error = undefined
      run.latestActivity = pick('已停止', 'Stopped')
    } else {
      if (run.queued?.length) {
        const unsent = run.queued.length
        run.queued = undefined
        run.error = [reason === 'startup' && run.stderrTail.length ? `${message}；stderr：${run.stderrTail.join(' | ')}` : message, pick(`额度等待期间收下的 ${unsent} 条追加信息没有送出；续接后再发`, `${unsent} queued message(s) were not delivered while waiting for quota; send them again after resuming`)].join('\n')
      } else {
        run.error = reason === 'startup' && run.stderrTail.length ? `${message}；stderr：${run.stderrTail.join(' | ')}` : message
      }
      run.latestActivity = message
    }
    run.endedAt = Date.now()
    this.emit(run)
    const settling = (async () => {
      try {
        await run.rpc.close()
      } catch (error) {
        console.warn('[subagent] 关闭子代理进程失败', error)
      }
      await this.finalize(run, false)
    })()
    if (!run.settling) run.settling = settling
    await settling
  }

  private async finalize(run: Run, cleanupReview: boolean): Promise<void> {
    if (!run.finalizing) run.finalizing = this.finalizeOnce(run, cleanupReview)
    await run.finalizing
    if (cleanupReview) await this.archiveOnExit(run)
  }

  private async finalizeOnce(run: Run, cleanupReview: boolean): Promise<void> {
    const rollback = run.resumeRollback
    run.resumeRollback = undefined
    if (rollback) await this.rollbackResume(run, rollback)
    else await this.collectReview(run, cleanupReview)
    run.reviewDecided = true
    this.emit(run)
    if (!run.notified) {
      run.notified = true
      try {
        this.opts.onFinished?.(this.snapshot(run), run.activation)
      } catch {
      }
    }
    this.trimFinished()
  }

  private async rollbackResume(run: Run, rollback: NonNullable<Run['resumeRollback']>): Promise<void> {
    const fresh = run.workspace
    if (fresh.worktreePath && fresh !== rollback.workspace) {
      const cleaned = await cleanupWorkspace(fresh).catch((error) => ({ ok: false, errors: [error instanceof Error ? error.message : String(error)] }))
      if (!cleaned.ok) console.warn('[subagent] 续接失败后清理新工作树失败', fresh.worktreePath, cleaned.errors)
    }
    // 保留本次失败的 error 供界面与续接调用方查看；结束状态退回原记录，续接方已直接拿到错误，不再发完成通知
    Object.assign(run, rollback)
    run.notified = true
    await this.writeMetadata(run)
  }

  private async collectReview(run: Run, cleanupReview: boolean): Promise<void> {
    if (run.workspace.worktreePath && subagentEndedAbnormally(run)) run.worktreeNeedsReview = true
    try {
      const archiveDir = this.opts.archiveDir ?? join(YAN_DIR, 'subagents')
      const collected = await collectDiff(run.workspace, archiveDir, run.id)
      run.diff = collected.summary
      const changed = collected.summary.files > 0
      run.pendingOutputs = run.isolation === 'worktree' && collected.ignoredOutputs?.length ? { path: savedOutputsDir(archiveDir, run.id), files: collected.ignoredOutputs } : undefined
      if ((run.worktreeNeedsReview && run.workspace.worktreePath) || (cleanupReview && this.keepsWorktreeOnExit(run))) {
        run.review = 'pending'
        run.resultPath = run.workspace.worktreePath
      } else if (run.isolation === 'worktree' && changed) {
        if (cleanupReview) {
          if (!collected.patchPath) throw new Error(pick('未能保存改动补丁，已保留工作区', 'Could not save the patch; workspace kept'))
          run.review = 'archived'
          run.resultPath = collected.patchPath ?? run.workspace.worktreePath
          await this.cleanupRunWorkspace(run)
          if (run.outputsOverflow) {
            run.review = 'pending'
            run.resultPath = run.workspace.worktreePath
          }
        } else {
          run.review = 'pending'
          run.resultPath = run.workspace.worktreePath
        }
      } else if (run.isolation === 'worktree' && collected.ignoredOutputs?.length) {
        run.review = 'pending'
        run.resultPath = run.workspace.worktreePath
        run.error = run.error ?? (collected.nestedOutputs?.length ? nestedOutputsNote({ nested: collected.nestedOutputs }) : undefined) ?? pick(`${ignoredOnlyNote()}（${collected.ignoredOutputs.slice(0, 5).join('、')}${collected.ignoredOutputs.length > 5 ? ' 等' : ''}），无法生成补丁，已保留工作区`, `${ignoredOnlyNote()} (${collected.ignoredOutputs.slice(0, 5).join(', ')}${collected.ignoredOutputs.length > 5 ? ', …' : ''}); no patch could be made, workspace kept`)
      } else {
        run.review = 'none'
        run.resultPath = collected.patchPath
        await this.cleanupRunWorkspace(run)
      }

      await this.writeMetadata(run, collected.patchPath)
    } catch (error) {
      run.review = run.isolation === 'worktree' ? 'conflict' : 'none'
      run.error = run.error ?? pick(`读取子 Agent差异失败：${error instanceof Error ? error.message : String(error)}`, `Could not read the subagent diff: ${error instanceof Error ? error.message : String(error)}`)
      run.resultPath = run.workspace.worktreePath
      await this.writeMetadata(run)
    }
  }

  /** 做完的子 Agent 过程都在磁盘上，内存里只留最近几个，更早的等打开时再读 */
  private trimFinished(): void {
    const finished = [...this.runs.values()].filter((run) =>
      run.status !== 'running' && run.status !== 'starting' && run.notified &&
      run.reviewDecided && run.worktreeDone && run.review !== 'pending' && run.review !== 'conflict' &&
      !this.resuming.has(run.id) && !this.reviewing.has(run.id) && !this.watched.has(run.id) && run.archived && !!this.history.get(run.id))
    let count = 0
    let chars = 0
    for (const run of finished.sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))) {
      count++
      chars += run.transcriptChars ??= transcriptChars(run.transcript)
      if (count <= MIN_FINISHED_IN_MEMORY || (count <= MAX_FINISHED_IN_MEMORY && chars <= MAX_FINISHED_TRANSCRIPT_CHARS)) continue
      clearTimeout(run.pushTimer)
      this.runs.delete(run.id)
      this.pushedTranscript.delete(run.id)
      this.emitHistoric(run)
    }
  }

  private async cleanupRunWorkspace(run: Run, options: SubagentDiscardOptions = {}): Promise<PreservedOutputs | undefined> {
    let outputs: PreservedOutputs | undefined
    if (run.isolation === 'worktree') {
      const saved = await preserveIgnoredOutputs(run.workspace, this.opts.archiveDir ?? join(YAN_DIR, 'subagents'), run.id, undefined, MOVE_OVERFLOW)
      outputs = saved
      if (!saved.ok) {
        run.worktreeDone = false
        run.error = [run.error, pick(`被 .gitignore 忽略的产物没能另存（${saved.error}），已保留工作区：${run.workspace.worktreePath}`, `Outputs ignored by .gitignore could not be saved (${saved.error}); workspace kept: ${run.workspace.worktreePath}`)].filter(Boolean).join('\n')
        return outputs
      }
      if (saved.skipped?.length && !options.dropOutputs) {
        if (saved.path) run.savedOutputsPath = saved.path
        run.worktreeDone = false
        run.outputsOverflow = { skipped: saved.skipped, ...(saved.skippedSizes ? { skippedSizes: saved.skippedSizes } : {}) }
        run.error = withNote(withoutKeptNotes(run.error), skippedOutputsNote(saved, run.workspace.worktreePath))
        const stranded = strandedOutputsNote(saved)
        if (stranded) run.error = withNote(run.error, stranded)
        return outputs
      }
      if (saved.skipped?.length) run.error = withNote(run.error, droppedOutputsNote(saved))
      run.outputsOverflow = undefined
      run.pendingOutputs = undefined
      if (saved.path) {
        run.savedOutputsPath = saved.path
        if (run.error?.startsWith(ignoredOnlyNote())) run.error = pick(`${ignoredOnlyNote()}，已另存到 ${saved.path}`, `${ignoredOnlyNote()}; saved to ${saved.path}`)
        if (!run.diff?.patchPath) run.resultPath = saved.path
      }
      if (saved.nested && run.error === nestedOutputsNote({ nested: saved.nested })) run.error = undefined
      const extra = outputNotes(saved)
      if (extra.length) run.error = [run.error, ...extra].filter(Boolean).join('\n')
    }
    const result = await cleanupWorkspace(run.workspace)
    run.worktreeDone = result.ok
    if (!result.ok) run.error = [run.error, ...result.errors].filter(Boolean).join('\n')
    else {
      run.error = withoutKeptNotes(run.error)
      this.afterMove(outputs)
    }
    return outputs
  }

  private keepsWorktreeOnExit(run: Run): boolean {
    return run.isolation === 'worktree' && !!run.workspace.worktreePath && !run.worktreeDone && (run.worktreeNeedsReview || !workflowOwned(run))
  }

  private async backupOnExit(run: Run): Promise<void> {
    const archiveDir = this.opts.archiveDir ?? join(YAN_DIR, 'subagents')
    if (run.pendingOutputs?.files.length && run.workspace.worktreePath && existsSync(run.workspace.worktreePath)) {
      const saved = await preserveIgnoredOutputs(run.workspace, archiveDir, run.id).catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) }))
      if (!saved.ok) console.warn('[subagent] 退出时备份被忽略产物失败，工作树仍保留', run.id, saved.error)
    }
    await this.writeMetadata(run, run.diff?.patchPath)
    this.emit(run)
  }

  private async archiveOnExit(run: Run): Promise<void> {
    if (run.worktreeDone) return
    if (run.outputsOverflow) {
      await this.writeMetadata(run, run.diff?.patchPath)
      this.emit(run)
      return
    }

    if (run.isolation === 'worktree' && (run.review === 'pending' || run.review === 'conflict')) {
      if (this.keepsWorktreeOnExit(run)) {
        await this.backupOnExit(run)
        return
      }
      try {
        const archiveDir = this.opts.archiveDir ?? join(YAN_DIR, 'subagents')
        const collected = await collectDiff(run.workspace, archiveDir, run.id)
        if (collected.summary.files > 0 && !collected.patchPath) throw new Error(pick('未能保存改动补丁', 'Could not save the patch'))
        run.diff = collected.summary
        run.review = 'archived'
        run.resultPath = collected.patchPath ?? run.workspace.worktreePath
        await this.writeMetadata(run, collected.patchPath)
      } catch (error) {
        run.error = run.error ?? pick(`退出归档失败，已保留工作区：${error instanceof Error ? error.message : String(error)}`, `Archiving on exit failed; workspace kept: ${error instanceof Error ? error.message : String(error)}`)
        this.emit(run)
        return
      }
    }

    await this.cleanupRunWorkspace(run)
    if (run.outputsOverflow && run.review === 'archived') {
      run.review = 'pending'
      run.resultPath = run.workspace.worktreePath
    }
    await this.writeMetadata(run)
    this.emit(run)
  }

  private async writeMetadata(run: Run, patchPath?: string): Promise<void> {
    try {
      await this.history.save(this.snapshot(run), run.workspace.rootCwd, {
        limits: { totalMs: run.totalMs, stallTimeoutMs: run.idleMs, graceMs: run.graceMs },
        patchPath: patchPath ?? run.diff?.patchPath,
        ...resumeExtra(run)
      })
      run.archived = true
    } catch (error) {
      run.archived = false
      console.warn('[subagent] 保存历史失败', error)
    }
  }

  private async awaitSettled(run: Run): Promise<void> {
    if (run.settling) { try { await run.settling } catch { } }
    if (run.finalizing) { try { await run.finalizing } catch { } }
  }

  private async exclusiveReview(id: string, work: () => Promise<SubagentReviewResult>): Promise<SubagentReviewResult> {
    if (this.retiring.has(id)) return { ok: false, error: retiringError() }
    if (this.resuming.has(id)) return { ok: false, error: pick('子 Agent正在续接，等它结束后再合并或放弃', 'Subagent is resuming; merge or discard after it finishes') }
    if (this.reviewing.has(id)) return { ok: false, error: pick('这个子 Agent的改动正在合并或放弃，请稍候', 'This subagent\'s changes are being merged or discarded; wait a moment') }
    this.reviewing.add(id)
    try {
      return await work()
    } finally {
      this.reviewing.delete(id)
    }
  }

  merge(id: string): Promise<SubagentReviewResult> {
    return this.exclusiveReview(id, () => this.mergeOnce(id))
  }

  discard(id: string, options: SubagentDiscardOptions = {}): Promise<SubagentReviewResult> {
    return this.exclusiveReview(id, () => this.discardOnce(id, options))
  }

  private mergedCleanupResult(run: Run, outputs: PreservedOutputs | undefined): SubagentReviewResult {
    if (run.worktreeDone) return { ok: true, ...(outputs?.ok && outputs.nested ? { warning: nestedOutputsNote(outputs) } : {}), ...(outputs ? { outputs } : {}) }
    if (run.outputsOverflow) return { ok: true, warning: overflowMergeWarning(run.workspace.worktreePath), ...(outputs ? { outputs } : {}) }
    return { ok: false, cleanupPending: true, error: mergeCleanupPending(run) }
  }

  private async mergeOnce(id: string): Promise<SubagentReviewResult> {
    const run = this.runs.get(id)
    if (!run) return this.reviewHistory(id, 'merged')
    await this.awaitSettled(run)
    if (run.status === 'running' || run.status === 'starting') return { ok: false, error: pick('子 Agent仍在运行，结束后才能合并', 'Subagent is still running; merge after it finishes') }
    if (run.review === 'merged') {
      if (run.worktreeDone) return { ok: true }
      const outputs = await this.cleanupRunWorkspace(run)
      await this.writeMetadata(run, run.diff?.patchPath)
      this.emit(run)
      return this.mergedCleanupResult(run, outputs)
    }
    if (run.review !== 'pending' && run.review !== 'conflict' && run.review !== 'archived') {
      return { ok: false, error: pick('该任务没有待合并的改动', 'This task has no changes to merge') }
    }
    const patchPath = run.diff?.patchPath
    if (!patchPath || !run.diff?.files) {
      return { ok: false, error: pick('没有可合并的补丁，已保留工作区供检查', 'No patch to merge; workspace kept for inspection') }
    }

    try {
      if (workspaceMutationInProgress(run.workspace.rootCwd)) return workspaceBusy()
      const res = await applyPatchExclusive(run.workspace.rootCwd, patchPath, run.parentSessionId ?? run.id)
      if (!res.ok) {
        run.review = 'conflict'
        run.error = res.error
        await this.writeMetadata(run, patchPath)
        this.emit(run)
        return res
      }

      run.review = 'merged'
      run.resultPath = patchPath
      run.error = undefined
      const outputs = run.worktreeDone ? undefined : await this.cleanupRunWorkspace(run)
      await this.writeMetadata(run, patchPath)
      this.emit(run)
      return this.mergedCleanupResult(run, outputs)
    } catch (error) {
      return { ok: false, error: pick(`合并失败：${error instanceof Error ? error.message : String(error)}`, `Merge failed: ${error instanceof Error ? error.message : String(error)}`) }
    }
  }

  private async discardOnce(id: string, options: SubagentDiscardOptions): Promise<SubagentReviewResult> {
    const run = this.runs.get(id)
    if (!run) return this.reviewHistory(id, 'discarded', options)
    await this.awaitSettled(run)
    if (run.status === 'running' || run.status === 'starting') return { ok: false, error: pick('子 Agent仍在运行，先停止它', 'Subagent is still running; stop it first') }
    const previousReview = run.review
    const merged = previousReview === 'merged'
    if (merged && run.worktreeDone) return { ok: true, warning: mergedNoCleanupNote() }
    try {
      const outputs = run.worktreeDone ? undefined : await this.cleanupRunWorkspace(run, options)
      if (!run.worktreeDone) {
        const error = run.outputsOverflow ? (merged ? overflowMergedDiscardError : overflowDiscardError)(run.id, run.workspace.worktreePath ?? '', run.outputsOverflow) : run.error ?? pick('清理工作树失败，改动仍未放弃；工作树已保留', 'Could not clean up the worktree; the changes were not discarded and the workspace was kept')
        await this.writeMetadata(run, run.diff?.patchPath)
        this.emit(run)
        return { ok: false, error, ...(outputs ? { outputs } : {}) }
      }
      if (!merged) {
        run.review = 'discarded'
        run.resultPath = run.diff?.patchPath ?? run.savedOutputsPath
      }
      await this.writeMetadata(run, run.diff?.patchPath)
      this.emit(run)
      return { ok: true, ...(merged ? { warning: mergedDiscardNote() } : {}), ...(outputs ? { outputs } : {}) }
    } catch (error) {
      run.review = previousReview
      return { ok: false, error: pick(`放弃改动失败：${error instanceof Error ? error.message : String(error)}`, `Could not discard changes: ${error instanceof Error ? error.message : String(error)}`) }
    }
  }

  private async reviewHistory(id: string, review: 'merged' | 'discarded', options: SubagentDiscardOptions = {}): Promise<SubagentReviewResult> {
    const record = this.history.get(id)
    if (!record) return { ok: false, error: pick('找不到这个子 Agent', 'Subagent not found') }
    const run = { ...record.run }
    const kept = keptWorktreeOf(record)
    const alreadyMerged = run.review === 'merged'
    const cleanupRetry = alreadyMerged && run.isolation === 'worktree' && !!kept
    if (alreadyMerged && review === 'discarded' && !cleanupRetry) return { ok: true, warning: mergedNoCleanupNote() }
    if (run.review === review && !cleanupRetry) return { ok: true }
    const untrusted = kept && run.isolation === 'worktree' ? await verifyKeptWorktree(run.id, kept) : null
    if (untrusted) return { ok: false, error: pick(`保留的工作树没通过核对，没有合并或清理：${untrusted}`, `The kept worktree failed verification; nothing was merged or cleaned up: ${untrusted}`) }
    try {
      await this.history.assertReadable(id)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (review === 'merged' && run.review !== 'merged') {
      if (!['pending', 'conflict', 'archived'].includes(run.review ?? '') || !run.diff?.files || !run.diff.patchPath) {
        return { ok: false, error: pick('历史任务没有可合并的补丁', 'This past task has no patch to merge') }
      }
      const result = await applyPatchExclusive(record.rootCwd, run.diff.patchPath, run.parentSessionId ?? run.id)
      if (!result.ok) return result
      run.review = 'merged'
      run.error = undefined
      await this.history.save(run, record.rootCwd)
      this.emitHistoric(run)
    }
    const finalReview = run.review === 'merged' ? 'merged' : review
    let warning = alreadyMerged && review === 'discarded' ? mergedDiscardNote() : undefined
    let outputs: PreservedOutputs | undefined
    if (kept && run.isolation === 'worktree') {
      const saved = await preserveIgnoredOutputs(kept, this.opts.archiveDir ?? join(YAN_DIR, 'subagents'), run.id, undefined, MOVE_OVERFLOW)
      if (!saved.ok) return { ok: false, error: pick(`被 .gitignore 忽略的产物没能另存（${saved.error}），已保留工作区：${kept.worktreePath}`, `Outputs ignored by .gitignore could not be saved (${saved.error}); workspace kept: ${kept.worktreePath}`), outputs: saved }
      outputs = saved
      if (saved.nested && review === 'merged') warning = nestedOutputsNote(saved)
      if (saved.path) run.savedOutputsPath = saved.path
      const tree = kept.worktreePath ?? ''
      if (saved.skipped?.length && !(review === 'discarded' && options.dropOutputs)) {
        run.error = withNote(withoutKeptNotes(run.error), skippedOutputsNote(saved, tree))
        const stranded = strandedOutputsNote(saved)
        if (stranded) run.error = withNote(run.error, stranded)
        await this.history.save(run, record.rootCwd)
        this.emitHistoric(run)
        if (review === 'merged') return { ok: true, warning: overflowMergeWarning(tree), outputs: saved }
        return { ok: false, outputs: saved, error: (finalReview === 'merged' ? overflowMergedDiscardError : overflowDiscardError)(run.id, tree, saved) }
      }
      if (saved.skipped?.length) run.error = withNote(run.error, droppedOutputsNote(saved))
      const cleaned = await cleanupWorkspace(kept)
      delete run.pendingOutputs
      const extra = outputNotes(saved)
      if (extra.length) run.error = [run.error, ...extra].filter(Boolean).join(String.fromCharCode(10))
      if (!cleaned.ok) {
        run.error = [run.error, ...cleaned.errors].filter(Boolean).join(String.fromCharCode(10))
        await this.history.save(run, record.rootCwd)
        this.emitHistoric(run)
        return finalReview === 'merged'
          ? { ok: false, cleanupPending: true, error: pick(`补丁已合并，但工作树没能清理，可再次 merge 只重试清理（不会重复应用补丁）：${cleaned.errors.join('；') || kept.worktreePath}`, `The patch is merged, but the worktree could not be cleaned up; merge again retries the cleanup only (the patch is not applied twice): ${cleaned.errors.join('; ') || kept.worktreePath}`) }
          : { ok: false, error: pick(`工作树没能清理，改动仍未放弃：${cleaned.errors.join('；') || kept.worktreePath}`, `The worktree could not be cleaned up, so the changes were not discarded: ${cleaned.errors.join('; ') || kept.worktreePath}`) }
      }
      run.error = withoutKeptNotes(run.error)
      run.resultPath = run.diff?.patchPath ?? run.savedOutputsPath
      this.afterMove(saved)
    }
    run.review = finalReview
    await this.history.save(run, record.rootCwd)
    this.emitHistoric(run)
    return { ok: true, ...(warning ? { warning } : {}), ...(outputs ? { outputs } : {}) }
  }

  private stallLimit(run: Run): number {
    return run.runningTools.size || run.rpc.hasBackgroundWork?.() ? run.idleMs * TOOL_RUNNING_STALL_FACTOR : run.idleMs
  }

  private awaitBackground(run: Run): boolean {
    if (run.status !== 'running' || run.wrapUp || run.stopReason === 'error' || !run.rpc.hasBackgroundWork?.()) return false
    run.awaitingBackground = true
    run.latestActivity = pick('等待后台命令结束', 'Waiting for background commands to finish')
    this.armWatch(run)
    this.emit(run)
    return true
  }

  private backgroundIdle(id: string): void {
    const run = this.runs.get(id)
    if (!run?.awaitingBackground || run.status !== 'running') return
    const current = this.activeRunGuard(run)
    const since = run.lastProgressAt
    setTimeout(() => {
      if (!current() || !run.awaitingBackground || run.lastProgressAt !== since) return
      run.awaitingBackground = false
      this.settle(run)
    }, BACKGROUND_NOTICE_GRACE_MS).unref?.()
  }

  private armWatch(run: Run): void {
    if (run.wrapUp || run.quotaRecovery || (run.status !== 'running' && run.status !== 'starting')) return
    clearTimeout(run.timer)
    const at = Math.min(run.totalMs && !run.overtimeNoticed ? run.activeSince + run.totalMs : Infinity, run.lastProgressAt + this.stallLimit(run))
    run.timer = setTimeout(() => this.onWatch(run), Math.max(10, at - Date.now()))
  }

  private onWatch(run: Run): void {
    if (run.wrapUp || (run.status !== 'running' && run.status !== 'starting')) return
    const now = Date.now()
    if (run.totalMs && !run.overtimeNoticed && now >= run.activeSince + run.totalMs) this.noticeOvertime(run, run.totalMs)
    else if (now >= run.lastProgressAt + this.stallLimit(run)) void this.wrapUp(run, stallTimeoutText(this.stallLimit(run)))
    else this.armWatch(run)
  }

  private noticeOvertime(run: Run, totalMs: number): void {
    run.overtimeNoticed = true
    run.progressWarning = overtimeText(totalMs)
    this.emit(run)
    try {
      this.opts.onOvertime?.(this.snapshot(run), Math.round(totalMs / 60_000))
    } catch {
    }
    this.armWatch(run)
  }

  private async wrapUp(run: Run, text: string): Promise<void> {
    if (run.wrapUp || run.settled) return
    if (run.status !== 'running') {
      await this.fail(run.id, text, 'timeout')
      return
    }
    run.wrapUp = { reason: 'timeout', since: Date.now() }
    run.progressWarning = text
    run.latestActivity = pick(`${text}，正在收尾…`, `${text}; wrapping up…`)
    this.emit(run)
    clearTimeout(run.timer)
    const current = this.activeRunGuard(run)
    const timeout = () => current() ? this.fail(run.id, text, 'timeout') : undefined
    run.timer = setTimeout(() => void timeout(), run.graceMs)
    try {
      const res = await run.rpc.command('steer', { message: wrapUpMessage(text) }, { timeoutMs: 5000 })
      if (!res.success) await timeout()
    } catch {
      await timeout()
    }
  }

  private async waitReady(
    rpc: SubagentRpc,
    timeoutMs: number
  ): Promise<{ ok: boolean; model?: string; thinkingLevel?: string; blind?: boolean }> {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      if (!rpc.running) return { ok: false }
      try {
        const res = await rpc.command('get_state', undefined, { timeoutMs: 2000 })
        if (res.success) {
          const data = res.data as { model?: unknown; thinkingLevel?: unknown } | undefined
          return {
            ok: true,
            model: modelLabel(data?.model),
            blind: isBlind(data?.model),
            thinkingLevel: typeof data?.thinkingLevel === 'string' && data.thinkingLevel ? data.thinkingLevel : undefined
          }
        }
      } catch {
      }
      await new Promise((r) => setTimeout(r, 300))
    }
    return { ok: false }
  }

  private refreshContext(run: Run): void {
    const revision = (run.contextRevision ?? 0) + 1
    run.contextRevision = revision
    run.contextRefresh = (async () => {
      try {
        const result = await run.rpc.command('get_session_stats', undefined, { timeoutMs: 2000 })
        if (!result.success || run.contextRevision !== revision) return
        const data = result.data as { contextUsage?: unknown } | undefined
        const usage = normalizeSubagentContextUsage(data?.contextUsage)
        if (!usage) return
        run.contextUsage = usage
        this.emit(run)
      } catch {
      }
    })()
  }

  private closedForEvents(run: Run): boolean {
    return run.settled || run.status === 'cancelled' || run.status === 'error'
  }

  private reportEvent(run: Run, evt: Record<string, unknown>): void {
    try {
      this.opts.onEvent?.(run.id, evt, run)
    } catch {
    }
  }

  private flushWrites(run: Run, type: string, evt: Record<string, unknown>): void {
    const callId = typeof evt.toolCallId === 'string' ? evt.toolCallId : undefined
    if (callId && type === 'tool_execution_start' && isWriteTool(String(evt.toolName ?? ''))) {
      const path = writePathOf(evt.args)
      if (path) {
        const target = resolve(run.workspace.cwd, path)
        ;(run.writeTargets ??= new Map()).set(callId, target)
        if (run.isolation === 'shared-cwd') snapshotBefore(`${run.id}:${callId}`, path, target)
      }
    } else if (callId && type === 'tool_execution_end') {
      diskFlush.touch(run.writeTargets?.get(callId))
      if (run.isolation === 'shared-cwd') snapshotAfter(`${run.id}:${callId}`, (sides) => void noteFileWritten(run.cwd, run.parentSessionId, sides).catch(() => undefined))
      run.writeTargets?.delete(callId)
    }
    if (writesSession(type)) void latestSessionFile(this.sessionDir(run.id)).then((file) => diskFlush.touch(file))
  }

  private handleEvent(run: Run, evt: Record<string, unknown>): void {
    const type = String(evt.type ?? '')
    if (!this.closedForEvents(run) && type !== 'agent_settled' && (type !== 'auto_retry_end' || evt.success === true)) this.reportEvent(run, evt)
    if (type === 'turn_start' && !run.quotaRecovery && !this.closedForEvents(run)) this.noteQuotaAccount(run)
    if (PROGRESS_EVENTS.has(type)) {
      run.lastProgressAt = Date.now()
      run.awaitingBackground = false
    }
    if (process.env.YAN_DEBUG_SUBAGENT) {
      try {
        appendFileSync(
          join(tmpdir(), 'yan-subagent-events.log'),
          `${run.id} ${type} ${JSON.stringify(evt).slice(0, 600)}\n`,
          'utf8'
        )
      } catch {
      }
    }
    this.flushWrites(run, type, evt)
    if (type === 'context_usage') {
      const usage = normalizeSubagentContextUsage(evt.contextUsage)
      if (!usage || this.closedForEvents(run)) return
      run.contextRevision = (run.contextRevision ?? 0) + 1
      run.contextUsage = usage
      this.emit(run)
      return
    }
    if (type === 'message_start' || type === 'message_update' || type === 'message_end') {
      const raw = evt.message as PiMessage | undefined
      if (!raw) {
        if (type === 'message_update') this.applyAssistantDelta(run, evt)
        return
      }

      if (raw.role === 'assistant' && raw.stopReason) {
        run.stopReason = raw.stopReason
        if (raw.stopReason === 'error') {
          run.error = modelErrorNotice(raw.errorMessage)
          run.lastModelErrorText = modelErrorText(raw.errorMessage)
          if (type === 'message_end') logModelEvent('error', { ...modelErrorLogFields(raw.errorMessage), model: run.model, subagent: run.id, afterRetry: run.retryAttempt !== undefined })
        }
      }

      if (raw.role === 'toolResult') {
        const result = normalizeMessage(raw, run.msgSeq)?.toolCalls?.[0]
        const target = result
          ? run.transcript.find((m: UIMessage) => m.toolCalls?.some((c) => c.id === result.id))
          : undefined
        const call = target?.toolCalls?.find((c) => c.id === result?.id)
        if (result && call) {
          call.status = result.status
          call.output = result.output
          call.details = result.details
          if (result.cancelled) call.cancelled = true
          run.latestActivity = pick(`${call.name}${result.status === 'error' ? ' 失败' : ' 完成'}`, `${call.name}${result.status === 'error' ? ' failed' : ' done'}`)
          this.emit(run)
          return
        }
      }

      if (type === 'message_start' || run.streamingId === undefined) {
        run.msgSeq += 1
        run.streamingId = `m${run.msgSeq}`
      }
      if (type === 'message_start' && raw.role === 'assistant') {
        run.streamProjector = new SessionItemProjector()
        run.streamProjector.liveMessageStart({ ...raw, model: undefined }, Date.now())
      }
      const msg = normalizeMessage(raw, run.msgSeq, raw.role === 'user' ? localizeSubagentImage : undefined)
      if (!msg) return

      const idx = run.transcript.findIndex((m: UIMessage) => m.id === msg.id)
      if (idx >= 0) run.transcript[idx] = msg
      else run.transcript.push(msg)
      if (msg.role === 'user') consumePendingMessage(run, msg.text)
      const usage = toUsage(raw.usage)
      if (usage) {
        run.usageSnapshots = ingestUsageSnapshot(run.usageSnapshots, msg.id, usage)
        run.usage = addUsage(run.baseUsage, accumulateUsage(run.usageSnapshots))
      }
      if (type === 'message_end') {
        run.streamingId = undefined
        run.streamProjector = undefined
        if (raw.role === 'assistant') this.refreshContext(run)
      }
      if (run.transcript.length > MAX_TRANSCRIPT) {
        run.transcript.splice(0, run.transcript.length - MAX_TRANSCRIPT)
      }
      run.latestActivity = activityOf(msg)
      if (type === 'message_update' && raw.role === 'assistant') this.emitStream(run)
      else this.emit(run)
      return
    }

    if (type === 'tool_execution_end' && typeof evt.toolCallId === 'string') run.runningTools.delete(evt.toolCallId)
    if (type === 'tool_execution_start') {
      if (typeof evt.toolCallId === 'string') run.runningTools.add(evt.toolCallId)
      run.toolCalls = (run.toolCalls ?? 0) + 1
      if (!run.wrapUp) run.latestActivity = pick(`运行 ${String(evt.toolName ?? '工具')}`, `Running ${String(evt.toolName ?? 'tool')}`)
      this.emit(run)
      return
    }

    if (type === 'agent_end') {
      if (this.closedForEvents(run)) return
      if (evt.willRetry === true) {
        run.latestActivity = pick('模型请求失败，等待自动重试…', 'Model request failed; waiting to retry…')
        this.emit(run)
      }
      return
    }

    if (type === 'auto_retry_start') {
      if (this.closedForEvents(run)) return
      const attempt = finiteCount(evt.attempt)
      const maxAttempts = finiteCount(evt.maxAttempts)
      run.retryAttempt = attempt
      run.retryMaxAttempts = maxAttempts
      logModelEvent('retry', { ...modelErrorLogFields(evt.errorMessage ?? evt.error), attempt, max: maxAttempts, delayMs: Number(evt.delayMs ?? 0) || undefined, model: run.model, subagent: run.id })
      const errorText = modelErrorText(evt.errorMessage ?? evt.error)
      if (this.opts.quotaWatch && isQuotaWaitError(errorText)) void run.rpc.command('abort_retry').catch(() => undefined)
      else if (this.quotaRecoverable(run) && isRateLimitError(errorText)) void this.stopRetryIfQuotaFull(run)
      run.recovery = { ...run.recovery, piRetries: attempt, piMaxRetries: maxAttempts }
      run.latestActivity = retryActivity(attempt, maxAttempts)
      this.emit(run)
      return
    }

    if (type === 'auto_retry_end') {
      if (this.closedForEvents(run) || run.quotaRecovery) return
      logModelEvent('retry-end', { success: typeof evt.success === 'boolean' ? evt.success : 'unknown', attempt: run.retryAttempt, ...(evt.success === false ? modelErrorLogFields(evt.finalError ?? evt.error) : {}), model: run.model, subagent: run.id })
      if (evt.success === false) {
        run.stopReason = 'error'
        run.error = run.error ?? modelErrorNotice(evt.finalError ?? evt.error)
        run.lastModelErrorText ||= modelErrorText(evt.finalError ?? evt.error)
        run.latestActivity = run.retryAttempt !== undefined
          ? pick(`自动重试失败（已观察到第 ${run.retryAttempt} 次）`, `Auto-retry failed (attempt ${run.retryAttempt} seen)`)
          : pick('自动重试失败', 'Auto-retry failed')
      } else if (evt.success === true) {
        run.error = undefined
        run.stopReason = undefined
        run.lastModelErrorText = undefined
        run.retryAttempt = undefined
        run.recovery = run.recovery?.resumed ? { resumed: true } : undefined
        run.latestActivity = pick('自动重试成功，继续', 'Auto-retry succeeded; continuing')
      } else {
        run.latestActivity = pick('自动重试结束（结果未知）', 'Auto-retry ended (outcome unknown)')
      }
      this.emit(run)
      return
    }

    if (type === 'agent_settled') {
      if (this.closedForEvents(run) || run.quotaRecovery) return
      if (this.canWaitForQuota(run)) {
        void this.waitForQuota(run)
        return
      }
      if (this.canResumeAfterModelError(run)) {
        void this.resumeAfterModelError(run)
        return
      }
      const authProvider = this.authBlipProvider(run)
      if (authProvider) {
        void this.resumeAfterAuthBlip(run, authProvider)
        return
      }
      if (this.awaitBackground(run)) return
      this.settle(run)
    }
  }

  private applyAssistantDelta(run: Run, evt: Record<string, unknown>): void {
    const ev = evt.assistantMessageEvent as Record<string, unknown> | undefined
    const projector = run.streamProjector
    if (!ev || !projector || run.streamingId === undefined) return
    const idx = run.transcript.findIndex((m: UIMessage) => m.id === run.streamingId)
    if (idx < 0) return
    projector.liveAssistantDelta(ev, Date.now())
    const content = projector.streamingContent()
    if (!content) return
    const msg: UIMessage = {
      ...run.transcript[idx],
      text: content.text,
      thinking: content.thinking || undefined,
      toolCalls: content.calls.length ? content.calls : undefined
    }
    run.transcript[idx] = msg
    const usage = toUsage(evt.usage as PiMessage['usage'])
    if (usage) {
      run.usageSnapshots = ingestUsageSnapshot(run.usageSnapshots, run.streamingId, usage)
      run.usage = addUsage(run.baseUsage, accumulateUsage(run.usageSnapshots))
    }
    run.latestActivity = activityOf(msg)
    this.emitStream(run)
  }

  private quotaRecoverable(run: Run): boolean {
    return !!this.opts.quotaWatch && !!subagentQuotaProvider(run.model) && run.status === 'running' && !run.wrapUp &&
      (run.quotaBounces ?? 0) < QUOTA_BOUNCE_LIMIT
  }

  private canWaitForQuota(run: Run): boolean {
    return this.quotaRecoverable(run) && run.stopReason === 'error' && (isQuotaWaitError(run.lastModelErrorText) || isRateLimitError(run.lastModelErrorText))
  }

  // Anthropic 额度用尽和瞬时限流是同一句 429，只有额度窗口能分清。查询赶不上这次退避也没关系，下一次重试或收口时会再查。
  private async stopRetryIfQuotaFull(run: Run): Promise<void> {
    const { rpc, retryAttempt } = run
    const info = await this.opts.quotaWatch!.check(run.model!).catch(() => null)
    if (!info || !blockedQuotaWindows(info.windows).length) return
    if (this.runs.get(run.id) !== run || run.rpc !== rpc || run.settled || run.quotaRecovery || run.retryAttempt !== retryAttempt || !this.quotaRecoverable(run)) return
    await rpc.command('abort_retry').catch(() => undefined)
  }

  private noteQuotaAccount(run: Run): void {
    const provider = subagentQuotaProvider(run.model)
    run.quotaAccount = provider ? this.opts.quotaWatch?.activeAccount?.(provider).catch(() => undefined) : undefined
  }

  private quotaRecoveryIsLive(run: Run, recovery: QuotaRecovery): boolean {
    return this.runs.get(run.id) === run && run.quotaRecovery === recovery && run.status === 'running' && !run.settled
  }

  async quotaAccountChanged(provider?: string, account?: { key: string; label: string; switched: boolean }): Promise<void> {
    const activeKeys = new Map<string, Promise<string | undefined>>()
    await Promise.all([...this.runs.values()].map(async (run) => {
      const recovery = run.quotaRecovery
      if (!recovery || !this.quotaRecoveryIsLive(run, recovery) || (provider && provider !== recovery.provider)) return
      let activeKey = activeKeys.get(recovery.provider)
      if (!activeKey) {
        activeKey = account ? Promise.resolve(account.key) : this.opts.quotaWatch?.activeAccount?.(recovery.provider).catch(() => undefined)
        if (!activeKey) return
        activeKeys.set(recovery.provider, activeKey)
      }
      const [key, failedKey] = await Promise.all([activeKey, recovery.failedAccount])
      if (!key || key === failedKey || (!failedKey && !account?.switched) || !this.quotaRecoveryIsLive(run, recovery)) return
      await this.resumeAfterQuota(run, { label: account?.label })
    }))
  }

  private async quotaDecision(run: Run): Promise<{ ready: boolean; resetAt?: number; nextCheckAt: number; accounts: number; full: boolean } | null> {
    const info = await this.opts.quotaWatch!.check(run.model!).catch(() => null)
    if (!info) return null
    const now = Date.now()
    return { ...(info.windows.length ? decideQuotaResume(info.windows, now) : { ready: false, nextCheckAt: now + QUOTA_RESUME_POLL_MS }), accounts: info.accounts, full: blockedQuotaWindows(info.windows).length > 0 }
  }

  private async waitForQuota(run: Run): Promise<void> {
    const recovery: QuotaRecovery = { provider: subagentQuotaProvider(run.model)!, failedAccount: run.quotaAccount ?? Promise.resolve(undefined) }
    run.quotaRecovery = recovery
    const live = (): boolean => this.quotaRecoveryIsLive(run, recovery)
    clearTimeout(run.timer)
    run.quotaBounces = (run.quotaBounces ?? 0) + 1
    this.reportEvent(run, { type: 'subagent_quota_recovery' })
    const first = await this.quotaDecision(run)
    if (!live()) return
    if (!first || (!first.full && isRateLimitError(run.lastModelErrorText))) {
      this.settle(run)
      return
    }
    const needsAccount = (decision: { resetAt?: number; accounts: number }): boolean =>
      decision.accounts > 1 && (decision.resetAt === undefined || decision.resetAt - Date.now() > QUOTA_SWITCH_AFTER_MS)
    if (needsAccount(first) && await this.trySpareAccount(run, recovery)) return
    if (!live() || (!first.ready && this.stopForLongQuotaWait(run, first))) return
    run.quotaWait = { since: Date.now(), resetAt: first.resetAt, accounts: first.accounts, needsAccount: needsAccount(first) }
    run.stopReason = undefined
    run.error = undefined
    run.latestActivity = quotaWaitActivity(run.quotaWait)
    this.emit(run)
    try {
      this.opts.quotaWatch!.waiting(this.snapshot(run))
    } catch {
    }
    const schedule = (at: number): void => {
      clearTimeout(run.timer)
      run.timer = setTimeout(() => void tick(), Math.max(1000, at - Date.now()))
    }
    const tick = async (): Promise<void> => {
      if (!live() || !run.quotaWait) return
      const next = await this.quotaDecision(run)
      if (!live() || !run.quotaWait) return
      if (next?.ready) {
        await this.resumeAfterQuota(run)
        return
      }
      if (next && needsAccount(next) && await this.trySpareAccount(run, recovery)) return
      if (!live() || !run.quotaWait || (next && this.stopForLongQuotaWait(run, next))) return
      if (next && (next.resetAt !== run.quotaWait.resetAt || next.accounts !== run.quotaWait.accounts || needsAccount(next) !== run.quotaWait.needsAccount)) {
        run.quotaWait = { ...run.quotaWait, resetAt: next.resetAt, accounts: next.accounts, needsAccount: needsAccount(next) }
        run.latestActivity = quotaWaitActivity(run.quotaWait)
        this.emit(run)
      }
      schedule(next?.nextCheckAt ?? Date.now() + QUOTA_RESUME_POLL_MS)
    }
    schedule(first.ready ? Date.now() + QUOTA_RESUME_POLL_MS : first.nextCheckAt)
  }

  private stopForLongQuotaWait(run: Run, decision: { resetAt?: number; accounts: number }): boolean {
    const remaining = decision.resetAt === undefined ? Infinity : decision.resetAt - Date.now()
    if (remaining <= QUOTA_GIVE_UP_AFTER_MS) return false
    const reset = decision.resetAt === undefined ? '' : new Date(decision.resetAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    const resetEn = decision.resetAt === undefined ? '' : new Date(decision.resetAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    const noSpare = decision.accounts > 1 ? pick('其他账号也没有额度，', 'no other account has quota, ') : ''
    run.quotaWait = undefined
    run.stopReason = 'error'
    run.error = reset
      ? pick(`额度用完，${noSpare}约 ${reset} 才重置，超过 30 分钟，已停下汇报。额度恢复或换号后可续派，也可以改用别的模型。`, `Quota exhausted; ${noSpare}it resets around ${resetEn}, more than 30 minutes away, so the subagent stopped to report. Resume it after the quota resets or after switching accounts, or use another model.`)
      : pick(`额度用完，${noSpare}查不到重置时间，已停下汇报。额度恢复或换号后可续派，也可以改用别的模型。`, `Quota exhausted; ${noSpare}the reset time is unknown, so the subagent stopped to report. Resume it after the quota resets or after switching accounts, or use another model.`)
    this.settle(run)
    return true
  }

  private async trySpareAccount(run: Run, recovery: QuotaRecovery): Promise<boolean> {
    const failedKey = await recovery.failedAccount
    if (!this.quotaRecoveryIsLive(run, recovery)) return true
    const label = await this.opts.quotaWatch!.switchAccount?.(this.snapshot(run), failedKey).catch(() => null)
    logModelEvent('account-switch', { reason: 'quota', outcome: label ? 'continuing' : 'none', model: run.model, subagent: run.id })
    if (!this.quotaRecoveryIsLive(run, recovery)) return true
    if (!label) return false
    if (typeof label !== 'string') {
      if (!run.model || subagentQuotaProvider(run.model) !== recovery.provider) return false
      const modelId = run.model.slice(run.model.indexOf('/') + 1)
      const result = await run.rpc.command('set_model', { provider: label.slot, modelId }).catch(() => null)
      if (!this.quotaRecoveryIsLive(run, recovery)) return true
      if (!result?.success) return false
      run.model = `${label.slot}/${modelId}`
      if (run.forkSource) run.forkSource = { ...run.forkSource, model: run.model }
      await this.writeMetadata(run)
      if (!this.quotaRecoveryIsLive(run, recovery)) return true
    }
    await this.resumeAfterQuota(run, { label: typeof label === 'string' ? label : label.label })
    return true
  }

  private async resumeAfterQuota(run: Run, account?: { label?: string }): Promise<void> {
    const current = this.activeRunGuard(run)
    const waited = run.quotaWait ? Date.now() - run.quotaWait.since : 0
    const message = account ? continuationPrompt('account-switch', 'subagent') : SUBAGENT_QUOTA_RESUME_PROMPT
    run.activeSince += waited
    run.quotaRecovery = undefined
    run.quotaWait = undefined
    run.stopReason = undefined
    run.error = undefined
    run.lastModelErrorText = undefined
    run.retryAttempt = undefined
    run.lastProgressAt = Date.now()
    run.latestActivity = account?.label
      ? pick(`额度用完，已换到 ${account.label} 继续…`, `Quota exhausted; continuing on ${account.label}…`)
      : account ? pick('账号已切换，继续原任务…', 'Account changed; continuing the task…')
        : pick('额度已恢复，继续原任务…', 'Quota restored; continuing the task…')
    this.noteQuotaAccount(run)
    this.reportEvent(run, { type: 'subagent_quota_resumed' })
    this.armWatch(run)
    this.emit(run)
    try {
      const res = await run.rpc.command('prompt', { message }, { timeoutMs: 10_000 })
      if (!current() || run.quotaRecovery) return
      if (!res.success) {
        await this.fail(run.id, res.error ?? pick('额度恢复后续跑失败', 'Could not continue after quota recovery'))
        return
      }
      while (run.queued?.length) {
        if (run.status !== 'running' || run.settled) return
        const item = run.queued[0]
        const sent = await run.rpc.command('prompt', { message: forwardedMessage(item.text, item.mode, item.from), ...imagePayload(item.images), streamingBehavior: item.mode }, { timeoutMs: promptTimeout(item.images) })
        if (!current() || run.quotaRecovery) return
        if (!sent.success) {
          await this.fail(run.id, sent.error ?? pick('额度恢复后送出排队的追加信息失败', 'Could not deliver a queued message after quota recovery'))
          return
        }
        run.queued.shift()
      }
    } catch (error) {
      if (current() && !run.quotaRecovery) await this.fail(run.id, error instanceof Error ? error.message : String(error))
    }
  }

  private canResumeAfterModelError(run: Run): boolean {
    return run.status === 'running' && run.stopReason === 'error' && !run.wrapUp && !run.recovery?.resumed &&
      run.retryAttempt === undefined && isTransientModelError(run.lastModelErrorText)
  }

  private authBlipProvider(run: Run): string | undefined {
    if (run.status !== 'running' || run.stopReason !== 'error' || run.wrapUp || run.settled || this.authBlipRuns.has(run.activation)) return undefined
    const provider = providerOfModelLabel(run.model)
    if (!provider || !isAuthBlip(run.lastModelErrorText, { retried: run.retryAttempt !== undefined, continued: !!run.recovery?.resumed })) return undefined
    return isAuthBlipRecoverable(run.lastModelErrorText) ? provider : undefined
  }

  private async resumeAfterAuthBlip(run: Run, provider: string): Promise<void> {
    const { activation, rpc } = run
    this.authBlipRuns.add(activation)
    const live = (): boolean => run.activation === activation && run.rpc === rpc && !run.settled && run.status === 'running'
    try {
      if (!(await providerUsesOAuth(provider)) || !live()) {
        if (live()) this.settle(run)
        return
      }
      run.recovery = { ...run.recovery, resumed: true }
      run.stopReason = undefined
      run.error = undefined
      run.latestActivity = pick('登录状态被拒绝，5 秒后在同一会话重试（1/1）…', 'Sign-in was rejected; retrying in the same session in 5 seconds (1/1)…')
      run.lastProgressAt = Date.now()
      this.armWatch(run)
      this.emit(run)
      await waitAuthBlip(this.opts.authBlipDelayMs ?? AUTH_BLIP_RETRY_MS)
      if (!live()) return
      await this.sendModelErrorContinuation(run)
    } finally {
      this.authBlipRuns.delete(activation)
    }
  }

  private async resumeAfterModelError(run: Run): Promise<void> {
    run.recovery = { ...run.recovery, resumed: true }
    run.stopReason = undefined
    run.error = undefined
    run.latestActivity = pick('模型请求中断且未自动重试，正在同一会话自动续跑（1/1）…', 'Model request interrupted without retry; continuing in the same session (1/1)…')
    run.lastProgressAt = Date.now()
    this.armWatch(run)
    this.emit(run)
    await this.sendModelErrorContinuation(run)
  }

  private async sendModelErrorContinuation(run: Run): Promise<void> {
    const { activation, rpc } = run
    const failed = (): void => {
      if (run.activation !== activation || run.rpc !== rpc || run.settled || run.status !== 'running') return
      run.stopReason = 'error'
      run.error = modelErrorNotice(run.lastModelErrorText)
      this.settle(run)
    }
    try {
      const res = await run.rpc.command('prompt', { message: continuationPrompt('model-error', 'subagent') }, { timeoutMs: 10_000 })
      if (!res.success) failed()
    } catch {
      failed()
    }
  }

  private settle(run: Run): void {
    run.settled = true
    run.quotaRecovery = undefined
    clearTimeout(run.timer)
    const unsent = run.queued?.length ?? 0
    run.queued = undefined
    run.quotaWait = undefined
    const cancelled = run.status === 'cancelled' || (run.stopReason === 'aborted' && !run.wrapUp)
    const modelFailed = !cancelled && run.stopReason === 'error'
    const wrapped = !cancelled && !modelFailed ? run.wrapUp : undefined
    run.status = cancelled ? 'cancelled' : modelFailed ? 'error' : 'done'
    run.endReason = run.status === 'cancelled' ? 'stopped' : modelFailed ? 'model-error' : (wrapped?.reason ?? 'completed')
    run.wrapUp = undefined
    run.progressWarning = undefined
    run.endedAt = Date.now()
    if (modelFailed) run.error = run.error ?? modelErrorNotice(undefined)
    if (modelFailed) logModelEvent('subagent-model-error', { ...modelErrorLogFields(run.lastModelErrorText), model: run.model, subagent: run.id, piRetries: run.recovery?.piRetries, resumed: run.recovery?.resumed })
    if (unsent) {
      run.error = [run.error, pick(`额度等待期间收下的 ${unsent} 条追加信息没有送出；续接后再发`, `${unsent} queued message(s) were not delivered while waiting for quota; send them again after resuming`)].filter(Boolean).join('\n')
    }
    run.latestActivity = modelFailed
      ? modelFailureActivity(run.recovery)
      : cancelled ? pick('已停止', 'Stopped') : wrapped ? pick('超时，已收尾', 'Timed out; wrapped up') : pick('已完成', 'Done')
    this.emit(run)
    run.settling = (async () => {
      await this.waitTranscriptQuiet(run)
      await run.contextRefresh
      try {
        await run.rpc.close()
      } catch {
      }
      await this.finalize(run, false)
    })().catch((error) => console.warn('[subagent] 收尾失败', error))
  }

  private async waitTranscriptQuiet(run: Run, quietMs = 600, maxMs = 5000): Promise<void> {
    const snapshot = (): string =>
      JSON.stringify(
        run.transcript.map((m) => [
          m.id,
          m.text.length,
          m.toolCalls?.map((c) => [c.name, c.status, c.output?.length ?? 0]) ?? []
        ])
      )
    let last = snapshot()
    let changedAt = Date.now()
    const started = Date.now()
    while (Date.now() - started < maxMs) {
      await new Promise((r) => setTimeout(r, 150))
      const now = snapshot()
      if (now !== last) {
        last = now
        changedAt = Date.now()
        continue
      }
      if (Date.now() - changedAt >= quietMs) return
    }
  }
}

function workflowOwned(run: { parentMessageId?: string; parentMessageIds?: readonly string[] }): boolean {
  return !!workflowIdOfAnchor(run.parentMessageId) || !!run.parentMessageIds?.some((anchor) => !!workflowIdOfAnchor(anchor))
}

function countRemovedFiles(patch: string): number {
  return patch.match(/^deleted file mode /gm)?.length ?? 0
}

const idleKeptNote = (reason: string): string => pick(`闲置工作树没有自动清理：${reason}；由主会话或用户合并、放弃`, `Idle worktree was not cleaned up automatically: ${reason}; merge or discard it from the main session or the app`)
const retiringError = (): string => pick('正在清理这个子 Agent的闲置工作树（先存补丁和产物），请稍后再试', 'This subagent\'s idle worktree is being cleaned up (patch and outputs are saved first); try again shortly')
const staleOwnerError = (): string => pick('这个子 Agent是上次启动时由还没保存的会话派出的，归属无法确认；只能由用户在界面里续接、合并或放弃', 'This subagent was started last session by a conversation that had not been saved yet, so its owner cannot be confirmed; only the user can resume, merge or discard it in the app')
const withheldOutputsNote = (files: readonly string[]): string => pick(`可能含凭据的被忽略文件没有另存，只记下文件名：${files.slice(0, 10).join('、')}${files.length > 10 ? ' 等' : ''}`, `Ignored files that may hold credentials were not saved; only their names are recorded: ${files.slice(0, 10).join(', ')}${files.length > 10 ? ', …' : ''}`)

function movedOutputsNote(saved: { moved?: string[]; movedFiles?: number; movedBytes?: number; path?: string }): string | undefined {
  if (!saved.moved?.length) return undefined
  const list = `${saved.moved.slice(0, 5).join(pick('、', ', '))}${saved.moved.length > 5 ? pick(' 等', ' and more') : ''}`
  return pick(`被忽略的产物超出 200MB 另存上限的部分已整体搬到另存目录（没有拷贝）：${list}，${saved.movedFiles ?? 0} 个文件，约 ${outputBytesText(saved.movedBytes ?? 0)}，在 ${saved.path ?? ''}`, `Ignored outputs beyond the 200MB save limit were moved (not copied) to the saved-outputs folder: ${list}, ${saved.movedFiles ?? 0} file(s), about ${outputBytesText(saved.movedBytes ?? 0)}, in ${saved.path ?? ''}`)
}

function outputNotes(saved: { nested?: string[]; links?: string[]; withheld?: string[]; moved?: string[]; movedFiles?: number; movedBytes?: number; path?: string }): string[] {
  const moved = movedOutputsNote(saved)
  return [
    ...(saved.nested ? [nestedOutputsNote(saved)] : []),
    ...(moved ? [moved] : []),
    ...(saved.links?.length ? [pick(`被忽略的产物里有穿过链接的路径，没有另存：${saved.links.slice(0, 5).join('、')}${saved.links.length > 5 ? ' 等' : ''}`, `Some ignored outputs pass through links and were not saved: ${saved.links.slice(0, 5).join(', ')}${saved.links.length > 5 ? ', …' : ''}`)] : []),
    ...(saved.withheld?.length ? [withheldOutputsNote(saved.withheld)] : [])
  ]
}

function usableParentSession(id: string | undefined): string | undefined {
  return id && !id.startsWith('pending:') ? id : undefined
}

export function approvalOriginFor(
  live: { parentSessionId?: string; parentRunId?: string } | undefined,
  fallback: { parentSessionId?: string; parentRunId?: string },
  subagentId: string
): SubagentApprovalOrigin {
  const sessionId = usableParentSession(live?.parentSessionId ?? fallback.parentSessionId)
  const runId = live?.parentRunId ?? fallback.parentRunId
  return { ...(sessionId ? { sessionId } : {}), ...(runId ? { runId } : {}), subagentId }
}

function modelLabel(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { provider, id } = raw as { provider?: unknown; id?: unknown }
  if (typeof id !== 'string' || !id) return undefined
  return typeof provider === 'string' && provider ? `${provider}/${id}` : id
}

// pi 遇到看不了图的模型只把图换成一句占位文字，子代理和主会话都不知道图没了
function isBlind(raw: unknown): boolean {
  const input = (raw as { input?: unknown } | undefined)?.input
  return Array.isArray(input) && !input.includes('image')
}

function modelWithoutThinking(requested: string): string {
  const cut = requested.lastIndexOf(':')
  return (cut > 0 && THINKING_LEVELS.includes(requested.slice(cut + 1).trim().toLowerCase()) ? requested.slice(0, cut) : requested).trim()
}

function modelMismatch(requested: string, actual: string): boolean {
  const want = modelWithoutThinking(requested)
  if (!want.includes('/') || want.includes('*')) return false
  return want.toLowerCase() !== actual.toLowerCase()
}

function finiteCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined
}

function stripForwardedPrefix(text: string): string {
  const match = FORWARDED_MSG_PREFIX.exec(text)
  return (match ? text.slice(match[0].length) : text).trim()
}

function messageSeqOf(id: string): number {
  const match = /^m(\d+)$/.exec(id)
  return match ? Number(match[1]) : 0
}

function hasDeliveredUserMessage(run: Run, afterSeq: number, text: string): boolean {
  const wanted = text.trim()
  for (let i = run.transcript.length - 1; i >= 0; i -= 1) {
    const item = run.transcript[i]
    if (messageSeqOf(item.id) <= afterSeq) break
    if (item.role === 'user' && stripForwardedPrefix(item.text) === wanted) return true
  }
  return false
}

function consumePendingMessage(run: Run, text: string): void {
  if (!run.pendingMessages.length) return
  const plain = stripForwardedPrefix(text)
  const exact = run.pendingMessages.findIndex((item) => item.trim() === plain || plain.endsWith(item.trim()))
  if (exact >= 0) run.pendingMessages.splice(exact, 1)
}

function forwardedMessage(text: string, mode: SubagentSendMode | 'resume' | 'interrupted' | 'incomplete', from: SubagentSendFrom): string {
  const label = from === 'user' ? '【用户追加】' : '【主会话追加】'
  const timing = mode === 'interrupted'
    ? '你上一轮在应用退出时被中断，原会话与工作目录都还在；先核对已有的工具结果和文件状态，接着做完被打断的工作，不重复已完成的操作，并处理这条消息'
    : mode === 'incomplete'
    ? toModelText(pick('你上一轮没有正常完成；先核对已有结果和文件，再接着做，不重复已完成的操作', 'Your previous turn did not complete. Verify the existing results and files before continuing, and do not repeat completed actions.'))
    : mode === 'resume'
    ? '你已经完成过原任务，这是新的消息；在之前的工作基础上继续'
    : mode === 'steer' ? '请在继续之前先考虑这条信息' : '这是在你完成原任务后补充的要求'
  return `${label}${timing}；仍在原任务范围内工作。\n\n${text}`
}

function addUsage(base: SubagentUsageTotals | undefined, next: SubagentUsageTotals): SubagentUsageTotals {
  if (!base || base.reportedMessages <= 0) return next
  const sum = (a: number | null, b: number | null): number | null => (a === null && b === null ? null : (a ?? 0) + (b ?? 0))
  return {
    input: sum(base.input, next.input),
    output: sum(base.output, next.output),
    cacheRead: sum(base.cacheRead, next.cacheRead),
    cacheWrite: sum(base.cacheWrite, next.cacheWrite),
    totalTokens: sum(base.totalTokens, next.totalTokens),
    cost: sum(base.cost, next.cost),
    reportedMessages: base.reportedMessages + next.reportedMessages
  }
}

function keptWorktreeOf(record: SubagentHistoryRecord | undefined): PreparedWorkspace | undefined {
  const workspace = record?.resume?.workspace
  return workspace?.worktreePath && existsSync(workspace.worktreePath) ? workspace : undefined
}

function worktreeAlive(run: Run): boolean {
  return run.isolation === 'worktree' && !run.worktreeDone && (run.review === 'pending' || run.review === 'conflict')
}

const MAX_DIRECT_USER_MESSAGES = 50
const MAX_DIRECT_USER_MESSAGE_CHARS = 3000

function recordDirectUserMessage(run: Run, text: string): void {
  const cleaned = text.trim()
  if (!cleaned) return
  run.userMessages.push(cleaned.length > MAX_DIRECT_USER_MESSAGE_CHARS ? cleaned.slice(0, MAX_DIRECT_USER_MESSAGE_CHARS) : cleaned)
  if (run.userMessages.length > MAX_DIRECT_USER_MESSAGES) run.userMessages.splice(0, run.userMessages.length - MAX_DIRECT_USER_MESSAGES)
}

function resumeExtra(run: Run): { resume?: ResumeMeta } {
  const meta: ResumeMeta & { fastMode?: FastMode } = { fastMode: run.fastMode }
  if (run.launch) {
    meta.launch = run.launch
    meta.launchDigest = launchDigest(run.launch)
  }
  if (run.forkSource) meta.forkLaunch = persistableForkLaunch(run.forkSource)
  if (run.parentSessionFile) meta.parentSessionFile = run.parentSessionFile
  if (run.userMessages.length) meta.userMessages = [...run.userMessages]
  if (run.isolation === 'worktree' && run.workspace.worktreePath) meta.workspace = run.workspace
  const antigravitySessionId = antigravitySessionOf(run)
  if (antigravitySessionId) meta.antigravitySessionId = antigravitySessionId
  return Object.keys(meta).length ? { resume: meta } : {}
}

function antigravitySessionOf(run: Run | undefined): string | undefined {
  if (!run) return undefined
  if (run.rpc instanceof AntigravitySubagentRpc) run.antigravitySessionId = run.rpc.antigravitySessionId ?? run.antigravitySessionId
  return run.antigravitySessionId
}

function resumeBrief(run: SubagentRun): SubagentBrief {
  if (run.brief) return run.brief
  const parsed = parseSubagentBrief(undefined, run.task)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.brief
}

const imageChars = (images: UIMessage['images']): number => images?.reduce((total, image) => total + image.data.length, 0) ?? 0

function transcriptChars(transcript: readonly UIMessage[]): number {
  let total = 0
  for (const message of transcript) {
    total += message.text.length + (message.thinking?.length ?? 0) + imageChars(message.images)
    for (const call of message.toolCalls ?? []) total += (call.output?.length ?? 0) + imageChars(call.images) + (JSON.stringify(call.args)?.length ?? 0) + (JSON.stringify(call.details)?.length ?? 0)
  }
  return total
}

function lastMessageSeq(transcript: readonly UIMessage[]): number {
  let max = transcript.length
  for (const message of transcript) {
    const match = /^m(\d+)$/.exec(message.id)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return max
}

async function latestSessionFile(dir: string): Promise<string | undefined> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  let best: { path: string; mtime: number } | undefined
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
    const path = join(dir, entry.name)
    const mtime = (await stat(path).catch(() => undefined))?.mtimeMs
    if (mtime !== undefined && (!best || mtime > best.mtime)) best = { path, mtime }
  }
  return best?.path
}


function quotaWaitActivity(wait: NonNullable<SubagentRun['quotaWait']>): string {
  const reset = wait.resetAt !== undefined ? pick(`（约 ${new Date(wait.resetAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 重置）`, `(resets around ${new Date(wait.resetAt).toLocaleString('en-US', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })})`) : ''
  return wait.accounts > 1
    ? pick(`额度用尽${reset}：可在额度页换号，换号或额度恢复后自动继续`, `Quota exhausted${reset}: switch account on the quota page, or it continues when quota is restored`)
    : pick(`额度用尽，等额度恢复${reset}后自动继续`, `Quota exhausted; continues automatically when quota is restored${reset}`)
}

function modelFailureActivity(recovery: SubagentRecovery | undefined): string {
  if (recovery?.resumed) return pick('自动续跑 1 次后仍失败', 'Still failing after 1 auto-continue')
  if (recovery?.piRetries) return pick(`自动重试 ${recovery.piRetries} 次后仍失败`, `Still failing after ${recovery.piRetries} auto-retries`)
  return pick('模型返回错误（未自动重试）', 'Model returned an error (no auto-retry)')
}

function retryActivity(attempt: number | undefined, maxAttempts: number | undefined): string {
  if (attempt === undefined) return pick('模型请求失败，正在自动重试…', 'Model request failed; retrying…')
  return maxAttempts === undefined || maxAttempts < attempt
    ? pick(`模型请求失败，正在自动重试（第 ${attempt} 次）`, `Model request failed; retrying (attempt ${attempt})`)
    : pick(`模型请求失败，正在自动重试（第 ${attempt}/${maxAttempts} 次）`, `Model request failed; retrying (attempt ${attempt}/${maxAttempts})`)
}

function activityOf(msg: UIMessage): string {
  if (msg.role === 'assistant') {
    const first = msg.text.split('\n').map((x) => x.trim()).find(Boolean)
    if (first) return first.slice(0, 80)
    if (msg.toolCalls?.length) return pick(`调用 ${msg.toolCalls[msg.toolCalls.length - 1].name}`, `Calling ${msg.toolCalls[msg.toolCalls.length - 1].name}`)
    if (msg.thinking) return pick('推理中…', 'Thinking…')
    return pick('生成中…', 'Generating…')
  }
  // 任务或追加信息刚发给模型、还没有回复时，进度行别把整段任务原文再显示一遍
  if (msg.role === 'user') return pick('等待模型回复…', 'Waiting for the model…')
  return msg.text.split('\n').find(Boolean)?.slice(0, 80) ?? pick('处理中…', 'Working…')
}
