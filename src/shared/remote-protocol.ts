import type { ApprovalReceipt, PermissionMode } from './approval'

export const REMOTE_PROTOCOL_VERSION = 3
export const REMOTE_VERSION_HEADER = 'x-yan-remote-version'
export const REMOTE_CALL_PREFIX = '/remote/v1/call/'
export const REMOTE_DEFAULT_PORT = 37892
export const REMOTE_PAIRING_TTL_MS = 5 * 60_000
export const REMOTE_PAIRING_CODE_RE = /^\d{6}$/
export const REMOTE_EVENT_BUFFER = 1_000
export const REMOTE_IDEMPOTENCY_HEADER = 'idempotency-key'
export const REMOTE_SEND_TTL_MS = 48 * 60 * 60_000
export const REMOTE_IDEMPOTENCY_TTL_MS = 10 * 60_000
export const REMOTE_IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/
export const REMOTE_ARTIFACT_MAX_BYTES = 10 * 1024 * 1024
export const REMOTE_MESSAGE_MAX_BYTES = 12 * 1024 * 1024

export interface RemoteInfo {
  apiVersion: number
  device: RemoteDeviceSummary | null
  computer?: { name: string }
  /** 只告诉程序设备：砚现在的权限档，open 时它派的任务不会弹批准 */
  permissionMode?: PermissionMode
  /** 只有被控端给这台设备打开了 SSH 完全控制才有；地址用控制端自己连隧道的那个 */
  ssh?: RemoteSshInfo
}

/** SSH 完全控制：被控端系统自带的 sshd，砚只告诉控制端账号、端口和主机公钥 */
export interface RemoteSshInfo {
  user: string
  port: number
  hostKeys: string[]
}

export interface RemotePairResponse {
  ok: true
  deviceId: string
  token: string
  apiVersion: number
  computer?: { name: string }
  device?: RemoteDeviceSummary
}

export interface RemoteImageInput {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp'
  data: string
}

export interface RemoteSpeed {
  value: import('./fast-mode').SpeedMode
  ultrafastSupported: boolean
}

export interface RemoteThinking {
  level: string
  levels: string[]
}

export interface RemoteModel {
  /** 只在新任务的模型列表里有：还没建会话时，选中这个模型会用的速度和思考档位 */
  draftSpeed?: RemoteSpeed
  draftThinking?: RemoteThinking
  contextWindow?: number
  reasoning?: boolean
  ultrafastSupported?: boolean
  id: string
  provider: string
  name: string
  input?: string[]
}

export interface RemoteDeviceSummary {
  id: string
  name: string
  kind?: 'phone' | 'viewer'
  createdAt: number
  lastSeenAt: number | null
  tunnelClientId?: string
  watchSessionId?: string
  /** 配对时声明自己是程序（如接在 MCP 上的 Agent），不是人拿着的设备：只能做 AGENT_ACTIONS 里的事，不能替人批准 */
  agent?: true
  /** 被控端为这台设备打开了 SSH 完全控制（附加开关，默认关） */
  ssh?: boolean
  desktop?: boolean
}

export interface RemoteDeviceRecord extends RemoteDeviceSummary {
  revokedAt: number | null
  /** 控制端上传的 SSH 公钥（一行 ssh-ed25519 …），只有桌面控制端会有 */
  sshPublicKey?: string
}

export type RemoteAddressKind = 'tailscale' | 'radmin' | 'lan' | 'loopback'

export type RemoteBindMode = 'tailscale' | 'radmin' | 'loopback'

export interface RemoteAccessStatus {
  enabled: boolean
  hostFingerprint?: string
  running: boolean
  host: string
  port: number
  /** prefix：网卡子网前缀长度，SSH 授权行的来源网段按它算 */
  addresses: Array<{ kind: RemoteAddressKind; address: string; prefix?: number }>
  pairing: { code: string; expiresAt: number } | null
  devices: RemoteDeviceRecord[]
  error: string | null
  relay?: RemoteRelayStatus
  /** SSH 完全控制的一键配置状态（被控端） */
  ssh?: RemoteSshStatus
}

