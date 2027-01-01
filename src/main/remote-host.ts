import { userMessageSent } from './browser/user-handoff'
import { sendProjectMessage } from './remote-project'
import { quotaResumes } from './quota-resume-link'
import type { BrowserWindow } from 'electron'
import { nativeImage } from 'electron'
import { isWithin, pathKey } from './file-path-gate'
import { join, basename } from 'node:path'
import type { BigIntStats } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { privateTransferFile } from './inkstone-mcp/file-privacy'
import { pick } from '../shared/ui-lang'
import type { UIMessage } from '../shared/ui-message'
import { briefDisplay, briefPrompt } from '../shared/subagent-brief'
import { remoteHistoryPage, remoteToolCall } from '../shared/remote-history-page'
import { PROMPT_SUGGESTION_STATUS_KEY } from '../shared/prompt-suggestion'
import { normalizeSuggestionInk } from '../shared/suggestion-ink'
import { approvalLog } from './approval-log'
import { approvalDigest, applyHumanApproval, remoteApprovalQuestion } from './remote-approval'
import { deliverProtectedAnswer, remoteUiQuestion } from './remote-protected-question'
import type { PiRemoteTarget } from './pi-remote'
import type { ApprovalBroker } from './approval-broker'
import { localizeImage } from './image-store'
import { cachedTitles, manualTitles, setManualTitle } from './title'
import { getSettings } from './settings'
import { setSessionSpeed } from './session-speed'
import { activeSpeed, fastModeSupported, sessionSpeed } from '../shared/fast-mode'
import { autoCompactAt, DEFAULT_AUTO_COMPACT_TOKENS } from '../shared/context-limits'
import { modelKey } from '../shared/model-selection'
import { codexNumber, expandProviderOrder, nativeProvider, resolveLegacyChoice } from '../shared/codex-provider'
import { boundCodex } from './codex-bindings'
import { clampThinkingLevel } from '../shared/model-capabilities'
import { readInitialThinkingLevel } from './pi-runtime-prefs'
import { listSessions } from './sessions'
import { scrubRemoteError, type RemoteArtifactFile, type RemoteCommand, type RemoteOperationResult } from './remote-server'
import { subagentReviewGate } from '../shared/subagent-review-gate'
import { remoteNoticeOf } from './remote-activity'
import { REMOTE_ARTIFACT_MAX_BYTES, REMOTE_INSIGHT_MAX_FILES } from '../shared/remote-protocol'
import type { RemoteThinking, RemoteChangedFile, RemoteDiffFile, RemoteInsight, RemoteSessionChanges, RemoteSessionDiff, RemoteSessionStats, RemoteAnswer, RemoteArtifact, RemotePendingQuestion, RemoteHumanApproval, RemoteProtectedAnswer, RemoteQueue, RemoteQueueOp } from '../shared/remote-protocol'
import { normalizeChainKey, isRepresentative, chainForFile } from '../shared/session-chain'
import { YAN_DIR } from './paths'
import { managedAttachment } from './attachment-file'
import { readChanges } from './git-inspect'
import { listRefs, readRepoSnapshot, resolveRepo } from './git-service'
import { runGitAction } from './git-actions'
import { setSessionFlags } from './session-layout'
import { closeBrowserForSessions } from './session-browser-cleanup'
import { searchSessionText } from './session-search'
import { deleteSessionChain } from './session-delete'
import { createHash, randomUUID } from 'node:crypto'
import { isSubagentNotice } from '../shared/subagent-notice'
import { FORWARDED_MSG_PREFIX, isForkDirective, isHostTextNotice } from '../shared/host-notice-text'
import { buildAgentMessage, isMailedMessage, parseAgentMessage } from '../shared/session-message'
import { redactPatch } from '../shared/redact-patch'
import { planQueueEditOp } from './queue-edit'
import type { GitChangeEntry } from '../shared/git'
import type { AssistantArtifact, ExtensionUiRequest, ModelInfo, QueueItem, QueueState, RunnerStatus, SessionStats, SessionState, SessionSummary, SessionTodo, SubagentRun, UIToolCall } from '../shared/ipc'
import type { RunSnapshot } from '../shared/runs'
import { SessionEntriesLite } from './session-entries-lite'
import { sessionResumeError } from './session-reader'
import { readTaskPlanLog, taskPlanLogPath } from './task-plan-store'
import { sameVersion } from './session-file-version'
import { taskPlanLogEntry } from '../shared/task-plan'
import { todoSnapshotsFromEntries } from './todo-snapshots'
import type { RemoteAccess } from './remote-access'
import type { SessionHost } from './session-host'
import type { AgentController } from './agent'

export interface RemoteHost extends SessionHost {
  win(): BrowserWindow | null
  idleState(seconds: number): 'active' | 'idle' | 'locked' | 'unknown'
  remoteAccess(): RemoteAccess | null
  approvals?: Pick<ApprovalBroker, 'list' | 'answer' | 'reviewing'>
  noteUserStop?(agent: AgentController | null): void
  authorizeReadCwd(cwd: string): Promise<{ ok: true; cwd: string } | { ok: false; error: string }>
}

let host: RemoteHost
const changingSpeed = new Set<string>()

const REMOTE_SESSIONS_TTL_MS = 2000
let sessionsRevision = 0
let sessionsCache: { at: number; limit: number; list: SessionSummary[] } | null = null

export function notifySessionsChanged(target: Pick<SessionHost, 'push'>): void {
  sessionsRevision++
  sessionsCache = null
  target.push({ ch: 'sessions-changed', payload: null })
}

export function withDesktopTitles(list: SessionSummary[], manual: Record<string, string>, generated: Record<string, string>): SessionSummary[] {
  return list.map((summary) => {
    const title = manual[summary.id]?.trim() || generated[summary.id]?.trim()
    return title && title !== summary.title ? { ...summary, title, named: summary.named || !!manual[summary.id]?.trim() } : summary
  })
}

export async function remoteSessions(limit: number, fresh = false): Promise<SessionSummary[]> {
  const now = Date.now()
  let list: SessionSummary[]
  if (!fresh && sessionsCache && sessionsCache.limit === limit && now - sessionsCache.at < REMOTE_SESSIONS_TTL_MS) list = sessionsCache.list
  else {
    const revision = sessionsRevision
    const settings = await getSettings()
    list = await listSessions(limit, settings.projects)
    if (revision === sessionsRevision) sessionsCache = { at: now, limit, list }
  }
  const [manual, generated] = await Promise.all([manualTitles().catch(() => ({})), cachedTitles().catch(() => ({}))])
  return withDesktopTitles(list, manual, generated)
}

/** 平时只看最近 500 个；要找的会话更老时才读全部 */
async function remoteSessionsWith(sessionId: string, fresh = false): Promise<SessionSummary[]> {
  const recent = await remoteSessions(500, fresh)
  if (recent.some((item) => item.id === sessionId) || unsavedSessionSummary(sessionId)) return recent
  return remoteSessions(Number.MAX_SAFE_INTEGER, fresh)
}

export async function remoteSessionList(limit: number, webProjects?: ReadonlySet<string>): Promise<RemoteOperationResult> {
  const all = await remoteSessions(Number.MAX_SAFE_INTEGER, !!webProjects)
  if (webProjects) {
    const settings = await getSettings()
    const projects = settings.projects.filter(p => webProjects.has(p.id) && !p.archived)
      .map(p => ({ id: p.id, name: projectDisplayName(p, settings.projectNames) }))
    const active = new Set(projects.map(p => p.id))
    await host.sessionChains.load()
    const chains = host.sessionChains.chains()
    const owners = new Map(all.map(s => [normalizeChainKey(s.path), s.projectId]))
    const ids = new Set<string>()
    const duplicate = new Set<string>()
    for (const s of all) {
      if (ids.has(s.id)) duplicate.add(s.id)
      ids.add(s.id)
    }
    // 历史按整条链读取；只检查代表段会把其他项目的旧消息带回来。
    const sessions = all.filter(s => s.projectId && active.has(s.projectId) && !duplicate.has(s.id) && isRepresentative(chains, s.path) &&
      !chainForFile(chains, s.path)?.segments.some(part => owners.get(normalizeChainKey(part.sessionFile)) !== s.projectId))
    const visible = new Set(sessions.map(s => s.id))
    const runners = (host.runners()?.statuses() ?? []).filter(r => r.sessionId && visible.has(r.sessionId)).map(remoteRunnerStatus)
    return { ok: true, data: { projects, runners, sessions: sessions.slice(0, limit).map(remoteSessionSummary) } }
  }
  const summaries = await filterChainRepresentatives(all)
  return { ok: true, data: { sessions: summaries.slice(0, limit).map(remoteSessionSummary), total: summaries.length } }
}

export async function remoteApprovals(sessionId: string): Promise<RemoteOperationResult> {
  const reviewing = (host.approvals?.reviewing() ?? []).filter((item) => item.sessionId === sessionId)
  return { ok: true, data: {
    reviewing: reviewing.map((item) => ({ tool: item.tool, title: item.title, detail: clip(item.detail, 2000) ?? '', reasons: item.reasons })),
    receipts: approvalLog.list(sessionId).slice(-20)
  } }
}

export function configureRemoteHost(next: RemoteHost): void {
  host = next
}

export function remoteSessionSummary(summary: SessionSummary): Record<string, unknown> {
  const wait = quotaResumes?.view(summary.id)
  return {
    ...(wait ? { quotaResume: { armedAt: wait.armedAt, resetAt: wait.resetAt } } : {}),
    id: summary.id,
    title: summary.title,
    named: summary.named,
    ...(summary.parentSession ? { parentSessionId: basename(summary.parentSession, '.jsonl') } : {}),
    ...(summary.branchOrigin ? { branchOriginTitle: summary.branchOrigin.slice(0, 120) } : {}),
    ...(summary.lastActivityAt !== undefined ? { lastActivityAt: summary.lastActivityAt } : {}),
    ...(summary.lastReply ? { lastReply: summary.lastReply } : {}),
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    messageCount: summary.messageCount,
    ...(summary.model ? { model: summary.model } : {}),
    ...(summary.projectId ? { projectId: summary.projectId } : {}),
    ...(summary.scope ? { scope: summary.scope } : {}),
    ...(summary.lastOpenedAt !== undefined ? { lastOpenedAt: summary.lastOpenedAt } : {}),
    ...(summary.pinned ? { pinned: true } : {}),
    ...(summary.archivedAt ? { archivedAt: summary.archivedAt } : {}),
    ...(summary.projectCandidates?.length ? { projectCandidateCount: summary.projectCandidates.length } : {}),
    cwdName: basename(summary.cwd) || summary.cwd
  }
}

