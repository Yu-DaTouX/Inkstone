export const TELEMETRY_FEEDBACK_MAX_CHARS = 4000
export const TELEMETRY_CONTACT_MAX_CHARS = 200
export const TELEMETRY_ERROR_MAX_CHARS = 8000
export const FEEDBACK_ATTACHMENT_MAX_COUNT = 5
export const FEEDBACK_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024
export const FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES = 20 * 1024 * 1024
const FEEDBACK_ATTACHMENT_NAME_MAX = 120

export interface TelemetryFeedbackAttachment {
  name: string
  type: string
  data: Uint8Array
}

export interface TelemetryRendererError {
  kind: 'error' | 'unhandledrejection'
  name?: string
  message: string
  stack?: string
}

export interface TelemetryFeedbackRequest {
  message: string
  contact?: string
  attachments?: TelemetryFeedbackAttachment[]
  /** 用户在反馈框里看过的那段运行日志，原样作为附件发送 */
  log?: string
}

export const FEEDBACK_LOG_MAX_LINES = 400
export const FEEDBACK_LOG_MAX_CHARS = 200_000

export interface FeedbackLogPreview {
  text: string
  lines: number
}

export type TelemetryFeedbackResult = { ok: true } | { ok: false; reason: 'unavailable' | 'invalid' | 'failed'; error?: string }

export interface TelemetryStatus {
  available: boolean
}

export function cleanFeedbackRequest(value: unknown): TelemetryFeedbackRequest | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const message = typeof raw.message === 'string' ? raw.message.trim() : ''
  if (!message || message.length > TELEMETRY_FEEDBACK_MAX_CHARS) return null
  const contact = typeof raw.contact === 'string' ? raw.contact.trim() : ''
  if (contact.length > TELEMETRY_CONTACT_MAX_CHARS) return null
  const attachments = cleanFeedbackAttachments(raw.attachments)
  if (!attachments) return null
  if (raw.log !== undefined && (typeof raw.log !== 'string' || raw.log.length > FEEDBACK_LOG_MAX_CHARS)) return null
  const log = typeof raw.log === 'string' ? raw.log.trim() : ''
  return { message, ...(contact ? { contact } : {}), ...(attachments.length ? { attachments } : {}), ...(log ? { log } : {}) }
}

function attachmentName(value: unknown): string {
  const base = typeof value === 'string' ? value.split(/[\\/]/).pop()?.trim() ?? '' : ''
  const name = base.replace(/[\u0000-\u001f]/g, '').slice(-FEEDBACK_ATTACHMENT_NAME_MAX)
  return name || 'attachment'
}

function cleanFeedbackAttachments(value: unknown): TelemetryFeedbackAttachment[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > FEEDBACK_ATTACHMENT_MAX_COUNT) return null
  const out: TelemetryFeedbackAttachment[] = []
  let total = 0
  for (const item of value) {
    if (!item || typeof item !== 'object') return null
    const raw = item as Record<string, unknown>
    if (!(raw.data instanceof Uint8Array) || raw.data.byteLength === 0 || raw.data.byteLength > FEEDBACK_ATTACHMENT_MAX_BYTES) return null
    total += raw.data.byteLength
    if (total > FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES) return null
    const type = typeof raw.type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(raw.type) ? raw.type : 'application/octet-stream'
    out.push({ name: attachmentName(raw.name), type, data: raw.data })
  }
  return out
}

export function cleanRendererError(value: unknown): TelemetryRendererError | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const kind = raw.kind === 'unhandledrejection' ? 'unhandledrejection' : raw.kind === 'error' ? 'error' : null
  const message = typeof raw.message === 'string' ? raw.message.slice(0, TELEMETRY_ERROR_MAX_CHARS) : ''
  if (!kind || !message) return null
  const name = typeof raw.name === 'string' && raw.name ? raw.name.slice(0, 120) : undefined
  const stack = typeof raw.stack === 'string' && raw.stack ? raw.stack.slice(0, TELEMETRY_ERROR_MAX_CHARS) : undefined
  return { kind, message, ...(name ? { name } : {}), ...(stack ? { stack } : {}) }
}

const SCRUB_MAX_DEPTH = 12

