import { createHash } from 'node:crypto'
import type { ExtensionUiRequest } from '../shared/ipc'
import { parseQuestionAnswers } from '../shared/question-form'
import type { RemotePendingQuestion, RemoteProtectedAnswer } from '../shared/remote-protocol'
import type { RemoteOperationResult } from './remote-server'
import type { UiRequests } from './ui-requests'
import { remoteNeedsDesktop } from './ui-requests'
import { pick } from '../shared/ui-lang'

export function remoteUiQuestion(request: ExtensionUiRequest, sessionId: string | null, runId: string): RemotePendingQuestion {
  const question: RemotePendingQuestion = {
    id: request.id, sessionId, runId, method: request.method as RemotePendingQuestion['method'],
    title: request.title ?? '', message: request.message ?? '',
    ...(request.options ? { options: request.options } : {}),
    ...(request.optionDetails ? { optionDetails: request.optionDetails } : {}),
    ...(request.form?.length ? { form: request.form } : {}),
    ...(request.placeholder ? { placeholder: request.placeholder } : {}),
    sensitive: remoteNeedsDesktop(request), deadline: request.deadline ?? 0
  }
  if (question.sensitive && question.method !== 'confirm') {
    question.protectedKind = request.packageConsentIds ? 'package' : 'input'
    // 卡片可以续时；选项顺序、表单字段或授权 ID 变化则必须重新查看。
    question.approvalDigest = createHash('sha256').update(JSON.stringify([
      { ...question, deadline: undefined }, request.packageConsentIds
    ])).digest('hex')
  }
  return question
}

export async function deliverProtectedAnswer(
  request: ExtensionUiRequest, sessionId: string | null, answer: RemoteProtectedAnswer,
  respond: UiRequests['respondUi']
): Promise<RemoteOperationResult> {
  const q = remoteUiQuestion(request, sessionId, answer.runId)
  if (!q.protectedKind || q.id !== answer.questionId || q.sessionId !== answer.sessionId || q.approvalDigest !== answer.digest ||
      (q.deadline > 0 && Date.now() >= q.deadline)) {
    return { ok: false, status: 409, code: 'approval_changed', error: pick('问题已变化或过期，请刷新后重试', 'Question changed or expired. Refresh and retry.') }
  }
  const invalid = { ok: false, status: 400, error: pick('请按当前问题的要求回答', 'Invalid answer for this question') } as const
  let response: Parameters<UiRequests['respondUi']>[0]
  if (q.protectedKind === 'package') {
    if (q.method !== 'select' || answer.kind !== 'package' || answer.confirmed !== true || !Number.isSafeInteger(answer.index) || !q.options?.[answer.index]) return invalid
    const id = request.packageConsentIds?.[answer.index]
    if (!id) return invalid
    response = { id: q.id, confirmed: true, value: id }
  } else {
    if (answer.kind !== 'input' || (q.method !== 'input' && q.method !== 'editor')) return invalid
    if (q.form?.length && !parseQuestionAnswers(q.form, answer.value)) return invalid
    response = { id: q.id, value: answer.value }
  }
  // 不让下游异常（可能包含用户输入）进入远程操作日志。
  const result = await respond(response, 'remote').catch(() => ({ ok: false, code: 'pi_down' } as const))
  if (!result.ok) return { ok: false, status: 409, code: result.code === 'pi_down' ? 'pi_down' : 'question_not_pending', error: pick('回答未送达，请刷新后重试', 'Answer not delivered. Refresh and retry.') }
  return { ok: true, data: { questionId: q.id, runId: q.runId } }
}
