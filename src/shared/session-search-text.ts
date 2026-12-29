import { escapeRegExp } from './escape'
import { isForkDirective, isHostTextNotice } from './host-notice-text'
import { isNoOutputReply } from './reply-guards'
import { isMailedMessage, parseAgentMessage } from './session-message'
import { isSubagentNotice, SUBAGENT_NOTICE_TAG } from './subagent-notice'
import { visibleTextOfBlock } from './thinking-narration'

const MAX_TOKENS = 6
const SNIPPET_RADIUS = 36

export interface VisibleMessage {
  // notice：以用户身份写进会话、但不是用户说的话
  role: 'user' | 'assistant' | 'notice'
  at: number
  text: string
}

function isInjected(raw: string): boolean {
  return raw.trimStart().startsWith(`<${SUBAGENT_NOTICE_TAG}`) || isSubagentNotice(raw) || isHostTextNotice(raw) || isForkDirective(raw) || isMailedMessage(raw)
}

export function visibleMessage(line: string): VisibleMessage | null {
  if (!line.includes('"message"')) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }
  const entry = parsed as { timestamp?: unknown; message?: { role?: unknown; content?: unknown } } | null
  const message = entry?.message
  if (!message || (message.role !== 'user' && message.role !== 'assistant')) return null
  const parts: string[] = []
  if (typeof message.content === 'string') parts.push(message.content)
  else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      const text = message.role === 'assistant' ? visibleTextOfBlock(part) : part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' ? (part as { text?: unknown }).text : null
      if (typeof text === 'string') parts.push(text)
    }
  }
  const raw = parts.join('\n')
  const text = (message.role === 'user' ? parseAgentMessage(raw)?.body ?? raw : raw).replace(/\s+/g, ' ').trim()
  if (!text) return null
  if (message.role === 'assistant' && isNoOutputReply(text)) return null
  const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
  return { role: message.role === 'user' && isInjected(raw) ? 'notice' : message.role, at: Number.isFinite(at) ? at : 0, text }
}

export function queryTokens(query: string): string[] {
  return [...new Set(query.trim().split(/\s+/).filter(Boolean))].slice(0, MAX_TOKENS)
}

export function snippetAround(text: string, tokens: readonly string[]): string {
  let first = Number.POSITIVE_INFINITY
  for (const token of tokens) {
    const at = token ? text.search(new RegExp(escapeRegExp(token), 'i')) : -1
    if (at >= 0) first = Math.min(first, at)
  }
  if (!Number.isFinite(first)) first = 0
  const start = Math.max(0, first - SNIPPET_RADIUS)
  const end = Math.min(text.length, first + SNIPPET_RADIUS * 2)
  const slice = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${slice}${end < text.length ? '…' : ''}`
}
