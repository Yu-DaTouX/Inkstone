import type { UIMessageImage, UIToolCall } from '../../../../shared/ipc'

export interface ToolImagePreview {
  call: UIToolCall
  image: UIMessageImage
  index: number
}

export interface ToolImagePreviewSummary {
  shown: ToolImagePreview[]
  all: ToolImagePreview[]
  overflow: number
}

export function summarizeToolImagePreviews(calls: readonly UIToolCall[], limit = 3): ToolImagePreviewSummary {
  const cap = Math.max(0, limit)
  const all: ToolImagePreview[] = []
  const seen = new Set<string>()
  for (const call of calls) {
    for (const [index, image] of (call.images ?? []).entries()) {
      const key = image.data ? `${image.mimeType}:${image.data}` : image.url
      if (!key || seen.has(key)) continue
      seen.add(key)
      all.push({ call, image, index })
    }
  }
  const shown = cap === 0 ? [] : all.slice(0, cap)
  return { shown, all, overflow: Math.max(0, all.length - shown.length) }
}

export function collectToolImagePreviews(calls: readonly UIToolCall[], limit = 3): ToolImagePreview[] {
  return summarizeToolImagePreviews(calls, limit).shown
}
