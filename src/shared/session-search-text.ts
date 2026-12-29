import { escapeRegExp } from './escape'
import { isForkDirective, isHostTextNotice } from './host-notice-text'
import { isNoOutputReply } from './reply-guards'
import { isMailedMessage, parseAgentMessage } from './session-message'
import { isSubagentNotice, SUBAGENT_NOTICE_TAG } from './subagent-notice'
import { visibleTextOfBlock } from './thinking-narration'

const MAX_TOKENS = 6
const SNIPPET_RADIUS = 36

export type VisibleMessageRole = 'user' | 'assistant' | 'notice' | 'agent'

export interface VisibleMessage {
  /** 原会话中的条目编号，用于定位与分段读取 */
  entryId: string
  // notice：以用户身份写进会话、但不是用户说的话；agent：外部 Agent 经 MCP 发来的消息
  role: VisibleMessageRole
  sender?: string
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
  const entry = parsed as { id?: unknown; timestamp?: unknown; message?: { role?: unknown; content?: unknown } } | null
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
  const agent = message.role === 'user' ? parseAgentMessage(raw) : null
  const text = (agent ? agent.body : raw).replace(/\s+/g, ' ').trim()
  if (!text) return null
  if (message.role === 'assistant' && isNoOutputReply(text)) return null
  const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
  const entryId = typeof entry.id === 'string' ? entry.id : ''
  const role: VisibleMessageRole = agent ? 'agent' : message.role === 'user' && isInjected(raw) ? 'notice' : message.role
  return { entryId, role, ...(agent ? { sender: agent.agent } : {}), at: Number.isFinite(at) ? at : 0, text }
}

export function queryTokens(query: string): string[] {
  return [...new Set(query.trim().split(/\s+/).filter(Boolean))].slice(0, MAX_TOKENS)
}

export function firstMatchAt(text: string, tokens: readonly string[]): number {
  let first = Number.POSITIVE_INFINITY
  for (const token of tokens) {
    const at = token ? text.search(new RegExp(escapeRegExp(token), 'i')) : -1
    if (at >= 0) first = Math.min(first, at)
  }
  return Number.isFinite(first) ? first : 0
}

export function snippetAround(text: string, tokens: readonly string[], maxChars = SNIPPET_RADIUS * 3): string {
  const limit = Math.max(24, maxChars)
  const before = Math.max(12, Math.floor(limit / 3))
  const after = Math.max(12, limit - before)
  const first = firstMatchAt(text, tokens)
  const start = Math.max(0, first - before)
  const end = Math.min(text.length, first + after)
  const slice = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${slice}${end < text.length ? '…' : ''}`
}
