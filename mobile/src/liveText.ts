import type { HistoryMessage } from './api/client'

// 电脑每 16ms 推一次 msg-update（textDelta/thinkingDelta）；手机先把增量拼到本地消息上，
// 历史接口的整段结果仍是准的，用 keepLiveText 合并，避免拉回来的旧快照把刚拼上的字吞掉。
export interface LiveDelta {
  id: string
  textDelta?: string
  thinkingDelta?: string
  thinking?: string
}

export function parseLiveDelta(payload: unknown): LiveDelta | null {
  const value = payload as { id?: unknown; patch?: { textDelta?: unknown; thinkingDelta?: unknown; thinking?: unknown } } | undefined
  if (typeof value?.id !== 'string' || !value.patch || typeof value.patch !== 'object') return null
  const { textDelta, thinkingDelta, thinking } = value.patch
  const delta: LiveDelta = { id: value.id }
  if (typeof textDelta === 'string' && textDelta) delta.textDelta = textDelta
  if (typeof thinkingDelta === 'string' && thinkingDelta) delta.thinkingDelta = thinkingDelta
  if (typeof thinking === 'string') delta.thinking = thinking
  return delta.textDelta !== undefined || delta.thinkingDelta !== undefined || delta.thinking !== undefined ? delta : null
}

export function parseLiveMessage(payload: unknown): HistoryMessage | null {
  const value = payload as Partial<HistoryMessage> | undefined
  if (typeof value?.id !== 'string' || value.role !== 'assistant') return null
  const { images: _images, ...rest } = value as HistoryMessage
  return rest
}

/** 增量只拼到已有消息上；同一条消息的多段增量按到达顺序合并成一次更新。 */
export function applyLiveDeltas(messages: HistoryMessage[], deltas: readonly LiveDelta[]): HistoryMessage[] {
  if (!deltas.length) return messages
  const at = new Map<string, number>()
  messages.forEach((message, index) => at.set(message.id, index))
  let out: HistoryMessage[] | null = null
  for (const delta of deltas) {
    const index = at.get(delta.id)
    if (index === undefined) continue
    out ??= messages.slice()
    const current = out[index]
    const thinking = delta.thinking !== undefined ? delta.thinking : current.thinking
    out[index] = {
      ...current,
      ...(delta.textDelta ? { text: (current.text ?? '') + delta.textDelta } : null),
      ...(delta.thinking !== undefined || delta.thinkingDelta ? { thinking: (thinking ?? '') + (delta.thinkingDelta ?? '') } : null)
    }
  }
  return out ?? messages
}

/** 本地新增的助手消息：已有同 id 就不动，否则接在末尾。 */
export function appendLiveMessage(messages: HistoryMessage[], message: HistoryMessage): HistoryMessage[] {
  return messages.some((entry) => entry.id === message.id) ? messages : [...messages, message]
}

function ahead(local: string | undefined, server: string | undefined): string | null {
  if (!local) return null
  const base = server ?? ''
  return local.length > base.length && local.startsWith(base) ? local : null
}

/** 拉回的历史比本地已拼的字短、且是本地的前缀时，说明快照早于后来的增量：保留本地更长的那段。 */
export function keepLiveText(previous: readonly HistoryMessage[], next: HistoryMessage[]): HistoryMessage[] {
  if (!previous.length || !next.length) return next
  const byId = new Map<string, HistoryMessage>()
  for (const message of previous) byId.set(message.id, message)
  let out: HistoryMessage[] | null = null
  next.forEach((message, index) => {
    const local = byId.get(message.id)
    if (!local || message.role !== 'assistant') return
    const text = ahead(local.text, message.text)
    const thinking = ahead(local.thinking, message.thinking)
    if (text === null && thinking === null) return
    out ??= next.slice()
    out[index] = { ...message, ...(text !== null ? { text } : null), ...(thinking !== null ? { thinking } : null) }
  })
  return out ?? next
}
