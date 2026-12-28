import { createAtom, useAtom } from '../../lib/atom-store'

export interface MessageMenuItem {
  id: string
  label: string
  run: () => void
}

interface MessageMenuRequest {
  x: number
  y: number
  label: string
  items: MessageMenuItem[]
}

let hosts = 0
const current = createAtom<MessageMenuRequest | null>(null)

export function registerMessageMenuHost(): () => void {
  hosts += 1
  return () => {
    hosts = Math.max(0, hosts - 1)
    if (!hosts) current.set(null)
  }
}

function hasSelectedText(): boolean {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return false
  return (window.getSelection()?.toString() ?? '').trim().length > 0
}

export function openMessageMenu(event: { clientX: number; clientY: number; preventDefault: () => void; stopPropagation: () => void }, label: string, items: MessageMenuItem[]): boolean {
  if (!hosts || !items.length || hasSelectedText()) return false
  event.preventDefault()
  event.stopPropagation()
  current.set({ x: event.clientX, y: event.clientY, label, items })
  return true
}

export const closeMessageMenu = (): void => current.set(null)

export const useMessageMenu = (): MessageMenuRequest | null => useAtom(current)
