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
  return { message, ...(contact ? { contact } : {}), ...(attachments.length ? { attachments } : {}) }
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
