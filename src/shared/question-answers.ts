import { isQuestionDate, type QuestionField } from './question-form'

export type FormValue = string | string[]

export interface FormAnswers {
  values: Record<string, FormValue>
  /** 选项之外自己写的回答 */
  other: Record<string, string>
  /** 用户说明「这不是密钥」的字段 */
  plain: readonly string[]
}

export const isBlankAnswer = (value: unknown): boolean => value === null || value === '' || (Array.isArray(value) && value.length === 0)

/** 密文只在卡片的密码框里填：主输入框会存草稿 */
export const isMaskedField = (field: QuestionField, plain: readonly string[]): boolean => field.kind === 'secret' && !plain.includes(field.name)

const isText = (field: QuestionField): boolean => field.kind === 'text' || field.kind === 'secret'
const isPick = (field: QuestionField): boolean => field.kind === 'choice' || field.kind === 'multi'

export function initialFormValues(fields: readonly QuestionField[]): Record<string, FormValue> {
  return Object.fromEntries(fields.map((f) => [f.name, f.kind === 'multi' ? [] : f.kind === 'range' ? String(f.min ?? 0) : '']))
}

// 主输入框里写的数字和日期；不合格式时返回 null
function typedValue(field: QuestionField, typed: string): string | null {
  if (field.kind === 'date') return isQuestionDate(typed) ? typed : null
  return Number.isFinite(Number(typed)) ? typed : null
}

/** 主输入框里显示的字：进入一页时取出来 */
export function typedAnswer(field: QuestionField, answers: FormAnswers): string {
  return isText(field) ? String(answers.values[field.name] ?? '') : answers.other[field.name] ?? ''
}

/** 离开一页时把主输入框里的字存回那一页 */
export function keepTyped(field: QuestionField, raw: string, { values, other }: FormAnswers): Pick<FormAnswers, 'values' | 'other'> {
  const typed = raw.trim()
  const value = isText(field) ? typed : typed && !isPick(field) ? typedValue(field, typed) : null
  return {
    values: value === null ? values : { ...values, [field.name]: value },
    other: { ...other, [field.name]: value === null ? typed : '' }
  }
}

/** here 是正由主输入框回答的那一页，它的字还没存回来 */
export function collectAnswers(fields: readonly QuestionField[], { values, other }: FormAnswers, here?: { name: string; typed: string }): Record<string, unknown> {
  return Object.fromEntries(fields.map((f) => {
    const typed = here?.name === f.name ? here.typed.trim() : undefined
    const v = values[f.name]
    if (isText(f)) return [f.name, typed ?? v]
    const own = typed ?? other[f.name]?.trim()
    if (f.kind === 'multi') return [f.name, own ? [...(v as string[]), own] : v]
    if (f.kind === 'choice') return [f.name, own || v]
    const value = own ? typedValue(f, own) : v
    if (f.kind === 'date') return [f.name, value]
    return [f.name, value === '' || value === null ? null : Number(value)]
  }))
}

export type FormStep = { kind: 'missing' } | { kind: 'turn'; page: number; missing: string[] } | { kind: 'submit'; data: Record<string, unknown> }

/** 答完当前页之后：缺答案、翻到哪一页，或者可以提交 */
export function stepForm(fields: readonly QuestionField[], page: number, answers: FormAnswers, typed?: string): FormStep {
  const field = fields[page]
  const data = collectAnswers(fields, answers, typed === undefined ? undefined : { name: field.name, typed })
  const needsAnswer = (f: QuestionField): boolean => {
    const draft = f === field && typed !== undefined ? typed : answers.other[f.name]
    return isBlankAnswer(data[f.name]) && (!f.optional || !!draft?.trim())
  }
  if (needsAnswer(field)) return { kind: 'missing' }
  if (page < fields.length - 1) return { kind: 'turn', page: page + 1, missing: [] }
  const missing = fields.filter(needsAnswer).map((f) => f.name)
  if (missing.length) return { kind: 'turn', page: fields.findIndex((f) => f.name === missing[0]), missing }
  return { kind: 'submit', data }
}
