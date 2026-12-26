const VISION_REJECTION_PATTERNS = [
  /does\s+not\s+support\s+(?:image|vision|multimodal)/i,
  /image(?:s|\s+input|\s+content|\s+url)?\s+(?:is|are)?\s*not\s+supported/i,
  /vision\s+(?:is\s+)?not\s+supported/i,
  /multimodal\s+(?:is\s+)?not\s+supported/i,
  /unsupported\s+(?:image|content\s*type[^.\n]*image|media\s*type)/i,
  /cannot\s+(?:process|read|accept|handle)\s+images?/i,
  /images?\s+are\s+not\s+allowed/i,
  /invalid\s+content\s+type[^.\n]*image/i,
  /model\s+is\s+not\s+multimodal/i,
  /不支持图片|不支持视觉|不支持多模态/
]

export function isVisionRejectionError(errorText) {
  return !!errorText && VISION_REJECTION_PATTERNS.some((pattern) => pattern.test(errorText))
}

const OMITTED = '[Image omitted: this model endpoint rejected image input.]'

/**
 * 端点拒收图片后，历史里那条带图消息仍会随每次请求重发，之后连纯文字也一直失败。
 * 只摘掉同一模型最近一次拒收之前的图片：之后新发的照常带上，用户修好端点就能恢复；换模型时原图还在。
 */
export function stripRejectedImages(messages, model) {
  if (!Array.isArray(messages) || !model) return null
  const rejectedAt = messages.findLastIndex((msg) => msg?.role === 'assistant' && msg.stopReason === 'error' &&
    msg.provider === model.provider && msg.model === model.id && isVisionRejectionError(msg.errorMessage))
  if (rejectedAt < 0) return null
  let changed = false
  const next = messages.map((msg, index) => {
    if (index >= rejectedAt || !Array.isArray(msg?.content) || !msg.content.some((part) => part?.type === 'image')) return msg
    changed = true
    return { ...msg, content: msg.content.map((part) => part?.type === 'image' ? { type: 'text', text: OMITTED } : part) }
  })
  return changed ? next : null
}
