import { isComposingKey, type ComposerKeyEvent } from './composer-keys'

export * from '../../../../shared/prompt-suggestion'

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
