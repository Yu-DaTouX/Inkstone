import { callHostTool, hostToolsAvailable, toolText } from './host-tool-call.js'
import { addPromptRules, reserveInkstoneSections } from './prompt-sections.js'

const WHEN_TO_ASK = 'Ask only about material ambiguity unresolved by context or files. Honor requests to ask more or less. Keep approvals and high-risk confirmations.'
// 难题留给自己：技术取舍由模型定，用户只回答自己才知道的事
const OWN_THE_HARD_PART = 'Settle technical trade-offs yourself and mention the choice in your reply; ask the user only for goals, taste, scope, or facts they alone know, phrased as the result they will see rather than how it is built.'
const KEEP_SHORT = 'Write the question as one short plain sentence without background or jargon, and each option as a few words (60 chars max). Never add an "other" option; the user can always type their own answer.'

export const TOOL_GUIDANCE = `${WHEN_TO_ASK} ${OWN_THE_HARD_PART} Use the \`question\` tool for one decision at a time; group related fields in one form, which shows one per page, and leave out any you can default. ${KEEP_SHORT} Say what an option leads to in its description (one line) and mark the one you would pick as recommended. When layouts or snippets must be compared, draw them in the option previews, not in your reply; otherwise leave previews out.`

export const CLI_GUIDANCE = `${WHEN_TO_ASK} ${OWN_THE_HARD_PART} Ask with \`yan question ask\` (at most 3 concrete options), one focused question at a time, and wait for the answer. ${KEEP_SHORT}`

const FIELD_KINDS = ['choice', 'multi', 'text', 'date', 'number', 'range', 'secret']

