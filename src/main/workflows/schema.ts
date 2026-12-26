export type JsonSchema = Record<string, unknown>

const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
const COUNTS = ['minLength', 'maxLength', 'minItems', 'maxItems'] as const
const BOUNDS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'] as const
const VALIDATING = new Set<string>(['type', 'required', 'properties', 'items', 'enum', 'const', 'additionalProperties', 'nullable', 'anyOf', 'oneOf', 'allOf', ...COUNTS, ...BOUNDS])
const ANNOTATIONS = new Set(['description', 'title', '$schema', '$comment', 'examples', 'default'])
const MAX_ERRORS = 8

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function typesOf(schema: JsonSchema): string[] | null {
  const raw = schema.type
  if (raw === undefined) return null
  return Array.isArray(raw) ? raw.map(String) : [String(raw)]
}

export function schemaProblem(schema: unknown, path = 'schema'): string | null {
  if (!isObject(schema)) return `${path} 必须是对象`
  for (const key of Object.keys(schema)) {
    if (!VALIDATING.has(key) && !ANNOTATIONS.has(key)) {
      return `${path}.${key} 不支持：schema 只支持 ${[...VALIDATING].join(' / ')}（description、title 这类说明可以写）`
    }
  }
  for (const key of COUNTS) {
    if (schema[key] !== undefined && !(Number.isInteger(schema[key]) && (schema[key] as number) >= 0)) return `${path}.${key} 必须是非负整数`
  }
  for (const key of BOUNDS) {
    if (schema[key] !== undefined && !Number.isFinite(schema[key])) return `${path}.${key} 必须是数字`
  }
  if (schema.nullable !== undefined && typeof schema.nullable !== 'boolean') return `${path}.nullable 必须是布尔值`
  const types = typesOf(schema)
  if (types) {
    if (!types.length) return `${path}.type 不能是空数组`
    const unknown = types.find((type) => !TYPES.has(type))
    if (unknown) return `${path}.type 不认识「${unknown}」，只能是 ${[...TYPES].join(' / ')}`
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) return `${path}.enum 必须是非空数组`
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || schema.required.some((item) => typeof item !== 'string')) return `${path}.required 必须是字符串数组`
  }
  if (schema.properties !== undefined) {
    if (!isObject(schema.properties)) return `${path}.properties 必须是对象`
    for (const [key, child] of Object.entries(schema.properties)) {
      const problem = schemaProblem(child, `${path}.properties.${key}`)
      if (problem) return problem
    }
  }
  if (schema.items !== undefined) {
    const problem = schemaProblem(schema.items, `${path}.items`)
    if (problem) return problem
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
    const problem = schemaProblem(schema.additionalProperties, `${path}.additionalProperties`)
    if (problem) return problem
  }
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    if (schema[key] !== undefined) {
      if (!Array.isArray(schema[key]) || schema[key].length === 0) return `${path}.${key} 必须是非空数组`
      for (let i = 0; i < (schema[key] as unknown[]).length; i += 1) {
        const problem = schemaProblem((schema[key] as unknown[])[i], `${path}.${key}[${i}]`)
        if (problem) return problem
      }
    }
  }
  if (schema.additionalProperties === false && Array.isArray(schema.required)) {
    const properties = isObject(schema.properties) ? schema.properties : {}
    const missing = (schema.required as string[]).find((key) => !Object.hasOwn(properties, key))
    if (missing) return `${path} 自相矛盾：required 里的「${missing}」被 additionalProperties: false 排除了（properties 里没有它）`
  }
  if (types && !types.includes('object') && (schema.properties !== undefined || schema.required !== undefined)) {
    return `${path} 自相矛盾：type 不含 object，却写了 properties / required`
  }
  return null
}

