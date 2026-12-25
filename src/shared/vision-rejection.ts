const VISION_REJECTION_PATTERNS: readonly RegExp[] = [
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

export function visionModelKey(provider: string | undefined, modelId: string | undefined): string {
  const p = (provider ?? '').trim().toLowerCase()
  const m = (modelId ?? '').trim().toLowerCase()
  if (!m) return ''
  return p ? `${p}:${m}` : m
}

export function isVisionRejectionError(errorText: string | undefined): boolean {
  if (!errorText) return false
  return VISION_REJECTION_PATTERNS.some((pattern) => pattern.test(errorText))
}

/**
 * 当前运行期的模型视觉拒绝记忆：
 * - 某些兼容/中转端点虽在模型表标称支持图片，但实际发图会明确返回不支持图片错误；
 * - 一旦确认拒收，记住 provider:model，本次会话后续请求自动去图重试与降级发送；
 * - 用户修改模型配置或清除 Provider 配置后立即遗忘，恢复正常尝试。
 */
export class VisionRejectionMemory {
  private readonly rejected = new Set<string>()

  remember(provider: string | undefined, modelId: string | undefined): string {
    const key = visionModelKey(provider, modelId)
    if (key) this.rejected.add(key)
    return key
  }

  has(provider: string | undefined, modelId: string | undefined): boolean {
    const key = visionModelKey(provider, modelId)
    return !!key && this.rejected.has(key)
  }

  forget(provider: string | undefined, modelId: string | undefined): boolean {
    const key = visionModelKey(provider, modelId)
    return !!key && this.rejected.delete(key)
  }

  forgetProvider(provider: string | undefined): number {
    const prefix = `${(provider ?? '').trim().toLowerCase()}:`
    if (prefix === ':') return 0
    let removed = 0
    for (const key of [...this.rejected]) {
      if (key.startsWith(prefix)) {
        this.rejected.delete(key)
        removed += 1
      }
    }
    return removed
  }

  clear(): void {
    this.rejected.clear()
  }

  list(): string[] {
    return [...this.rejected].sort()
  }
}

export const sessionVisionRejections = new VisionRejectionMemory()