const SECRET_NOUN = /password|passphrase|passcode|api[ _-]?key|access[ _-]?token|auth(?:entication)?[ _-]?token|\btoken\b|\bsecrets?\b|private[ _-]?key|(?:licen[cs]e|product|activation)[ _-]?key|bearer|credential|\botp\b|\bpin\b(?! (?:the|a|an|it|this|that|these|those|them|to|down)\b)|verification code|(?:2fa|mfa|totp)[ _-]?codes?|(?:recovery|backup)[ _-]?codes?|connection[ _-]?strings?|密码|口令|密钥|令牌|验证码|恢复码|连接串|连接字符串|凭据|凭证/i
const SECRET_ACRONYM = /\bPAT\b/
const ACCOUNT_FACTOR = /\b(?:MFA|2FA)\b/i
const SERVICE_KEY = /\b(?!(?:The|A|An|This|That|These|Those|Your|My|Our|Their|Its|Which|What|Whose|Any|Each|Every|Some|No|One|Same|New|Old|Main|Default|Next|Last|First|Enter|Return|Shift|Tab|Space|Esc|Escape|Ctrl|Control|Alt|Option|Cmd|Command|Delete|Backspace|Home|End|Insert|Windows|Win|Fn|F\d{1,2}|Public|Primary|Foreign|Sort|Partition|Composite|Unique|Hot|Arrow)\b)[A-Z][A-Za-z0-9]*(?:[ _-]API)?[ _-][Kk]ey\b/
const NOT_SECRET = new RegExp(`(?:${SECRET_NOUN.source})[ _-]?(?:managers?|polic(?:y|ies)|rotation|rules?|requirements?|strength|complexity|length|format|reset|recovery|fields?|files?|storage|store|vault|management|expir\\w*|hash\\w*|generators?|settings?|schemes?|types?|limits?|counts?|usage|budget|window|策略|管理器|管理|规则|强度|长度|格式|重置|找回|字段|文件|存储|保管)(?![ _-]?(?:(?:codes?|tokens?|keys?)\\b|码|令牌|密钥))`, 'gi')
const SECRET_ASK = /\b(?:provide|enter|paste|share|send|give)|what(?:'s| is)|tell me|提供|输入|告诉|发给|发我|给我|填写|粘贴|是什么|是多少/i
const STRONG_ASK = /\b(?:provide|enter|paste|input|share|send|give|submit)|提供|输入|粘贴|填写|发给|发我|给我/i
const MIN_MASKED_CHARS = 4

function secretMentions(text) {
  const value = String(text ?? '').replace(NOT_SECRET, ' ')
  return { plain: SECRET_NOUN.test(value) || SECRET_ACRONYM.test(value), strong: ACCOUNT_FACTOR.test(value) || SERVICE_KEY.test(value) }
}

function mentionsSecret(text) {
  const found = secretMentions(text)
  return found.plain || found.strong
}

export function asksForSecret(text) {
  const value = String(text ?? '')
  const found = secretMentions(value)
  return (found.plain && SECRET_ASK.test(value)) || (found.strong && STRONG_ASK.test(value))
}

export function protectSecretRequest(params) {
  const source = params ?? {}
  if (Array.isArray(source.fields)) {
    return {
      ...source,
      fields: source.fields.map((field) => (field?.kind === 'text' || field?.kind === undefined) && mentionsSecret(`${field?.label ?? ''} ${field?.placeholder ?? ''}`)
        ? { ...field, kind: 'secret', detected: true }
        : field)
    }
  }
  if (source.options?.length || !asksForSecret(source.question)) return source
  const label = String(source.question).trim().split('\n')[0].slice(0, 200)
  return { ...source, fields: [{ name: 'value', label, kind: 'secret', detected: true }] }
}

export function maskSecrets(text, values) {
  let out = String(text)
  for (const value of values) {
    if (value.length < MIN_MASKED_CHARS) continue
    for (const form of [value, encodeURIComponent(value), Buffer.from(value).toString('base64')]) out = out.replaceAll(form, '[REDACTED]')
  }
  return out
}

function secretNotice(names) {
  const list = names.map((name) => `$${name}`).join(', ')
  return `The user provided this privately and you cannot see the value. It is set for your later shell commands as ${list} (PowerShell: ${names.map((name) => `$env:${name}`).join(', ')}) until this session ends. Refer to the variable; do not print it.`
}

const OPTION = {
  type: 'object',
  properties: {
    label: { type: 'string', maxLength: 60 },
    description: { type: 'string', maxLength: 120, description: 'One line: what choosing it leads to.' },
    recommended: { type: 'boolean', description: 'At most one per question.' },
    preview: { type: 'string', maxLength: 2000, description: 'Single choice only. Plain-text sketch or snippet, about 60 columns by 12 lines, shown in monospace. Draw boxes with ┌─┬┐│├┤└┴┘, not + - |.' }
  },
  required: ['label']
}

function optionObjects(options) {
  return Array.isArray(options) ? options.map((option) => typeof option === 'string' ? { label: option } : option) : options
}

// 旧会话里的模型仍会把选项写成纯文字，先转成对象再过参数校验
export function prepareQuestionArguments(args) {
  if (!args || typeof args !== 'object') return args
  const out = { ...args }
  if (Array.isArray(args.options)) out.options = optionObjects(args.options)
  if (Array.isArray(args.fields)) {
    out.fields = args.fields.map((field) => Array.isArray(field?.options) ? { ...field, options: optionObjects(field.options) } : field)
  }
  return out
}

const QUESTION_TOOL = {
  name: 'question',
  label: 'Question',
  description: 'Ask the user and wait. Use options (up to 3 choices), fields (1–5 related inputs), or neither (free text). Use only secret fields for private values.',
  parameters: {
    type: 'object',
    properties: {
      question: { type: 'string', maxLength: 4000, description: 'One short sentence.' },
      options: { type: 'array', items: OPTION, maxItems: 3 },
      fields: {
        type: 'array',
        description: 'kind "secret" hides value and sets shell env $YAN_SECRET_<NAME>.',
        maxItems: 5,
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', maxLength: 40, description: 'Id: [A-Za-z][A-Za-z0-9_-]*' },
            label: { type: 'string', maxLength: 200 },
            kind: { type: 'string', enum: FIELD_KINDS },
            options: { type: 'array', items: OPTION, description: 'Required for choice(2-3)/multi(2-6), ignored for other kinds.' },
            min: { type: 'number', description: 'Required for range, optional for number (min/max).' },
            max: { type: 'number' },
            step: { type: 'number' },
            optional: { type: 'boolean', description: 'Shown next to the label; do not repeat it there.' }
          },
          required: ['name', 'label', 'kind']
        }
      }
    },
    required: ['question']
  }
}

