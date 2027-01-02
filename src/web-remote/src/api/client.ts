import {
  REMOTE_CALL_PREFIX,
  REMOTE_IDEMPOTENCY_TTL_MS,
  REMOTE_PROTOCOL_VERSION,
  REMOTE_VERSION_HEADER,
  type RemoteAction,
  type RemoteActionArgs,
  type RemoteAnswer,
  type RemoteArtifact,
  type RemoteDeviceSummary,
  type RemoteEventEnvelope,
  type RemoteImageInput,
  type RemoteInfo,
  type RemoteInsight,
  type RemoteSessionDiff,
  type RemoteJob,
  type RemoteModel,
  type RemoteSpeed,
  type RemotePairResponse,
  type RemotePendingQuestion,
  type RemoteQueue,
  type RemoteQueueOp,
  type RemoteQuota,
  type RemoteResyncEvent,
  type RemoteSubagentDiff,
  type RemoteSubagentPatch,
  type RemoteSubagentReview,
  type RemoteUsage,
  type RemoteWebPushSubscription,
  type RemoteWorkflow
} from '@shared/remote-protocol'
import type { SessionTodo } from '@shared/ipc'
import { pick } from '@shared/ui-lang'
import { newClientKey, RelayError, RelayTunnel, type RelayConfig, type RelayPairing } from './tunnel'
import { desktopBridge } from './desktop'
import { isNativeApp } from './native'
import { attachmentDigest, SendOutbox, type SendIntent } from './send-outbox'
import { ReadingCache, type SavedDraft } from './reading-cache'
import type { RemoteComputerConnection } from '@shared/remote-control'

/** 本地分支；busy 表示已在别的工作树检出，不能切过去 */
export interface RemoteBranch { name: string; current?: boolean; busy?: boolean }

/** 和砚主程序记的那份同形：面板里的网页版直接拿主程序给的记录连对方 */
export type Connection = RemoteComputerConnection

export interface SessionListItem {
  id: string
  title: string
  cwdName?: string
  projectId?: string
  lastActivityAt?: number
  lastReply?: { id: string; at: number; text: string }
  lastOpenedAt?: number
  updatedAt: number
  messageCount: number
  model?: string
  pinned?: boolean
  archivedAt?: number
  quotaResume?: { armedAt: number; resetAt?: number }
}

export interface ProjectItem {
  id: string
  name: string
  path?: string
}

export interface RunnerItem {
  taskId?: string
  id: string
  runId: string
  sessionId?: string
  projectId?: string
  cwdName?: string
  running: boolean
  waiting?: boolean
  compacting?: boolean
  retry?: { attempt: number; maxAttempts: number; error?: string }
  failed?: boolean
  conn?: string
  model?: RemoteModel
  thinkingLevel?: string
  isActive?: boolean
}

export function isRunnerStopped(runner: Pick<RunnerItem, 'failed' | 'conn'>): boolean {
  return Boolean(runner.failed || runner.conn === 'exited' || runner.conn === 'error')
}

export function isRunnerBusy(runner: Pick<RunnerItem, 'running' | 'compacting' | 'retry' | 'failed' | 'conn'>): boolean {
  return !isRunnerStopped(runner) && Boolean(runner.running || runner.compacting || runner.retry)
}

/** 只有上一份 runners 里正在忙或等待用户的实例本次变成已退出/失败才标未读；空闲退出或上一份没有时不标 */
export function newlyExitedSessions(previous: readonly RunnerItem[], next: readonly RunnerItem[]): string[] {
  const wasActive = new Set(
    previous
      .filter((r) => isRunnerBusy(r) || (!isRunnerStopped(r) && r.waiting))
      .map((r) => r.runId || r.sessionId)
      .filter(Boolean)
  )
  const sessions: string[] = []
  for (const r of next) {
    const key = r.runId || r.sessionId
    if (isRunnerStopped(r) && r.sessionId && key && wasActive.has(key)) sessions.push(r.sessionId)
  }
  return sessions
}

export interface HistoryToolCall {
  id: string
  name: string
  args?: Record<string, unknown>
  summary?: string
  output?: string
  status?: string
  denied?: boolean
  cancelled?: boolean
  startedAt?: number
  endedAt?: number
  imageIndexes?: number[]
  images?: Array<{ mimeType: string; index: number }>
}