export function remoteSessionState(state: SessionState | null): Record<string, unknown> | null {
  if (!state) return null
  return {
    sessionId: state.sessionId,
    ...(state.taskId ? { taskId: state.taskId } : {}),
    ...(state.sessionName ? { sessionName: state.sessionName } : {}),
    ...(state.model ? { model: state.model } : {}),
    thinkingLevel: state.thinkingLevel,
    availableThinkingLevels: state.availableThinkingLevels,
    ...(state.thinkingLevelsStatus ? { thinkingLevelsStatus: state.thinkingLevelsStatus } : {}),
    ...(state.capabilities ? { capabilities: state.capabilities } : {}),
    isStreaming: state.isStreaming,
    ...(state.isAgentRunning !== undefined ? { isAgentRunning: state.isAgentRunning } : {}),
    isCompacting: state.isCompacting,
    ...(state.pendingModelChange ? { pendingModelChange: true } : {}),
    ...(state.compaction ? { compaction: state.compaction } : {}),
    ...(state.lastCompaction ? { lastCompaction: state.lastCompaction } : {}),
    messageCount: state.messageCount,
    pendingMessageCount: state.pendingMessageCount,
    cwdName: basename(state.cwd) || state.cwd,
    ...(state.autoCompactionEnabled !== undefined ? { autoCompactionEnabled: state.autoCompactionEnabled } : {}),
    ...(state.steeringMode ? { steeringMode: state.steeringMode } : {}),
    ...(state.followUpMode ? { followUpMode: state.followUpMode } : {})
  }
}