/** 一键配置没成的原因：用户在 UAC 里点了「否」、拿不到管理员权限、装不上、已有的 sshd 不是砚能自动配的…… */
export type RemoteSshJobReason =
  | 'declined'
  | 'not-elevated'
  | 'install-failed'
  | 'foreign-sshd'
  | 'pubkey-off'
  | 'keys-file'
  | 'no-range'
  | 'unsupported'
  | 'failed'

export interface RemoteSshJob {
  deviceId: string
  action: 'enable' | 'disable'
  phase: 'running' | 'done' | 'failed'
  /** detect / elevate / install / install-msi / start / key / firewall / service */
  step?: string
  /** 授权行已清除；后面的防火墙或服务恢复仍可能失败。 */
  keyRemoved?: boolean
  reason?: RemoteSshJobReason
  error?: string
  /** listen：sshd 只监听别的地址；kept-service：还有别的钥匙在用，sshd 没停 */
  warning?: 'listen' | 'kept-service'
  at: number
}

export interface RemoteSshStatus {
  /** 这台电脑能一键配置（Windows） */
  auto: boolean
  /** 已经写过授权行、收回时要清理的设备 */
  provisioned: string[]
  installedByInkstone: boolean
  jobs: RemoteSshJob[]
}

/** 防火墙一键放行的结果；invalid 是没在监听可放行的地址 */
export type RemoteFirewallResult = { ok: true } | { ok: false; reason: 'declined' | 'not-elevated' | 'unsupported' | 'invalid' | 'failed'; error?: string }

export interface RemoteRelaySettings {
  enabled: boolean
  url: string
  backups?: string[]
  webUrl?: string
}

export interface RemoteWebPushSubscription {
  endpoint: string
  keys: {
    p256dh: string
    auth: string
  }
}

export interface RemoteRelayClient {
  id: string
  name: string
  kind: 'phone'
  addedAt: number
  lastSeenAt: number | null
  revokedAt: number | null
  online: boolean
  /** 最近一次连上时实际走的路；这次启动后还没连过时没有 */
  via?: 'direct' | 'relay'
}

export interface RemoteRelayStatus {
  enabled: boolean
  url: string
  connected: boolean
  detail: string | null
  routes?: { url: string; connected: boolean; detail: string | null }[]
  clients: RemoteRelayClient[]
  pairing: { link: string; expiresAt: number } | null
}

export interface RemoteAccessSettings {
  enabled: boolean
  bind: RemoteBindMode | string
  port: number
  directUrl?: string
  relay?: RemoteRelaySettings
}

export const DEFAULT_REMOTE_ACCESS_SETTINGS: RemoteAccessSettings = {
  enabled: false,
  bind: 'loopback',
  port: REMOTE_DEFAULT_PORT
}

export interface RemoteEventEnvelope {
  seq: number
  at: number
  channel: string
  payload: unknown
  runtime?: unknown
}

export interface RemoteResyncEvent {
  reason: 'buffer_overflow' | 'server_restarted'
  latestSeq: number
}

export interface RemotePendingQuestion {
  id: string
  silent?: boolean
  sessionId: string | null
  runId: string
  method: 'select' | 'input' | 'confirm' | 'editor'
  title: string
  message: string
  options?: string[]
  optionDetails?: import('./question-form').QuestionFieldOption[]
  form?: import('./question-form').QuestionField[]
  placeholder?: string
  sensitive: boolean
  approvalDigest?: string
  protectedKind?: 'input' | 'package'
  deadline: number
  /** 审批没人处理时怎么办：交给模型审阅，还是当作拒绝 */
  onTimeout?: 'review' | 'deny'
}

export interface RemoteApprovals {
  /** 用户没来得及处理、正由模型审阅的 */
  reviewing: Array<{ tool: string; title: string; detail: string; reasons: string[] }>
  receipts: ApprovalReceipt[]
}

