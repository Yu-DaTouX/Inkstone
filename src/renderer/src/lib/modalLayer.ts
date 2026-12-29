import { useEffect, useState } from 'react'

const stack: symbol[] = []
// 正在退场的模态：登记保留到卸载，只放行它自己的重开快捷键（值为快捷键 id，null 表示都不放行）
const closing = new Map<symbol, string | null>()
const subs = new Set<() => void>()

let reported = false
let composerFocused = true

function report(): void {
  const paused = stack.length > 0 || !composerFocused
  if (paused === reported) return
  reported = paused
  try {
    window.yan?.setHotkeyGuard?.(paused)
  } catch {
  }
}

function sync(): void {
  report()
  for (const f of subs) f()
}

export function pushModal(token: symbol): void {
  if (stack.includes(token)) return
  stack.push(token)
  sync()
}

export function popModal(token: symbol): void {
  const i = stack.indexOf(token)
  if (i < 0) return
  stack.splice(i, 1)
  closing.delete(token)
  sync()
}

export function setModalClosing(token: symbol, reopenShortcut: string | null | false): void {
  if (reopenShortcut === false) closing.delete(token)
  else closing.set(token, reopenShortcut)
}

/** 模态层里只剩正在退场、且允许用该快捷键重开的面板 */
export function modalAllowsReopen(shortcut: string): boolean {
  return stack.length > 0 && stack.every((token) => closing.has(token) && closing.get(token) === shortcut)
}

export function isModalOpen(): boolean {
  return stack.length > 0
}

type Closest = { closest?: (selector: string) => unknown } | null | undefined

/**
 * 不经 ShellV3 分发的页面级按键监听（问答数字键、卡片聚焦键、全屏 Esc、时间线空格等）在模态打开时让位。
 * owner 是监听器所属的界面节点：它本身在某个对话框里（如右栏 Sheet 内的预览）时，只在焦点落进别的对话框时让位。
 */
export function keyYieldsToModal(owner?: Closest, target?: EventTarget | null): boolean {
  if (!isModalOpen()) return false
  const layer = owner?.closest?.('[role="dialog"]')
  if (!layer) return true
  const targetLayer = (target as Closest)?.closest?.('[role="dialog"]')
  return !!targetLayer && targetLayer !== layer
}

export function modalsAbove(token: symbol): number {
  const at = stack.indexOf(token)
  return at < 0 ? 0 : stack.length - at - 1
}

export function useModalsAbove(token: symbol): number {
  const [count, setCount] = useState(() => modalsAbove(token))
  useEffect(() => {
    const f = (): void => setCount(modalsAbove(token))
    subs.add(f)
    f()
    return () => {
      subs.delete(f)
    }
  }, [token])
  return count
}

// The host grabs Ctrl+P and Shift+Tab before the page sees them. Only the
// message box wants that; terminals, editors and forms keep the keys.
export function watchHotkeyFocus(root: Document = document): () => void {
  const update = (): void => {
    const next = !!(root.activeElement as Element | null)?.closest?.('.composer-v3')
    if (next === composerFocused) return
    composerFocused = next
    report()
  }
  let laterTimer: ReturnType<typeof setTimeout> | null = null
  const later = (): void => {
    if (laterTimer !== null) clearTimeout(laterTimer)
    laterTimer = setTimeout(() => {
      laterTimer = null
      update()
    }, 0)
  }
  root.addEventListener('focusin', update)
  root.addEventListener('focusout', later)
  update()
  return () => {
    if (laterTimer !== null) {
      clearTimeout(laterTimer)
      laterTimer = null
    }
    root.removeEventListener('focusin', update)
    root.removeEventListener('focusout', later)
    composerFocused = true
    report()
  }
}