export function remoteRunnerStatus(status: RunnerStatus): Record<string, unknown> {
  const state = host ? host.runners()?.agentOf(status.runId)?.getState() : undefined
  const model = state?.model
  return {
    id: status.id,
    runId: status.runId,
    ...(status.taskId ? { taskId: status.taskId } : {}),
    ...(status.sessionId ? { sessionId: status.sessionId } : {}),
    ...(status.projectId ? { projectId: status.projectId } : {}),
    generation: status.generation,
    cwdName: basename(status.cwd) || status.cwd,
    running: status.running,
    waiting: status.waiting,
    ...(state?.isCompacting ? { compacting: true } : {}),
    ...(state?.retry ? { retry: { attempt: state.retry.attempt, maxAttempts: state.retry.maxAttempts, ...(state.retry.error ? { error: clip(state.retry.error, 600) } : {}) } } : {}),
    ...(model ? { model: { id: model.id, provider: model.provider, name: model.name, input: model.input } } : {}),
    ...(state?.thinkingLevel && (state.availableThinkingLevels?.length ?? 0) > 1 ? { thinkingLevel: state.thinkingLevel } : {}),
    failed: status.failed,
    conn: status.conn,
    createdAt: status.createdAt,
    lastActiveAt: status.lastActiveAt,
    isActive: status.isActive
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

// 只传这次提醒是否静默，不把键鼠时间或窗口信息发给手机。拿不到空闲状态时仍提醒。
function desktopInUse(): boolean {
  const win = host?.win()
  return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused() && host.idleState(60) === 'active'
}

function remoteTurnSettled(payload: unknown): Record<string, unknown> {
  const box = asRecord(payload)
  const outcome = box.outcome === 'failed' || box.outcome === 'stopped' || box.outcome === 'completed' ? box.outcome : 'completed'
  return {
    outcome,
    ...(typeof box.taskId === 'string' ? { taskId: box.taskId } : {}),
    ...(typeof box.sessionId === 'string' ? { sessionId: box.sessionId } : {})
  }
}

function remoteModelError(payload: unknown): Record<string, unknown> {
  const box = asRecord(payload)
  return {
    message: typeof box.message === 'string' ? box.message : '',
    text: typeof box.text === 'string' ? box.text : '',
    ...(typeof box.source === 'string' ? { source: box.source } : {})
  }
}

const clip = (text: string | undefined, max: number): string | undefined =>
  text === undefined ? undefined : text.length > max ? `${text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')}…` : text

const REMOTE_SUBAGENT_DIFF_PATHS = 20

function remoteSubagentReview(run: SubagentRun): Record<string, unknown> {
  if (run.isolation !== 'worktree' || run.review === 'none') return {}
  const gate = subagentReviewGate(run)
  const diff = run.diff
  return {
    review: run.review,
    ...(diff ? { diff: { files: diff.files, additions: diff.additions, deletions: diff.deletions, paths: diff.paths.slice(0, REMOTE_SUBAGENT_DIFF_PATHS).map((path) => clip(path, 200) ?? ''), truncated: diff.truncated || diff.paths.length > REMOTE_SUBAGENT_DIFF_PATHS } } : {}),
    ...(gate.canPatch ? { canMerge: true } : {}),
    ...(gate.canDiscard ? { canDiscard: true } : {})
  }
}

export function remoteSubagentRun(run: SubagentRun): Record<string, unknown> {
  const title = run.brief?.title?.trim() || run.task.split('\n')[0].trim()
  return {
    ...remoteSubagentReview(run),
    id: run.id,
    title: clip(title, 80),
    task: clip(run.task, 600),
    status: run.status,
    isolation: run.isolation,
    startedAt: run.startedAt,
    ...(run.endedAt !== undefined ? { endedAt: run.endedAt } : {}),
    ...(run.endReason ? { endReason: run.endReason } : {}),
    ...(run.resumable ? { resumable: run.resumable.ok } : {}),
    ...(run.model ? { model: run.model } : {}),
    ...(run.thinkingLevel ? { thinkingLevel: run.thinkingLevel } : {}),
    ...(typeof run.toolCalls === 'number' ? { toolCalls: run.toolCalls } : {}),
    ...(run.latestActivity ? { latestActivity: clip(run.latestActivity, 200) } : {}),
    ...(run.error ? { error: clip(run.error, 600) } : {}),
    ...(run.result?.summary ? { summary: clip(run.result.summary, 1200) } : {}),
    ...(typeof run.usage?.totalTokens === 'number' ? { tokens: run.usage.totalTokens } : {}),
    ...(typeof run.usage?.cost === 'number' ? { cost: run.usage.cost } : {})
  }
}

export function remoteSubagents(sessionId: string, runs: readonly SubagentRun[]): RemoteOperationResult {
  const own = runs.filter((run) => run.parentSessionId === sessionId).sort((a, b) => a.startedAt - b.startedAt)
  return { ok: true, data: { runs: own.map(remoteSubagentRun) } }
}

// Push projection is synchronous, so it reads the last known limit; remoteInsight refreshes it before projecting.
let autoCompactLimit = DEFAULT_AUTO_COMPACT_TOKENS
function refreshAutoCompactLimit(): Promise<void> {
  return getSettings().then((settings) => { autoCompactLimit = settings.autoCompactTokens ?? DEFAULT_AUTO_COMPACT_TOKENS }, () => undefined)
}

/** Mirrors the desktop context pane: when auto-compact fires before the model window, that threshold is the shown limit. */
export function remoteSessionStats(stats: SessionStats | null | undefined, limit = autoCompactLimit): RemoteSessionStats | null {
  if (!stats) return null
  const usage = stats.contextUsage
  const finite = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
  const modelWindow = finite(usage?.contextWindow)
  const capped = modelWindow > 0 && limit > 0 && limit < modelWindow
  const window = capped ? autoCompactAt(limit, modelWindow) : modelWindow
  const tokens = typeof usage?.tokens === 'number' && Number.isFinite(usage.tokens) ? usage.tokens : null
  const percent = tokens !== null ? (tokens / window) * 100 : !capped && typeof usage?.percent === 'number' && Number.isFinite(usage.percent) ? usage.percent : null
  return {
    tokens: finite(stats.tokens?.total),
    cost: finite(stats.cost),
    toolCalls: finite(stats.toolCalls),
    messages: finite(stats.userMessages) + finite(stats.assistantMessages),
    ...(window > 0 ? { context: { percent, tokens, window } } : {})
  }
}

function changedFileStatus(entry: GitChangeEntry): RemoteChangedFile['status'] {
  if (entry.untracked) return '?'
  if (entry.unmerged) return 'U'
  const code = [entry.y, entry.x].find((letter) => letter && letter !== '.' && letter !== ' ')
  return code === 'A' || code === 'D' || code === 'R' ? code : 'M'
}

export function remoteSessionChanges(result: { ok: boolean; branch: string | null; files: GitChangeEntry[]; added?: number; removed?: number; truncated: boolean }): RemoteSessionChanges | null {
  if (!result.ok) return null
  const files = result.files.slice(0, REMOTE_INSIGHT_MAX_FILES).map((entry) => ({
    path: clip(entry.path, 200) ?? '',
    status: changedFileStatus(entry),
    ...(typeof entry.added === 'number' ? { added: entry.added } : {}),
    ...(typeof entry.removed === 'number' ? { removed: entry.removed } : {})
  }))
  return {
    branch: result.branch,
    added: result.added ?? 0,
    removed: result.removed ?? 0,
    total: result.files.length,
    files,
    truncated: result.truncated || result.files.length > files.length
  }
}

/** 会话自己的目录可以看；扩到整个仓库要电脑端授权过那个目录，否则子目录里的会话会带出同仓库别处的内容 */
const sessionReadCwd = (own: string): RemoteHost['authorizeReadCwd'] => async (cwd) => cwd === own ? { ok: true, cwd } : host.authorizeReadCwd(cwd)

export async function remoteInsight(sessionId: string): Promise<RemoteOperationResult> {
  const resolved = await resolveChainSession(sessionId, { allowUnsaved: true })
  if (!resolved.ok) return resolved
  const summary = resolved.summary
  const status = host.runners()?.statuses().find((item) => item.sessionId === summary.id)
  const agent = status ? host.runners()?.agentOf(status.runId) : null
  const [stats, , changes] = await Promise.all([
    agent ? agent.refreshStats().catch(() => null) : Promise.resolve(null),
    refreshAutoCompactLimit(),
    readChanges(summary.cwd, sessionReadCwd(summary.cwd), { scope: { kind: 'working' } }).catch(() => null)
  ])
  const data: RemoteInsight = { stats: remoteSessionStats(stats), changes: changes ? remoteSessionChanges(changes) : null }
  return { ok: true, data }
}

/** 手机走加密隧道，一次最多带这么多补丁正文；超出的文件只给行数 */
const REMOTE_DIFF_MAX_CHARS = 400_000
const REMOTE_DIFF_FILE_CHARS = 120_000

export async function remoteSessionDiff(sessionId: string, webProjectId?: string): Promise<RemoteOperationResult> {
  const resolved = await resolveChainSession(sessionId, { allowUnsaved: true })
  if (!resolved.ok) return resolved
  const { cwd } = resolved.summary
  if (webProjectId !== undefined) {
    const projects = (await getSettings()).projects
    const own = projects.find(p => p.id === webProjectId && !p.archived)
    const unavailable = { ok: false, status: 404, error: 'Session not found' }
    if (!own || resolved.summary.projectId !== webProjectId || resolved.summary.id !== sessionId) return unavailable
    const [root, actual] = await Promise.all([realpath(own.cwd), realpath(cwd)]).catch(() => [])
    if (!root || !actual || !isWithin(root, actual)) return unavailable
    // 父目录也是一个项目时，不能从它的 Git 补丁带出其他嵌套项目。
    if (projects.some(p => p.id !== own.id && (isWithin(cwd, p.cwd) ||
      (isWithin(own.cwd, p.cwd) && isWithin(p.cwd, cwd))))) return unavailable
  }
  const checked = await host.validateCwd(cwd)
  if (!checked.ok) return { ok: false, status: 409, error: checked.error }
  // 预算按字节算，中文一个字 3 字节，放宽到 3 倍再按字符卡
  const patchBudget = { maxFiles: REMOTE_INSIGHT_MAX_FILES, singleFileBytes: REMOTE_DIFF_FILE_CHARS * 3, totalBytes: REMOTE_DIFF_MAX_CHARS * 3 }
  const authorize: RemoteHost['authorizeReadCwd'] = webProjectId === undefined ? sessionReadCwd(cwd) : async target =>
    pathKey(target) === pathKey(cwd) ? { ok: true, cwd } : { ok: false, error: 'Out of scope' }
  const result = await readChanges(cwd, authorize, { scope: { kind: 'working' }, patches: true, patchBudget }).catch(() => null)
  const changes = result ? remoteSessionChanges(result) : null
  if (!result || !changes) return { ok: false, status: 409, error: pick('读不到这个会话的改动', 'Cannot read this session\'s changes') }
  let left = REMOTE_DIFF_MAX_CHARS
  const files = changes.files.map((file, index): RemoteDiffFile => {
    const { path, origPath } = result.files[index]
    if (privateTransferFile(path) || (origPath && privateTransferFile(origPath))) return { ...file, omitted: 'sensitive' }
    const found = result.patches?.[path]
    if (found?.state === 'binary') return { ...file, omitted: 'binary' }
    if (found?.state === 'too-large') return { ...file, omitted: 'large' }
    if (found?.state !== 'inline') return { ...file, omitted: 'unavailable' }
    if (!found.patch) return file
    // 先量长度再遮蔽：注定不给的大文件不该再花时间
    if (found.patch.length > Math.min(left, REMOTE_DIFF_FILE_CHARS)) return { ...file, omitted: 'large' }
    left -= found.patch.length
    return { ...file, patch: redactPatch(found.patch) }
  })
  const data: RemoteSessionDiff = { ...changes, files }
  return { ok: true, data }
}

export async function remoteStopSubagent(
  sessionId: string,
  runId: string,
  runs: readonly SubagentRun[],
  stop: (id: string) => Promise<{ ok: boolean; error?: string; noop?: boolean }>
): Promise<RemoteOperationResult> {
  const run = runs.find((item) => item.id === runId && item.parentSessionId === sessionId)
  if (!run) return { ok: false, status: 404, error: pick('找不到这个子 Agent', 'Subagent not found') }
  if (run.status !== 'starting' && run.status !== 'running') return { ok: false, status: 409, error: pick('这个子 Agent已经结束', 'This subagent has already finished') }
  const result = await stop(run.id)
  return result.ok ? { ok: true, data: { id: run.id, status: 'cancelled' } } : { ok: false, status: 409, error: result.error ?? pick('停止失败', 'Stop failed') }
}

export async function remoteReviewSubagent(
  sessionId: string,
  runId: string,
  action: 'merge' | 'discard',
  runs: readonly SubagentRun[],
  act: (id: string) => Promise<{ ok: boolean; error?: string; warning?: string }>
): Promise<RemoteOperationResult> {
  const run = runs.find((item) => item.id === runId && item.parentSessionId === sessionId)
  if (!run) return { ok: false, status: 404, error: pick('找不到这个子 Agent', 'Subagent not found') }
  const gate = subagentReviewGate(run)
  if (action === 'merge' ? !gate.canPatch : !gate.canDiscard) return { ok: false, status: 409, code: 'subagent_not_reviewable', error: pick('这个子 Agent 没有待处置的改动', 'This subagent has no changes awaiting review') }
  const result = await act(run.id)
  if (result.error?.includes('--drop-outputs')) return { ok: false, status: 409, code: 'subagent_outputs_kept', error: pick('子 Agent 留下的大产物没能另存，工作树已保留、改动仍未放弃。要不要丢弃这些产物，请在电脑上处理。', 'Large outputs left by the subagent could not be saved; the worktree was kept and the changes were not discarded. Decide whether to drop those outputs on the desktop.') }
  if (!result.ok) return { ok: false, status: 409, error: result.error ?? (action === 'merge' ? pick('合并失败', 'Merge failed') : pick('放弃失败', 'Discard failed')) }
  return { ok: true, data: { id: run.id, review: action === 'merge' ? 'merged' : 'discarded', ...(result.warning ? { warning: scrubRemoteError(result.warning) } : {}) } }
}

export async function remoteSendSubagent(
  sessionId: string,
  runId: string,
  text: string,
  runs: readonly SubagentRun[],
  send: (id: string, text: string) => Promise<{ ok: boolean; error?: string; delivery?: string }>
): Promise<RemoteOperationResult> {
  const run = runs.find((item) => item.id === runId && item.parentSessionId === sessionId)
  if (!run) return { ok: false, status: 404, error: pick('找不到这个子 Agent', 'Subagent not found') }
  if (run.status === 'cancelled' && run.endReason === 'interrupted' && run.resumable?.ok === false) return { ok: false, status: 409, code: 'subagent_not_resumable', error: pick('这个子 Agent 已不能续接', 'This subagent can no longer be resumed') }
  const result = await send(run.id, text)
  if (result.ok) return { ok: true, data: { id: run.id, ...(result.delivery ? { delivery: result.delivery } : {}) } }
  if (result.error?.includes('--drop-outputs') || result.error?.includes('yan subagent')) return { ok: false, status: 409, error: pick('这个子 Agent 现在收不了消息，请在电脑上处理。', 'This subagent cannot take messages right now. Handle it on the desktop.') }
  return { ok: false, status: 409, error: result.error ?? pick('没发给子 Agent', 'Message not delivered to the subagent') }
}

export function remotePushPayload(channel: string, payload: unknown): unknown {
  if (channel === 'runs') {
    const { upsert } = asRecord(payload)
    const sessions = new Set<string>()
    for (const entry of Array.isArray(upsert) ? upsert : []) {
      const { sessionId, phase } = asRecord(entry)
      const { kind, seen } = asRecord(phase)
      if (typeof sessionId === 'string' && sessionId && (kind === 'done' || kind === 'failed') && seen === true) sessions.add(sessionId)
    }
    return [...sessions]
  }
  if (channel === 'stats') {
    void refreshAutoCompactLimit()
    return remoteSessionStats(payload as SessionStats | null) ?? {}
  }
  if (channel === 'subagent') {
    const parent = asRecord(payload).parentSessionId
    return typeof parent === 'string' ? { sessionId: parent } : {}
  }
  if (channel === 'state') return remoteSessionState((payload ?? null) as SessionState | null)
  if (channel === 'runners') return Array.isArray(payload) ? payload.map((item) => remoteRunnerStatus(item as RunnerStatus)) : payload
  if (channel === 'turn-settled' || channel === 'agent-error' || channel === 'approval' || channel === 'ui-request') {
    const sessionId = asRecord(payload).sessionId
    const data = channel === 'turn-settled' ? remoteTurnSettled(payload)
      : channel === 'agent-error' ? remoteModelError(payload)
      : typeof sessionId === 'string' ? { sessionId } : {}
    return desktopInUse() ? { ...data, silent: true } : data
  }
  if (channel === 'notify') return remoteNoticeOf(payload) ?? {}
  if (channel === 'terminal-jobs') return {}
  if (channel === 'status') {
    const { key, text } = asRecord(payload)
    return key === PROMPT_SUGGESTION_STATUS_KEY ? { key, ...(typeof text === 'string' ? { text } : {}) } : {}
  }
  const sessionId = asRecord(payload).sessionId
  return typeof sessionId === 'string' ? { sessionId } : {}
}

/** 有没看过的结果的会话。和电脑端侧栏一样只看每个会话最近一次运行，之后被手动停掉就不算 */
export function remoteUnreadSessions(runs: readonly RunSnapshot[]): string[] {
  const latest = new Map<string, RunSnapshot>()
  for (const run of runs) {
    if (run.kind === 'subagent' || !run.sessionId) continue
    const known = latest.get(run.sessionId)
    if (!known || run.startedAt >= known.startedAt) latest.set(run.sessionId, run)
  }
  return [...latest.values()].flatMap(({ sessionId, phase }) => (phase.kind === 'done' || phase.kind === 'failed') && !phase.seen ? [sessionId] : [])
}

export async function remoteSnapshot(): Promise<Record<string, unknown>> {
  const summaries = await filterChainRepresentatives(await remoteSessions(200))
  const state = host.ac()?.getState() ?? null
  const connection = host.ac()?.getConn() ?? { state: 'exited' as const, detail: pick('pi 未运行', 'pi is not running') }
  const win = host.win()
  const windowReady = !!win && !win.isDestroyed()
  const settings = await getSettings()
  return {
    apiVersion: 1,
    projects: settings.projects
      .filter((project) => !project.archived)
      .map((project) => ({ id: project.id, name: projectDisplayName(project, settings.projectNames), cwd: project.cwd })),
    currentProjectId: host.projectIdForCwd(settings, settings.cwd) ?? null,
    generatedAt: Date.now(),
    desktop: {
      ready: windowReady,
      visible: windowReady && win!.isVisible(),
      minimized: windowReady && win!.isMinimized()
    },
    agent: {
      connection,
      activeSessionId: state?.sessionId ?? null,
      state: remoteSessionState(state),
      runners: (host.runners()?.statuses() ?? []).map(remoteRunnerStatus)
    },
    sessions: summaries.map(remoteSessionSummary)
  }
}

export async function filterChainRepresentatives<T extends Pick<SessionSummary, 'id' | 'path' | 'title'>>(list: T[]): Promise<T[]> {
  await host.sessionChains.load()
  await host.sessionChains.reconcileSessions(list).catch(() => false)
  const chains = host.sessionChains.chains()
  if (!chains.length) return list
  const out: T[] = []
  for (const item of list) {
    if (!isRepresentative(chains, item.path)) continue
    const chain = chainForFile(chains, item.path)
    if (chain && chain.segments.length > 1 && !String(item.title ?? '').trim()) {
      const headPath = normalizeChainKey(chain.segments[0].sessionFile)
      const head = list.find((session) => normalizeChainKey(session.path) === headPath)
      out.push(head?.title ? { ...item, title: head.title } : item)
      continue
    }
    out.push(item)
  }
  return out
}

function unsavedSessionSummary(sessionId: string): SessionSummary | null {
  const status = host.runners()?.statuses().find((item) => item.sessionId === sessionId)
  if (!status?.cwd) return null
  const at = status.lastActiveAt ?? Date.now()
  return {
    id: sessionId,
    path: status.sessionFile ?? '',
    cwd: status.cwd,
    title: '',
    named: false,
    createdAt: status.createdAt ?? at,
    updatedAt: at,
    messageCount: 0,
    scope: status.projectId ? 'project' : 'global',
    ...(status.projectId ? { projectId: status.projectId } : {})
  }
}

export async function resolveChainSession(sessionId: string, options: { allowUnsaved?: boolean } = {}): Promise<
  { ok: true; summary: SessionSummary } | { ok: false; status: number; error: string }
> {
  const list = await remoteSessionsWith(sessionId, true)
  const requested = list.find((item) => item.id === sessionId)
  if (!requested) {
    const unsaved = options.allowUnsaved ? unsavedSessionSummary(sessionId) : null
    if (unsaved) return { ok: true, summary: unsaved }
    return { ok: false, status: 404, error: pick('找不到目标会话，可能已被删除', 'Session not found. It may have been deleted') }
  }
  await host.sessionChains.load()
  const representativePath = host.sessionChains.representativeOf(requested.path)
  const requestedKey = normalizeChainKey(requested.path)
  if (!representativePath || normalizeChainKey(representativePath) === requestedKey) {
    return { ok: true, summary: requested }
  }
  const representativeKey = normalizeChainKey(representativePath)
  const representative = list.find((item) => normalizeChainKey(item.path) === representativeKey)
  if (!representative) return { ok: false, status: 409, error: pick('会话链的代表段已不可用，请刷新后重试', 'The session chain\'s representative segment is unavailable. Refresh and retry') }
  if ((representative.projectId ?? null) !== (requested.projectId ?? null)) {
    return { ok: false, status: 409, error: pick('该会话链跨项目，已拒绝把操作归一到代表段', 'This session chain spans projects. The operation was not routed to the representative segment') }
  }
  return { ok: true, summary: representative }
}

export async function remoteSessionKeys(sessionId: string): Promise<{ ok: true; id: string; keys: string[] } | { ok: false; status: number; error: string }> {
  const resolved = await resolveChainSession(sessionId, { allowUnsaved: true })
  if (!resolved.ok) return resolved
  return { ok: true, id: resolved.summary.id, keys: [resolved.summary.id, resolved.summary.path].filter(Boolean) }
}

type RemotePlan = { todos: SessionTodo[]; stale: boolean }

interface PlanMemo {
  sessionId: string
  lite: SessionEntriesLite
  file: BigIntStats | null
  log: BigIntStats | null
  plan: RemotePlan | undefined
}

const PLAN_MEMO_MAX = 8
const planMemos = new Map<string, PlanMemo>()

async function versionOf(path: string): Promise<BigIntStats | null> {
  return stat(path, { bigint: true }).catch(() => null)
}

function sameOptionalVersion(a: BigIntStats | null, b: BigIntStats | null): boolean {
  return a === null || b === null ? a === b : sameVersion(a, b)
}

// 手机端每次刷新都要计划：会话文件与任务日志都没变时直接复用上次结果，变了也只让轻量索引从上次读到的位置往后读
async function remotePlan(sessionFile: string, sessionId: string): Promise<RemotePlan | undefined> {
  const logPath = (() => {
    try {
      return taskPlanLogPath(sessionId)
    } catch {
      return null
    }
  })()
  const [file, log] = await Promise.all([versionOf(sessionFile), logPath ? versionOf(logPath) : Promise.resolve(null)])
  if (!file) return undefined
  let memo = planMemos.get(sessionFile)
  if (memo && memo.sessionId === sessionId && memo.file && sameVersion(memo.file, file) && sameOptionalVersion(memo.log, log)) {
    planMemos.delete(sessionFile)
    planMemos.set(sessionFile, memo)
    return memo.plan
  }
  if (!memo || memo.sessionId !== sessionId) memo = { sessionId, lite: new SessionEntriesLite(), file: null, log: null, plan: undefined }
  planMemos.delete(sessionFile)
  const entries = await memo.lite.entries(sessionFile).catch(() => null)
  if (!entries) return undefined
  const logged = await readTaskPlanLog(sessionId).catch(() => [])
  const latest = todoSnapshotsFromEntries([...entries, ...logged.map(taskPlanLogEntry)]).at(-1)
  const rounds = entries.filter((entry) => entry.type === 'message' && (entry.message as { role?: unknown } | undefined)?.role === 'user').length
  const plan = latest?.todos.length ? { todos: latest.todos, stale: rounds > latest.round } : undefined
  const [fileAfter, logAfter] = await Promise.all([versionOf(sessionFile), logPath ? versionOf(logPath) : Promise.resolve(null)])
  // 读取期间有写入时这一版不作数，下次照常重算
  const settled = !!fileAfter && sameVersion(file, fileAfter) && sameOptionalVersion(log, logAfter)
  Object.assign(memo, settled ? { file, log, plan } : { file: null, log: null, plan: undefined })
  planMemos.set(sessionFile, memo)
  while (planMemos.size > PLAN_MEMO_MAX) planMemos.delete(planMemos.keys().next().value as string)
  return plan
}

const QUEUE_ITEMS_MAX = 20
const QUEUE_TEXT_MAX = 500

export function remoteQueueOf(
  snapshot: { steering: string[]; followUp: string[] } | null | undefined,
  state?: QueueState | null,
  hidden?: (text: string) => boolean,
  digest?: (text: string) => string
): RemoteQueue | undefined {
  const clipText = (text: string) => clip(text, QUEUE_TEXT_MAX)!
  const notice = hidden ?? ((text: string) => text.trimStart().startsWith('<subagent-notification'))
  if (state) {
    const visible = (list: QueueItem[]) => list.filter((item) => (item.text.trim() || item.images?.length) && !notice(item.text))
    const steeringItems = visible(state.steering)
    const followUpItems = visible(state.followUp)
    const pickItems = (list: QueueItem[]) => list.slice(0, QUEUE_ITEMS_MAX)
      .map((item) => ({ id: item.id, text: clipText(parseAgentMessage(item.text)?.body ?? item.text), ...(digest ? { digest: digest(item.text) } : {}), ...(item.images?.length ? { images: item.images.length } : {}) }))
    const steering = pickItems(steeringItems)
    const followUp = pickItems(followUpItems)
    if (!steering.length && !followUp.length) return undefined
    return { steering: steering.map((item) => item.text), followUp: followUp.map((item) => item.text), items: { steering, followUp }, total: steeringItems.length + followUpItems.length }
  }
  if (!snapshot) return undefined
  const steering = snapshot.steering.filter((text) => text.trim() && !notice(text))
  const followUp = snapshot.followUp.filter((text) => text.trim() && !notice(text))
  const preview = (list: string[]) => list.slice(0, QUEUE_ITEMS_MAX).map(clipText)
  const queue = { steering: preview(steering), followUp: preview(followUp), total: steering.length + followUp.length }
  return queue.steering.length || queue.followUp.length ? queue : undefined
}

export function queueTextDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function queueItemHidden(text: string): boolean {
  return isSubagentNotice(text) || isHostTextNotice(text) || isMailedMessage(text)
}

function sessionAgent(sessionId: string): AgentController | null {
  const status = host.runners()?.statuses().find((item) => item.sessionId === sessionId)
  return (status ? host.runners()?.agentOf(status.runId) : null) ?? null
}

export function piRemoteTarget(sessionId: string): PiRemoteTarget | undefined {
  const registry = host?.runners()
  const status = registry?.statuses().find(item => item.sessionId === sessionId)
  const agent = status && registry?.agentOf(status.runId)
  const state = agent?.getState()
  if (!registry || !status || !agent || !state || state.sessionId !== sessionId) return
  const runId = status.runId
  const current = () => host.runners() === registry && registry.agentOf(runId) === agent && agent.getState()?.sessionId === sessionId
  const approval = host.approvals?.list().find(item => item.sessionId === sessionId)
  const request = approval
    ? { id: `approval:${approval.id}`, method: 'confirm' as const, sensitive: true, deadline: approval.expiresAt }
    : agent.pendingUiRequests().find(item => ['select', 'confirm', 'input', 'editor'].includes(item.method))
  return {
    owner: agent, busy: state.isStreaming,
    question: request ? { runId, request } : undefined,
    messages: () => agent.getMessages(),
    async answer(id, answer) {
      if (!current() || !id.startsWith('yan-question-') || request?.id !== id) return false
      return (await agent.answerUiRemotely(id, answer)).ok
    },
    async prompt(text, connected) {
      const result = await withRemoteSession(sessionId, async (selected, _run, summary, generation, valid) => {
        const live = piRemoteTarget(sessionId)
        if (selected !== agent || summary.id !== sessionId || !current() || !valid() || !connected() || !live || live.busy || live.question) return { ok: false }
        userMessageSent(sessionId)
        return sendProjectMessage(agent, text, () => agent.send(text, undefined, undefined, undefined, generation, state.taskId))
      }, false, true)
      return result.ok
    }
  }
}

function sessionQueue(sessionId: string): RemoteQueue | undefined {
  const agent = sessionAgent(sessionId)
  try {
    return remoteQueueOf(agent?.queueSnapshot(), agent?.queueItems(), queueItemHidden, queueTextDigest)
  } catch {
    return undefined
  }
}

type RemoteQueueAgent = Pick<AgentController, 'steerQueued' | 'removeQueued' | 'planQueue'>

const queueChangedText = () => pick('这条排队消息已被接收或已变化，请刷新后再试', 'This queued message was already accepted or changed. Refresh and try again')

export function remoteQueueTarget(state: QueueState, id: string, expect: string): QueueItem | null {
  const item = [...state.steering, ...state.followUp].find((entry) => entry.id === id)
  return item && !queueItemHidden(item.text) && queueTextDigest(item.text) === expect ? item : null
}

export function planRemoteWithdraw(state: QueueState, targets: ReadonlyArray<{ id: string; expect: string }>): { next: QueueState } | { error: string } {
  if (!targets.length || targets.some((target) => !remoteQueueTarget(state, target.id, target.expect))) return { error: queueChangedText() }
  const ids = new Set(targets.map((target) => target.id))
  return { next: { steering: state.steering.filter((item) => !ids.has(item.id)), followUp: state.followUp.filter((item) => !ids.has(item.id)) } }
}

export async function applyRemoteQueueOp(agent: RemoteQueueAgent | null, op: RemoteQueueOp): Promise<RemoteOperationResult> {
  const changed = (error: string): RemoteOperationResult => ({ ok: false, status: 409, code: 'queue_changed', error })
  if (!agent) return changed(pick('这个会话现在没有排队消息', 'This session has no queued messages now'))
  if (op.op === 'clear') {
    const result = await agent.planQueue((state) => planRemoteWithdraw(state, op.items))
    return result.ok ? { ok: true, data: { op: 'clear', count: op.items.length } } : changed(result.error ?? pick('撤回排队失败', 'Could not withdraw queued messages'))
  }
  const guard = (state: QueueState) => remoteQueueTarget(state, op.id, op.expect) ? null : queueChangedText()
  const result = op.op === 'remove' ? await agent.removeQueued(op.id, guard)
    : op.op === 'steer' ? await agent.steerQueued(op.id, guard)
    : await agent.planQueue((state) => guard(state) ? { error: queueChangedText() } : planQueueEditOp(state, { op: 'edit', id: op.id, text: op.text }))
  return result.ok ? { ok: true, data: { op: op.op, id: op.id } } : changed(result.error ?? pick('排队消息没改成', 'Queued message was not changed'))
}

export async function remoteQueueEdit(sessionId: string, op: RemoteQueueOp): Promise<RemoteOperationResult> {
  const resolved = await resolveChainSession(sessionId, { allowUnsaved: true })
  if (!resolved.ok) return resolved
  return applyRemoteQueueOp(sessionAgent(resolved.summary.id), op)
}

function streamingMessage(sessionId: string) {
  const agent = sessionAgent(sessionId)
  return agent?.getState()?.sessionId === sessionId ? agent.getStreamingMessage() : null
}

async function liveToolCalls(sessionId: string): Promise<Map<string, UIToolCall>> {
  const agent = sessionAgent(sessionId)
  if (!agent || agent.getState()?.sessionId !== sessionId) return new Map()
  const messages = await agent.getMessages({ includeStreaming: true })
  return new Map(messages.flatMap((message) => (message.toolCalls ?? []).map((call) => [call.id, call] as const)))
}

/** 存档里还没有结果的工具一律读成「已取消」；会话正开着时，以运行中的实际状态为准 */
function settledCall(call: UIToolCall, live: UIToolCall | undefined): UIToolCall {
  if (!call.cancelled || !live || live.cancelled) return call
  return { ...call, cancelled: undefined, status: live.status, output: live.output, ...(live.denied ? { denied: true } : {}) }
}

function liveSpeed(sessionId: string, settings: Awaited<ReturnType<typeof getSettings>>) {
  const model = sessionAgent(sessionId)?.getState()?.model
  return model ? fastModeSupported(model) ? activeSpeed(sessionSpeed(settings.sessionSpeeds, sessionId), !!model.ultrafastSupported) : null : undefined
}

function historyMessage(message: UIMessage, running?: Map<string, UIToolCall>) {
  return {
    ...message,
    ...(message.role === 'user' && queueItemHidden(message.text ?? '') ? { hostNotice: true } : {}),
    ...(message.images ? { images: message.images.map((image) => ({ mimeType: image.mimeType, data: '' })) } : {}),
    ...(message.toolCalls ? { toolCalls: remoteToolCallsWithImages(message.toolCalls.map((call) => settledCall(call, running?.get(call.id))), message.images?.length ?? 0) } : {}),
    ...(message.artifacts ? { artifacts: message.artifacts.map(remoteArtifactOf) } : {})
  }
}

export function subagentHistory(sessionId: string, runId: string, run: SubagentRun | undefined, limit: number, before?: string): RemoteOperationResult {
  if (!run || run.id !== runId || run.parentSessionId !== sessionId) return { ok: false, status: 404, code: 'subagent_not_found', error: pick('找不到这个子 Agent', 'Subagent not found') }
  if (run.transcriptOmitted) return { ok: false, status: 410, error: pick('子 Agent 记录已清理或不可用', 'Subagent history unavailable') }
  const brief = (run.brief ? briefDisplay(run.brief, run.task) : run.task).trim()
  const hidden = new Set([brief, run.task.trim(), run.brief ? briefPrompt(run.brief, run.task).trim() : brief])
  const items = run.transcript.filter(m => m.role !== 'user' || (!hidden.has(m.text.trim()) && !isForkDirective(m.text)))
  if (brief) items.unshift({ id: 'brief:' + runId, role: 'user', text: brief, timestamp: run.startedAt })
  const page = remoteHistoryPage(items, limit, before)
  if (!page) return { ok: false, status: 409, code: 'history_cursor_expired', error: pick('记录已变化，请重新打开', 'History changed. Reopen it') }

  // getFull 不经过会话文件的限长读取。按尾页字节预算回退游标，单条过大也必须能继续翻页。
  const messages = []
  let bytes = 0
  let truncatedBytes = 0
  for (const item of page.messages.reverse()) {
    const { sourceCwd: _cwd, ...message } = historyMessage(item)
    if (message.role === 'user') message.text = message.text.replace(FORWARDED_MSG_PREFIX, '')
    const encoded = JSON.stringify(message, (key, value) =>
      typeof value === 'string' && key !== 'id' && key !== 'entryId' ? scrubRemoteError(value) : value)
    const size = Buffer.byteLength(encoded)
    if (bytes + size > 1024 * 1024) {
      if (messages.length) break
      const clipped = { id: item.id, role: item.role, timestamp: item.timestamp, text: scrubRemoteError(message.text.slice(0, 64000)) + '…', thinking: item.thinking && scrubRemoteError(item.thinking.slice(0, 64000)) }
      messages.push(clipped)
      bytes = Buffer.byteLength(JSON.stringify(clipped))
      truncatedBytes = size - bytes
      break
    }
    messages.push(JSON.parse(encoded) as typeof message)
    bytes += size
  }
  messages.reverse()
  const hasMore = page.hasMore || messages.length < page.messages.length
  return { ok: true, data: { status: run.status, messages, total: items.length, returned: messages.length, hasMore, nextBefore: hasMore ? messages[0]?.id : undefined, truncated: truncatedBytes > 0, truncatedBytes, bytes } }
}

export async function remoteHistory(sessionId: string, limit: number, before?: string, sequence?: () => number, liveOnly = false, planOnly = false): Promise<RemoteOperationResult> {
  if (planOnly) {
    const summary = (await remoteSessionsWith(sessionId)).find(item => item.id === sessionId)
    if (!summary && !unsavedSessionSummary(sessionId)) return { ok: false, status: 404, error: pick('找不到目标会话，可能已被删除', 'Session not found. It may have been deleted') }
    return { ok: true, data: { plan: summary ? await remotePlan(summary.path, sessionId) : undefined } }
  }
  // SSE 只发变化信号。按会话读正在生成的文字，不为每个增量扫描磁盘、历史和计划；已结束则返回正常尾页。
  if (liveOnly && !before) {
    const messageSeq = sequence?.()
    const live = streamingMessage(sessionId)
    if (live?.role === 'assistant') {
      const { id, role, text, thinking, timestamp, model } = live
      return { ok: true, data: { liveOnly: true, messageSeq, messages: [{ id, role, text, thinking, timestamp, model }] } }
    }
  }
  const summary = (await remoteSessionsWith(sessionId)).find((item) => item.id === sessionId)
  // Capture the cursor with the live tail, not after asynchronous history and plan reads.
  const cursor = !before && sequence ? { messageSeq: sequence() } : {}
  const live = before ? null : streamingMessage(sessionId)
  if (!summary) {
    const unsaved = unsavedSessionSummary(sessionId)
    if (unsaved) {
      const queue = before ? undefined : sessionQueue(sessionId)
      const messages = live ? [{ ...live, images: undefined }] : []
      return { ok: true, data: { ...cursor, session: remoteSessionSummary(unsaved), speed: liveSpeed(sessionId, await getSettings()), messages, ...(queue ? { queue } : {}), total: messages.length, returned: messages.length, hasMore: false, truncated: false, truncatedBytes: 0, bytes: 0 } }
    }
    return { ok: false, status: 404, error: pick('找不到目标会话，可能已被删除', 'Session not found. It may have been deleted') }
  }

  const result = await host.readHistoryWithArtifacts(summary.path)
  if (!result) return { ok: false, status: 502, error: pick('无法读取该会话历史', 'Cannot read this session\'s history') }
  const page = remoteHistoryPage(result.messages, limit, before)
  if (!page) return { ok: false, status: 409, error: pick('会话历史已变化，请重新打开', 'Session history changed. Reopen it'), code: 'history_cursor_expired' }
  const running = await liveToolCalls(sessionId)
  const tail = live && !page.messages.some((message) => message.id === live.id) ? [live] : []
  const messages = [...page.messages, ...tail].map(message => historyMessage(message, running))
  const plan = before ? undefined : await remotePlan(summary.path, summary.id)
  const queue = before ? undefined : sessionQueue(summary.id)
  const agent = before ? null : sessionAgent(summary.id)
  const state = remoteSessionState(agent?.getState() ?? null)
  const settings = before ? null : await getSettings()
  const suggestion = settings && settings.promptSuggestions !== false ? agent?.statusText(PROMPT_SUGGESTION_STATUS_KEY) : undefined
  return {
    ok: true,
    data: {
      ...cursor,
      session: remoteSessionSummary(summary),
      speed: settings ? liveSpeed(summary.id, settings) : undefined,
      messages,
      ...(state ? { state } : {}),
      ...(plan ? { plan } : {}),
      ...(queue ? { queue } : {}),
      ...(settings ? { suggestionInk: normalizeSuggestionInk(settings.suggestionInk) ?? 'green' } : {}),
      ...(suggestion ? { suggestion } : {}),
      total: result.total,
      returned: messages.length,
      hasMore: page.hasMore,
      nextBefore: page.nextBefore,
      truncated: result.truncated > 0,
      truncatedBytes: result.truncated,
      bytes: result.bytes
    }
  }
}

export async function remoteSelectSession(sessionId: string): Promise<RemoteOperationResult> {
  const resolved = await resolveChainSession(sessionId, { allowUnsaved: true })
  if (!resolved.ok) return resolved
  const summary = resolved.summary
  const settings = await getSettings()

  if (!host.runners()) {
    const started = await host.startAgent()
    if (!started.ok) return { ok: false, status: 503, error: started.error ?? pick('pi 未运行', 'pi is not running') }
  }
  const cwdResult = await host.validateCwd(summary.cwd)
  if (!cwdResult.ok) return { ok: false, status: 409, error: cwdResult.error }
  const projectId = summary.scope === 'global'
    ? undefined
    : (summary.projectId ?? host.projectIdForCwd(settings, cwdResult.cwd))
  const result = await host.runners()!.select({
    ...(summary.path ? { sessionFile: summary.path } : {}),
    sessionId: summary.id,
    cwd: cwdResult.cwd,
    projectId,
    scope: summary.scope,
    activate: false
  })
  if (result.ok && result.id) void host.pushRunnerSnapshot(result.id)
  host.pushRunners()
  return result.ok ? { ok: true, data: result } : { ok: false, status: 409, error: result.error }
}

let creatingSession = Promise.resolve()

export function remoteNewSession(requestedProjectId?: string, worktree = false): Promise<RemoteOperationResult> {
  // 预览不占名额，串行检查。排队也计入 MCP 的 90 秒预算，不能等调用方超时后再开工。
  const expired = new Error('session_create_timeout')
  let timer: ReturnType<typeof setTimeout>
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(expired), 80_000)
  })
  const wait = <T>(step: Promise<T>): Promise<T> => Promise.race([step, deadline])
  const result = wait(creatingSession)
    .then(() => createRemoteSession(requestedProjectId, worktree, wait))
    .catch((error: unknown): RemoteOperationResult => {
      if (error !== expired) throw error
      return { ok: false, status: 504, code: expired.message, error: pick('新建会话超时，请核对会话和工作树后再试', 'Session creation timed out. Check sessions and worktrees before retrying.') }
    })
    .finally(() => clearTimeout(timer))
  creatingSession = result.then(() => undefined, () => undefined)
  return result
}