export type RemoteAnswer =
  | { value: string }
  | { confirmed: boolean }
  | { cancelled: true }

export type ProtectedReply = { kind: 'input'; value: string } | { kind: 'package'; index: number; confirmed: true }
export type RemoteProtectedAnswer = ProtectedReply & {
  questionId: string
  sessionId: string | null
  runId: string
  digest: string
}

export interface RemoteHumanApproval {
  sessionId: string | null
  runId: string
  digest: string
  confirmed: boolean
  scope?: 'once' | 'session'
}

export interface RemoteArtifact {
  id: string
  sourceId?: string
  version?: number
  filename: string
  mediaType: string
  kind: 'image' | 'svg' | 'code' | 'document' | 'binary'
  bytes: number
  createdAt: number
  previewable: boolean
  unavailable?: boolean
}

export interface RemoteSessionStats {
  tokens: number
  cost: number
  toolCalls: number
  messages: number
  context?: { percent: number | null; tokens: number | null; window: number }
}

export interface RemoteChangedFile {
  path: string
  status: 'A' | 'M' | 'D' | 'R' | 'U' | '?'
  added?: number
  removed?: number
}

export interface RemoteSessionChanges {
  branch: string | null
  added: number
  removed: number
  total: number
  files: RemoteChangedFile[]
  truncated: boolean
}

export interface RemoteInsight {
  stats: RemoteSessionStats | null
  changes: RemoteSessionChanges | null
}

/** 没有 patch 时 omitted 说明原因；不带 omitted 就是没有文字改动（改名、改权限） */
export interface RemoteDiffFile extends RemoteChangedFile {
  patch?: string
  omitted?: 'binary' | 'large' | 'sensitive' | 'unavailable'
}

export interface RemoteSessionDiff extends Omit<RemoteSessionChanges, 'files'> {
  files: RemoteDiffFile[]
}

export const REMOTE_INSIGHT_MAX_FILES = 40

export interface RemoteQueueItem {
  id: string
  text: string
  digest?: string
  images?: number
}

export interface RemoteQueue {
  total?: number
  steering: string[]
  followUp: string[]
  items?: { steering: RemoteQueueItem[]; followUp: RemoteQueueItem[] }
}

export type RemoteQueueOp =
  | { op: 'remove'; id: string; expect: string }
  | { op: 'steer'; id: string; expect: string }
  | { op: 'edit'; id: string; expect: string; text: string }
  | { op: 'clear'; items: Array<{ id: string; expect: string }> }

export interface RemoteSubagentDiff {
  files: number
  additions: number
  deletions: number
  paths: string[]
  truncated: boolean
}

export interface RemoteNotice {
  id: string
  level: 'info' | 'warning' | 'error' | 'success'
  message: string
  sessionId?: string
}

export interface RemoteJob {
  id: string
  command: string
  state: string
  live: boolean
  kind?: 'bash'
  startedAt: number
  endedAt?: number
  exitCode?: number | null
  output?: string
  outputTruncated?: boolean
}

export interface RemoteSubagentPatch {
  patch: string
  truncated: boolean
  bytes: number
  files: number
  additions: number
  deletions: number
}

export interface RemoteWorkflowProgress {
  total: number
  done: number
  failed: number
  running: number
  queued: number
  stopped: number
}

export interface RemoteWorkflow {
  id: string
  name: string
  description: string
  status: 'running' | 'paused' | 'done' | 'failed' | 'stopped' | 'interrupted'
  startedAt: number
  endedAt?: number
  attempt: number
  progress: RemoteWorkflowProgress
  waitingQuota?: boolean
  cost?: number
  error?: string
  logs: string[]
  canPause: boolean
  canResume: boolean
  canStop: boolean
}

export interface RemoteQuotaWindow {
  label: string
  used: number
  total: number
  resetAt?: number
  exceeded?: boolean
}

export interface RemoteQuotaCard {
  key: string
  title: string
  provider: string
  plan?: string
  active?: boolean
  status: 'ok' | 'limited' | 'expired' | 'error'
  windows: RemoteQuotaWindow[]
  balance?: { label: string; amount: number | null; currency: string }
  error?: string
}

