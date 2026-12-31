import { useEffect, useState, type RefObject } from 'react'
import { useStore } from '../../state/store'
import { setPaneBrowserActive } from '../../state/slices/browser'
import { BrowserBoundsSync, type NativeBounds } from './bounds'
import { BrowserSurfaceClaim } from './ownership'
import { rectOf, findClipElement } from './layout'
import { BLOCKING_OVERLAY_SELECTOR, blocksSurface } from './overlay'
import { createOverlayBlockerLifecycle } from './overlay-lifecycle'
import { boxesOverlap } from '../../ui/toast-layout'

export const OVERLAY_TOKEN = 'browser-overlay'
const BOUNDS_SETTLE_MS = 80

const surfaceClaim = new BrowserSurfaceClaim()
// 默认值放在模块里：作为 effect 依赖时引用不变
export const browserSetBounds = (bounds: NativeBounds): Promise<void> => window.yan.browser.setBounds(bounds)
export const acquireBrowserOverlay = (): (() => void) => useStore.getState().acquireOverlayBlocker(OVERLAY_TOKEN)

/** 窄窗口的右侧浮层还没打开或正在滑动；网页是系统原生视图，跟不上滑动，要等停稳再摆放 */
function sheetMoving(el: Element): boolean {
  const sheet = el.closest('.ui-sheet--retained, .t3-rp-frame__float')
  return !!sheet && (!sheet.hasAttribute('data-open') || sheet.getAnimations().length > 0)
}

/** paneSession：分屏里那一格的会话，各开各的；没有就是整窗那一块，同一时间只归一个会话 */
export function useBrowserSurfaceActive(active: boolean, ownerKey: string, paneSession?: string): void {
  useEffect(() => {
    if (!active) return
    if (paneSession) {
      setPaneBrowserActive(paneSession, true)
      return () => setPaneBrowserActive(paneSession, false)
    }
    if (surfaceClaim.claim(ownerKey)) useStore.getState().setBrowserSurfaceActive(true)
    return () => {
      if (surfaceClaim.release(ownerKey)) useStore.getState().setBrowserSurfaceActive(false)
    }
  }, [active, ownerKey, paneSession])
}

/** setBounds：同样挂在主窗口上的其它原生视图（「控制其他电脑」面板）也用这套量法 */
export function useBrowserBoundsSync(
  active: boolean,
  viewportRef: RefObject<HTMLElement | null>,
  setBounds: (bounds: NativeBounds) => Promise<void> = browserSetBounds
): boolean {
  // 量过位置才算在视野里，否则浮层滑动时网页会先在旧位置闪一下
  const [inView, setInView] = useState(false)

  useEffect(() => {
    if (!active) {
      setInView(false)
      return
    }
    const el = viewportRef.current
    if (!el) return

    const sync = new BrowserBoundsSync({
      setBounds: (bounds) => {
        void setBounds(bounds).catch(() => {
        })
      }
    })
    const clip = findClipElement(el)
    let frame = 0
    let disposed = false

    const measure = (): void => {
      if (disposed) return
      if (sheetMoving(el)) {
        setInView(false)
        schedule()
        return
      }
      const bounds = sync.sync(rectOf(el), clip ? rectOf(clip) : null)
      const visible = bounds ? bounds.width > 0 && bounds.height > 0 : false
      setInView((prev) => (prev === visible ? prev : visible))
    }
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    const settle = (): void => {
      clearTimeout(settleTimer)
      settleTimer = setTimeout(measure, BOUNDS_SETTLE_MS)
    }
    const measureNow = (): void => {
      measure()
      settle()
    }
    const schedule = (): void => {
      if (disposed || frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    }

    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measureNow)
    observer?.observe(el)
    if (clip) observer?.observe(clip)
    observer?.observe(document.documentElement)
    window.addEventListener('scroll', schedule, true)
    window.addEventListener('transitionend', schedule, true)
    window.addEventListener('animationend', schedule, true)

    return () => {
      disposed = true
      if (frame) cancelAnimationFrame(frame)
      observer?.disconnect()
      clearTimeout(settleTimer)
      window.removeEventListener('scroll', schedule, true)
      window.removeEventListener('transitionend', schedule, true)
      window.removeEventListener('animationend', schedule, true)
      sync.reset()
    }
  }, [active, viewportRef, setBounds])

  return inView
}

function shownOverlays(): Element[] {
  return [...document.querySelectorAll(BLOCKING_OVERLAY_SELECTOR)].filter((el) => !el.closest('[aria-hidden="true"]') && el.getClientRects().length > 0)
}

export function useBrowserOverlayBlocker(
  enabled: boolean,
  surfaceRef?: RefObject<HTMLElement | null>,
  acquire: () => () => void = acquireBrowserOverlay
): void {
  useEffect(() => {
    if (!enabled) return

    const lifecycle = createOverlayBlockerLifecycle({
      hasOverlay: () => blocksSurface<Element>(shownOverlays(), surfaceRef?.current ?? null, (overlay, surface) => boxesOverlap(overlay.getBoundingClientRect(), surface.getBoundingClientRect())),
      acquire
    })

    const isRelevantNode = (node: Node): boolean =>
      node instanceof Element &&
      (node.matches(BLOCKING_OVERLAY_SELECTOR) || node.querySelector(BLOCKING_OVERLAY_SELECTOR) !== null)
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'attributes') {
          lifecycle.schedule()
          return
        }
        for (const node of mutation.addedNodes) {
          if (isRelevantNode(node)) {
            lifecycle.schedule()
            return
          }
        }
        for (const node of mutation.removedNodes) {
          if (isRelevantNode(node)) {
            lifecycle.schedule()
            return
          }
        }
      }
    })
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'data-open', 'data-entering', 'data-exiting', 'role', 'aria-modal', 'aria-hidden', 'hidden']
    })
    window.addEventListener('resize', lifecycle.schedule)
    lifecycle.evaluate()

    return () => {
      window.removeEventListener('resize', lifecycle.schedule)
      observer.disconnect()
      lifecycle.dispose()
    }
  }, [enabled, surfaceRef, acquire])
}