async function createRemoteSession(requestedProjectId: string | undefined, worktree: boolean, wait: <T>(step: Promise<T>) => Promise<T>): Promise<RemoteOperationResult> {
  const settings = await wait(getSettings())
  const project = requestedProjectId ? settings.projects.find((item) => item.id === requestedProjectId && !item.archived) : undefined
  if (requestedProjectId && !project) return { ok: false, status: 404, error: pick('找不到这个项目', 'Project not found') }
  if (!host.runners()) {
    const started = await wait(host.startAgent())
    if (!started.ok) return { ok: false, status: 503, error: started.error ?? pick('pi 未运行', 'pi is not running') }
  }
  const cwdResult = await wait(host.validateCwd(project?.cwd ?? settings.cwd))
  if (!cwdResult.ok) return { ok: false, status: 409, error: cwdResult.error }
  const projectId = project?.id ?? host.projectIdForCwd(settings, cwdResult.cwd)
  const scope = projectId ? 'project' as const : 'global' as const
  let cwd = cwdResult.cwd
  const registry = host.runners()!
  if (worktree) {
    const preview = await wait(registry.select({ cwd, projectId, scope, activate: false, preview: true }))
    if (!preview.ok) return { ok: false, status: 409, error: preview.error }
    if (preview.deferredReason === 'limit') return {
      ok: false, status: 409, code: 'session_limit',
      error: pick(`同时运行的会话已达上限（${registry.limit} 个）。请等一个会话完成或停止后再试。`, `Concurrent session limit reached (${registry.limit}). Wait for one to finish or stop it, then retry.`)
    }
    const opened = await wait(host.openSessionWorktree(cwd))
    if (!opened.ok) return { ok: false, status: 409, code: 'worktree_failed', error: opened.error }
    cwd = opened.cwd
  }
  const result = await wait(host.runners()!.select({ cwd, projectId, scope, activate: false }))
  if (result.ok) await wait(host.rememberRunnerSession(result, { cwd, projectId, scope }))
  if (result.ok && result.id) void host.pushRunnerSnapshot(result.id)
  host.pushRunners()
  return result.ok ? { ok: true, data: result } : { ok: false, status: 409, error: result.error }
}

