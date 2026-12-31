import { useRef, type MouseEvent, type PointerEvent } from 'react'

const HOLD_MS = 450
const MOVE_PX = 10

export interface LongPressHandlers {
  onPointerDown: (event: PointerEvent) => void
  onPointerMove: (event: PointerEvent) => void
  onPointerUp: () => void
  onPointerCancel: () => void
  onContextMenu: (event: MouseEvent) => void
  onClickCapture: (event: MouseEvent) => void
}

// 安卓长按会发 contextmenu，iOS Safari 不发，所以触屏自己计时；鼠标右键走 contextmenu。
// 触发过之后松手还会来一次 click，要吞掉，否则菜单刚弹出就顺带打开了会话。
export function useLongPress(): (action: (at: Element) => void) => LongPressHandlers {
  const state = useRef<{ timer?: ReturnType<typeof setTimeout>; x: number; y: number; fired: boolean; touch: boolean }>({ x: 0, y: 0, fired: false, touch: false })
  const cancel = (): void => clearTimeout(state.current.timer)
  return (action) => ({
    onPointerDown: (event) => {
      cancel()
      const s = state.current
      s.fired = false
      s.touch = event.pointerType !== 'mouse'
      s.x = event.clientX
      s.y = event.clientY
      if (!s.touch) return
      const at = event.currentTarget
      s.timer = setTimeout(() => {
        s.fired = true
        navigator.vibrate?.(10)
        action(at)
      }, HOLD_MS)
    },
    onPointerMove: (event) => {
      if (Math.hypot(event.clientX - state.current.x, event.clientY - state.current.y) > MOVE_PX) cancel()
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (event) => {
      event.preventDefault()
      if (!state.current.touch) action(event.currentTarget)
    },
    onClickCapture: (event) => {
      if (!state.current.fired) return
      state.current.fired = false
      event.preventDefault()
      event.stopPropagation()
    }
  })
}
