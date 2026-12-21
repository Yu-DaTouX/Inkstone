const BLOCKING_SELECTOR = '[role="dialog"], [role="alertdialog"]'

type RectOf = (el: Element) => { width: number; height: number }

/**
 * 页面上是否有看得见的对话框挡着。保持挂载的浮层（如右栏 Sheet 的 keepMounted）关闭后仍留着
 * 隐藏的 [role=dialog] 节点，只按选择器判断会让引导永远不出现。
 */
export function hasVisibleBlocker(root: ParentNode, rectOf: RectOf = (el) => el.getBoundingClientRect()): boolean {
  for (const el of root.querySelectorAll(BLOCKING_SELECTOR)) {
    if (el.closest('[hidden], [aria-hidden="true"], [inert], [data-closed]')) continue
    const rect = rectOf(el)
    if (rect.width > 0 && rect.height > 0) return true
  }
  return false
}

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number }

export interface AnchorEnv {
  rectOf?: (el: Element) => Box
  hiddenOf?: (el: Element) => boolean
  viewport?: { width: number; height: number }
}

const cssHidden = (el: Element): boolean => {
  const style = getComputedStyle(el)
  return style.visibility !== 'visible' || style.display === 'none'
}

/**
 * 引导要对准的锚点是否看得见。非抽屉侧栏收起（含自动让位）时仍挂载，只是负外边距移出屏幕、
 * visibility:hidden 并 inert，矩形仍非零，只看尺寸会把气泡画到屏幕外。
 */
export function isAnchorVisible(el: Element | null, env: AnchorEnv = {}): boolean {
  if (!el || el.closest('[hidden], [aria-hidden="true"], [inert], [data-closed]')) return false
  if ((env.hiddenOf ?? cssHidden)(el)) return false
  const rect = (env.rectOf ?? ((node: Element) => node.getBoundingClientRect()))(el)
  const view = env.viewport ?? { width: window.innerWidth, height: window.innerHeight }
  return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.top >= 0 && rect.right <= view.width && rect.bottom <= view.height
}
