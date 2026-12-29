import { pick } from '../../shared/ui-lang'
import { requestedTimeout } from '../../shared/ui-timeout'
import {
  parseQuestionAnswers,
  parseQuestionFields,
  parseQuestionOptions,
  QuestionFormError,
  separateSecrets,
  summarizeAnswers,
  withoutPreviews,
  type QuestionField,
  type QuestionFieldOption
} from '../../shared/question-form'
import { CapabilityCommandError } from '../capability-server'
import { questionLog } from '../question-log'
import { GENERATION_MISMATCH_ERROR } from '../session-operation-gate'
import { questionToolCallId, type HostUiResponse, type UiRequests } from '../ui-requests'

export interface QuestionCommandDeps {
  sessionId: () => string | undefined
  sessionReadCurrent: () => () => boolean
  requestHostUi: UiRequests['requestHostUi']
  rememberSecrets: (secrets: Record<string, string>) => void
  pushQuestionLog: () => void
}

async function runQuestionForm(
  deps: QuestionCommandDeps,
  question: string,
  params: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ data?: unknown; summary: Record<string, unknown>; secrets?: Record<string, string> }> {
  let fields: QuestionField[]
  try {
    fields = parseQuestionFields(params.fields)
  } catch (error) {
    if (error instanceof QuestionFormError) throw new CapabilityCommandError('question_form_invalid', error.message)
    throw error
  }
  const toolCallId = questionToolCallId(params)
  const current = deps.sessionReadCurrent()
  const asksSecret = fields.some((field) => field.kind === 'secret')
  if (asksSecret && !toolCallId) throw new CapabilityCommandError('question_secret_needs_tool', 'secret fields only work through the question tool')
  const response = await deps.requestHostUi({
    method: 'input',
    message: question,
    form: fields,
    timeout: requestedTimeout(params.timeout),
    signal,
    ...(asksSecret ? { sensitive: true } : {}),
    ...(toolCallId ? { toolCallId } : {})
  })
  if (!current()) throw new CapabilityCommandError('session_changed', GENERATION_MISMATCH_ERROR)
  const raw = typeof response.value === 'string' ? response.value : null
  const parsed = raw !== null ? parseQuestionAnswers(fields, raw) : null
  const separated = parsed && raw !== null ? separateSecrets(fields, parsed, raw) : null
  const answers = separated?.answers ?? null
  const secrets = separated && Object.keys(separated.secrets).length ? separated.secrets : undefined
  if (secrets) deps.rememberSecrets(secrets)
  const freeText = !answers && !asksSecret && raw?.trim() ? raw.trim().slice(0, 4000) : null
  const answer = answers ? summarizeAnswers(fields, answers) : freeText
  const cancelled = response.cancelled === true || answer === null
  const entries = questionLog.append(deps.sessionId(), { question, options: [], answer, cancelled, at: Date.now() })
  if (entries) deps.pushQuestionLog()
  return {
    data: { question, fields: withoutPreviews(fields), answers, answer, cancelled, autonomous: false },
    summary: { kind: 'question', action: 'ask', mode: 'standard', form: true, answered: answer !== null, cancelled },
    ...(secrets ? { secrets } : {})
  }
}

export async function runQuestionCommand(
  deps: QuestionCommandDeps,
  params: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ data?: unknown; summary: Record<string, unknown>; secrets?: Record<string, string> }> {
  const question = typeof params.question === 'string' ? params.question.trim() : ''
  if (!question) throw new CapabilityCommandError('question_missing', pick('question ask 需要 question', 'question ask requires question'))
  if (question.length > 4000) throw new CapabilityCommandError('question_too_long', pick('问题不能超过 4000 个字符', 'Question must be at most 4000 characters'))

  if (params.fields !== undefined) return runQuestionForm(deps, question, params, signal)

  const current = deps.sessionReadCurrent()
  const rawOptions = params.options
  if (Array.isArray(rawOptions) && rawOptions.length > 6) {
    throw new CapabilityCommandError('question_options_too_many', pick('问题最多提供 6 个选项', 'At most 6 options are allowed'))
  }
  let details: QuestionFieldOption[]
  try {
    details = parseQuestionOptions(Array.isArray(rawOptions) ? rawOptions.filter((item) => item !== '') : [], 'options', 'choice', 60)
  } catch (error) {
    if (error instanceof QuestionFormError) throw new CapabilityCommandError('question_option_invalid', error.message)
    throw error
  }
  const options = details.map((option) => option.label)
  const compares = options.length > 1 && details.some((option) => option.preview)

  const timeout = requestedTimeout(params.timeout)
  const toolCallId = questionToolCallId(params)
  let response: HostUiResponse
  if (options.length === 0) {
    response = await deps.requestHostUi({
      method: 'input',
      message: question,
      timeout,
      signal,
      ...(toolCallId ? { toolCallId } : {})
    })
  } else if (compares) {
    // 要对比示意图的题先选后交，不能一点就答
    const form: QuestionField[] = [{ name: 'answer', kind: 'choice', label: question, options: details }]
    response = await deps.requestHostUi({ method: 'input', message: question, form, timeout, signal, ...(toolCallId ? { toolCallId } : {}) })
    const picked = typeof response.value === 'string' ? parseQuestionAnswers(form, response.value)?.answer : null
    response = { ...response, value: typeof picked === 'string' ? picked : undefined }
  } else {
    response = await deps.requestHostUi({
      method: 'select',
      message: question,
      options,
      ...(details.some((option) => option.description || option.recommended) ? { optionDetails: details } : {}),
      timeout,
      signal,
      ...(toolCallId ? { toolCallId } : {})
    })
  }

  if (!current()) throw new CapabilityCommandError('session_changed', GENERATION_MISMATCH_ERROR)
  const answer = typeof response.value === 'string' && response.value.trim()
    ? response.value.trim()
    : null
  const cancelled = response.cancelled === true || (answer === null && response.confirmed !== true)
  const entries = questionLog.append(deps.sessionId(), {
    question,
    options,
    answer,
    cancelled,
    at: Date.now()
  })
  if (entries) deps.pushQuestionLog()
  return {
    data: { question, options, answer, cancelled, autonomous: false },
    summary: { kind: 'question', action: 'ask', mode: 'standard', answered: answer !== null, cancelled }
  }
}
