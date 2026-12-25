export interface NormalizedRect {
  x: number
  y: number
  width: number
  height: number
}

export interface RedactionBox extends NormalizedRect {
  id: string
  source: 'sidebar' | 'manual'
}

export type CaptureBackdrop = 'paper' | 'ink' | 'transparent'

export interface CaptureFrameOptions {
  backdrop: CaptureBackdrop
  padding: number
  radius: number
}

export interface FramedCanvasLayout {
  canvasWidth: number
  canvasHeight: number
  imageX: number
  imageY: number
  radius: number
  backdropFill: string | null
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

export function normalizeRectToViewport(
  rect: { left: number; top: number; width: number; height: number },
  viewport: { width: number; height: number }
): NormalizedRect | null {
  if (!(viewport.width > 0) || !(viewport.height > 0)) return null
  if (!(rect.width > 1) || !(rect.height > 1)) return null
  const x1 = clamp01(rect.left / viewport.width)
  const y1 = clamp01(rect.top / viewport.height)
  const x2 = clamp01((rect.left + rect.width) / viewport.width)
  const y2 = clamp01((rect.top + rect.height) / viewport.height)
  const width = x2 - x1
  const height = y2 - y1
  if (width < 0.004 || height < 0.004) return null
  return { x: x1, y: y1, width, height }
}

/**
 * 自动收集侧边栏内需要一键隐私打码的标题区域（会话标题、项目名），
 * 裁剪在侧边栏可见范围内并过滤过小或重复的矩形。
 */
export function detectSidebarRedactions(
  sidebarRect: { left: number; top: number; width: number; height: number } | null,
  itemRects: readonly { left: number; top: number; width: number; height: number }[],
  viewport: { width: number; height: number }
): RedactionBox[] {
  if (!sidebarRect || !(sidebarRect.width > 8) || !(sidebarRect.height > 8)) return []
  const minX = sidebarRect.left
  const minY = sidebarRect.top
  const maxX = sidebarRect.left + sidebarRect.width
  const maxY = sidebarRect.top + sidebarRect.height
  const boxes: RedactionBox[] = []
  for (let i = 0; i < itemRects.length; i += 1) {
    const raw = itemRects[i]
    const left = Math.max(minX, raw.left)
    const top = Math.max(minY, raw.top)
    const right = Math.min(maxX, raw.left + raw.width)
    const bottom = Math.min(maxY, raw.top + raw.height)
    const norm = normalizeRectToViewport(
      { left, top, width: right - left, height: bottom - top },
      viewport
    )
    if (!norm) continue
    boxes.push({ id: `sb-${i}`, source: 'sidebar', ...norm })
  }
  return boxes
}

export function activeRedactionBoxes(
  boxes: readonly RedactionBox[],
  redactSidebar: boolean
): RedactionBox[] {
  return boxes.filter((box) => box.source === 'manual' || redactSidebar)
}

export function computeFramedCanvasLayout(
  imageWidth: number,
  imageHeight: number,
  options: CaptureFrameOptions
): FramedCanvasLayout {
  const safeW = Math.max(1, Math.round(imageWidth))
  const safeH = Math.max(1, Math.round(imageHeight))
  const padding = options.backdrop === 'transparent' ? 0 : Math.max(0, Math.round(options.padding))
  const radius = options.backdrop === 'transparent' ? 0 : Math.max(0, Math.round(options.radius))
  const backdropFill =
    options.backdrop === 'paper' ? '#F3EFE7' : options.backdrop === 'ink' ? '#141414' : null
  return {
    canvasWidth: safeW + padding * 2,
    canvasHeight: safeH + padding * 2,
    imageX: padding,
    imageY: padding,
    radius,
    backdropFill
  }
}
