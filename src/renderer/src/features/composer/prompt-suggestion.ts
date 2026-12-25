import { isComposingKey, type ComposerKeyEvent } from './composer-keys'

export const PROMPT_SUGGESTION_STATUS_KEY = 'inkstone_prompt_suggestion'

export interface ReplyPair {
  choices: [string, string]
  quote: string
  target: 0 | 1 | null
}

export function replyPair(status: string | undefined, reply: string | undefined): ReplyPair | null {
  if (!status?.startsWith('pair:') || !reply || status.length > 1500) return null
  try {
    const { choices, quote, target } = JSON.parse(status.slice(5))
    if (!Array.isArray(choices) || choices.length !== 2 || choices[0] === choices[1]) return null
    if (!choices.every(s => typeof s === 'string' && s === s.trim() && s.length > 0 && s.length <= 120 && !/^[!/]|[\r\n]/.test(s))) return null
    if (typeof quote !== 'string' || quote.length < 4 || quote.length > 160 || !reply.includes(quote)) return null
    return { choices: [choices[0], choices[1]], quote, target: target === 0 || target === 1 ? target : null }
  } catch {
    return null
  }
}

export interface SuggestionView {
  suggestion: string | undefined
  lastUser?: string
  dismissed: string | null
  enabled: boolean
  running: boolean
  answering: boolean
  value: string
  attachmentCount: number
  composing?: boolean
}

const normalized = (text: string): string => text.replace(/[\u200B\u2060\uFEFF]/g, '').replace(/\s+/g, ' ').trim().replace(/[。.!！?？~～]+$/, '')

export function visibleSuggestion(view: SuggestionView): string | null {
  const text = view.suggestion?.trim()
  if (!text || /^[!/]/.test(text) || !view.enabled || view.running || view.answering || view.composing) return null
  if (view.value !== '' || view.attachmentCount > 0 || text === view.dismissed) return null
  if (view.lastUser && normalized(text) === normalized(view.lastUser)) return null
  return text
}

const OWNS_TAB = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="grid"], [role="tablist"]'

export function takesOutsideTab(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'defaultPrevented' | 'isComposing'>, target: { closest(selector: string): unknown } | null): boolean {
  if (event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || event.isComposing) return false
  return !target?.closest(OWNS_TAB)
}

export type SuggestionKeyAction = 'fill' | 'dismiss' | null

export function suggestionKeyAction(event: ComposerKeyEvent, sendKey: string): SuggestionKeyAction {
  if (event.defaultPrevented || isComposingKey(event)) return null
  const plain = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
  if (plain && (event.key === 'Tab' || event.key === 'ArrowRight')) return 'fill'
  if (plain && event.key === 'Escape') return 'dismiss'
  if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
    return event.ctrlKey || event.metaKey || sendKey !== 'ctrlEnter' ? 'fill' : null
  }
  return null
}
