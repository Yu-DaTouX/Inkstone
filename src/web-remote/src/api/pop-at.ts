interface Size { width: number; height: number }
interface Spot { left: number; right: number; top: number; bottom: number }

/** 浮层贴着按钮：靠右的按钮右边对齐，靠左的左边对齐；下面放不下就放到上面。和安卓端 Pop.kt 的 popAt 同一套规则 */
export function popAt(spot: Spot, view: Size, pop: Size, gap = 4, edge = 12): { left: number; top: number } {
  const clamp = (value: number, max: number): number => Math.round(Math.max(edge, Math.min(value, max - edge)))
  const left = (spot.left + spot.right) / 2 > view.width / 2 ? spot.right - pop.width : spot.left
  const below = spot.bottom + gap
  const top = below + pop.height + edge <= view.height ? below : spot.top - gap - pop.height
  return { left: clamp(left, view.width - pop.width), top: clamp(top, view.height - pop.height) }
}