// 超时说明用户多半不在：按 Claude Code 的做法让模型带着写明的假设继续，而不是停下来白等
const TIMEOUT_TEXT = 'No answer before the question timed out. Use your best judgment only within existing authorization and state the assumption in your final reply. Ask later if still needed. Never infer consent or a secret. Approvals and high-risk confirmations still apply.'
// 主动关掉或提交空答案说明用户在场但不想答：和 Claude Code 拒答一样停下等用户
const DISMISSED_TEXT = 'The user dismissed the question without answering. Do not guess the answer: stop and wait for the user to tell you how to proceed.'
const EMPTY_TEXT = 'The user closed the question with an empty answer. Do not guess the answer: stop and wait for the user to tell you how to proceed.'

export function questionResult(outcome) {
  if (!outcome.ok && outcome.code === 'question_timeout') return toolText(TIMEOUT_TEXT, { cancelled: false, timedOut: true, code: outcome.code })
  if (!outcome.ok) {
    return toolText(outcome.cancelled ? 'Question cancelled.' : `Question failed: ${outcome.error}`, { cancelled: outcome.cancelled === true, code: outcome.code }, !outcome.cancelled)
  }
  const data = outcome.data ?? {}
  const details = {
    question: data.question,
    options: data.options ?? [],
    ...(data.fields ? { fields: data.fields, answers: data.answers ?? null } : {}),
    answer: data.answer ?? null,
    cancelled: data.cancelled === true
  }
  if (details.cancelled) return toolText(DISMISSED_TEXT, details)
  if (details.answer === null) return toolText(EMPTY_TEXT, details)
  const lines = [`Answer: ${details.answer}`]
  if (details.answers) lines.push(JSON.stringify(details.answers))
  const secretNames = Object.keys(outcome.secrets ?? {})
  if (secretNames.length) lines.push(secretNotice(secretNames))
  return toolText(lines.join('\n'), details)
}

export function createSecretStore(env = process.env) {
  const held = new Map()
  return {
    hold(secrets) {
      for (const [name, value] of Object.entries(secrets ?? {})) {
        if (!/^YAN_SECRET_[A-Z][A-Z0-9_]*$/.test(name) || typeof value !== 'string') continue
        held.set(name, value)
        env[name] = value
      }
    },
    clear() {
      for (const name of held.keys()) delete env[name]
      held.clear()
    },
    values: () => [...held.values()]
  }
}

export function createQuestionTool(call = callHostTool, store = createSecretStore()) {
  return {
    ...QUESTION_TOOL,
    prepareArguments: prepareQuestionArguments,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const outcome = await call({ command: 'question.ask', params: protectSecretRequest(params), toolCallId, cwd: ctx?.cwd, signal })
      store.hold(outcome.secrets)
      return questionResult(outcome)
    }
  }
}

export function maskToolResult(event, values) {
  if (!values.length || !Array.isArray(event?.content)) return undefined
  let changed = false
  const content = event.content.map((part) => {
    if (part?.type !== 'text' || typeof part.text !== 'string') return part
    const text = maskSecrets(part.text, values)
    if (text === part.text) return part
    changed = true
    return { ...part, text }
  })
  return changed ? { content } : undefined
}

const STORE_KEY = Symbol.for('yan.question.secretStore')

export default function question(pi) {
  const tools = hostToolsAvailable() && typeof pi.registerTool === 'function'
  const store = (globalThis[STORE_KEY] ??= createSecretStore())
  if (tools) pi.registerTool(createQuestionTool(callHostTool, store))
  pi.on('tool_result', (event) => maskToolResult(event, store.values()))
  pi.on('session_start', (event) => {
    if (event?.reason !== 'reload') store.clear()
  })
  const guidance = tools ? TOOL_GUIDANCE : CLI_GUIDANCE
  pi.on('before_agent_start', (event) => {
    if (addPromptRules(event?.systemPromptOptions, guidance)) return
    const sections = event?.systemPromptOptions?.sections
    if (sections && typeof sections === 'object') {
      reserveInkstoneSections(sections)
      sections.inkstone_question = guidance
      return
    }
    const base = String(event?.systemPrompt ?? '')
    return { systemPrompt: `${base}\n\n${guidance}` }
  })
}
