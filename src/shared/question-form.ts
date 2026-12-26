import { alignBoxes } from './mono-cells'
import { pick } from './ui-lang'

export type QuestionFieldKind = 'choice' | 'multi' | 'text' | 'date' | 'number' | 'range' | 'secret'

export interface QuestionFieldOption {
  label: string
  description?: string
  icon?: string
  recommended?: boolean
  /** 等宽文字的示意图，只有单选项带它 */
  preview?: string
}

export interface QuestionField {
  name: string
  label: string
  kind: QuestionFieldKind
  options?: QuestionFieldOption[]
  min?: number
  max?: number
  step?: number
  placeholder?: string
  optional?: boolean
  detected?: boolean
}

export type QuestionAnswers = Record<string, string | string[] | number | null>

export const QUESTION_FORM_MAX_FIELDS = 5
const KINDS: readonly QuestionFieldKind[] = ['choice', 'multi', 'text', 'date', 'number', 'range', 'secret']
const SECRET_MAX_CHARS = 16000
const PREVIEW_MAX_CHARS = 2000
const PREVIEW_MAX_LINES = 40
// 模型常把推荐写进选项名，收成标记，免得答案里也带着这几个字
const RECOMMENDED_SUFFIX = /\s*[（(]\s*(?:推荐|建议|recommended)\s*[)）]\s*$/i
export const QUESTION_PLAIN_KEY = '__plain'

export class QuestionFormError extends Error {}

function text(value: unknown, where: string, max: number, optional = false): string | undefined {
  if (value === undefined || value === null || value === '') {
    if (optional) return undefined
    throw new QuestionFormError(`${where} 不能为空`)
  }
  if (typeof value !== 'string') throw new QuestionFormError(`${where} 应为文字`)
  const trimmed = value.trim()
  if (!trimmed && !optional) throw new QuestionFormError(`${where} 不能为空`)
  if (trimmed.length > max) throw new QuestionFormError(`${where} 不能超过 ${max} 个字符`)
  return trimmed || undefined
}

function finite(value: unknown, where: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new QuestionFormError(`${where} 应为数字`)
  return value
}

function previewText(value: unknown, where: string): string | undefined {
  if (typeof value !== 'string') return undefined
  // 首行缩进是图的一部分，只去掉首尾空行
  const body = value.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/^(?:[ ]*\n)+/, '').trimEnd()
  if (!body) return undefined
  if (body.length > PREVIEW_MAX_CHARS || body.split('\n').length > PREVIEW_MAX_LINES) {
    throw new QuestionFormError(`${where} 不能超过 ${PREVIEW_MAX_CHARS} 个字符或 ${PREVIEW_MAX_LINES} 行`)
  }
  return alignBoxes(body)
}

export function parseQuestionOptions(raw: readonly unknown[], where: string, kind: 'choice' | 'multi', labelMax = 80): QuestionFieldOption[] {
  const options = raw.map((option, j): QuestionFieldOption => {
    const at = `${where}[${j}]`
    if (typeof option !== 'string' && (!option || typeof option !== 'object')) throw new QuestionFormError(`${at} 应为文字或对象`)
    const o: Record<string, unknown> = typeof option === 'string' ? { label: option } : option as Record<string, unknown>
    const written = text(o.label, `${at}.label`, labelMax + 16)!
    const label = text(written.replace(RECOMMENDED_SUFFIX, '') || written, `${at}.label`, labelMax)!
    const out: QuestionFieldOption = { label }
    const description = text(o.description, `${at}.description`, 160, true)
    const icon = text(o.icon, `${at}.icon`, 32, true)
    const preview = kind === 'choice' ? previewText(o.preview, `${at}.preview`) : undefined
    if (description) out.description = description
    if (icon) out.icon = icon
    if (o.recommended === true || label !== written) out.recommended = true
    if (preview) out.preview = preview
    return out
  })
  if (kind === 'multi') return options
  // 单选只认一个推荐，并排到第一位
  const best = options.findIndex((option) => option.recommended)
  if (best < 0) return options
  const rest = options.filter((_, j) => j !== best).map(({ recommended: _drop, ...option }) => option)
  return [options[best], ...rest]
}

/** 存档和回给模型的字段不带示意图：原文已在工具参数里 */
export function withoutPreviews(fields: readonly QuestionField[]): QuestionField[] {
  return fields.map((field) => field.options?.some((option) => option.preview)
    ? { ...field, options: field.options.map(({ preview: _drop, ...option }) => option) }
    : field)
}

