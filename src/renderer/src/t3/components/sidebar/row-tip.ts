/**
 * 会话行悬停卡与行内按钮提示、休眠菜单的互斥。指针在按钮上、焦点在按钮上、行内菜单打开，三者分开记，
 * 任一成立就算阻塞：取消待补开的计时并关掉悬停卡。全部解除且指针仍在行上时，按悬停延迟补开一次，
 * 不要求重新进入行。等待期间按 Esc 或开始拖拽则放弃这次补开。
 * 悬停卡平时的开关（含 Esc 关闭）由提示组件决定；补开的那次提示组件不知道，离开行时由这里关掉。
 * 菜单关闭后焦点回到按钮时行上收不到 focus 事件（焦点从门户里的菜单回来），提示组件却会因按钮获焦而请求打开，
 * 所以补开前和提示组件请求打开时（allowOpen）都再按当前焦点核对一次；焦点还留在正在收起的菜单里时顺延补开。
 * 行元素可能在悬停期间被重新挂载，按 data-sidebar-row 找当前所在行，不持有元素本身。
 */
export interface RowTipArbiter {
  enter: (row: Element) => void
  /** 提示组件请求打开悬停卡时调用；按当前焦点重新核对，返回是否允许 */
  allowOpen: () => boolean
  leave: () => void
  /** 指针落到行内某处；onAction 表示落在按钮上 */
  pointer: (onAction: boolean) => void
  /** 焦点落到行内某处；离开行时传 false */
  focus: (onAction: boolean, row: Element) => void
  menu: (open: boolean) => void
  /** 放弃等待中的补开（Esc、开始拖拽） */
  cancel: () => void
  dispose: () => void
}

export interface RowTipTimers {
  set: (fn: () => void, ms: number) => number
  clear: (id: number | undefined) => void
  /** 订阅 Esc，返回退订函数；只在等待补开期间订阅 */
  onEscape: (fn: () => void) => () => void
  activeElement: () => Element | null
}

const browserTimers: RowTipTimers = {
  set: (fn, ms) => window.setTimeout(fn, ms),
  clear: (id) => window.clearTimeout(id),
  onEscape: (fn) => {
    const listener = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') fn()
    }
    window.addEventListener('keydown', listener, true)
    return () => window.removeEventListener('keydown', listener, true)
  },
  activeElement: () => document.activeElement
}

export function createRowTipArbiter(options: { delay: number; onBlocked: (blocked: boolean) => void; reopen: () => void; close: () => void; timers?: RowTipTimers }): RowTipArbiter {
  const timers = options.timers ?? browserTimers
  let hovered = false
  let rowKey: string | null = null
  let pointerOnAction = false
  let focusOnAction = false
  let menuOpen = false
  let blocked = false
  let reopened = false
  let timer: number | undefined
  let unlistenEscape: (() => void) | null = null
  const stop = (): void => {
    timers.clear(timer)
    timer = undefined
    unlistenEscape?.()
    unlistenEscape = null
  }
  const schedule = (): void => {
    stop()
    if (!hovered) return
    timer = timers.set(() => {
      stop()
      if (!hovered || blocked || syncFocus()) return
      if (timers.activeElement()?.closest('[role="menu"]')) {
        schedule()
        return
      }
      reopened = true
      options.reopen()
    }, options.delay)
    unlistenEscape = timers.onEscape(stop)
  }
  const focusedAction = (): boolean => {
    const active = timers.activeElement()
    const host = active?.closest('[data-sidebar-row]')
    return rowKey !== null && !!host && host.getAttribute('data-sidebar-row') === rowKey && isRowAction(active, host)
  }
  /** 焦点实际停在本行按钮上而状态没记到时补记，返回此刻是否阻塞 */
  const syncFocus = (): boolean => {
    if (!focusOnAction && focusedAction()) {
      focusOnAction = true
      update()
    }
    return blocked
  }
  const update = (): void => {
    const next = pointerOnAction || focusOnAction || menuOpen
    if (next === blocked) return
    blocked = next
    options.onBlocked(next)
    if (next) {
      stop()
      reopened = false
      options.close()
    } else schedule()
  }
  return {
    enter: (target) => {
      hovered = true
      rowKey = target.getAttribute('data-sidebar-row')
    },
    allowOpen: () => !syncFocus(),
    leave: () => {
      hovered = false
      pointerOnAction = false
      stop()
      if (reopened) {
        reopened = false
        options.close()
      }
      update()
    },
    pointer: (onAction) => {
      pointerOnAction = onAction
      update()
    },
    focus: (onAction, target) => {
      rowKey = target.getAttribute('data-sidebar-row')
      focusOnAction = onAction
      update()
    },
    menu: (open) => {
      menuOpen = open
      update()
    },
    cancel: stop,
    dispose: stop
  }
}

export function isRowAction(target: EventTarget | null, row: Element): boolean {
  const hit = target instanceof Element ? target.closest("button, [role='button'], a") : null
  return !!hit && hit !== row && row.contains(hit)
}
