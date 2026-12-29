// 存储值沿用旧名，旧设置不用迁移：danger 有疑问就问，all 只拦危险操作，open 全部放开。从严到宽排列
export const PERMISSION_MODES = ['danger', 'all', 'open'] as const
export type PermissionMode = (typeof PERMISSION_MODES)[number]

export const DEFAULT_PERMISSION_MODE: PermissionMode = 'danger'
export const APPROVAL_DETAIL_MAX = 20000
export const APPROVAL_TARGETS_MAX = 64
export const DANGER_CONFIRM_TIMEOUT_MS = 60_000
export const APPROVAL_HOLD_MAX_MS = 30 * 60_000

export function normalizePermissionMode(value: unknown): PermissionMode {
  return PERMISSION_MODES.find((mode) => mode === value) ?? DEFAULT_PERMISSION_MODE
}

export function stricterPermissionMode(a: PermissionMode, b: PermissionMode): PermissionMode {
  return PERMISSION_MODES.indexOf(a) <= PERMISSION_MODES.indexOf(b) ? a : b
}

export function permissionModeLoosens(current: unknown, next: unknown): boolean {
  return PERMISSION_MODES.indexOf(normalizePermissionMode(next)) > PERMISSION_MODES.indexOf(normalizePermissionMode(current))
}

export function isLegacyPermissionMode(value: unknown): boolean {
  return !PERMISSION_MODES.some((mode) => mode === value)
}

export type ApprovalKind = 'permission' | 'delete' | 'danger' | 'outside' | 'consent' | 'move' | 'message'

export type ApprovalChoice = 'deny' | 'once' | 'session' | 'remember'

export const APPROVAL_FEEDBACK_MAX = 500

export function normalizeApprovalFeedback(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim().slice(0, APPROVAL_FEEDBACK_MAX)
  return text || undefined
}

export const DENIED_ACTION_GUIDANCE = '不要重试或换途径达到同一结果。仅继续不依赖该操作的已授权工作，汇报跳过的步骤和阻碍。'
// 用户附了理由时，理由本身常是改法指示（如「换个模型」「先看日志」），只禁原样重试与绕过。
export const DENIED_WITH_FEEDBACK_GUIDANCE = '按这个理由调整做法；不要原样重试，也不要换途径绕过拒绝。'

export function denyFeedbackNote(feedback: unknown): string {
  const reason = normalizeApprovalFeedback(feedback)
  return reason ? `用户拒绝了这次操作，并给出理由：${reason}。${DENIED_WITH_FEEDBACK_GUIDANCE}` : ''
}

export function withDenyFeedback(text: string, feedback: unknown): string {
  const note = denyFeedbackNote(feedback)
  return note ? `${text} ${note}` : text
}

export interface ApprovalAnswer {
  choice: ApprovalChoice
  feedback?: string
}

export interface ApprovalDecision {
  decision: 'allow' | 'deny' | 'timeout'
  feedback?: string
  approvalId?: string
}

export type ApprovalPhase = 'pending' | 'sending' | 'resolved'

export interface ApprovalOwner {
  instanceId: string
  generation: number
}

export interface ApprovalAnswerIdentity {
  owner?: ApprovalOwner
  revision?: number
}

export interface ApprovalSnapshot {
  revision: number
  items: ApprovalRequest[]
}

export interface ApprovalRequest {
  id: string
  owner?: ApprovalOwner
  revision?: number
  phase?: ApprovalPhase
  sessionId?: string
  runId?: string
  taskId?: string
  subagentId?: string
  toolCallId?: string
  kind: ApprovalKind
  tool: string
  title: string
  detail: string
  reasons: string[]
  danger?: string
  cwd: string
  rememberDirs?: string[]
  canRemember: boolean
  sessionGrant?: false
  createdAt: number
  expiresAt?: number
  held?: boolean
  onTimeout?: 'review' | 'deny'
}

/** 一项还有效的「本会话允许」；what 是文件夹、理由或标题，没有就为空 */
export interface SessionGrantInfo {
  tool: string
  what: string
}

export interface ApprovalReceipt {
  id: string
  toolCallId: string
  taskId?: string
  subagentId?: string
  kind: ApprovalKind
  tool: string
  title: string
  reasons?: string[]
  choice: ApprovalChoice
  feedback?: string
  reviewer?: 'model'
  askedAt: number
  at: number
}

export const OUTSIDE_WRITE_REASON = '写入项目之外的路径：'

const OUTSIDE_REMOVAL_NOTE = '（删除）'

/**
 * 项目外写入的路径在详情里已经列出时不再重复，带删除的照写。
 * 只认详情第一行：后面是文件内容，里面碰巧（或故意）写着真实目标也不能把理由藏掉。
 */
