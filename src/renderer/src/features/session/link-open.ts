import type { MouseEvent } from 'react'
import { useStore } from '../../state/store'
import { linkClicks } from './link-clicks'

export function linksOpenExternally(): boolean {
  return useStore.getState().settings?.linkOpenTarget === 'external'
}

/** 单击：按设置打开（默认内置浏览器）。默认设置下要等双击窗口过去，双击就不会先在内置浏览器打开。 */
export function clickUrl(event: MouseEvent, url: string): void {
  event.preventDefault()
  event.stopPropagation()
  linkClicks.click(event.detail, () => void useStore.getState().openLink(url), linksOpenExternally())
}

/** 双击：用系统浏览器打开；设置成系统浏览器时单击已经打开过，这里不再开第二次。 */
export function doubleClickUrl(event: MouseEvent, url: string): void {
  event.preventDefault()
  event.stopPropagation()
  linkClicks.doubleClick(() => {
    if (!linksOpenExternally()) void window.yan.browser.openExternal(url)
  })
}
