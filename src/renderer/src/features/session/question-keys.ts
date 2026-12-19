import type { ExtensionUiRequest } from '../../../../shared/ipc'

export interface DigitKeyEvent {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  defaultPrevented?: boolean
  repeat?: boolean
  isComposing?: boolean
  target: EventTarget | null
}

function isTextEntry(target: EventTarget | null): boolean {
  if (!target || typeof (target as { closest?: unknown }).closest !== 'function') return false
  const el = target as HTMLElement
  if (el.isContentEditable) return true
  return !!el.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')
}

const owners: symbol[] = []

export function claimDigitKeys(): { owns: () => boolean; release: () => void } {
  const token = Symbol('digit-owner')
  owners.push(token)
  return {
    owns: () => owners[owners.length - 1] === token,
    release: () => {
      const at = owners.indexOf(token)
      if (at >= 0) owners.splice(at, 1)
    }
  }
}

export function optionClickAnswer(
  request: Pick<ExtensionUiRequest, 'options' | 'nativeConfirmation' | 'packageConsentIds'>,
  index: number,
  clickCount: number
): { confirmed?: boolean; value?: string } | null {
  const value = request.options?.[index]
  if (value === undefined) return null
  if (request.packageConsentIds) {
    const id = request.packageConsentIds[index]
    // 键盘主动激活按钮的 detail 为 0；双击的后续点击不能顺带确认下一张卡。
    return id && clickCount <= 1 ? { confirmed: true, value: id } : null
  }
  return request.nativeConfirmation ? { confirmed: index === 0 } : { value }
}

export function repeatedOptionKey(event: { key: string; repeat: boolean }): boolean {
  return event.repeat && (event.key === 'Enter' || event.key === ' ')
}

export function digitChoiceIndex(event: DigitKeyEvent, count: number): number | null {
  if (event.repeat || event.defaultPrevented || event.isComposing) return null
  if (event.ctrlKey || event.metaKey || event.altKey) return null
  if (!/^[1-9]$/.test(event.key)) return null
  const index = Number(event.key) - 1
  if (index >= count) return null
  if (isTextEntry(event.target)) return null
  return index
}