export async function withRemoteSession(sessionId: string, operation: (agent: AgentController, runId: string, summary: SessionSummary, generation: number, current: () => boolean) => Promise<RemoteOperationResult>, reserve = false, exactSession = false): Promise<RemoteOperationResult> {
  const resolved = await resolveChainSession(sessionId, { allowUnsaved: true })
  if (!resolved.ok) return resolved
  const summary = resolved.summary
  if (exactSession && summary.id !== sessionId) return { ok: false, status: 409, code: 'session_changed' }
  const settings = await getSettings()

  if (!host.runners()) {
    const started = await host.startAgent()
    if (!started.ok) return { ok: false, status: 503, error: started.error ?? pick('pi 未运行', 'pi is not running') }
  }
  const cwdResult = await host.validateCwd(summary.cwd)
  if (!cwdResult.ok) return { ok: false, status: 409, error: cwdResult.error }
  const projectId = summary.scope === 'global'
    ? undefined
    : (summary.projectId ?? host.projectIdForCwd(settings, cwdResult.cwd))
  const registry = host.runners()!
  const selected = await registry.select({
    ...(summary.path ? { sessionFile: summary.path } : {}),
    sessionId: summary.id,
    cwd: cwdResult.cwd,
    projectId,
    scope: summary.scope,
    activate: false
  })
  if (!selected.ok || !selected.id) {
    return { ok: false, status: 409, error: selected.error ?? pick('无法为目标会话准备后台运行实例', 'Cannot prepare a background runtime for the session') }
  }
  const agent = registry.agentOf(selected.id)
  const generation = selected.generation
  const current = () => host.runners() === registry && registry.agentOf(selected.id!) === agent &&
    generation !== undefined && registry.runtimeOf(selected.id!)?.generation === generation &&
    agent?.getState()?.sessionId === summary.id && selected.sessionId === summary.id
  const changed = { ok: false, status: 409, error: pick('目标会话运行实例已变化，请刷新后重试', 'The session\'s runtime changed. Refresh and retry') }
  if (!agent || !current() || generation === undefined) return changed
  // 命中就绪实例不会经过 start/switchSession；预览后文件可能已损坏。
  if (selected.via === 'hit') {
    const file = agent.getState()?.sessionFile || summary.path
    const error = file && await sessionResumeError(file)
    if (!current()) return changed
    if (error) return { ok: false, status: 409, error }
  }
  if (registry.blocksConcurrentRun(cwdResult.cwd, selected.id)) {
    return { ok: false, status: 409, error: pick('同一工作目录的另一个运行实例正在工作，暂不向目标会话发送以避免并发写入', 'Another runtime in the same working folder is busy. Not sending to avoid concurrent writes') }
  }
  const admission = reserve ? registry.admitExecute(selected.id) : null
  if (admission && !admission.ok) return { ok: false, status: 409, error: admission.error }
  try {
    host.pushRunners()
    if (!current()) return changed
    return await operation(agent, selected.runId ?? selected.id, summary, generation, current)
  } finally {
    if (admission?.ok) registry.releaseExecute(selected.id, admission.token)
  }
}