export interface HistoryMessage {
  id: string
  entryId?: string
  role: 'user' | 'assistant' | 'system' | 'toolResult' | 'note' | 'bash'
  hostNotice?: boolean
  error?: string
  elapsedMs?: number
  qa?: { question: string; answer?: string }[]
  bash?: { command: string; exitCode: number | null; cancelled: boolean }
  text?: string
  thinking?: string
  model?: string
  provider?: string
  timestamp?: number
  isError?: boolean
  errorMessage?: string
  toolCalls?: HistoryToolCall[]
  images?: Array<{ mimeType: string; index?: number }>
  artifacts?: RemoteArtifact[]
}

export interface RemoteSessionState {
  taskId?: string
  sessionId?: string
  sessionName?: string
  model?: RemoteModel | null
  thinkingLevel?: string
  availableThinkingLevels?: string[]
  isStreaming?: boolean
  isAgentRunning?: boolean
  isCompacting?: boolean
  pendingModelChange?: boolean
  messageCount?: number
  pendingMessageCount?: number
  cwdName?: string
}

export interface SnapshotData {
  agent?: { activeSessionId?: string | null; runners?: RunnerItem[] }
  activeSessionId?: string | null
  activeProjectId?: string | null
  sessions: SessionListItem[]
  projects?: ProjectItem[]
  runners?: RunnerItem[]
  questions?: RemotePendingQuestion[]
  /** 旧电脑端不带这个字段，这时不显示未读，免得点亮了消不掉 */
  unreadSessions?: string[]
  state?: RemoteSessionState | null
  queue?: RemoteQueue | null
}

export interface HistoryPage {
  unreadRunIds?: string[]
  messageSeq?: number
  session?: { id: string; title?: string; cwdName?: string }
  messages: HistoryMessage[]
  state?: RemoteSessionState | null
  queue?: RemoteQueue | null
  /** stale：清单是更早某一轮留下的，和眼下的任务无关 */
  plan?: { todos: SessionTodo[]; stale: boolean }
  /** 猜的下一句；pair: 开头的是二选一回复 */
  suggestion?: string
  suggestionInk?: import('@shared/suggestion-ink').SuggestionInk
  hasMore?: boolean
  nextBefore?: string
}

/** 聊天正文的搜索命中；标题和项目从会话列表里取 */
export interface SearchHit { sessionId: string; snippet: string; matches?: number }

export interface SubagentItem {
  runId: string
  title?: string
  role?: string
  task?: string
  model?: string
  status: string
  review?: RemoteSubagentReview
  canMerge?: boolean
  canDiscard?: boolean
  diff?: RemoteSubagentDiff
  summary?: string
  startedAt?: number
  endedAt?: number
}

export class RemoteHttpError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message)
    this.name = 'RemoteHttpError'
  }
}

export function idempotencyKey(): string {
  const random = Array.from({ length: 4 }, () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0')).join('')
  return `w-${Date.now().toString(36)}-${random}`
}

export function defaultBrowserDeviceName(): string {
  const desktop = desktopBridge()
  if (desktop?.deviceName) return desktop.deviceName.slice(0, 60)
  if (typeof navigator === 'undefined') return 'Web Browser'
  const ua = navigator.userAgent
  if (isNativeApp()) return /iPad/i.test(ua) ? 'iPad App' : /iPhone/i.test(ua) ? 'iPhone App' : 'Android App'
  if (/iPhone/i.test(ua)) return 'iPhone Safari'
  if (/iPad/i.test(ua)) return 'iPad Safari'
  if (/Android/i.test(ua)) return 'Android Chrome'
  if (/Macintosh/i.test(ua)) return 'Mac Browser'
  if (/Windows/i.test(ua)) return 'Windows Browser'
  return 'Web Browser'
}

function requestHeaders(init: { token?: string; body?: unknown; idempotencyKey?: string }): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/json',
    [REMOTE_VERSION_HEADER]: String(REMOTE_PROTOCOL_VERSION)
  }
  if (init.token) headers.authorization = `Bearer ${init.token}`
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  if (init.idempotencyKey) headers['idempotency-key'] = init.idempotencyKey
  return headers
}

