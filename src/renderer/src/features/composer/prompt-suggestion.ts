import { isComposingKey, type ComposerKeyEvent } from './composer-keys'

export const PROMPT_SUGGESTION_STATUS_KEY = 'inkstone_prompt_suggestion'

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