export async function remoteModels(sessionId?: string, includeBadges = false): Promise<RemoteOperationResult> {
  const resolved = sessionId === undefined ? null : await resolveChainSession(sessionId, { allowUnsaved: true })
  if (resolved && !resolved.ok) return resolved
  const summary = resolved?.summary
  const status = summary ? host.runners()?.statuses().find((item) => item.sessionId === summary.id) : undefined
  const agent = status ? host.runners()?.agentOf(status.runId) : host.ac()
  if (!agent) return { ok: false, status: 503, error: pick('请先在电脑启动模型连接', 'Start the model connection on the computer first') }
  const [all, settings] = await Promise.all([agent.listModels(), getSettings()])
  const levels = status ? await agent.listThinkingLevels().catch(() => []) : []
  const initialLevel = summary ? undefined : await readInitialThinkingLevel()
  const draftThinking = (model: ModelInfo): RemoteThinking | null => {
    const supported = model.thinkingLevels ?? []
    return initialLevel && supported.length > 1 ? { level: clampThinkingLevel(initialLevel(nativeProvider(model.provider), model.id), supported), levels: supported } : null
  }
  const remembered = settings.lastMainModel && resolveLegacyChoice(settings.lastMainModel, all)
  const bound = summary && !status ? await boundCodex(summary.id).catch(() => undefined) : undefined
  const current = !summary ? all.find(model => remembered && modelKey(model) === modelKey(remembered))
    : status ? agent.getState()?.model : all.find((model) => (!bound || model.provider === bound) &&
      (summary.model === model.id || summary.model === `${nativeProvider(model.provider)}/${model.id}` || summary.model === `${nativeProvider(model.provider)}:${model.id}`))
  const thinking = status && levels.length > 1 ? { level: agent.getState()?.thinkingLevel ?? 'off', levels } : current ? draftThinking(current as ModelInfo) : null
  const pending = status ? !!agent.getState()?.pendingModelChange : false
  // Same list the desktop picker shows: hidden models drop out unless in use; favorites only for models still offered.
  const hidden = new Set((settings.modelHidden ?? []).map(choice => modelKey(resolveLegacyChoice(choice, all))))
  const models = all.filter((model) => !hidden.has(modelKey(model)) || (current && modelKey(current) === modelKey(model)))
  const providers = new Set(models.map(model => model.provider))
  const badges = includeBadges && [...providers].filter(codexNumber).length > 1
    ? Object.entries(settings.codexBadges ?? {}).filter(([id]) => providers.has(id)) : []
  const providerOrder = expandProviderOrder(settings.modelProviderOrder ?? [], all).filter(id => providers.has(id))
  const offered = new Set(models.map(modelKey))
  const favorites = (settings.modelFavorites ?? []).map(choice => resolveLegacyChoice(choice, all))
    .filter(choice => offered.delete(modelKey(choice)))
    .map(({ provider, id }) => ({ provider, id }))
  const ultrafastSupported = current?.ultrafastSupported === true
  const speed = fastModeSupported(current) ? { value: activeSpeed(summary ? sessionSpeed(settings.sessionSpeeds, summary.id) : settings.defaultSessionSpeed, ultrafastSupported), ultrafastSupported } : null
  return {
    ok: true,
    data: {
      pending, speed, favorites, providerOrder, thinking,
      ...(badges.length ? { accountBadges: Object.fromEntries(badges) } : {}),
      models: models.map((model) => ({ model, draft: draftThinking(model) })).map(({ model: { id, provider, name, input, contextWindow, contextWindowAssumed, reasoning, ultrafastSupported }, draft }) => ({
        id, provider, name, input,
        ...(draft ? { draftThinking: draft } : {}),
        ...(!summary && fastModeSupported({ provider, id }) ? {
          draftSpeed: { value: activeSpeed(settings.defaultSessionSpeed, !!ultrafastSupported), ultrafastSupported: !!ultrafastSupported }
        } : {}),
        ...(contextWindow > 0 && !contextWindowAssumed ? { contextWindow } : {}),
        ...(reasoning ? { reasoning: true } : {})
      })),
      current: current ? { id: current.id, provider: current.provider, name: current.name, input: current.input, ultrafastSupported: current.ultrafastSupported } : null
    }
  }
}

function sessionBusy(sessionId: string): boolean {
  return host.runners()?.statuses().some((item) => item.sessionId === sessionId && (item.running || item.waiting)) === true
}

