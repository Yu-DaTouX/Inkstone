import type { ApprovalReceipt } from '../../../../shared/approval'
import { mergeApprovalLog } from '../../../../shared/approval-log'
import type { UIMessage } from '../../../../shared/ipc'
import { isNearDuplicateReply, isNoOutputReply } from '../../../../shared/reply-guards'

const merged = new WeakMap<UIMessage, { entries: readonly ApprovalReceipt[]; message: UIMessage }>()

export function mergeApprovalLogCached(messages: UIMessage[], entries: readonly ApprovalReceipt[]): UIMessage[] {
  if (!entries.length) return messages
  let changed = false
  const out = messages.map((message) => {
    const hit = merged.get(message)
    const next = hit && hit.entries === entries ? hit.message : mergeApprovalLog([message], entries)[0]
    if (!hit || hit.entries !== entries) merged.set(message, { entries, message: next })
    if (next !== message) changed = true
    return next
  })
  return changed ? out : messages
}

export function countUserMessages(messages: readonly UIMessage[]): number {
  let count = 0
  for (const message of messages) if (message.role === 'user' && !message.question) count += 1
  return count
}

const IMAGE_NOTICE = /\[Image: original \d+x\d+, displayed at \d+x\d+\.[^\]\n]*\]/g

export function stripImageNotice(text: string): string {
  return text.includes('[Image: original') ? text.replace(IMAGE_NOTICE, '').trim() : text
}

function isImageNoticeOnly(message: UIMessage): boolean {
  if (message.role !== 'user' || !message.text?.includes('[Image: original')) return false
  if (message.images?.length || message.qa?.length || message.question) return false
  return !stripImageNotice(message.text)
}

export function withoutImageNotices(messages: UIMessage[]): UIMessage[] {
  return messages.some(isImageNoticeOnly) ? messages.filter((message) => !isImageNoticeOnly(message)) : messages
}

function isPlainAssistantText(message: UIMessage): boolean {
  if (message.role !== 'assistant') return false
  if (message.thinkingLive || message.error) return false
  if (message.toolCalls?.length || message.images?.length || message.artifacts?.length || message.qa?.length || message.imageProgress?.length) return false
  return typeof message.text === 'string' && message.text.trim().length > 0
}

/**
 * 折叠纯静默哨兵（如 `（无输出）`）与自动续跑产生的紧邻近重复纯文本助手气泡；
 * 含工具调用、图片、制品或报错的消息一律保留，不误删有效过程。
 */
export function withoutRedundantReplies(messages: UIMessage[]): UIMessage[] {
  let changed = false
  const out: UIMessage[] = []
  for (const message of messages) {
    if (isPlainAssistantText(message) && isNoOutputReply(message.text)) {
      changed = true
      continue
    }
    const prev = out.at(-1)
    if (
      prev &&
      isPlainAssistantText(prev) &&
      isPlainAssistantText(message) &&
      isNearDuplicateReply(
        prev.text,
        message.text,
        prev.timestamp !== undefined && message.timestamp !== undefined ? message.timestamp - prev.timestamp : undefined
      )
    ) {
      changed = true
      continue
    }
    out.push(message)
  }
  return changed ? out : messages
}