async function tunnelRequest<T>(
  relay: RelayConfig,
  path: string,
  init: { method?: 'GET' | 'POST'; token?: string; body?: unknown; idempotencyKey?: string; timeoutMs?: number } = {}
): Promise<T> {
  try {
    const res = await RelayTunnel.for(relay).request(init.method ?? 'GET', path, {
      headers: requestHeaders(init),
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      timeoutMs: init.timeoutMs ?? 20_000
    })
    let json: Record<string, unknown> = {}
    try {
      json = JSON.parse(res.text) as Record<string, unknown>
    } catch {}
    if (res.status === 404 && path.startsWith(REMOTE_CALL_PREFIX) && json.code !== 'subagent_not_found') {
      throw new RemoteHttpError(404, pick('电脑上的砚版本较旧，请先在电脑上更新砚', 'Desktop Inkstone is outdated; update it first'), 'version_mismatch')
    }
    if (res.status < 200 || res.status >= 300 || json.ok === false) {
      throw new RemoteHttpError(
        res.status,
        String(json.error ?? pick(`请求失败（${res.status}）`, `Request failed (${res.status})`)),
        typeof json.code === 'string' ? json.code : undefined
      )
    }
    return json as T
  } catch (error) {
    if (error instanceof RemoteHttpError) throw error
    if (error instanceof RelayError && error.denied) throw new RemoteHttpError(401, error.message, 'relay_denied')
    throw new RemoteHttpError(0, error instanceof RelayError ? error.message : pick('连不上电脑，请检查网络与电脑端运行状态', 'Cannot reach desktop'))
  }
}

export async function pairViaPayload(pairing: RelayPairing, deviceName = defaultBrowserDeviceName()): Promise<Connection> {
  const relay: RelayConfig = {
    ...(pairing.join ? { join: pairing.join } : {}),
    ...(pairing.backups?.length ? { backups: pairing.backups } : {}),
    ...(pairing.direct?.length ? { direct: pairing.direct } : {}),
    hostKey: pairing.hostKey,
    clientKey: newClientKey()
  }
  const tunnel = RelayTunnel.for(relay, deviceName)
  try {
    await tunnel.connect(pairing.relayCode)
  } catch (error) {
    tunnel.close()
    throw new RemoteHttpError(0, error instanceof RelayError ? error.message : pick('无法建立加密连接', 'Cannot establish encrypted tunnel'))
  }
  try {
    const result = await tunnelRequest<RemotePairResponse>(relay, '/remote/v1/pair', {
      method: 'POST',
      body: { code: pairing.code, deviceName }
    })
    return {
      id: `${pairing.hostKey.slice(0, 12)}-${result.deviceId}`,
      baseUrl: `relay://${pairing.computerName}`,
      relay: { ...relay, ...(tunnel.hybridNegotiated ? { hybrid: true } : {}) },
      token: result.token,
      deviceId: result.deviceId,
      computerName: result.computer?.name ?? pairing.computerName,
      deviceName: result.device?.name ?? deviceName,
      fingerprint: pairing.fingerprint,
      pairedAt: Date.now()
    }
  } catch (error) {
    tunnel.close()
    throw error
  }
}

export class RemoteClient {
  private pendingNew?: { projectId?: string; worktree: boolean; key: string; at: number }
  readonly outbox: SendOutbox
  readonly reading: ReadingCache

  constructor(readonly connection: Connection) {
    this.outbox = new SendOutbox(connection, !desktopBridge())
    this.reading = new ReadingCache(connection, !desktopBridge())
  }

  private async receipt(intent: SendIntent): Promise<string> {
    try {
      return (await this.call<{ state: string }>('session.receipt', { key: intent.key })).state
    } catch (error) {
      if (error instanceof RemoteHttpError && error.status === 404 && Date.now() - intent.at < REMOTE_IDEMPOTENCY_TTL_MS) return 'legacy'
      throw error
    }
  }

  async confirmSend(intent: SendIntent): Promise<string | { consume: () => void }> {
    const state = await this.receipt(intent).catch(() => 'unknown')
    if (state === 'accepted') this.outbox.remove(intent.key)
    if (state === 'rejected') return { consume: () => this.outbox.remove(intent.key) }
    return state
  }

  async recoverSend(sessionId: string): Promise<(SendIntent & { rejected?: boolean; consume?: () => void }) | undefined> {
    const intent = this.outbox.latest(sessionId)
    if (!intent) return
    const state = await this.receipt(intent).catch(() => 'unknown')
    if (this.outbox.latest(sessionId)?.key !== intent.key) return
    if (state === 'accepted') {
      this.outbox.remove(intent.key)
      return
    }
    if (state === 'rejected') {
      // 等输入框真正接住这条被拒绝的草稿后再删，避免核对期间用户打字把原文弄丢
      return { ...intent, rejected: true, consume: () => this.outbox.remove(intent.key) }
    }
    return intent
  }