export async function executeRemoteCommand(command: RemoteCommand): Promise<RemoteOperationResult> {
  if (command.action === 'select') return remoteSelectSession(command.sessionId)
  if (command.action === 'new') return remoteNewSession(command.projectId, command.worktree === true)

  if (command.action === 'send') {
    if (command.images?.some((image) => nativeImage.createFromBuffer(Buffer.from(image.data, 'base64')).isEmpty())) return { ok: false, status: 400, error: pick('图片无法解码，请重新选择', 'Cannot decode the image. Choose another') }
    if (!command.taskId) quotaResumes?.cancel(command.sessionId)
    return withRemoteSession(command.sessionId, async (agent, runId, summary, generation, current) => {
      if (command.expectedSpeed) {
        const expected = command.expectedSpeed
        const settings = await getSettings()
        const state = agent.getState()
        if (!current() || state?.pendingModelChange || state?.model?.provider !== expected.provider || state.model.id !== expected.modelId ||
            changingSpeed.has(summary.id) || sessionBusy(summary.id) || liveSpeed(summary.id, settings) !== expected.speed) {
          return { ok: false, status: 409, error: pick('模型、速度或运行状态已变化，未发送', 'Model, speed or run state changed. Nothing sent') }
        }
      }
      if (command.taskId && agent.getState()?.taskId !== command.taskId) return { ok: false, status: 409, error: pick('目标任务已变化', 'Target task changed') }
      const model = agent.getState()?.model
      if (command.images?.length && model?.input && !model.input.includes('image')) return { ok: false, status: 409, error: pick('当前模型不支持图片，请选择支持图片的模型', 'This model does not support images. Choose one that does') }
      userMessageSent(agent.getState()?.sessionId)
      const text = command.agent ? buildAgentMessage(command.agent, command.text, randomUUID()) : command.text
      const result = await sendProjectMessage(agent, command.text, () => agent.send(text, command.images, command.mode, undefined, generation, command.taskId))
      if (!result.ok) return { ok: false, status: 409, error: result.error ?? pick('目标会话未能接收消息', 'The session could not accept the message') }
      // MCP 包装内有本次投递的 UUID；并发发送相同正文也不会认成别人的队列项。
      const queue = command.agent ? agent.queueItems() : undefined
      const delivered = queue?.steering.some(item => item.text === text) ? 'steered'
        : queue?.followUp.some(item => item.text === text) ? 'queued' : 'started'
      return { ok: true, data: { ...result, runId, sessionId: summary.id, ...(queue ? { delivered } : {}) } }
    })
  }
  if (command.action === 'model') {
    return withRemoteSession(command.sessionId, async (agent, _runId, _summary, _generation, current) => {
      const model = (await agent.listModels()).find((item) => item.provider === command.provider && item.id === command.modelId)
      if (!model) return { ok: false, status: 400, error: pick('模型不在电脑可用列表中', 'Model is not in the computer\'s available list') }
      if (!current()) return { ok: false, status: 409, error: pick('目标会话运行实例已变化', 'The session\'s runtime changed') }
      const result = await agent.setModel(model.provider, model.id)
      host.pushRunners()
      return result.ok ? { ok: true, data: { current: { id: model.id, provider: model.provider, name: model.name, input: model.input }, pending: !!agent.getState()?.pendingModelChange } } : { ok: false, status: 409, error: result.error }
    }, !sessionBusy(command.sessionId))
  }

  if (command.action === 'speed') {
    if (changingSpeed.has(command.sessionId)) return { ok: false, status: 409, error: pick('正在切换速度，请稍后重试', 'Speed change in progress. Retry shortly') }
    changingSpeed.add(command.sessionId)
    try {
      return await withRemoteSession(command.sessionId, async (agent, _runId, _summary, _generation, current) => {
        const busy = () => {
          const state = agent.getState()
          return command.rememberDefault === false && (state?.pendingModelChange || state?.isAgentRunning || state?.isStreaming || state?.isCompacting || sessionBusy(command.sessionId))
        }
        if (busy()) return { ok: false, status: 409, code: 'session_busy', error: pick('会话运行或模型切换中，完成后再切换速度', 'Wait for the run or model change to finish before changing speed') }
        const matches = () => {
          const model = agent.getState()?.model
          return current() && !busy() && model?.provider === command.provider && model.id === command.modelId &&
            fastModeSupported(model) && (command.speed !== 'ultrafast' || model.ultrafastSupported === true)
        }
        if (!matches()) return { ok: false, status: 409, error: pick('当前模型不支持此速度，请刷新', 'Speed unavailable. Refresh the current model') }
        const fastMode = command.speed === 'ultrafast' ? 'ultrafast' : command.speed === 'fast'
        const sessionId = agent.getState()?.sessionId
        if (!sessionId) return { ok: false, status: 409, error: pick('目标会话已变化', 'Target session changed') }
        try {
          await setSessionSpeed(sessionId, fastMode, agent, matches, { rememberDefault: command.rememberDefault })
        } catch (error) {
          return { ok: false, status: 409, error: String(error) }
        }
        host.push({ ch: 'fast-mode', payload: { sessionId, fastMode } })
        return { ok: true, data: { speed: command.speed } }
      }, !sessionBusy(command.sessionId))
    } finally {
      changingSpeed.delete(command.sessionId)
    }
  }

  if (command.action === 'thinking') {
    return withRemoteSession(command.sessionId, async (agent, _runId, _summary, _generation, current) => {
      const levels = await agent.listThinkingLevels()
      if (!current()) return { ok: false, status: 409, error: pick('目标会话运行实例已变化', 'The session\'s runtime changed') }
      if (!levels.includes(command.level)) return { ok: false, status: 400, error: pick('当前模型不支持这个思考档位', 'This model does not support this thinking level') }
      const result = await agent.setThinking(command.level)
      host.pushRunners()
      return result.ok ? { ok: true, data: { level: command.level, levels, pending: !!agent.getState()?.pendingModelChange } } : { ok: false, status: 409, error: result.error }
    }, !sessionBusy(command.sessionId))
  }

  if (command.action === 'abort') {
    const agent = host.runners()?.agentOf(command.runId)
    if (!agent) return { ok: false, status: 404, error: pick('找不到目标运行实例', 'Target runtime not found') }
    const state = agent.getState()
    if (!state?.isAgentRunning && !state?.isStreaming && !state?.isCompacting && !state?.retry && !agent.hasRunningBash() && !agent.getPendingUiCount()) {
      return { ok: false, status: 409, error: pick('目标 runId 当前没有正在运行的任务', 'The target runId has no running task') }
    }
    if (state?.taskId !== command.taskId) return { ok: false, status: 409, error: pick('目标任务已变化', 'Target task changed') }
    host.noteUserStop?.(agent)
    const result = await agent.abort(undefined, command.taskId)
    if (result.error) return { ok: false, status: 409, error: result.error }
    return { ok: true, data: { runId: command.runId, ...result } }
  }

  const resolved = await resolveChainSession(command.sessionId)
  if (!resolved.ok) return resolved
  const summary = resolved.summary
  const saved = await setManualTitle(summary.id, command.name)
  if (!saved.ok) return { ok: false, status: 500, error: saved.error ?? pick('保存会话名称失败', 'Failed to save the session name') }
  if (host.ac()?.getState()?.sessionId === summary.id) {
    const renamed = await host.ac()!.renameSession(command.name, summary.id)
    if (!renamed.ok) return { ok: false, status: 409, error: renamed.error ?? pick('当前会话名称未能同步到 pi', 'The session name could not be synced to pi') }
  }
  host.push({ ch: 'session-title', payload: { sessionId: summary.id, title: command.name, manual: true } })
  return { ok: true, data: { sessionId: summary.id, name: command.name } }
}

export function remoteArtifactOf(artifact: AssistantArtifact): RemoteArtifact {
  return {
    id: artifact.id,
    sourceId: artifact.sourceId,
    ...(artifact.version ? { version: artifact.version } : {}),
    filename: artifact.filename,
    mediaType: artifact.mediaType,
    kind: artifact.kind,
    bytes: artifact.bytes,
    createdAt: artifact.createdAt,
    previewable: artifact.previewable,
    ...(artifact.unavailable ? { unavailable: true } : {})
  }
}

// 手机能处理的原生授权也可能只是普通 select，不能只看 remoteUiQuestion 的 sensitive。
function humanOnly(request: ExtensionUiRequest): boolean {
  return !!(request.purpose || request.nativeConfirmation || request.packageConsentIds ||
    request.sensitive || request.form?.some(field => field.kind === 'secret'))
}

function pendingRemoteQuestions(program = false): RemotePendingQuestion[] {
  const questions: RemotePendingQuestion[] = []
  for (const status of host.runners()?.statuses() ?? []) {
    const agent = host.runners()?.agentOf(status.runId)
    if (!agent) continue
    for (const request of agent.pendingUiRequests()) {
      if (!['select', 'input', 'confirm', 'editor'].includes(request.method)) continue
      const question = remoteUiQuestion(request, status.sessionId ?? null, status.runId)
      if (program && humanOnly(request)) question.sensitive = true
      questions.push(question)
    }
  }
  questions.push(...(host.approvals?.list() ?? []).map(remoteApprovalQuestion))
  return questions.map(question => question.sensitive && question.method === 'confirm'
    ? { ...question, approvalDigest: approvalDigest(question) }
    : question)
}

export async function remoteQuestions(program = false): Promise<RemotePendingQuestion[]> {
  const questions = pendingRemoteQuestions(program)
  return questions.length && desktopInUse() ? questions.map(q => ({ ...q, silent: true })) : questions
}

export async function remoteProtectedAnswer(answer: RemoteProtectedAnswer): Promise<RemoteOperationResult> {
  const runners = host.runners()
  const status = runners?.statuses().find(item => item.runId === answer.runId)
  const agent = runners?.agentOf(answer.runId)
  const request = agent?.pendingUiRequests().find(item => item.id === answer.questionId)
  if (!status || !agent || !request) return { ok: false, status: 409, code: 'question_not_pending', error: pick('问题已处理或过期', 'Question already handled or expired') }
  return deliverProtectedAnswer(request, status.sessionId ?? null, answer, (response, by) => agent.respondUiResult(response, by))
}

export async function remoteHumanApproval(questionId: string, answer: RemoteHumanApproval): Promise<RemoteOperationResult> {
  if (questionId.startsWith('approval:')) {
    const request = host.approvals?.list().find(item => `approval:${item.id}` === questionId)
    return applyHumanApproval(request ? remoteApprovalQuestion(request) : undefined, answer,
      confirmed => host.approvals?.answer(questionId.slice('approval:'.length), !confirmed ? 'deny' : answer.scope === 'session' && request?.kind !== 'move' ? 'session' : 'once') ?? false)
  }
  const question = pendingRemoteQuestions().find(item => item.id === questionId && item.runId === answer.runId)
  const agent = host.runners()?.agentOf(answer.runId)
  if (!agent?.pendingUiRequests().some(item => item.id === questionId)) {
    return { ok: false, status: 404, code: 'question_not_pending', error: pick('该审批已处理或已过期', 'This approval was already handled or has expired') }
  }
  const accepted = applyHumanApproval(question, answer, () => true)
  if (!accepted.ok) return accepted
  const result = await agent.respondUiResult({ id: questionId, confirmed: answer.confirmed }, 'remote')
  return result.ok ? accepted : { ok: false, status: 409, code: 'question_not_pending', error: pick('该审批已处理或已过期', 'This approval was already handled or has expired') }
}

export async function remoteAnswer(questionId: string, answer: RemoteAnswer, program = false): Promise<RemoteOperationResult> {
  if (questionId.startsWith('approval:')) {
    if (program) return { ok: false, status: 403, code: 'human_only' }
    const approvalId = questionId.slice('approval:'.length)
    const request = host.approvals?.list().find(item => item.id === approvalId)
    if (!request) return { ok: false, status: 404, code: 'question_not_pending', error: pick('该审批已处理或已过期', 'This approval was already handled or has expired') }
    const declines = ('cancelled' in answer && answer.cancelled === true) || ('confirmed' in answer && answer.confirmed === false)
    if (!declines) {
      return { ok: false, status: 403, code: 'sensitive_confirmation_requires_desktop', error: pick('这是敏感确认，请在电脑上确认，或通过已配对客户端的人工批准通道处理', 'This is a sensitive confirmation. Confirm on the computer or via a paired client\'s manual approval') }
    }
    if (!host.approvals?.answer(approvalId, 'deny')) return { ok: false, status: 409, code: 'question_not_pending', error: pick('该审批已处理或已过期', 'This approval was already handled or has expired') }
    return { ok: true, data: { questionId, runId: request.runId ?? questionId } }
  }
  for (const status of host.runners()?.statuses() ?? []) {
    const agent = host.runners()?.agentOf(status.runId)
    const request = agent?.pendingUiRequests().find(item => item.id === questionId)
    if (!agent || !request) continue
    if (program && humanOnly(request)) return { ok: false, status: 403, code: 'human_only' }
    const result = await agent.answerUiRemotely(questionId, answer)
    if (result.ok) return { ok: true, data: { questionId, runId: status.runId } }
    if (result.code === 'sensitive_confirmation_requires_desktop') {
      return { ok: false, status: 403, code: result.code, error: pick('这是敏感确认，请在电脑上确认，或通过已配对客户端的人工批准通道处理', 'This is a sensitive confirmation. Confirm on the computer or via a paired client\'s manual approval') }
    }
    if (result.code === 'pi_down') {
      return { ok: false, status: 503, code: 'pi_down', error: pick('答案没能送进 pi，问题还没有结束，请重试', 'The answer did not reach pi and the question is still open. Please retry') }
    }
    return { ok: false, status: 409, code: result.code, error: pick('这个问题已经答复或已过期', 'This question was already answered or has expired') }
  }
  return { ok: false, status: 404, code: 'question_not_pending', error: pick('这个问题已经答复或已过期', 'This question was already answered or has expired') }
}