function scrubValue(value: unknown, scrub: (text: string) => string, depth: number): unknown {
  if (typeof value === 'string') return scrub(value)
  if (depth >= SCRUB_MAX_DEPTH || !value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, scrub, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) out[key] = scrubValue(item, scrub, depth + 1)
  return out
}

// 硬件上下文只清路径：密钥规则会把「Microsoft Basic Render Driver」这类设备名误判成凭据。
// 反馈里的联系方式是用户主动填的，保留原值：邮箱或昵称里恰好含系统用户名时不能被替换。
export function scrubEvent(
  event: { contexts?: Record<string, unknown> },
  full: (text: string) => string,
  paths: (text: string) => string
): unknown {
  const { contexts, ...rest } = event
  const next = scrubValue(rest, full, 0) as { contexts?: unknown }
  if (contexts) {
    const scrubbed = scrubValue(contexts, paths, 0) as Record<string, unknown>
    const original = contexts.feedback as Record<string, unknown> | undefined
    const feedback = scrubbed.feedback as Record<string, unknown> | undefined
    if (original && feedback) {
      for (const key of ['contact_email', 'name']) if (typeof original[key] === 'string') feedback[key] = original[key]
    }
    next.contexts = scrubbed
  }
  return next
}

// 用户名常出现在路径里（C:\Users\<name>\…、/home/<name>/…），上报前一律换成 ~ 或 <user>。
export function scrubUserText(text: string, home: string, userName: string): string {
  let out = text
  if (home) {
    const variants = new Set([home, home.replace(/\\/g, '/'), home.replace(/\\/g, '\\\\'), encodeURI(home.replace(/\\/g, '/'))])
    for (const variant of variants) if (variant.length > 3) out = out.split(variant).join('~')
  }
  out = out.replace(/([\\/](?:Users|home)[\\/]+)[^\\/\s"'`:]+/gi, '$1<user>')
  if (userName && userName.length >= 3) {
    const escaped = userName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'gi'), '<user>')
  }
  return out
}

export interface TelemetryUsage {
  feature: string
  attrs: Record<string, string>
}

// 只统计代表用户主动操作的频道；状态轮询、列表读取等不进白名单。
export const TELEMETRY_FEATURE_CHANNELS: Readonly<Record<string, string>> = {
  'yan:send': 'message.send',
  'yan:steer': 'message.steer',
  'yan:followUp': 'message.followup',
  'yan:fork': 'session.fork',
  'yan:compact': 'session.compact',
  'yan:checkpoints:restore': 'checkpoint.restore',
  'yan:exportHtml': 'session.export',
  'yan:exportHtmlImage': 'session.export_image',
  'yan:sessionTransfer:export': 'session.transfer_export',
  'yan:sessionTransfer:import': 'session.transfer_import',
  'yan:browser:open': 'browser.open',
  'yan:browser:newTab': 'browser.new_tab',
  'yan:terminal:start': 'terminal.start',
  'yan:subagents:start': 'subagent.start',
  'yan:voice:transcribe': 'voice.transcribe',
  'yan:share:start': 'share.start',
  'yan:github:clone': 'github.clone',
  'yan:github:createProject': 'github.create_project',
  'yan:packages:action': 'package.action',
  'yan:capabilities:manageSkill': 'skill.manage',
  'yan:capabilities:changeMcpService': 'mcp.change',
  'yan:plugins:action': 'plugin.action',
  'yan:computerUse:set': 'computer_use.toggle',
  'yan:android:boot': 'android.boot',
  'yan:remote:relayPair': 'remote.pair',
  'yan:remote:configure': 'remote.configure',
  'yan:office:preview': 'office.preview',
  'yan:translateText': 'translate',
  'yan:image:save': 'image.save',
  'yan:setApiKey': 'provider.api_key',
  'yan:saveCustomProvider': 'provider.custom',
  'yan:addLocalModel': 'local_model.add',
  'yan:backup': 'backup.run',
  'yan:telemetry:feedback': 'feedback.send'
}

