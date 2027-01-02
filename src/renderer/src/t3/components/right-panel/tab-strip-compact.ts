export interface CompactTabState {
  on: boolean
  need: number
}

export interface CompactTabMetrics {
  stripWidth: number
  viewportWidth: number
  scrollWidth: number
  availableRoom: number
  tolerance?: number
  exitBuffer?: number
}

export const TAB_COMPACT_EXIT_BUFFER = 4

export function availableTabStripRoom(input: {
  stripClientWidth: number
  stripPaddingInline: number
  gap: number
  addWidth: number
  scrollChrome: number
}): number {
  const inner = input.stripClientWidth - input.stripPaddingInline
  const reserved = input.addWidth > 0 ? input.addWidth + input.gap : 0
  return Math.max(0, inner - reserved - input.scrollChrome)
}

export function shouldEnterCompact(state: CompactTabState, metrics: CompactTabMetrics): boolean {
  const tolerance = metrics.tolerance ?? 1
  if (state.on) return false
  if (metrics.stripWidth <= 0 || metrics.viewportWidth <= 0) return false
  return metrics.scrollWidth - metrics.viewportWidth > tolerance
}

export function shouldExitCompact(state: CompactTabState, metrics: CompactTabMetrics): boolean {
  const buffer = metrics.exitBuffer ?? TAB_COMPACT_EXIT_BUFFER
  if (!state.on) return false
  if (metrics.stripWidth <= 0) return false
  return metrics.availableRoom >= state.need + buffer
}

/** 当前标签至少留图标加几个字 */
export const TAB_ACTIVE_MIN = 64

/** 收窄后当前标签最多多宽：先给其余图标留位置，全摆得下就不滚动，也不需要「全部标签」按钮 */
export function compactActiveRoom(input: {
  /** 不算「全部标签」按钮时标签区能用的宽度 */
  availableRoom: number
  /** 其余标签收成图标后连同间距的总宽 */
  idleWidth: number
  /** 紧挨当前标签的一个图标连同间距的宽度 */
  neighborWidth: number
  viewportWidth: number
  fadeWidth: number
}): { fits: boolean; room: number } {
  const left = Math.floor(input.availableRoom - input.idleWidth)
  if (input.idleWidth <= 0 || left >= TAB_ACTIVE_MIN) return { fits: true, room: Math.max(0, left) }
  return { fits: false, room: Math.max(TAB_ACTIVE_MIN, Math.floor(input.viewportWidth - input.fadeWidth - input.neighborWidth)) }
}