export interface RemoteQuota {
  cards: RemoteQuotaCard[]
  checkedAt: number
}

export interface RemoteUsage {
  range: '7d' | '30d' | 'all'
  sessions: number
  messages: number
  tokens: number
  cost: number
  activeDays: number
  models: Array<{ name: string; tokens: number; cost: number }>
}

export type RemoteSubagentReview = 'pending' | 'conflict' | 'merged' | 'discarded' | 'archived'

type SessionArgs = { sessionId: string }
type SubagentArgs = { sessionId: string; runId: string }

export interface RemoteDesktopCall {
  channel: string
  tool: string
  args: Record<string, unknown>
}

export interface RemoteActionArgs {
  /** agent：说明自己是程序。以前按普通设备配对的也从此算程序设备，只会更严，不能改回去 */
  info: { agent?: true }
  status: Record<string, never>
  sessions: { limit?: number }
  questions: Record<string, never>
  quota: Record<string, never>
  usage: { range: '7d' | '30d' | 'all' }
  search: { q: string }
  'session.history': SessionArgs & { limit?: number; before?: string; liveOnly?: boolean; outlineOnly?: boolean; planOnly?: boolean }
  'session.subagents': SessionArgs
  'session.jobs': SessionArgs
  'session.workflows': SessionArgs
  'session.branches': SessionArgs
  'session.insight': SessionArgs
  'session.approvals': SessionArgs
  'session.diff': SessionArgs
  'session.models': SessionArgs | { draft: true }
  'session.new': { projectId?: string; worktree?: boolean }
  'session.select': SessionArgs
  'session.receipt': { key: string }
  'session.seen': SessionArgs & { runIds: string[] }
  /** agent：替用户发消息的 Agent 自报的名字，只用来标明来源 */
  'session.send': SessionArgs & { expectedSpeed?: Pick<RemoteActionArgs['session.speed'], 'provider' | 'modelId' | 'speed'>; taskId?: string; text: string; agent?: string; images?: RemoteImageInput[]; mode?: 'steer' | 'followUp' }
  'session.model': SessionArgs & { provider: string; modelId: string }
  'session.speed': SessionArgs & { provider: string; modelId: string; speed: RemoteSpeed['value'] }
  'session.thinking': SessionArgs & { level: string }
  'session.flags': SessionArgs & { pinned?: boolean; archived?: boolean; cancelQuotaResume?: number }
  'session.delete': SessionArgs & { confirm: true }
  'session.queue': SessionArgs & { op: RemoteQueueOp }
  'session.compact': SessionArgs
  'session.branch': SessionArgs & { branch: string }
  'session.rename': SessionArgs & { name: string }
  'subagent.history': SubagentArgs & { limit?: number; before?: string }
  'subagent.patch': SubagentArgs
  'subagent.stop': SubagentArgs
  'subagent.review': SubagentArgs & { action: 'merge' | 'discard'; confirm: true }
  'subagent.send': SubagentArgs & { text: string }
  'job.stop': SessionArgs & { jobId: string }
  'workflow.control': SessionArgs & { workflowId: string; action: 'pause' | 'resume' | 'stop' }
  'preferences.get': Record<string, never>
  'preferences.set': import('./remote-preferences').PreferenceChange
  'question.protected': RemoteProtectedAnswer
  'question.answer': { questionId: string; answer: RemoteAnswer }
  'question.approval': RemoteHumanApproval & { questionId: string }
  'run.abort': { runId: string; taskId?: string }
  'voice.transcribe': { wav: string }
  'device.rename': { name: string }
  'device.revoke': Record<string, never>
  'device.sshKey': { publicKey: string }
  'desktop.call': RemoteDesktopCall
  'push.vapidKey': Record<string, never>
  'push.subscribe': { subscription: RemoteWebPushSubscription }
  'push.unsubscribe': { endpoint?: string }
}

export type RemoteAction = keyof RemoteActionArgs