export function parseQuestionFields(raw: unknown): QuestionField[] {
  if (!Array.isArray(raw)) throw new QuestionFormError('fields 应为数组')
  if (raw.length < 1 || raw.length > QUESTION_FORM_MAX_FIELDS) throw new QuestionFormError(`fields 应有 1–${QUESTION_FORM_MAX_FIELDS} 项`)
  const names = new Set<string>()
  return raw.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new QuestionFormError(`fields[${i}] 应为对象`)
    const field = item as Record<string, unknown>
    const name = text(field.name, `fields[${i}].name`, 40)!
    if (!/^[A-Za-z][\w-]*$/.test(name)) throw new QuestionFormError(`fields[${i}].name 只能用字母、数字、下划线`)
    if (names.has(name)) throw new QuestionFormError(`fields[${i}].name 重复`)
    names.add(name)
    const kind = (field.kind ?? 'text') as QuestionFieldKind
    if (!KINDS.includes(kind)) throw new QuestionFormError(`fields[${i}].kind 只能是 ${KINDS.join(' / ')}`)
    const out: QuestionField = { name, kind, label: text(field.label, `fields[${i}].label`, 200)! }
    if (kind === 'choice' || kind === 'multi') {
      const limit = kind === 'choice' ? 3 : 6
      if (!Array.isArray(field.options) || field.options.length < 2 || field.options.length > limit) {
        throw new QuestionFormError(`fields[${i}].options 应有 2–${limit} 项`)
      }
      out.options = parseQuestionOptions(field.options, `fields[${i}].options`, kind)
    }
    if (kind === 'number' || kind === 'range') {
      out.min = finite(field.min, `fields[${i}].min`)
      out.max = finite(field.max, `fields[${i}].max`)
      out.step = finite(field.step, `fields[${i}].step`)
      if (kind === 'range' && (out.min === undefined || out.max === undefined)) throw new QuestionFormError(`fields[${i}] 滑块需要 min 与 max`)
      if (out.min !== undefined && out.max !== undefined && out.min >= out.max) throw new QuestionFormError(`fields[${i}].min 应小于 max`)
    }
    out.placeholder = text(field.placeholder, `fields[${i}].placeholder`, 120, true)
    if (field.optional === true) out.optional = true
    if (kind === 'secret' && field.detected === true) out.detected = true
    return out
  })
}

export function isQuestionDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function parseQuestionAnswers(fields: QuestionField[], raw: string): QuestionAnswers | null {
  let data: unknown
  try { data = JSON.parse(raw) } catch { return null }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const input = data as Record<string, unknown>
  const out: QuestionAnswers = {}
  for (const field of fields) {
    const value = input[field.name]
    if (field.kind === 'multi') {
      out[field.name] = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').map((v) => v.slice(0, 500)).slice(0, 12) : []
    } else if (field.kind === 'number' || field.kind === 'range') {
      const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
      out[field.name] = Number.isFinite(n) ? Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, n)) : null
    } else if (field.kind === 'secret') {
      out[field.name] = typeof value === 'string' && value.trim() ? value.replace(/\r?\n$/, '').slice(0, SECRET_MAX_CHARS) : null
    } else if (field.kind === 'date') {
      out[field.name] = isQuestionDate(value) ? value : null
    } else {
      out[field.name] = typeof value === 'string' && value.trim() ? value.trim().slice(0, 2000) : null
    }
  }
  return out
}

export function secretEnvName(fieldName: string): string {
  return `YAN_SECRET_${fieldName.toUpperCase().replaceAll('-', '_')}`
}

export function separateSecrets(fields: QuestionField[], answers: QuestionAnswers, raw: string): { answers: QuestionAnswers; secrets: Record<string, string> } {
  let plain: unknown
  try { plain = (JSON.parse(raw) as Record<string, unknown>)[QUESTION_PLAIN_KEY] } catch { plain = null }
  const plainNames = new Set(Array.isArray(plain) ? plain : [])
  const shown: QuestionAnswers = { ...answers }
  const secrets: Record<string, string> = {}
  for (const field of fields) {
    const value = answers[field.name]
    if (field.kind !== 'secret' || typeof value !== 'string') continue
    if (field.detected && plainNames.has(field.name)) {
      shown[field.name] = value.trim().slice(0, 2000)
      continue
    }
    secrets[secretEnvName(field.name)] = value
    shown[field.name] = pick('已提供', 'Provided')
  }
  return { answers: shown, secrets }
}

export function summarizeAnswers(fields: QuestionField[], answers: QuestionAnswers): string {
  return fields
    .map((field) => {
      const value = answers[field.name]
      const shown = Array.isArray(value) ? value.join('、') : value === null || value === undefined || value === '' ? '（未填）' : String(value)
      return `${field.label}：${shown}`
    })
    .join(' · ')
}