  savedDraft(sessionId: string | null): SavedDraft | undefined {
    const entry = this.reading.draftEntry(sessionId)
    // 同一句话还在等回执：交给 recoverSend，不然已经送到的会像没发过一样留在输入框里；
    // 已确认被拒绝、刚落盘准备删发件箱的草稿不能被误删
    if (!entry || !sessionId || entry.rejected || entry.lostImages || this.outbox.latest(sessionId)?.text !== entry.text) return entry
    this.reading.saveDraft(sessionId)
  }

  get via(): 'direct' | 'relay' | null {
    return RelayTunnel.for(this.connection.relay).via
  }

  info(): Promise<RemoteInfo> {
    return this.call('info', {})
  }

  private get authHeaders(): Record<string, string> {
    return {
      authorization: `Bearer ${this.connection.token}`,
      [REMOTE_VERSION_HEADER]: String(REMOTE_PROTOCOL_VERSION)
    }
  }

  private async call<T, A extends RemoteAction = RemoteAction>(
    action: A,
    args: RemoteActionArgs[A],
    opts: { key?: string; timeoutMs?: number } = {}
  ): Promise<T> {
    const res = await tunnelRequest<{ ok: true; data: T }>(
      this.connection.relay,
      `${REMOTE_CALL_PREFIX}${action}`,
      {
        method: 'POST',
        token: this.connection.token,
        body: args,
        idempotencyKey: opts.key,
        timeoutMs: opts.timeoutMs
      }
    )
    return res.data
  }

  snapshot(): Promise<SnapshotData> {
    return this.call<SnapshotData>('status', {}).then(snap => snap.agent ? {
      ...snap, activeSessionId: snap.agent.activeSessionId, runners: snap.agent.runners
    } : snap)
  }

  history(sessionId: string, limit = 150, before?: string, outlineOnly = false): Promise<HistoryPage> {
    return this.call('session.history', { sessionId, limit, ...(before ? { before } : {}), ...(outlineOnly ? { outlineOnly: true } : {}) })
  }

  markSeen(sessionId: string, runIds: string[]): Promise<unknown> {
    return this.call('session.seen', { sessionId, runIds })
  }

  selectSession(sessionId: string): Promise<unknown> {
    return this.call('session.select', { sessionId })
  }

  async newSession(projectId?: string, worktree = false): Promise<{ sessionId?: string }> {
    const last = this.pendingNew
    const intent = last && last.projectId === projectId && last.worktree === worktree && Date.now() - last.at < REMOTE_IDEMPOTENCY_TTL_MS
      ? last : { projectId, worktree, key: idempotencyKey(), at: Date.now() }
    this.pendingNew = intent
    try {
      const result = await this.call<{ sessionId?: string }>('session.new',
        { ...(projectId ? { projectId } : {}), ...(worktree ? { worktree: true } : {}) },
        { key: intent.key, timeoutMs: worktree ? 45_000 : 20_000 })
      if (this.pendingNew === intent) this.pendingNew = undefined
      return result
    } catch (error) {
      if (this.pendingNew === intent && !(error instanceof RemoteHttpError && error.status === 0)) this.pendingNew = undefined
      throw error
    }
  }

  async send(sessionId: string, text: string, images?: RemoteImageInput[], mode?: 'steer' | 'followUp', taskId?: string): Promise<unknown> {
    const attachments = attachmentDigest(images)
    let intent = this.outbox.latest(sessionId, text, attachments)
    if (intent) {
      const state = await this.receipt(intent)
      if (state === 'accepted') {
        this.outbox.remove(intent.key)
        return { accepted: true }
      }
      if (state === 'pending') throw new RemoteHttpError(409, pick('上次发送结果未确认，请核对会话，未重复发送', 'Previous send unconfirmed. Check the conversation; nothing was resent.'), 'send_uncertain')
      if (state === 'rejected') {
        this.outbox.remove(intent.key)
        intent = undefined
      } else if (intent.mode !== mode || intent.taskId !== taskId) {
        throw new RemoteHttpError(409, pick('目标任务或发送模式已变化，请核对上次发送结果后修改草稿', 'Target or send mode changed. Check the previous send before editing the draft.'))
      }
    }
    if (!intent) {
      intent = { sessionId, text, mode, taskId, attachments, key: idempotencyKey(), at: Date.now() }
      this.outbox.put(intent)
    }
    try {
      const result = await this.call('session.send',
        { sessionId, text, ...(taskId ? { taskId } : {}), ...(images?.length ? { images } : {}), ...(mode ? { mode } : {}) },
        { key: intent.key, timeoutMs: images?.length ? 60_000 : 25_000 })
      this.outbox.remove(intent.key)
      return result
    } catch (error) {
      if (error instanceof RemoteHttpError && error.status >= 400 && error.status < 500 && error.code !== 'send_uncertain') this.outbox.remove(intent.key)
      throw error
    }
  }

