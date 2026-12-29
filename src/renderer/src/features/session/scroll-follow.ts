export const JUMP_THRESHOLD_PX = 200
export const JUMP_LIVE_THRESHOLD_PX = 32
const BOTTOM_EPSILON_PX = 40
export const USER_SCROLL_INTENT_MS = 1000
export const FOLLOW_RESUME_SLACK_PX = 96
export const FOLLOW_FRAME_CAP_MS = 50
export const END_GLIDE_MS = 400
export const VISIBILITY_SNAP_MS = 350
const PAGE_GLIDE_TAU_MS = 60
export const SCROLL_INTENT_EVENT = 'yan-scroll-intent'

export interface ScrollMetrics {
  offset: number
  size: number
  viewport: number
}

export interface FollowDecision {
  stick: boolean
  showJump: boolean
  repin: boolean
}

export interface ReadingAnchor {
  turnId: string
  offset: number
  path?: number[]
  sub?: number
}

export interface VirtualBounds {
  scrollSize: number
  viewportSize: number
}

export interface BottomTargetInput {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  virtual?: VirtualBounds | null
  /** 尾行底部相对滚动容器顶部的屏幕坐标（tailRect.bottom - boxRect.top）。未挂载时传 null。 */
  tailBottomInView?: number | null
  /** 回合收尾时保留的底部余量，钳位到 >= 0。 */
  gap?: number | null
}

export interface SnapPolicyInput {
  instant: boolean
  running: boolean
  endedAt: number
  now: number
  reducedMotion: boolean
  hidden: boolean
  snapUntil: number
}

const NAVIGATION_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Spacebar'])

export interface PageKeyEvent {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
  isComposing?: boolean
}

export function pageKeyDirection(event: PageKeyEvent): -1 | 0 | 1 {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return 0
  return event.key === 'PageUp' ? -1 : event.key === 'PageDown' ? 1 : 0
}

/** 输入框浮在消息流上方，翻一页按没被它盖住的高度算，并留一点重叠方便接着读。 */
export function pageStep(clientHeight: number, covered: number): number {
  const visible = Math.max(clientHeight / 3, clientHeight - Math.max(0, covered))
  return Math.round(visible * 0.875)
}

export function stepPageGlide(remaining: number, dtMs: number): number {
  if (Math.abs(remaining) <= 1) return remaining
  const dt = Math.min(FOLLOW_FRAME_CAP_MS, Math.max(0, dtMs))
  const step = remaining * (1 - Math.exp(-dt / PAGE_GLIDE_TAU_MS))
  return Math.abs(step) < 1 ? Math.sign(remaining) : step
}

export function jumpThreshold(running: boolean): number {
  return running ? JUMP_LIVE_THRESHOLD_PX : JUMP_THRESHOLD_PX
}

export function distanceFromBottom(metrics: ScrollMetrics): number {
  return Math.max(0, metrics.size - metrics.offset - metrics.viewport)
}

export function wheelReachesBottom(metrics: ScrollMetrics, deltaY: number, deltaMode: number): boolean {
  return deltaY > 0 && (distanceFromBottom(metrics) <= 1 || (deltaMode === 0 && deltaY >= distanceFromBottom(metrics)))
}

export function userScrollActive(intentAt: number | null, now: number): boolean {
  return intentAt !== null && now - intentAt >= 0 && now - intentAt <= USER_SCROLL_INTENT_MS
}

export function decideFollow(
  wasStuck: boolean,
  metrics: ScrollMetrics,
  intentAt: number | null,
  now: number,
  previous?: ScrollMetrics | null,
  jumpAt = JUMP_THRESHOLD_PX
): FollowDecision {
  const distance = distanceFromBottom(metrics)
  const intent = userScrollActive(intentAt, now) && !(wasStuck && previous && Math.abs(previous.size - metrics.size) > 1)
  if ((distance <= 1 && (wasStuck || intent)) || (wasStuck && distance < BOTTOM_EPSILON_PX && !intent)) {
    return { stick: true, showJump: false, repin: false }
  }
  if (wasStuck && !intent) return { stick: true, showJump: false, repin: true }
  return { stick: false, showJump: distance > jumpAt, repin: false }
}

export function isScrollIntentKey(key: string): boolean {
  return NAVIGATION_KEYS.has(key)
}

// 虚拟列表的 scrollTop 绝不能超过 virtua 已测得的 scrollSize - viewportSize，
// 否则 virtua 的可见区间计算会判为越界并返回 [0, -1] 卸载所有行，导致测量丢失与无限闪烁。
// 尾行收缩时（回合折叠）仍允许按尾行真实底部回落，避免短暂滚进旧总高留下的空白。
export function computeBottomTarget(input: BottomTargetInput): number {
  if (input.clientHeight <= 0) return Math.max(0, input.scrollTop)
  const domMax = Math.max(0, input.scrollHeight - input.clientHeight)
  const gap = Math.max(0, input.gap ?? 0)
  if (!input.virtual) return domMax
  const virtualMax = input.virtual.viewportSize > 0
    ? Math.max(0, input.virtual.scrollSize - input.virtual.viewportSize)
    : domMax
  const ceiling = Math.min(domMax, virtualMax)
  if (input.tailBottomInView == null || !Number.isFinite(input.tailBottomInView)) return ceiling
  const tailTarget = Math.max(0, input.scrollTop + input.tailBottomInView + gap - input.clientHeight)
  return Math.min(ceiling, tailTarget)
}

export function clampSafeScrollTop(top: number, scrollHeight: number, clientHeight: number, virtual?: VirtualBounds | null): number {
  const domMax = Math.max(0, scrollHeight - clientHeight)
  const ceiling = virtual && virtual.viewportSize > 0
    ? Math.min(domMax, Math.max(0, virtual.scrollSize - virtual.viewportSize))
    : domMax
  return Math.min(ceiling, Math.max(0, top))
}

function followTau(gap: number): number {
  return gap > 400 ? 45 : gap > 120 ? 75 : 115
}

export function stepFollowGlide(current: number, target: number, dtMs: number): { next: number; done: boolean } {
  const gap = target - current
  if (gap <= 0.5) return { next: target, done: true }
  const dt = Math.min(FOLLOW_FRAME_CAP_MS, Math.max(0, dtMs))
  const step = Math.min(gap, Math.max(1, gap * (1 - Math.exp(-dt / followTau(gap)))))
  const next = current + step
  return target - next <= 0.5 ? { next: target, done: true } : { next, done: false }
}

export function shouldSnapBottom(input: SnapPolicyInput): boolean {
  if (input.instant || input.reducedMotion || input.hidden) return true
  if (input.now <= input.snapUntil) return true
  return !input.running && (input.endedAt <= 0 || input.now - input.endedAt > END_GLIDE_MS)
}
