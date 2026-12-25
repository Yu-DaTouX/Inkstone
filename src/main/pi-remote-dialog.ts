import { randomUUID } from 'node:crypto'
import type { ExtensionUiRequest } from '../shared/ipc'
import type { QuestionAnswers, QuestionField } from '../shared/question-form'
import type { RemoteAnswer } from '../shared/remote-protocol'

export interface PiRemoteQuestion {
  runId: string
  request: ExtensionUiRequest
}

export interface DialogReply {
  action?: unknown
  value?: unknown
  values?: unknown
}

interface Card {
  kind: 'input' | 'select' | 'multiselect' | 'confirm'
  title: string
  message?: string
  options?: string[]
  placeholder?: string
  minSelect?: number
  maxSelect?: number
  answerable?: true
}

const skip = '（跳过此项）'
const desktop: Card = { kind: 'confirm', title: '请在砚端处理', message: '此操作需要在电脑或已配对的砚客户端完成。' }
const approval: Card = { ...desktop, title: '砚有待审批的操作', message: '请在砚端核对操作详情并决定是否批准。' }

function buildCard(q: ExtensionUiRequest, field: QuestionField | undefined, index: number): Card {
  // 授权、安装和凭据可能也是 select/input，不能按控件类型推断权限。
  if (q.purpose || q.nativeConfirmation || q.packageConsentIds || q.method === 'confirm') return approval
  if (q.sensitive || q.form?.some(f => f.kind === 'secret')) return desktop
  if (!q.id.startsWith('yan-question-') || !['input', 'select'].includes(q.method)) return desktop
  const question = [q.title, q.message].filter(Boolean).join('\n')
  const step = q.form && q.form.length > 1 ? `${index + 1}/${q.form.length} ` : ''
  const title = field && (step || field.label !== question) ? `${step}${field.label}` : question.length > 120 ? '砚的提问' : question
  const bounds = field && ['number', 'range'].includes(field.kind)
    ? [field.min != null ? `最小 ${field.min}` : '', field.max != null ? `最大 ${field.max}` : '', field.step ? `步长 ${field.step}` : ''].filter(Boolean).join('，') : ''
  const lead = [(field && field.label !== question) || question.length > 120 ? question : '', bounds, field?.kind === 'date' ? 'YYYY-MM-DD' : '',
    field?.optional && !field.options ? '输入 /skip 跳过此项' : ''].filter(Boolean).join('\n')
  const notes = (field?.options ?? q.optionDetails ?? []).filter(o => o.description || o.recommended)
    .map(o => `${o.label}${o.recommended ? '（推荐）' : ''}${o.description ? `：${o.description}` : ''}`)
  // 说明只是辅助，放不下就不带，不能因此让整张卡改去电脑上答
  const full = [lead, ...notes].filter(Boolean).join('\n')
  const message = full.length > 500 ? lead : full
  if (!title || title.length > 120 || message.length > 500) return desktop
  const base = { title, message, answerable: true as const }
  if (field ? field.kind === 'choice' || field.kind === 'multi' : q.method === 'select') {
    const options = field ? field.options?.map(o => o.label) ?? [] : [...q.options ?? []]
    if (field?.optional) options.push(skip)
    if (!options.length || options.length > 20 || options.some(o => !o || o.length > 80) || new Set(options).size !== options.length) return desktop
    return field?.kind === 'multi' ? { ...base, kind: 'multiselect', options, minSelect: 1, maxSelect: options.length } : { ...base, kind: 'select', options }
  }
  return { ...base, kind: 'input', placeholder: field?.placeholder ?? q.placeholder }
}

function parseValue(card: Card, field: QuestionField | undefined, reply: DialogReply): QuestionAnswers[string] | undefined {
  if (reply.action !== 'submit') return
  if (card.kind === 'multiselect') {
    const values = reply.values
    if (!Array.isArray(values) || !values.length || new Set(values).size !== values.length || !values.every(v => typeof v === 'string' && card.options?.includes(v))) return
    if (field?.optional && values.includes(skip)) return values.length === 1 ? [] : undefined
    return values
  }
  if (typeof reply.value !== 'string' || !reply.value.trim() || reply.value.length > 500) return
  const value = reply.value
  if (card.kind === 'select' && !card.options?.includes(value)) return
  if (field?.optional && (card.kind === 'select' ? value === skip : value === '/skip')) return null
  if (field?.kind === 'date') {
    const date = new Date(`${value}T00:00:00Z`)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return
  }
  if (field?.kind === 'number' || field?.kind === 'range') {
    const n = Number(value)
    if (!Number.isFinite(n) || n < (field.min ?? -Infinity) || n > (field.max ?? Infinity)) return
    if (field.step) {
      const steps = (n - (field.min ?? 0)) / field.step
      if (!Number.isFinite(steps) || Math.abs(steps - Math.round(steps)) > 1e-7) return
    }
    return n
  }
  return value
}

export class PiRemoteDialog {
  private readonly cards: Card[]
  private readonly answers: QuestionAnswers = Object.create(null)
  private index = 0
  private readonly identity: string
  readonly id = randomUUID()
  readonly startedAt = Date.now()

  constructor(readonly question: PiRemoteQuestion) {
    this.identity = JSON.stringify(question)
    const q = question.request
    const cards = q.form?.length ? q.form.map((field, i) => buildCard(q, field, i)) : [buildCard(q, undefined, 0)]
    const blocked = cards.find(c => !c.answerable)
    this.cards = blocked ? [blocked] : cards
  }

  matches(current: PiRemoteQuestion | undefined): boolean {
    return !!current && JSON.stringify(current) === this.identity && (!current.request.deadline || current.request.deadline > Date.now())
  }

  get dialogId(): string { return `${this.id}-${this.index}` }

  open() {
    const deadline = this.question.request.deadline
    return { type: 'dialog_open', dialogId: this.dialogId, startedAt: this.startedAt,
      ...(deadline ? { timeout: deadline - this.startedAt } : {}), ...this.cards[this.index] }
  }

  answer(reply: DialogReply): RemoteAnswer | 'next' | undefined {
    const card = this.cards[this.index]
    if (!card.answerable) return
    if (reply.action === 'deny') return { cancelled: true }
    const field = this.question.request.form?.[this.index]
    const value = parseValue(card, field, reply)
    if (value === undefined) return
    if (!field) return typeof value === 'string' ? { value } : undefined
    this.answers[field.name] = value
    if (this.index + 1 < this.cards.length) {
      this.index++
      return 'next'
    }
    return { value: JSON.stringify(this.answers) }
  }
}