  abort(runId: string, taskId?: string): Promise<unknown> {
    return this.call('run.abort', { runId, ...(taskId ? { taskId } : {}) }, { key: idempotencyKey() })
  }

  renameSession(sessionId: string, name: string): Promise<unknown> {
    return this.call('session.rename', { sessionId, name })
  }

  setSessionFlags(sessionId: string, flags: { pinned?: boolean; archived?: boolean; cancelQuotaResume?: number }): Promise<unknown> {
    return this.call('session.flags', { sessionId, ...flags }, { key: idempotencyKey() })
  }

  deleteSession(sessionId: string): Promise<unknown> {
    return this.call('session.delete', { sessionId, confirm: true }, { key: idempotencyKey() })
  }

  compact(sessionId: string): Promise<unknown> {
    return this.call('session.compact', { sessionId }, { key: idempotencyKey(), timeoutMs: 45_000 })
  }

  /** sessionId 为空是新任务：还没建会话，只查可选的模型和各自的起始速度、档位 */
  models(sessionId: string | null): Promise<{ accountBadges?: import('@shared/codex-badge').CodexBadges; providerOrder?: string[]; speed?: RemoteSpeed | null; models: RemoteModel[]; current: RemoteModel | null; thinking?: { level: string; levels: string[] } | null; pending?: boolean; favorites?: Array<{ provider: string; id: string }> }> {
    return this.call('session.models', sessionId === null ? { draft: true } : { sessionId })
  }

  async setModel(sessionId: string, model: RemoteModel): Promise<RemoteModel> {
    return (await this.call<{ current: RemoteModel }>('session.model', { sessionId, provider: model.provider, modelId: model.id }, { key: idempotencyKey() })).current
  }

  async setSpeed(sessionId: string, model: RemoteModel, speed: RemoteSpeed['value']): Promise<void> {
    await this.call('session.speed', { sessionId, provider: model.provider, modelId: model.id, speed }, { key: idempotencyKey() })
  }

  async setThinking(sessionId: string, level: string): Promise<string> {
    return (await this.call<{ level: string }>('session.thinking', { sessionId, level }, { key: idempotencyKey() })).level
  }

  questions(): Promise<{ questions: RemotePendingQuestion[] }> {
    return this.call('questions', {})
  }

  answer(questionId: string, answer: RemoteAnswer): Promise<unknown> {
    return this.call('question.answer', { questionId, answer }, { key: idempotencyKey() })
  }

  preferences(change?: RemoteActionArgs['preferences.set']): Promise<import('@shared/remote-preferences').RemotePreferences> {
    return change ? this.call('preferences.set', change, { key: idempotencyKey() }) : this.call('preferences.get', {})
  }

  protectedAnswer(q: RemotePendingQuestion, reply: import('@shared/remote-protocol').ProtectedReply): Promise<unknown> {
    if (!q.approvalDigest || !q.protectedKind || q.protectedKind !== reply.kind) throw new Error('请更新电脑端并刷新当前问题。')
    return this.call('question.protected', {
      questionId: q.id, runId: q.runId, sessionId: q.sessionId, digest: q.approvalDigest, ...reply
    }, { key: idempotencyKey() })
  }

  approve(question: RemotePendingQuestion, confirmed: boolean, scope?: 'session'): Promise<unknown> {
    return this.call('question.approval', {
      questionId: question.id,
      sessionId: question.sessionId ?? null,
      runId: question.runId ?? '',
      digest: question.approvalDigest ?? '',
      confirmed,
      ...(scope ? { scope } : {})
    }, { key: idempotencyKey() })
  }

  queueOp(sessionId: string, op: RemoteQueueOp): Promise<unknown> {
    return this.call('session.queue', { sessionId, op }, { key: idempotencyKey() })
  }

