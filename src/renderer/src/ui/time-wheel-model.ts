export const ITEM_HEIGHT = 34
export const SLOT_ANGLE = 20
// 松手后还能滑多远、滑多久都由它定
export const FLING_TAU = 260
export const STEP_TAU = 70
const MAX_FLING = 30
const MIN_FLING_SPEED = 0.002

export const mod = (value: number, count: number): number => ((value % count) + count) % count

/** 从当前位置走最短方向到 value，循环列会跨过首尾 */
export function nearestTarget(position: number, value: number, count: number, cyclic: boolean): number {
  if (!cyclic) return value
  const delta = mod(value - position, count)
  return position + (delta > count / 2 ? delta - count : delta)
}

export function clampTarget(target: number, count: number, cyclic: boolean): number {
  return cyclic ? target : Math.min(count - 1, Math.max(0, target))
}

/** 指数衰减的初速等于 距离/τ，所以按 速度×τ 取整格，松手瞬间速度不突变 */
export function flingTarget(position: number, velocity: number, count: number, cyclic: boolean): number {
  const travel = Math.abs(velocity) < MIN_FLING_SPEED ? 0 : Math.max(-MAX_FLING, Math.min(MAX_FLING, velocity * FLING_TAU))
  return clampTarget(Math.round(position + travel), count, cyclic)
}

export const decay = (start: number, target: number, elapsed: number, tau: number): number => target - (target - start) * Math.exp(-elapsed / tau)

/** 不循环的列拖过头时变沉 */
export function resist(position: number, count: number, cyclic: boolean): number {
  if (cyclic) return position
  const edge = clampTarget(position, count, false)
  return edge + (position - edge) * 0.35
}

/** 最近 80ms 内的手势速度，单位 格/毫秒；停住再松手不会滑走 */
export function gestureVelocity(samples: ReadonlyArray<{ at: number; position: number }>, now: number): number {
  const recent = samples.filter((sample) => now - sample.at <= 80)
  const first = recent[0]
  const last = recent.at(-1)
  return first && last && last.at > first.at ? (last.position - first.position) / (last.at - first.at) : 0
}

export interface ClockTime { hour: number; minute: number }

export function parseClock(value: string): ClockTime {
  const [hour, minute] = value.split(':').map(Number)
  return { hour: mod(hour || 0, 24), minute: mod(minute || 0, 60) }
}

export const formatClock = ({ hour, minute }: ClockTime): string => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`

/** 键盘连打两位数字：先按两位解释，不合法就只取最后一位 */
export function typeDigit(buffer: string, digit: string, max: number): { buffer: string; value: number; full: boolean } {
  const joined = Number(buffer + digit) <= max ? buffer + digit : digit
  const value = Number(joined)
  return { buffer: joined, value, full: joined.length >= 2 || value * 10 > max }
}
