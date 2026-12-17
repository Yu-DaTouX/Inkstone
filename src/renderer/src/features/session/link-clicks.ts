// 单击先等过双击窗口再执行：浏览器总在 dblclick 之前派发第一下 click，
// 立刻执行的话双击会先在内置浏览器打开、再在系统浏览器打开一次。
export const LINK_DOUBLE_CLICK_MS = 300

export interface LinkClickTimers {
  set(run: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const windowTimers: LinkClickTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

export interface LinkClickGate {
  /** detail 为 0（键盘触发）或 immediate 时立刻执行；第二下及以后只取消待执行的单击。 */
  click(detail: number, single: () => void, immediate?: boolean): void
  doubleClick(action: () => void): void
  cancel(): void
}

export function createLinkClickGate(timers: LinkClickTimers = windowTimers, delayMs = LINK_DOUBLE_CLICK_MS): LinkClickGate {
  let pending: unknown = null
  const cancel = (): void => {
    if (pending === null) return
    timers.clear(pending)
    pending = null
  }
  return {
    click(detail, single, immediate = false) {
      cancel()
      if (detail > 1) return
      if (immediate || detail === 0) {
        single()
        return
      }
      pending = timers.set(() => {
        pending = null
        single()
      }, delayMs)
    },
    doubleClick(action) {
      cancel()
      action()
    },
    cancel
  }
}

export const linkClicks = createLinkClickGate()