  /** 宿主返回 { name, current, busy? }[]；旧宿主可能是字符串数组，这里统一成对象 */
  async branches(sessionId: string): Promise<{ current?: string; branches: RemoteBranch[] }> {
    const res = await this.call<{ current?: unknown; branches?: unknown }>('session.branches', { sessionId })
    const list = Array.isArray(res?.branches) ? res.branches : []
    const branches: RemoteBranch[] = []
    for (const item of list) {
      if (typeof item === 'string') branches.push({ name: item })
      else if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
        const b = item as { name: string; current?: unknown; busy?: unknown }
        branches.push({ name: b.name, ...(b.current === true ? { current: true } : {}), ...(b.busy === true ? { busy: true } : {}) })
      }
    }
    const current = typeof res?.current === 'string' ? res.current : branches.find((b) => b.current)?.name
    return { ...(current ? { current } : {}), branches }
  }

  switchBranch(sessionId: string, branch: string): Promise<unknown> {
    return this.call('session.branch', { sessionId, branch }, { key: idempotencyKey() })
  }

  search(q: string): Promise<{ hits?: SearchHit[] }> {
    return this.call('search', { q })
  }

  /** 电脑端回的标识字段叫 id，停止、合并等操作的入参叫 runId */
  async subagents(sessionId: string): Promise<{ runs: SubagentItem[] }> {
    const res = await this.call<{ runs?: Array<Omit<SubagentItem, 'runId'> & { id: string }> }>('session.subagents', { sessionId })
    return { runs: (res.runs ?? []).map(({ id, ...run }) => ({ ...run, runId: id })) }
  }

  subagentHistory(sessionId: string, runId: string, before?: string): Promise<HistoryPage & { status: string }> {
    return this.call('subagent.history', { sessionId, runId, limit: 80, before })
  }

  subagentPatch(sessionId: string, runId: string): Promise<RemoteSubagentPatch> {
    return this.call('subagent.patch', { sessionId, runId })
  }

  stopSubagent(sessionId: string, runId: string): Promise<unknown> {
    return this.call('subagent.stop', { sessionId, runId }, { key: idempotencyKey() })
  }

  reviewSubagent(sessionId: string, runId: string, action: 'merge' | 'discard'): Promise<unknown> {
    return this.call('subagent.review', { sessionId, runId, action, confirm: true }, { key: idempotencyKey() })
  }

  sendSubagent(sessionId: string, runId: string, text: string): Promise<unknown> {
    return this.call('subagent.send', { sessionId, runId, text }, { key: idempotencyKey() })
  }

  jobs(sessionId: string): Promise<{ jobs?: RemoteJob[] }> {
    return this.call('session.jobs', { sessionId })
  }

  stopJob(sessionId: string, jobId: string): Promise<unknown> {
    return this.call('job.stop', { sessionId, jobId }, { key: idempotencyKey() })
  }

  workflows(sessionId: string): Promise<{ workflows?: RemoteWorkflow[] }> {
    return this.call('session.workflows', { sessionId })
  }

  workflowControl(sessionId: string, workflowId: string, action: 'pause' | 'resume' | 'stop'): Promise<unknown> {
    return this.call('workflow.control', { sessionId, workflowId, action }, { key: idempotencyKey() })
  }

  insight(sessionId: string): Promise<RemoteInsight> {
    return this.call('session.insight', { sessionId })
  }

  diff(sessionId: string): Promise<RemoteSessionDiff> {
    return this.call('session.diff', { sessionId })
  }

  quota(): Promise<RemoteQuota> {
    return this.call('quota', {})
  }

  usage(range: '7d' | '30d' | 'all'): Promise<RemoteUsage> {
    return this.call('usage', { range })
  }

  async transcribe(wavBase64: string): Promise<string> {
    return (await this.call<{ text: string }>('voice.transcribe', { wav: wavBase64 }, { key: idempotencyKey(), timeoutMs: 60_000 })).text
  }

  renameDevice(name: string): Promise<RemoteDeviceSummary> {
    return this.call('device.rename', { name })
  }

  async revokeSelf(): Promise<void> {
    await this.call('device.revoke', {})
  }

  pushRegistration(): Promise<{ publicKey: string; endpointHash?: string }> {
    return this.call('push.vapidKey', {})
  }

  async pushVapidKey(): Promise<string> {
    return (await this.pushRegistration()).publicKey
  }

  async pushSubscribe(subscription: RemoteWebPushSubscription): Promise<void> {
    await this.call('push.subscribe', { subscription })
  }

  async pushUnsubscribe(endpoint?: string): Promise<void> {
    await this.call('push.unsubscribe', endpoint ? { endpoint } : {})
  }

  async fetchImageDataUrl(sessionId: string, messageId: string, index: number): Promise<string> {
    const path = `/remote/v1/sessions/${encodeURIComponent(sessionId)}/images/${encodeURIComponent(messageId)}/${index}`
    const res = await RelayTunnel.for(this.connection.relay).request('GET', path, { headers: this.authHeaders, timeoutMs: 45_000 })
    if (res.status !== 200) throw new RemoteHttpError(res.status, pick('读取图片失败', 'Failed to load image'))
    return `data:${res.headers['content-type'] ?? 'image/png'};base64,${res.base64}`
  }

  async fetchArtifact(sessionId: string, artifactId: string): Promise<{ mediaType: string; text?: string; dataUrl?: string }> {
    const path = `/remote/v1/sessions/${encodeURIComponent(sessionId)}/artifacts/${encodeURIComponent(artifactId)}`
    const res = await RelayTunnel.for(this.connection.relay).request('GET', path, { headers: this.authHeaders, timeoutMs: 60_000 })
    if (res.status !== 200) throw new RemoteHttpError(res.status, pick('读取成果失败', 'Failed to load artifact'))
    const mediaType = res.headers['content-type'] ?? 'application/octet-stream'
    if (mediaType.startsWith('image/')) return { mediaType, dataUrl: `data:${mediaType};base64,${res.base64}` }
    return { mediaType, text: res.text }
  }
}

