import { useEffect, type RefObject } from 'react'
import { freezeOffscreenProse } from './prose-freeze'
import { PANEL_SLIDE_FLAGS } from '../lib/panel-slide'

const TARGETS = '.v3-stream > :first-child, .v3-composer > :first-child, .v3-sessionbar'
const MIN_SHIFT = 8
const SCROLLERS = '.v3-stream'

// 目标元素内部的增删（流式正文、输入框内容、会话栏内部）不改变列的位置，跳过才不会在流式输出时反复强制重算样式和布局
export function structural(records: MutationRecord[]): boolean {
  return records.some((record) => {
    const target = record.target instanceof Element ? record.target : record.target.parentElement
    return !target?.parentElement?.closest(TARGETS)
  })
}

function shiftOf(el: HTMLElement): number {
  const value = getComputedStyle(el).translate
  return value && value !== 'none' ? Number.parseFloat(value) || 0 : 0
}

export function measureProbe(el: HTMLElement): HTMLElement | null {
  if (!el.parentElement?.classList.contains('v3-stream') || el.classList.contains('v3-stream-inner')) return el
  // 虚拟列表外层自身没有列边距，padding 在 .v3-stream-row 上；行未挂载时退回外层会记成 0 边距，
  // 导致首帧行出现时误算为整列右移、把消息流从最左边滑到中间。
  return el.querySelector<HTMLElement>('.v3-stream-row')
}

function layoutLeft(el: HTMLElement): number | null {
  const probe = measureProbe(el)
  if (!probe) return null
  const padding = Number.parseFloat(getComputedStyle(probe).paddingLeft) || 0
  return probe.getBoundingClientRect().left - shiftOf(el) + padding
}

function motion(): { duration: number; easing: string } | null {
  const root = document.documentElement
  if (root.dataset.reduceMotion === 'true' || matchMedia('(prefers-reduced-motion: reduce)').matches) return null
  if (root.matches('[data-window-resizing], [data-rp-dragging], [data-splitter-dragging]')) return null
  const style = getComputedStyle(root)
  const raw = style.getPropertyValue('--panel-dur').trim() || style.getPropertyValue('--dur-sheet').trim()
  const duration = raw.endsWith('ms') ? Number.parseFloat(raw) : raw.endsWith('s') ? Number.parseFloat(raw) * 1000 : Number.NaN
  if (!(duration > 0)) return null
  return { duration, easing: style.getPropertyValue('--ease-inout').trim() || 'ease-in-out' }
}

