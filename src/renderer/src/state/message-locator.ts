import { prefersReducedMotion } from '../lib/reduced-motion'
export interface MessageLocateScope {
  sessionId: string | null
  sessionFile?: string
}

export type MessageLocator = (messageId: string, toolCallId?: string, scope?: MessageLocateScope) => Promise<boolean>

const HIGHLIGHT_MS = 1800
const REGISTER_WAIT_FRAMES = 12

let activeLocator: MessageLocator | null = null
let highlighted: Element | null = null
let highlightTimer = 0

export function registerMessageLocator(locator: MessageLocator): () => void {
  activeLocator = locator
  return () => {
    if (activeLocator === locator) activeLocator = null
  }
}

export function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

export function cssQuoted(value: string): string {
  return value.replace(/["\\]/g, '\\$&')
}

export function highlightMessageElement(el: Element, instant = false): void {
  el.scrollIntoView({ block: 'center', behavior: instant ? 'instant' : prefersReducedMotion() ? 'auto' : 'smooth' })
  window.clearTimeout(highlightTimer)
  highlighted?.classList.remove('msg-located')
  highlighted = el
  el.classList.add('msg-located')
  highlightTimer = window.setTimeout(() => {
    el.classList.remove('msg-located')
    highlighted = null
  }, HIGHLIGHT_MS)
}

export async function locateMessageInView(messageId: string, toolCallId?: string, scope?: MessageLocateScope): Promise<boolean> {
  for (let frame = 0; !activeLocator && frame < REGISTER_WAIT_FRAMES; frame++) await nextFrame()
  return activeLocator ? activeLocator(messageId, toolCallId, scope) : false
}
