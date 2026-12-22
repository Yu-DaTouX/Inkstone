const TURN_AT = 36
const LOCK_MS = 850
const REST_MS = 140

// 滚轮一格翻一页；触控板的惯性会拖很久，力道一路变小的余波不算新的一次
export function createWheelTurner(): (delta: number, now: number) => -1 | 0 | 1 {
  let sum = 0
  let last = 0
  let lastSize = 0
  let locked = 0
  return (delta, now) => {
    const size = Math.abs(delta)
    const rested = now - last > REST_MS
    const fading = !rested && size < lastSize
    if (rested || Math.sign(delta) !== Math.sign(sum)) sum = 0
    last = now
    lastSize = size
    if (now < locked || (locked && fading)) return 0
    sum += delta
    if (Math.abs(sum) < TURN_AT) return 0
    sum = 0
    locked = now + LOCK_MS
    return delta > 0 ? 1 : -1
  }
}

/** 指针下面有还能往这个方向滚的内容时，滚轮归它 */
export function scrollsInside(target: EventTarget | null, root: Element, delta: number): boolean {
  for (let el = target instanceof Element ? target : null; el && el !== root; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue
    if (delta > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true
  }
  return false
}