// 公开的内置服务商才保留模型名；自定义服务商的 ID 由用户起名，可能暴露公司或内网信息。
const KNOWN_PROVIDERS = new Set([
  'anthropic', 'openai', 'openai-codex', 'azure-openai-responses', 'google', 'google-gemini-cli', 'google-antigravity', 'google-vertex',
  'github-copilot', 'openrouter', 'vercel-ai-gateway', 'deepseek', 'xai', 'groq', 'cerebras', 'mistral', 'zai', 'moonshot', 'kimi-coding',
  'minimax', 'minimax-cn', 'qwen', 'amazon-bedrock', 'huggingface', 'fireworks', 'together', 'opencode', 'ollama', 'lmstudio'
])
const MODEL_ID_RE = /^[\w.:/@+-]{1,80}$/
const SETTING_KEY_RE = /^[A-Za-z][A-Za-z0-9]{0,40}$/
const THINKING_RE = /^[a-z]{1,12}$/
const MAX_SETTING_KEYS = 20

export function telemetryModelAttrs(provider: unknown, model: unknown): Record<string, string> {
  if (typeof provider !== 'string' || !KNOWN_PROVIDERS.has(provider)) return { provider: 'custom' }
  return typeof model === 'string' && MODEL_ID_RE.test(model) ? { provider, model } : { provider }
}

export function featuresFromIpc(channel: string, args: readonly unknown[]): TelemetryUsage[] {
  if (channel === 'yan:setModel') return [{ feature: 'model.switch', attrs: telemetryModelAttrs(args[0], args[1]) }]
  if (channel === 'yan:setThinking') {
    return [{ feature: 'thinking.switch', attrs: typeof args[0] === 'string' && THINKING_RE.test(args[0]) ? { level: args[0] } : {} }]
  }
  if (channel === 'yan:newSession') {
    const target = args[0] && typeof args[0] === 'object' ? (args[0] as { worktree?: unknown }) : {}
    return [{ feature: target.worktree === true ? 'session.new_worktree' : 'session.new', attrs: {} }]
  }
  if (channel === 'yan:patchSettings') {
    if (!args[0] || typeof args[0] !== 'object' || Array.isArray(args[0])) return []
    return Object.keys(args[0])
      .filter((key) => SETTING_KEY_RE.test(key))
      .slice(0, MAX_SETTING_KEYS)
      .map((key) => ({ feature: 'setting.change', attrs: { key } }))
  }
  // yan:send 在主进程发送成功后单独计数，才能带上目标会话的模型。
  if (channel === 'yan:send') return []
  const feature = TELEMETRY_FEATURE_CHANNELS[channel]
  return feature ? [{ feature, attrs: {} }] : []
}

export const TELEMETRY_ERRORS_PER_RUN = 30
export const TELEMETRY_ERRORS_PER_DAY = 100

interface ErrorLike {
  message?: string
  exception?: { values?: Array<{ type?: string; value?: string; stacktrace?: { frames?: Array<{ filename?: string; function?: string; lineno?: number }> } }> }
}

// 同一错误的消息里常带变化的数字、十六进制 ID 或引号里的名字，归一化后再判重，否则循环报错会绕过去重。
export function telemetryErrorKey(event: ErrorLike): string {
  const values = event.exception?.values ?? []
  const top = values[values.length - 1]
  const frames = top?.stacktrace?.frames ?? []
  const frame = frames[frames.length - 1]
  const text = (top?.value ?? event.message ?? '')
    .slice(0, 300)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b0x[0-9a-f]+\b|\b[0-9a-f]{12,}\b/gi, '<hex>')
    .replace(/\d+/g, 'N')
  return [top?.type ?? '', text, frame?.filename ?? '', frame?.function ?? '', frame?.lineno ?? ''].join('|')
}

export interface ErrorBudgetState {
  day: string
  today: number
  run: number
  seen: Set<string>
}

export function admitError(state: ErrorBudgetState, key: string, day: string): boolean {
  if (state.day !== day) {
    state.day = day
    state.today = 0
  }
  if (state.seen.has(key) || state.run >= TELEMETRY_ERRORS_PER_RUN || state.today >= TELEMETRY_ERRORS_PER_DAY) return false
  state.seen.add(key)
  state.run += 1
  state.today += 1
  return true
}