export type StreamState = 'connecting' | 'open' | 'reconnecting'

export interface EventStreamHandlers {
  isActive?(): boolean
  onEvent(event: RemoteEventEnvelope): void
  onResync(event: RemoteResyncEvent): void
  onState(state: StreamState): void
  onUnauthorized(): void
}

const EVENT_IDLE_MS = 65_000
const EVENT_WATCH_MS = 10_000
const EVENT_WAKE_STALE_MS = 55_000 // Allow two 25s heartbeats plus scheduling jitter.

export class RemoteEventStream {
  private cancelRelay: (() => void) | null = null
  private lastSeq = 0
  private streamId?: string
  private buffer = ''
  private retryMs = 1000
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private epoch = 0
  private lastActivity = 0
  private watchdog: ReturnType<typeof setTimeout> | null = null
  private rotating = false

  constructor(
    private readonly connection: Connection,
    private readonly handlers: EventStreamHandlers
  ) {}

  start(): void {
    if (this.watchdog) return
    this.stopped = false
    this.lastActivity = Date.now()
    this.watchdog = setTimeout(() => this.checkIdle(), EVENT_WATCH_MS)
    this.open()
  }

  stop(): void {
    this.stopped = true
    this.epoch++
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    if (this.watchdog) clearTimeout(this.watchdog)
    this.watchdog = null
    this.cancelRelay?.()
    this.cancelRelay = null
  }

