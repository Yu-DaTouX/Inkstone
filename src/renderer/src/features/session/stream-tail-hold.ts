import { cancelClockFrame, requestClockFrame } from '../../lib/frame-clock'

const BLANK_LIMIT_OF_VIEWPORT = 0.5
const USER_TOGGLE_PAUSE_MS = 700
export const BLANK_HOLD_MS = 600
export const INPUT_IDLE_MS = 250

function naturalHeight(el: HTMLElement, top: number): number {
  const style = getComputedStyle(el)
  const last = el.lastElementChild
  const end = last
    ? last.getBoundingClientRect().bottom + (parseFloat(getComputedStyle(last).marginBottom) || 0)
    : top + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.paddingTop) || 0)
  return end - top + (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.borderBottomWidth) || 0)
}

export function heldTailHeight(current: number, natural: number, visibleBottom: number, viewport: number): number {
  const kept = Math.max(natural, Math.min(current, visibleBottom))
  return Math.min(kept, natural + viewport * BLANK_LIMIT_OF_VIEWPORT)
}

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

export function holdStreamTail(scroller: HTMLElement, findTail: () => HTMLElement | null, now: () => number = () => performance.now()): () => void {
  let target: HTMLElement | null = null
  let observedTarget: Element | null = null
  let observedChild: Element | null = null
  let written = ''
  let paddingBottom: string | null = null
  let frame = 0
  let pausedUntil = 0
  let resume: ReturnType<typeof setTimeout> | undefined
  let width = ''
  let blankSince = 0
  let inputAt = -Infinity
  let settle: ReturnType<typeof setTimeout> | undefined

  const unobserveAll = (): void => {
    if (observedTarget && typeof observer.unobserve === 'function') observer.unobserve(observedTarget)
    if (observedChild && typeof observer.unobserve === 'function') observer.unobserve(observedChild)
    observedTarget = null
    observedChild = null
  }

  const observeTarget = (el: HTMLElement): void => {
    if (observedTarget !== el) {
      if (observedTarget && typeof observer.unobserve === 'function') observer.unobserve(observedTarget)
      observer.observe(el)
      observedTarget = el
    }
    const child = el.lastElementChild
    if (observedChild !== child) {
      if (observedChild && typeof observer.unobserve === 'function') observer.unobserve(observedChild)
      if (child) observer.observe(child)
      observedChild = child
    }
  }

  const release = (): void => {
    clearTimeout(settle)
    settle = undefined
    unobserveAll()
    if (target) target.style.minHeight = ''
    target = null
    written = ''
    paddingBottom = null
    width = ''
    blankSince = 0
  }

  const sync = (): void => {
    if (pageHidden()) {
      release()
      return
    }
    const tail = findTail()
    if (tail !== target) {
      release()
      target = tail
    }
    if (!target) return
    if (now() < pausedUntil) {
      release()
      return
    }
    const widthNow = `${Math.round(scroller.clientWidth ?? 0)}|${Math.round(target.clientWidth ?? 0)}`
    if (width && widthNow !== width) {
      target.style.minHeight = ''
      written = ''
    }
    width = widthNow
    observeTarget(target)
    const padding = getComputedStyle(target).paddingBottom
    if (paddingBottom !== null && paddingBottom !== padding) {
      target.style.minHeight = ''
      written = ''
    }
    paddingBottom = padding
    const rect = target.getBoundingClientRect()
    const natural = naturalHeight(target, rect.top)
    const inner = scroller.firstElementChild
    const reserve = inner ? parseFloat(getComputedStyle(inner).paddingBottom) || 0 : 0
    const visible = Math.max(0, scroller.clientHeight - reserve)
    let held = heldTailHeight(rect.height, natural, scroller.getBoundingClientRect().bottom - rect.top, visible)
    if (held > natural + 0.5) {
      const at = now()
      if (!blankSince) blankSince = at
      const due = Math.max(blankSince + BLANK_HOLD_MS, inputAt + INPUT_IDLE_MS)
      if (at >= due) {
        held = natural
        blankSince = 0
      } else {
        clearTimeout(settle)
        settle = setTimeout(scheduleSync, due - at + 16)
      }
    } else blankSince = 0
    const value = `${Math.ceil(held)}px`
    if (value === written) return
    written = value
    target.style.minHeight = value
  }

  const scheduleSync = (): void => {
    if (frame || pageHidden()) return
    frame = requestClockFrame(() => {
      frame = 0
      sync()
    })
  }

  const observer = new ResizeObserver(() => scheduleSync())

  const onToggle = (event: Event): void => {
    const tail = target ?? findTail()
    const hit = event.target instanceof Element ? event.target.closest('button, [role="button"], [aria-expanded]') : null
    if (!tail || !hit || !tail.contains(hit)) return
    pausedUntil = now() + USER_TOGGLE_PAUSE_MS
    release()
    clearTimeout(resume)
    resume = setTimeout(sync, USER_TOGGLE_PAUSE_MS + 50)
  }

  const onInput = (): void => {
    inputAt = now()
  }

  const onVisibility = (): void => {
    if (pageHidden()) {
      cancelClockFrame(frame)
      frame = 0
      release()
    } else {
      scheduleSync()
    }
  }

  const inputs = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const
  sync()
  scroller.addEventListener('scroll', scheduleSync, { passive: true })
  scroller.addEventListener('click', onToggle, true)
  for (const name of inputs) scroller.addEventListener(name, onInput, { passive: true, capture: true })
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)

  return () => {
    cancelClockFrame(frame)
    frame = 0
    clearTimeout(resume)
    clearTimeout(settle)
    scroller.removeEventListener('scroll', scheduleSync)
    scroller.removeEventListener('click', onToggle, true)
    for (const name of inputs) scroller.removeEventListener(name, onInput, { capture: true })
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
    observer.disconnect()
    release()
  }
}
