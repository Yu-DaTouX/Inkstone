import { keyYieldsToModal } from '../../lib/modalLayer'
import { pageKeyDirection } from './scroll-follow'
import type { StreamFloorController } from './stream-floor'

function scrollsItself(element: Element): boolean {
  return element.scrollHeight > element.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(element).overflowY)
}

function insideScroller(node: Element | null): boolean {
  for (let current = node; current && current !== document.body; current = current.parentElement) {
    if (scrollsItself(current)) return true
  }
  return false
}

/** 光标在输入框或没有焦点时，PageUp / PageDown 翻消息流；草稿长到自己能滚时仍归输入框。 */
export function attachPageKeys(getHost: () => HTMLElement | null, floor: Pick<StreamFloorController, 'pageBy'>): () => void {
  // 没有焦点时浏览器会翻最近点过的滚动区（文件列表、设置页等），那时不抢
  let pressed: Element | null = null
  const onPointerDown = (event: PointerEvent): void => {
    pressed = event.target instanceof Element ? event.target : null
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    const direction = pageKeyDirection(event)
    const host = getHost()
    if (!direction || !host || host.clientHeight <= 0 || event.defaultPrevented || keyYieldsToModal(host, event.target)) return
    const target = event.target instanceof Element ? event.target : null
    const editor = target?.closest('.composer-v3 .composer-text')
    if (editor ? scrollsItself(editor) : target !== document.body || (pressed?.isConnected && insideScroller(pressed))) return
    const covered = Number.parseFloat(getComputedStyle(host).getPropertyValue('--composer-h')) || 0
    event.preventDefault()
    floor.pageBy(direction, covered)
  }
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('keydown', onKeyDown)
  return () => {
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('keydown', onKeyDown)
  }
}
