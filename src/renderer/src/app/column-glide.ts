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

interface Span {
  left: number
  right: number
}

// 列内容所占的横向范围（去掉正在补的位移）：消息行取去掉左右留白后的内容区，输入框和会话栏取自身
function columnSpan(el: HTMLElement): Span {
  const shift = shiftOf(el)
  const row = el.parentElement?.classList.contains('v3-composer') || el.classList.contains('v3-sessionbar') ? null : el.querySelector<HTMLElement>('.v3-stream-row')
  const rect = (row ?? el).getBoundingClientRect()
  if (!row) return { left: rect.left - shift, right: rect.right - shift }
  const style = getComputedStyle(row)
  return { left: rect.left - shift + (Number.parseFloat(style.paddingLeft) || 0), right: rect.right - shift - (Number.parseFloat(style.paddingRight) || 0) }
}

// 列能露出来的范围：消息列以滚动容器可见宽度为界，输入框和会话栏以聊天区为界
function viewSpan(el: HTMLElement, chat: HTMLElement): Span {
  const box = el.closest<HTMLElement>('.v3-stream') ?? chat
  const rect = box.getBoundingClientRect()
  return { left: rect.left, right: rect.left + (box.clientWidth || rect.width) }
}

// 只补纯平移：列宽没变，且从起点滑到终点的每一帧都在可见范围内（不裁切、不压到让位的面板上）；否则直接到新位置
export function glideAllowed(before: Span, now: Span, view: Span, dx: number): boolean {
  if (Math.abs(before.right - before.left - (now.right - now.left)) > 1) return false
  return now.left + Math.min(0, dx) >= view.left - 1 && now.right + Math.max(0, dx) <= view.right + 1
}

function motion(): { duration: number; easing: string } | null {
  const root = document.documentElement
  if (root.dataset.reduceMotion === 'true' || matchMedia('(prefers-reduced-motion: reduce)').matches) return null
  if (root.matches('[data-window-resizing], [data-rp-dragging], [data-splitter-dragging]')) return null
  const style = getComputedStyle(root)
  const raw = style.getPropertyValue('--panel-dur').trim() || style.getPropertyValue('--dur-2').trim()
  const duration = raw.endsWith('ms') ? Number.parseFloat(raw) : raw.endsWith('s') ? Number.parseFloat(raw) * 1000 : Number.NaN
  if (!(duration > 0)) return null
  return { duration, easing: 'linear' }
}

export function useColumnGlide(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const chat = ref.current
    if (!active || !chat) return undefined
    const last = new WeakMap<HTMLElement, Span>()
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
        const before = last.get(el)
        const shift = shiftOf(el)
        const now = columnSpan(el)
        last.set(el, now)
        if (!animate || before === undefined) continue
        const composer = el.parentElement?.classList.contains('v3-composer') ? el.parentElement : null
        const jump = composer?.previousElementSibling?.querySelector<HTMLElement>('.v3-jump') ?? null
        const settle = (): void => {
          running.get(el)?.cancel()
          if (jump) running.get(jump)?.cancel()
        }
        // 位置又变了但这次不补（减少动效、拖动中、位移太小）：旧的补位也不再对，一并取消，直接停在新位置
        const dx = before.left + shift - now.left
        if (!glide || Math.abs(dx) < MIN_SHIFT) {
          settle()
          continue
        }
        if ((el.classList.contains('v3-sessionbar') && el.hasAttribute('data-closing')) || !glideAllowed(before, now, viewSpan(el, chat), dx)) {
          settle()
          continue
        }
        const keyframes = [{ translate: `${dx}px 0` }, { translate: '0 0' }]
        settle()
        running.set(el, el.animate(keyframes, glide))
        if (jump) running.set(jump, jump.animate(keyframes, glide))
      }
    }
    sync(false)
    // 侧栏、右栏让位一次到位，消息区宽度只变一次；列宽不变的纯平移由这里补一次位移
    const resize = new ResizeObserver(() => sync(true))
    resize.observe(chat)
    // 会话栏预留随 --bar-open 逐帧过渡，列本身就在走，不再补位移，只记下位置
    const PER_FRAME = new Set(['data-bar-reserve', 'data-sessionbar'])
    const attributes = new MutationObserver((records) => sync(records.some((record) => !PER_FRAME.has(record.attributeName ?? ''))))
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