  wake(): void {
    if (this.stopped) return
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
      this.retryMs = 1000
      this.open()
      return
    }
    if (Date.now() - this.lastActivity > EVENT_WAKE_STALE_MS) this.reconnectNow()
    else RelayTunnel.for(this.connection.relay).checkNetwork('wake', this.handlers.isActive?.() ? 8000 : undefined)
  }

  networkChanged(): void {
    if (this.stopped) return
    if (this.retryTimer) this.wake()
    else RelayTunnel.for(this.connection.relay).checkNetwork('network-change', this.handlers.isActive?.() ? 8000 : undefined)
  }

  private checkIdle(): void {
    if (this.stopped) return
    const idle = Date.now() - this.lastActivity
    let next = EVENT_WATCH_MS
    if (!this.retryTimer) {
      if (idle > EVENT_IDLE_MS) this.reconnectNow()
      else if (this.handlers.isActive?.()) {
        if (idle >= EVENT_WATCH_MS) RelayTunnel.for(this.connection.relay).checkNetwork('idle', 8000)
        else next = Math.min(next, EVENT_WATCH_MS - idle)
      }
    }
    if (!this.stopped) this.watchdog = setTimeout(() => this.checkIdle(), next)
  }

  private reconnectNow(): void {
    if (this.stopped) return
    this.epoch++
    const cancel = this.cancelRelay
    this.cancelRelay = null
    cancel?.()
    RelayTunnel.for(this.connection.relay).reset('heartbeat')
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null }
    this.retryMs = 1000
    this.open()
  }

  private open(): void {
    if (this.stopped) return
    if (this.rotating) this.rotating = false
    else this.handlers.onState(this.lastSeq > 0 ? 'reconnecting' : 'connecting')
    this.lastActivity = Date.now()
    const epoch = this.epoch
    this.buffer = ''
    let openedAt: number | undefined
    let received = 0
    this.cancelRelay = RelayTunnel.for(this.connection.relay).stream(
      `/remote/v1/events?since=${this.lastSeq}`,
      {
        authorization: `Bearer ${this.connection.token}`,
        accept: 'text/event-stream',
        [REMOTE_VERSION_HEADER]: String(REMOTE_PROTOCOL_VERSION)
      },
      {
        onStart: (status) => {
          if (this.stopped || this.epoch !== epoch) return
          this.lastActivity = Date.now()
          if (status === 401) {
            this.stop()
            this.handlers.onUnauthorized()
            return
          }
          if (status === 200) {
            openedAt = this.lastActivity
            this.handlers.onState('open')
          }
        },
        onChunk: (text) => {
          if (this.stopped || this.epoch !== epoch) return
          this.lastActivity = Date.now()
          // 仅收到响应头和 ready 就断开的连接仍要退避（例如多标签互相挤掉订阅）。
          if (openedAt !== undefined && this.lastActivity - openedAt >= EVENT_WATCH_MS) this.retryMs = 1000
          received += text.length
          this.consumeText(text)
          if (!this.stopped && received >= 1_000_000) {
            this.rotating = true
            this.cancelRelay?.()
            this.cancelRelay = null
            this.retryTimer = setTimeout(() => {
              this.retryTimer = null
              if (!this.stopped) this.open()
            }, 0)
          }
        },
        onEnd: (error) => {
          if (this.epoch !== epoch) return
          this.cancelRelay = null
          if (error instanceof RelayError && error.denied && !this.stopped) {
            this.stop()
            this.handlers.onUnauthorized()
            return
          }
          if (this.stopped || this.rotating) return
          this.scheduleReconnect(openedAt !== undefined && Date.now() - openedAt < EVENT_WATCH_MS)
        }
      }
    )
  }

  private consumeText(chunk: string): void {
    this.buffer += chunk
    let boundary = this.buffer.indexOf('\n\n')
    while (boundary >= 0) {
      const block = this.buffer.slice(0, boundary)
      this.buffer = this.buffer.slice(boundary + 2)
      this.dispatch(block)
      boundary = this.buffer.indexOf('\n\n')
    }
  }

  private dispatch(block: string): void {
    if (this.stopped) return
    let eventName = 'message'
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue
      if (line.startsWith('event:')) eventName = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trim())
    }
    if (!data.length) return
    let parsed: unknown
    try {
      parsed = JSON.parse(data.join('\n'))
    } catch {
      return
    }
    if (eventName === 'ready') {
      const ready = parsed as { streamId?: string; latestSeq?: number }
      if (ready.streamId && Number.isSafeInteger(ready.latestSeq)) {
        // 电脑重启后序号可能已追过旧游标，不能仅凭大小判断是否漏掉事件。
        if (this.streamId && ready.streamId !== this.streamId && this.lastSeq <= ready.latestSeq!) {
          this.lastSeq = ready.latestSeq!
          this.handlers.onResync({ reason: 'server_restarted', latestSeq: this.lastSeq })
        }
        this.streamId = ready.streamId
      }
      return
    }
    if (eventName === 'resync') {
      const resync = parsed as RemoteResyncEvent
      this.lastSeq = resync.latestSeq
      this.handlers.onResync(resync)
      return
    }
    const envelope = parsed as RemoteEventEnvelope
    if (typeof envelope.seq === 'number') {
      if (envelope.seq <= this.lastSeq) return
      const gap = envelope.seq > this.lastSeq + 1
      this.lastSeq = envelope.seq
      if (gap) {
        this.handlers.onResync({ reason: 'buffer_overflow', latestSeq: this.lastSeq })
        return
      }
    }
    this.handlers.onEvent(envelope)
  }

  private scheduleReconnect(shortSubscription: boolean): void {
    if (this.stopped || this.retryTimer) return
    this.handlers.onState('reconnecting')
    const delay = !shortSubscription && this.handlers.isActive?.() ? Math.min(5000, this.retryMs) : this.retryMs
    this.retryMs = Math.min(this.retryMs * 2, 30_000)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (!this.stopped) this.open()
    }, delay)
  }
}