function approvalShownReasons(reasons: readonly string[], detail: string | undefined): string[] {
  const slashes = (path: string): string => path.trim().replaceAll('\\', '/')
  const shown = slashes(detail?.split('\n', 1)[0] ?? '')
  return reasons.filter((reason) => !shown || !reason.startsWith(OUTSIDE_WRITE_REASON) || reason.endsWith(OUTSIDE_REMOVAL_NOTE) ||
    slashes(reason.slice(OUTSIDE_WRITE_REASON.length)) !== shown)
}

/** 审批卡的标题和正文理由。标题本来就取自第一条理由，正文不再写一遍；标题被截短时正文照样给全文 */
export function approvalCardText(request: Pick<ApprovalRequest, 'reasons'> & { kind?: string; title?: string; detail?: string }): { headline: string; reasons: string[] } {
  const full = (request.kind === 'danger' ? request.reasons[0]?.trim() : '') || request.title || ''
  const shown = approvalShownReasons(request.reasons, request.detail)
  const pathInDetail = full.startsWith(OUTSIDE_WRITE_REASON) && request.reasons.includes(full) && !shown.includes(full)
  const headline = pathInDetail ? OUTSIDE_WRITE_REASON.slice(0, -1) : clipHeadline(full)
  return { headline, reasons: shown.filter((reason) => reason.trim() !== headline) }
}

/** 只是往项目外写文件的审批：本会话允许按文件夹生效；带删除的仍只认同一工具、同一组文件夹 */
export function approvalGrantsFolders(request: { kind?: string; reasons?: readonly string[]; rememberDirs?: readonly string[] }): boolean {
  return request.kind === 'outside' && !!request.rememberDirs?.length && !!request.reasons?.length &&
    request.reasons.every((reason) => reason.startsWith(OUTSIDE_WRITE_REASON) && !reason.endsWith(OUTSIDE_REMOVAL_NOTE))
}

const COMMAND_APPROVAL_TOOLS: readonly string[] = ['bash', 'powershell', 'terminal']

export function approvalBindsCommand(request: { kind?: string; tool?: string; reasons?: readonly string[] }): boolean {
  if (!COMMAND_APPROVAL_TOOLS.includes(request.tool ?? '')) return false
  if (request.kind === 'danger') return true
  return request.kind === 'outside' && (request.reasons ?? []).some((reason) => !reason.startsWith(OUTSIDE_WRITE_REASON))
}

export function approvalSessionGrantable(request: { kind?: string; tool?: string; reasons?: readonly string[]; cwd?: string; rememberDirs?: readonly string[]; sessionGrant?: false }): boolean {
  if (request.sessionGrant === false) return false
  if (request.kind === 'move') return false
  if (request.kind === 'outside' && !request.rememberDirs?.length) return false
  return !approvalBindsCommand(request) || !!request.cwd?.trim()
}

const NON_PERSISTABLE_TEXT_RE = /(?:（删除）|删除|删库|凭据|密钥|账号|登录|口令|密码|强推|关机|自启动|credential|secret|token|password|api[_ -]?key|reset\s+--hard|push\s+--force|\brm\s+-[a-z]*r|\bdel\b|\bremove-item\b)/i

/**
 * 重启后仍允许保留的「同会话持久化授权」严格白名单：
 * - 必须先满足 approvalSessionGrantable 且绑定明确 sessionId（无会话授权只驻内存）
 * - 严格排除 danger / delete / move / permission 放宽，其余类型的文案涉及删除、凭据、密钥、账号等高危语义时也排除
 * - danger 按类型整类排除：理由文案由守卫规则决定，靠关键词匹配会漏掉强推、发布、写磁盘等
 */
export function approvalPersistableForSession(request: {
  kind?: string
  tool?: string
  title?: string
  detail?: string
  danger?: string
  reasons?: readonly string[]
  cwd?: string
  rememberDirs?: readonly string[]
  sessionId?: string
  subagentId?: string
  sessionGrant?: false
}): boolean {
  if (!request.sessionId?.trim()) return false
  if (request.subagentId) return false
  if (!approvalSessionGrantable(request)) return false
  if (request.kind === 'danger' || request.kind === 'delete' || request.kind === 'move' || request.kind === 'message' || request.kind === 'permission') return false
  const haystack = [request.title, request.danger, ...(request.reasons ?? [])].filter(Boolean).join('\n')
  if (NON_PERSISTABLE_TEXT_RE.test(haystack)) return false
  return true
}

const HEADLINE_MAX = 80

function clipHeadline(text: string): string {
  return text.length > HEADLINE_MAX ? `${text.slice(0, HEADLINE_MAX - 1)}…` : text
}

export function approvalHeadline(request: Pick<ApprovalRequest, 'kind' | 'title' | 'reasons'>): string {
  const reason = request.kind === 'danger' ? request.reasons[0]?.trim() : ''
  return reason ? clipHeadline(reason) : request.title
}

export function isApprovalChoice(value: unknown): value is ApprovalChoice {
  return value === 'deny' || value === 'once' || value === 'session' || value === 'remember'
}
