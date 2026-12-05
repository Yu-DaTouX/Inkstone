import type { UIMessage, UIToolCall } from '../../../../shared/ipc'
import { redactCommandSecrets } from '../../../../shared/command-redact'
import { stepState } from '../session/tool-title'

export interface TraceEvent {
  id: string
  messageId: string
  kind: 'user' | 'assistant' | 'thinking' | 'context' | 'tool'
  text: string
  ms: number | null
  call?: UIToolCall
  depth?: number
  failed?: boolean
}

export interface TraceRound {
  id: string
  number: number
  messageIds: string[]
  events: TraceEvent[]
}

export function traceRounds(messages: readonly UIMessage[]): TraceRound[] {
  const groups: TraceRound[] = []
  let current: TraceRound | undefined
  let number = 0
  let calls = new Map<string, UIToolCall>()
  for (const message of messages) {
    if (!current || message.role === 'user') {
      if (message.role === 'user') number++
      current = { id: message.id, number, messageIds: [], events: [] }
      groups.push(current)
      calls = new Map()
    }
    current.messageIds.push(message.id)
    const kind = message.role === 'user' || message.role === 'assistant' ? message.role : 'context'
    const text = message.bash?.command ? redactCommandSecrets(message.bash.command) : message.text.trim() || message.error || ''
    const thinkingMs = message.thinkingMs
    if (kind === 'assistant' && (message.thinking?.trim() || message.thinkingEmpty || message.thinkingLive || thinkingMs !== undefined)) {
      const ms = !message.thinkingLive && thinkingMs !== undefined && thinkingMs >= 0 && Number.isFinite(thinkingMs) ? thinkingMs : null
      current.events.push({ id: `thinking:${message.id}`, messageId: message.id, kind: 'thinking', text: '', ms })
    }
    if (text || kind === 'user') {
      current.events.push({ id: `message:${message.id}`, messageId: message.id, kind, text, ms: null })
    }
    for (const call of message.toolCalls ?? []) calls.set(call.id, call)
    for (const call of message.toolCalls ?? []) {
      let depth = 0
      let parent = call.parentToolCallId
      while (parent && depth < 3) {
        depth++
        parent = calls.get(parent)?.parentToolCallId
      }
      const start = call.startedAt
      const end = call.endedAt
      const ms = start != null && end != null && end >= start && Number.isFinite(end - start) ? end - start : null
      current.events.push({ id: `tool:${message.id}:${call.id}`, messageId: message.id, kind: 'tool', text: call.name, call, ms, depth, failed: stepState(call) === 'failed' })
    }
  }
  return groups.filter((group) => group.events.length > 0)
}

export interface TraceRoundStats {
  steps: number
  ms: number | null
  failed: number
  question: string
}

export function traceRoundStats(round: TraceRound): TraceRoundStats {
  let ms = 0
  let timed = false
  let steps = 0
  let failed = 0
  for (const event of round.events) {
    if (event.kind === 'tool' && !event.depth) steps++
    if (event.failed) failed++
    if (event.ms !== null && !event.depth) {
      ms += event.ms
      timed = true
    }
  }
  const question = round.events.find((event) => event.kind === 'user')?.text.replace(/\s+/g, ' ').trim() ?? ''
  return { steps, ms: timed ? ms : null, failed, question }
}
