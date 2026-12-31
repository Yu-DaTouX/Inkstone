import type { RemoteModel } from '@shared/remote-protocol'
import type { HistoryMessage } from '../api/client'

export function assistantRows(messages: readonly HistoryMessage[]): Map<string, HistoryMessage> {
  // 只合并回执，正文和工具仍按来源消息挂载，翻页锚点和图片索引都依赖原消息 ID。
  const receipts = new Map<string, HistoryMessage>()
  let steps: HistoryMessage[] = []
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]
    if (message.role !== 'assistant' && message.role !== 'toolResult') continue
    steps.push(message)
    const next = messages[i + 1]
    const continuing = next && (next.role === 'assistant' || next.role === 'toolResult') &&
      !message.error && !message.isError && (message.toolCalls?.length || !message.text?.trim() || message.role === 'toolResult')
    if (continuing) continue
    const source = steps.findLast(part => part.model)
    receipts.set(message.id, steps.length === 1 ? message : {
      ...message,
      model: source?.model,
      provider: source?.provider,
      thinking: steps.find(part => part.thinking?.trim())?.thinking,
      toolCalls: steps.flatMap(part => part.toolCalls ?? [])
    })
    steps = []
  }
  return receipts
}

/** 最后一轮做完的回复在第几条；在跑的那一轮不算，没有就是 -1 */
export function lastDoneTurn(messages: readonly HistoryMessage[], running: boolean): number {
  const asked = running ? messages.findLastIndex((m) => m.role === 'user') : messages.length
  return messages.findLastIndex((m, i) => i < asked && m.role === 'assistant')
}

export function modelLabel(message: HistoryMessage, models: readonly RemoteModel[]): string {
  const id = message.model?.trim()
  if (!id) return ''
  const match = models.find(model => `${model.provider}/${model.id}` === id ||
    (model.id === id && (!message.provider || model.provider === message.provider)))
  return match?.name || id
}
