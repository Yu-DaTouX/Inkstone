import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { approvalHeadline, isApprovalChoice, normalizeApprovalFeedback, type ApprovalAnswer, type ApprovalKind, type ApprovalReceipt, type ApprovalRequest } from '../shared/approval'
import { isSafeSessionId } from './session-id'
import { YAN_DIR } from './paths'
import { noticeNewerVersionFile } from './persisted-notice'
import { pick } from '../shared/ui-lang'
import { SessionLogStore, unknownFields, type SessionLogDocument } from './session-log-store'

const PER_SESSION_LIMIT = 200
const TEXT_LIMIT = 200
const REASONS_LIMIT = 8
const KINDS: readonly ApprovalKind[] = ['permission', 'delete', 'danger', 'outside', 'consent', 'move', 'message']
const ENTRY_KEYS = new Set(['id', 'toolCallId', 'taskId', 'subagentId', 'kind', 'tool', 'title', 'reasons', 'choice', 'feedback', 'reviewer', 'askedAt', 'at'])

export interface ModelReviewReceiptInput {
  toolCallId: string
  taskId?: string
  subagentId?: string
  tool: string
  title: string
  reasons?: string[]
  allowed: boolean
  reason?: string
  askedAt?: number
}

export interface ApprovalLogUpdate {
  sessionId: string
  entries: ApprovalReceipt[]
}

export function approvalLogPath(): string {
  return join(YAN_DIR, 'approval-log.json')
}

function text(value: unknown, limit = TEXT_LIMIT): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

function time(value: unknown): number | null {
  const at = Number(value)
  return Number.isFinite(at) && at > 0 ? Math.floor(at) : null
}

function reasonList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => text(item)).filter(Boolean).slice(0, REASONS_LIMIT)
}

function sanitizeEntry(raw: unknown): ApprovalReceipt | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  const id = text(value.id)
  const toolCallId = text(value.toolCallId)
  const at = time(value.at)
  const kind = KINDS.find((item) => item === value.kind)
  if (!id || !toolCallId || at === null || !kind || !isApprovalChoice(value.choice)) return null
  const taskId = text(value.taskId)
  const subagentId = text(value.subagentId)
  const reviewer = value.reviewer === 'model' ? 'model' : undefined
  const feedback = value.choice === 'deny' || reviewer ? normalizeApprovalFeedback(value.feedback) : undefined
  const reasons = reasonList(value.reasons)
  const title = text(value.title)
  return {
    ...unknownFields(value, ENTRY_KEYS),
    id,
    toolCallId,
    ...(taskId ? { taskId } : {}),
    ...(subagentId ? { subagentId } : {}),
    kind,
    tool: text(value.tool, 40),
    title,
    ...(reasons.length > 1 || (reasons.length === 1 && reasons[0] !== title) ? { reasons } : {}),
    choice: value.choice,
    ...(feedback ? { feedback } : {}),
    ...(reviewer ? { reviewer } : {}),
    askedAt: time(value.askedAt) ?? at,
    at
  }
}

export function approvalReceiptOf(request: ApprovalRequest, answer: ApprovalAnswer, at = Date.now()): ApprovalReceipt | null {
  if (!request.toolCallId || !isApprovalChoice(answer.choice)) return null
  return sanitizeEntry({
    id: request.id,
    toolCallId: request.toolCallId,
    taskId: request.taskId,
    subagentId: request.subagentId,
    kind: request.kind,
    tool: request.tool,
    title: approvalHeadline(request),
    reasons: request.reasons,
    choice: answer.choice,
    feedback: answer.feedback,
    askedAt: request.createdAt,
    at
  })
}

export class ApprovalLogStore extends SessionLogStore<ApprovalReceipt> {
  constructor(file: () => string = approvalLogPath) {
    super(file, PER_SESSION_LIMIT, sanitizeEntry, {
      backup: '[approval-log] failed to back up the corrupt file: ',
      write: '[approval-log] write failed; this receipt was not saved: '
    })
  }

  record(request: ApprovalRequest, answer: ApprovalAnswer, at = Date.now()): ApprovalLogUpdate | null {
    const entry = approvalReceiptOf(request, answer, at)
    return entry ? this.append(request.sessionId, entry) : null
  }

  recordReview(sessionId: string | undefined, review: ModelReviewReceiptInput, at = Date.now()): ApprovalLogUpdate | null {
    const entry = sanitizeEntry({
      id: randomUUID(),
      toolCallId: review.toolCallId,
      taskId: review.taskId,
      subagentId: review.subagentId,
      kind: 'danger',
      tool: review.tool,
      title: review.title,
      reasons: review.reasons,
      choice: review.allowed ? 'once' : 'deny',
      feedback: review.reason,
      reviewer: 'model',
      askedAt: review.askedAt ?? at,
      at
    })
    return entry ? this.append(sessionId, entry) : null
  }

  private append(sessionId: string | undefined, entry: ApprovalReceipt): ApprovalLogUpdate | null {
    if (!isSafeSessionId(sessionId)) return null
    const doc = this.read()
    if (this.unsupported) {
      console.warn('[approval-log] the file was written by a newer version; this receipt was not saved to avoid overwriting it')
      noticeNewerVersionFile('approval-log', pick('审批记录由更新版本的砚写入，当前版本不再写入新的审批记录，以免覆盖。请升级到最新版本。', 'The approval log was written by a newer version of Inkstone. This version stops adding approval records so it does not overwrite it. Please update.'))
      return null
    }
    const list = (doc.sessions[sessionId] ?? []).filter((item) => item.id !== entry.id)
    const entries = [...list, entry].slice(-PER_SESSION_LIMIT)
    doc.sessions[sessionId] = entries
    this.write(doc)
    return { sessionId, entries }
  }

  protected override write(doc: SessionLogDocument<ApprovalReceipt>): void {
    super.write(doc, this.file())
  }
}

export const approvalLog = new ApprovalLogStore()