export function useColumnGlide(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const chat = ref.current
    if (!active || !chat) return undefined
    const last = new WeakMap<HTMLElement, number>()
    const lastView = new WeakMap<HTMLElement, string>()
    const running = new WeakMap<HTMLElement, Animation>()
    let idle = 0
    const record = (): void => {
      if (idle) return
      idle = requestIdleCallback(() => {
        idle = 0
        sync(false)
      }, { timeout: 500 })
    }
    const scrollers = new Set<HTMLElement>()
    const widths = new ResizeObserver(() => record())
    const watchScrollers = (): void => {
      for (const el of scrollers) {
        if (el.isConnected) continue
        widths.unobserve(el)
        scrollers.delete(el)
      }
      for (const el of chat.querySelectorAll<HTMLElement>(SCROLLERS)) {
        if (scrollers.has(el)) continue
        scrollers.add(el)
        widths.observe(el)
      }
    }
    const sync = (animate: boolean): void => {
      watchScrollers()
      const glide = animate ? motion() : null
      for (const el of chat.querySelectorAll<HTMLElement>(TARGETS)) {
        const now = layoutLeft(el)
        if (now === null) continue
        const before = last.get(el)
        const shift = shiftOf(el)
        last.set(el, now)
        if (el.parentElement?.classList.contains('v3-stream')) {
          const viewKey = el.closest<HTMLElement>('.v3-session')?.dataset.viewKey ?? ''
          const prevView = lastView.get(el)
          lastView.set(el, viewKey)
          if (prevView !== undefined && prevView !== viewKey) {
            running.get(el)?.cancel()
            continue
          }
        }
        if (!glide || before === undefined) continue
        const dx = before + shift - now
        if (Math.abs(dx) < MIN_SHIFT) continue
        if (el.classList.contains('v3-sessionbar') && el.hasAttribute('data-closing')) {
          running.get(el)?.cancel()
          continue
        }
        const keyframes = [{ translate: `${dx}px 0` }, { translate: '0 0' }]
        running.get(el)?.cancel()
        running.set(el, el.animate(keyframes, glide))
        const composer = el.parentElement
        if (composer?.classList.contains('v3-composer')) {
          const jump = composer.previousElementSibling?.querySelector<HTMLElement>('.v3-jump')
          if (jump) {
            running.get(jump)?.cancel()
            running.set(jump, jump.animate(keyframes, glide))
          }
        }
      }
    }
    sync(false)
    // 侧栏、右栏开合期间消息区宽度逐帧跟着栏变，列本身就在走，再补位移会和布局叠加；上一次量到的位置也已过时，属性变化同样不补
    const sliding = (): boolean => document.documentElement.dataset.sidebarSliding !== undefined || document.documentElement.dataset.rpSliding !== undefined
    // 滑动期间每帧记位置没有用，开合结束再记一次终点
    let stale = false
    const resize = new ResizeObserver(() => {
      if (sliding()) stale = true
      else sync(true)
    })
    resize.observe(chat)
    // 会话栏预留随 --bar-open 逐帧过渡，列本身就在走，不再补位移，只记下位置
    const PER_FRAME = new Set(['data-bar-reserve', 'data-sessionbar'])
    const attributes = new MutationObserver((records) => sync(!sliding() && records.some((record) => !PER_FRAME.has(record.attributeName ?? ''))))
    attributes.observe(chat, { attributes: true, attributeFilter: ['style', 'data-bar-reserve', 'data-sessionbar', 'data-outline', 'data-single'] })
    const children = new MutationObserver((records) => {
      if (structural(records)) record()
    })
    children.observe(chat, { childList: true, subtree: true })
    // 开合期间在根上挂标记，消息流据此让屏外段落跳过逐帧重排；中途反向时先取消再起新过渡，以仍在跑的过渡为准
    const root = document.documentElement
    const barRunning = (): boolean => chat.getAnimations().some((animation) => animation instanceof CSSTransition && animation.transitionProperty === '--bar-open' && animation.playState === 'running')
    const started = (event: TransitionEvent): void => {
      if (event.target === chat && event.propertyName === '--bar-open') root.dataset.barSliding = ''
    }
    // 会话栏预留是逐帧过渡，属性变化那一刻量到的还是起点；过渡结束再记一次终点，下次补位才从对的位置算
    const settled = (event: TransitionEvent): void => {
      if (event.target !== chat || event.propertyName !== '--bar-open') return
      if (!barRunning()) delete root.dataset.barSliding
      sync(false)
    }
    let thaw: (() => void) | null = null
    let freezeFrame = 0
    const moving = (): boolean => PANEL_SLIDE_FLAGS.some((flag) => root.hasAttribute(flag))
    const freeze = new MutationObserver(() => {
      if (moving()) {
        if (thaw || freezeFrame) return
        // 开合标记刚挂上时这一帧的样式和布局还没算，当场量高度会逼出一次同步排版；放到下一帧的动画回调里和这一帧的排版一起做
        freezeFrame = requestAnimationFrame(() => {
          freezeFrame = 0
          const stream = chat.querySelector<HTMLElement>('.v3-stream')
          if (moving() && stream) thaw = freezeOffscreenProse(stream)
        })
        return
      }
      cancelAnimationFrame(freezeFrame)
      freezeFrame = 0
      thaw?.()
      thaw = null
      if (stale) {
        stale = false
        sync(false)
      }
    })
    freeze.observe(root, { attributes: true, attributeFilter: PANEL_SLIDE_FLAGS })
    chat.addEventListener('transitionrun', started)
    chat.addEventListener('transitionend', settled)
    chat.addEventListener('transitioncancel', settled)
    return () => {
      chat.removeEventListener('transitionrun', started)
      chat.removeEventListener('transitionend', settled)
      chat.removeEventListener('transitioncancel', settled)
      delete root.dataset.barSliding
      freeze.disconnect()
      cancelAnimationFrame(freezeFrame)
      thaw?.()
      resize.disconnect()
      attributes.disconnect()
      children.disconnect()
      widths.disconnect()
      if (idle) cancelIdleCallback(idle)
    }
  }, [ref, active])
}
