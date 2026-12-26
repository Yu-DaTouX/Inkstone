export { isVisionRejectionError } from '../../resources/pi-extensions/vision-rejection.mjs'

function rejectionKey(sessionId: string | undefined, provider: string | undefined, modelId: string | undefined): string {
  const model = (modelId ?? '').trim().toLowerCase()
  return sessionId && model ? JSON.stringify([sessionId, (provider ?? '').trim().toLowerCase(), model]) : ''
}

/**
 * 某些兼容/中转端点在模型表里标称支持图片，实际发图会被明确拒收。确认后在这个会话里对同一模型只发文字；
 * 按会话记，别的会话照常尝试，用户修好端点后新会话立即可用。
 */
export class VisionRejectionMemory {
  private readonly rejected = new Set<string>()

  remember(sessionId: string | undefined, provider: string | undefined, modelId: string | undefined): void {
    const key = rejectionKey(sessionId, provider, modelId)
    if (key) this.rejected.add(key)
  }

  has(sessionId: string | undefined, provider: string | undefined, modelId: string | undefined): boolean {
    return this.rejected.has(rejectionKey(sessionId, provider, modelId))
  }
}

export const sessionVisionRejections = new VisionRejectionMemory()