function typeMatches(value: unknown, type: string): boolean {
  switch (type) {
    case 'object': return isObject(value)
    case 'array': return Array.isArray(value)
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'integer': return typeof value === 'number' && Number.isInteger(value)
    case 'boolean': return typeof value === 'boolean'
    case 'null': return value === null
    default: return false
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((item, i) => sameJson(item, (b as unknown[])[i]))
  const left = Object.keys(a as object)
  const right = Object.keys(b as object)
  return left.length === right.length && left.every((key) => sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}

function describe(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number' && Number.isInteger(value)) return 'integer'
  return typeof value
}

function walk(value: unknown, schema: JsonSchema, path: string, errors: string[]): void {
  if (errors.length >= MAX_ERRORS) return
  if (schema.nullable === true && value === null) return
  const types = typesOf(schema)
  if (types && !types.some((type) => typeMatches(value, type))) {
    errors.push(`${path} 应为 ${types.join(' 或 ')}，实际是 ${describe(value)}`)
    return
  }
  if (Object.hasOwn(schema, 'const') && !sameJson(schema.const, value)) {
    errors.push(`${path} 必须等于 ${JSON.stringify(schema.const)}`)
    return
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => sameJson(option, value))) {
    errors.push(`${path} 只能取 ${schema.enum.map((option) => JSON.stringify(option)).join(' / ')}`)
    return
  }
  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      if (isObject(sub)) walk(value, sub, path, errors)
      if (errors.length >= MAX_ERRORS) return
    }
  }
  if (Array.isArray(schema.anyOf)) {
    const matched = schema.anyOf.some((sub) => isObject(sub) && validateJson(value, sub).length === 0)
    if (!matched) {
      errors.push(`${path} 不符合 anyOf 中的任意一种结构`)
      return
    }
  }
  if (Array.isArray(schema.oneOf)) {
    const count = schema.oneOf.filter((sub) => isObject(sub) && validateJson(value, sub).length === 0).length
    if (count !== 1) {
      errors.push(`${path} 须且仅须符合 oneOf 中的一种结构（实际匹配 ${count} 种）`)
      return
    }
  }
  if (typeof value === 'string') {
    const len = [...value].length
    if (typeof schema.minLength === 'number' && len < schema.minLength) errors.push(`${path} 长度不能少于 ${schema.minLength}`)
    if (typeof schema.maxLength === 'number' && len > schema.maxLength) errors.push(`${path} 长度不能超过 ${schema.maxLength}`)
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (typeof schema.minimum === 'number' && value < schema.minimum) errors.push(`${path} 不能小于 ${schema.minimum}`)
    if (typeof schema.maximum === 'number' && value > schema.maximum) errors.push(`${path} 不能大于 ${schema.maximum}`)
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) errors.push(`${path} 必须大于 ${schema.exclusiveMinimum}`)
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) errors.push(`${path} 必须小于 ${schema.exclusiveMaximum}`)
  }
  if (isObject(value)) {
    const properties = isObject(schema.properties) ? schema.properties : {}
    if (Array.isArray(schema.required)) {
      for (const key of schema.required as string[]) {
        if (!Object.hasOwn(value, key)) errors.push(`${path} 缺少必填字段「${key}」`)
      }
    }
    for (const [key, child] of Object.entries(value)) {
      const childPath = `${path}.${key}`
      if (Object.hasOwn(properties, key)) walk(child, properties[key] as JsonSchema, childPath, errors)
      else if (schema.additionalProperties === false) errors.push(`${path} 不允许多出的字段「${key}」`)
      else if (isObject(schema.additionalProperties)) walk(child, schema.additionalProperties, childPath, errors)
      if (errors.length >= MAX_ERRORS) return
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) errors.push(`${path} 至少需要 ${schema.minItems} 项`)
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) errors.push(`${path} 最多只能有 ${schema.maxItems} 项`)
    if (isObject(schema.items)) {
      for (let i = 0; i < value.length && errors.length < MAX_ERRORS; i += 1) walk(value[i], schema.items, `${path}[${i}]`, errors)
    }
  }
}

export function validateJson(value: unknown, schema: JsonSchema): string[] {
  const errors: string[] = []
  walk(value, schema, '$', errors)
  return errors
}

const FENCE = /```[ \t]*([A-Za-z0-9_-]*)[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/g

function extractBareJson(text: string): { ok: true; value: unknown } | null {
  // 只认独占整行的一整段：行内引用（见 [1]）和截断后剩下的内层片段都不能当成答案
  const start = /^[ \t]*[{[]/m.exec(text)
  if (!start) return null
  const body = text.slice(start.index).trim()
  const end = Math.max(body.lastIndexOf(body[0] === '{' ? '}' : ']'), 0)
  if (!/^[ \t]*(?:\r?\n|$)/.test(body.slice(end + 1))) return null
  try {
    return { ok: true, value: JSON.parse(body.slice(0, end + 1)) }
  } catch {
    return null
  }
}

export function extractJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const matches = [...text.matchAll(FENCE)]
  const last = matches.filter((match) => !match[1] || match[1].toLowerCase() === 'json').at(-1)
  if (last) {
    // 最后一块坏了或没写完就报错让模型重交，不能退回前面的草稿
    const rest = text.slice(matches.at(-1)!.index + matches.at(-1)![0].length)
    if (/```[ \t]*json\b/i.test(rest)) return { ok: false, error: '最后的 ```json 代码块没有写完' }
    try {
      return { ok: true, value: JSON.parse(last[2].trim()) }
    } catch (error) {
      return { ok: false, error: `JSON 代码块解析失败：${error instanceof Error ? error.message : String(error)}` }
    }
  }
  return extractBareJson(text) ?? { ok: false, error: '最后的回复里没有可解析的 JSON 或 ```json 代码块' }
}

function writtenInChinese(text: string): boolean {
  const body = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '').replace(/https?:\/\/\S+/g, '')
  if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(body)) return false
  const han = body.match(/\p{Script=Han}/gu)?.length ?? 0
  const latin = (body.match(/[A-Za-z]/g)?.length ?? 0) / 4
  return han >= 2 && han >= latin
}

export function schemaInstruction(schema: JsonSchema, prompt = ''): string {
  return [
    '',
    '',
    writtenInChinese(prompt)
      ? '输出格式：最终回复只给一个 ```json 代码块，内容须符合以下 JSON Schema，不附报告或其他文字：'
      : 'Output format: return only one ```json code block matching this JSON Schema. No report or other text:',
    '```json',
    JSON.stringify(schema),
    '```'
  ].join('\n')
}

export function schemaCorrection(errors: string[], schema: JsonSchema, prompt = ''): string {
  const problems = errors.join('；').slice(0, 1500)
  const chinese = writtenInChinese(prompt)
  return [
    chinese ? `【工作流】你的最终回复没有通过 JSON 结构校验：${problems}。` : `[Workflow] Your final reply did not pass JSON validation: ${problems}.`,
    chinese
      ? '请重新回复，只给一个符合以下 JSON Schema 的 ```json 代码块，不附其他文字：'
      : 'Reply again with only one ```json code block matching this JSON Schema. No other text:',
    '```json',
    JSON.stringify(schema),
    '```'
  ].join('\n')
}