export async function remoteArtifact(sessionId: string, artifactId: string, program = false): Promise<RemoteArtifactFile | RemoteOperationResult> {
  const summary = (await remoteSessionsWith(sessionId)).find((item) => item.id === sessionId)
  if (!summary) return { ok: false, status: 404, error: pick('找不到目标会话，可能已被删除', 'Session not found. It may have been deleted') }
  const result = await host.readHistoryWithArtifacts(summary.path)
  const artifact = result?.messages.flatMap((message) => message.artifacts ?? []).find((item) => item.id === artifactId)
  if (!artifact) return { ok: false, status: 404, error: pick('这个会话里没有这份成果', 'This artifact is not in the session') }
  if (artifact.unavailable) return { ok: false, status: 410, error: pick('这份成果的文件已被移动或删除', 'The artifact\'s file was moved or deleted') }
  try {
    let path = artifact.path
    if (program) {
      const denied = { ok: false, status: 403, code: 'secret_file', error: pick('这个文件像是密钥或凭据，没有转发', 'This file looks like a key or credential and was not forwarded') }
      if (privateTransferFile(artifact.filename) || privateTransferFile(path)) return denied
      path = await realpath(path)
      if (privateTransferFile(path)) return denied
    }
    const info = await stat(path)
    if (!info.isFile()) return { ok: false, status: 410, error: pick('这份成果的文件已不可用', 'The artifact\'s file is unavailable') }
    if (info.size > REMOTE_ARTIFACT_MAX_BYTES) {
      return { ok: false, status: 413, error: pick('成果文件超过 10MB，请在电脑上查看', 'Artifact is over 10MB. View it on the computer') }
    }
    return { path, mediaType: artifact.mediaType, bytes: info.size, filename: artifact.filename }
  } catch {
    return { ok: false, status: 410, error: pick('这份成果的文件已不可用', 'The artifact\'s file is unavailable') }
  }
}

function remoteToolCallsWithImages(calls: UIToolCall[], start: number) {
  let next = start
  return calls.map((call) => {
    const count = call.images?.length ?? 0
    const imageIndexes = Array.from({ length: count }, (_, i) => next + i)
    next += count
    return count ? { ...remoteToolCall(call), imageIndexes } : remoteToolCall(call)
  })
}

export async function remoteMessageImage(sessionId: string, messageId: string, index: number): Promise<RemoteArtifactFile | RemoteOperationResult> {
  const summary = (await remoteSessionsWith(sessionId)).find((item) => item.id === sessionId)
  if (!summary) return { ok: false, status: 404, error: pick('找不到目标会话', 'Session not found') }
  const history = await host.readHistoryWithArtifacts(summary.path)
  const message = history?.messages.find((item) => item.id === messageId)
  const image = message ? [...(message.images ?? []), ...(message.toolCalls ?? []).flatMap((call) => call.images ?? [])][index] : undefined
  const url = image?.url || (image?.data ? localizeImage(join(YAN_DIR, 'attachments'), image.mimeType, image.data) : '')
  if (!url.startsWith('file:')) return { ok: false, status: 404, error: pick('图片已不可用', 'Image unavailable') }
  const file = await managedAttachment(url)
  if (!file) return { ok: false, status: 403, error: pick('图片不在受管目录中', 'Image is not in a managed folder') }
  if (file.size > REMOTE_ARTIFACT_MAX_BYTES) return { ok: false, status: 413, error: pick('图片过大，请在电脑查看', 'Image too large. View it on the computer') }
  return { path: file.path, mediaType: image!.mimeType, bytes: file.size, filename: file.name }
}

export function projectDisplayName(project: { name?: string; cwd: string }, projectNames: Record<string, string> = {}): string {
  return project.name?.trim() || projectNames[project.cwd]?.trim() || basename(project.cwd) || project.cwd
}

export async function remoteSetSessionFlag(sessionId: string, flags: { pinned?: boolean; archived?: boolean; cancelQuotaResume?: number }): Promise<RemoteOperationResult> {
  if (flags.cancelQuotaResume !== undefined) {
    if (quotaResumes?.view(sessionId)?.armedAt === flags.cancelQuotaResume) quotaResumes.cancel(sessionId)
    return { ok: true, data: {} }
  }
  const resolved = await resolveChainSession(sessionId)
  if (!resolved.ok) return resolved
  const summary = resolved.summary
  if (flags.archived === true && host.runners()?.statuses().some((item) => item.sessionId === summary.id && (item.running || item.waiting))) {
    return { ok: false, status: 409, error: pick('会话正在运行，不能归档', 'Session is running and cannot be archived') }
  }
  try {
    await setSessionFlags({ sessionId: summary.id, sessionFile: summary.path, cwd: summary.cwd }, flags)
    if (flags.archived === true) await closeBrowserForSessions([summary.id], { skip: (id) => host.runners()?.sessionHasPendingWork(id) ?? false })
  } catch (error) {
    return { ok: false, status: 500, error: error instanceof Error ? error.message : String(error) }
  }
  notifySessionsChanged(host)
  host.pushRunners()
  return { ok: true, data: { sessionId: summary.id, ...flags } }
}

export async function remoteDeleteSession(sessionId: string): Promise<RemoteOperationResult> {
  const resolved = await resolveChainSession(sessionId)
  if (!resolved.ok) return resolved
  if (host.runners()?.statuses().some((item) => (item.sessionId === resolved.summary.id || (!!item.sessionFile && normalizeChainKey(item.sessionFile) === normalizeChainKey(resolved.summary.path))) && (item.running || item.waiting))) {
    return { ok: false, status: 409, error: pick('会话正在运行，不能删除', 'Session is running and cannot be deleted') }
  }
  const result = await deleteSessionChain(host, resolved.summary.path)
  if (result.ok || result.undoToken) notifySessionsChanged(host)
  return result.ok ? { ok: true, data: { sessionId: resolved.summary.id } } : { ok: false, status: 409, error: result.error ?? pick('删除失败', 'Delete failed') }
}

export async function remoteCompact(sessionId: string): Promise<RemoteOperationResult> {
  return withRemoteSession(sessionId, async (agent) => {
    const state = agent.getState()
    if (state?.isAgentRunning || state?.isStreaming || state?.isCompacting || agent.hasRunningBash()) return { ok: false, status: 409, error: pick('任务完成后可压缩上下文', 'Compaction is available after the task finishes') }
    const result = await agent.compact()
    host.pushRunners()
    return result.ok ? { ok: true, data: { sessionId } } : { ok: false, status: 409, error: result.error ?? pick('压缩失败', 'Compaction failed') }
  })
}

export async function remoteSearch(query: string, limit = 30): Promise<RemoteOperationResult> {
  const text = query.trim().slice(0, 200)
  if (!text) return { ok: true, data: { hits: [] } }
  const [found, summaries] = await Promise.all([searchSessionText(text, Math.min(Math.max(limit, 1), 50), 'remote'), remoteSessions(500)])
  const pathMap = (list: SessionSummary[]) => new Map(list.map((item) => [normalizeChainKey(item.path), item]))
  let byPath = pathMap(summaries)
  if (found.hits.some((hit) => !byPath.has(normalizeChainKey(hit.path)))) byPath = pathMap(await remoteSessions(Number.MAX_SAFE_INTEGER))
  const hits = found.hits.flatMap((hit) => {
    const summary = byPath.get(normalizeChainKey(hit.path))
    return summary ? [{ sessionId: summary.id, snippet: clip(hit.snippet, 200) ?? '', matches: hit.matches }] : []
  })
  return { ok: true, data: { hits } }
}

async function gitContextOf(sessionId: string): Promise<{ ok: true; summary: SessionSummary } | { ok: false; status: number; error: string }> {
  const resolved = await resolveChainSession(sessionId, { allowUnsaved: true })
  return resolved
}

export async function remoteBranches(sessionId: string): Promise<RemoteOperationResult> {
  const resolved = await gitContextOf(sessionId)
  if (!resolved.ok) return resolved
  try {
    const repo = await resolveRepo(resolved.summary.cwd)
    if (!repo) return { ok: true, data: { repo: false, branches: [], current: null, detached: false } }
    const listing = await listRefs(repo.root)
    const busy = new Set(listing.busyBranches)
    const branches = listing.refs
      .filter((ref) => ref.kind === 'local')
      .slice(0, 100)
      .map((ref) => ({ name: ref.ref, current: ref.current, ...(busy.has(ref.ref) && !ref.current ? { busy: true } : {}) }))
    return { ok: true, data: { repo: true, branches, current: listing.currentBranch, detached: listing.currentBranch === null } }
  } catch (error) {
    return { ok: false, status: 500, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function remoteSwitchBranch(sessionId: string, branch: string, requireClean = false): Promise<RemoteOperationResult> {
  const resolved = await gitContextOf(sessionId)
  if (!resolved.ok) return resolved
  const summary = resolved.summary
  if (host.runners()?.statuses().some((item) => item.sessionId === summary.id && (item.running || item.waiting))) {
    return { ok: false, status: 409, error: pick('任务完成后可切换分支', 'Branches can be switched after the task finishes') }
  }
  try {
    const repo = await resolveRepo(summary.cwd)
    if (!repo) return { ok: false, status: 409, error: pick('这个目录不在 Git 仓库里', 'This folder is not in a Git repository') }
    const listing = await listRefs(repo.root)
    if (!listing.refs.some((ref) => ref.kind === 'local' && ref.ref === branch)) return { ok: false, status: 404, error: pick('找不到这个本地分支', 'Local branch not found') }
    const snapshot = await readRepoSnapshot(repo)
    if (requireClean && snapshot.repo.changedCount) return { ok: false, status: 409, code: 'dirty_worktree', error: pick('有未提交改动，未切换分支', 'Uncommitted changes; branch not switched') }
    const result = await runGitAction({ requestId: randomUUID(), cwd: summary.cwd, kind: 'switch-branch', branch, expected: snapshot.expected })
    if (!result.ok) return { ok: false, status: 409, error: (result as { failure?: { message?: string } }).failure?.message ?? pick('切换分支失败', 'Switch branch failed') }
    return { ok: true, data: { branch } }
  } catch (error) {
    return { ok: false, status: 500, error: error instanceof Error ? error.message : String(error) }
  }
}
