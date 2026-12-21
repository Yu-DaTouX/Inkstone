// 网页版也用 ui-coss，这里不能引用 ui/ 的动效钩子：减少动效、动效暂停与时长直接读根节点
function flipMs(): number {
  if (typeof document === 'undefined') return 0
  const root = document.documentElement
  if (root.dataset.reduceMotion === 'true' || root.hasAttribute('data-motion-hold')) return 0
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return 0
  const raw = getComputedStyle(root).getPropertyValue('--dur-2').trim()
  const value = Number.parseFloat(raw)
  if (!Number.isFinite(value)) return 160
  return raw.endsWith('ms') ? value : raw.endsWith('s') ? value * 1000 : value
}

interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface IndicatorFlip {
  // 指示条换了位置或尺寸后（布局已更新、还没绘制）调用：从上一帧看到的位置和尺寸，用 transform 滑到新的布局，宽高本身一次到位。
  // resize 为 false 时只补位移（尺寸变化由别的状态决定，比如拖动中加粗的滑块）
  update(el: HTMLElement, options?: { resize?: boolean }): void
  // 首次放置、拖动中等不该补动画的变化：只记下当前位置
  place(el: HTMLElement): void
  dispose(): void
}

function boxOf(el: HTMLElement): Box | null {
  const parent = el.offsetParent instanceof HTMLElement ? el.offsetParent : el.parentElement
  if (!parent) return null
  const rect = el.getBoundingClientRect()
  const base = parent.getBoundingClientRect()
  const scale = parent.offsetWidth > 0 ? base.width / parent.offsetWidth : 1
  if (!(scale > 0) || rect.width <= 0 || rect.height <= 0) return null
  return {
    x: (rect.left - base.left) / scale + parent.scrollLeft,
    y: (rect.top - base.top) / scale + parent.scrollTop,
    w: rect.width / scale,
    h: rect.height / scale
  }
}

function lerp(a: Box, b: Box, t: number): Box {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, w: a.w + (b.w - a.w) * t, h: a.h + (b.h - a.h) * t }
}

const SAME_PX = 0.5

export function createIndicatorFlip(): IndicatorFlip {
  let shown: { from: Box; to: Box; animation: Animation } | null = null
  let last: Box | null = null

  const settle = (): Box | null => {
    if (!shown) return last
    const progress = shown.animation.playState === 'finished' ? 1 : (shown.animation.effect?.getComputedTiming().progress ?? 1)
    const current = lerp(shown.from, shown.to, typeof progress === 'number' ? progress : 1)
    shown.animation.cancel()
    shown = null
    return current
  }

  return {
    update(el, { resize = true } = {}) {
      const from = settle()
      const to = boxOf(el)
      last = to
      if (!from || !to) return
      const sx = resize ? from.w / to.w : 1
      const sy = resize ? from.h / to.h : 1
      const same = Math.abs(from.x - to.x) < SAME_PX && Math.abs(from.y - to.y) < SAME_PX && Math.abs(sx - 1) * to.w < SAME_PX && Math.abs(sy - 1) * to.h < SAME_PX
      const duration = flipMs()
      if (same || duration <= 0 || typeof el.animate !== 'function') return
      const start = `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(${sx}, ${sy})`
      const animation = el.animate(
        [
          { transformOrigin: '0 0', transform: start },
          { transformOrigin: '0 0', transform: 'none' }
        ],
        { duration, easing: 'linear' }
      )
      shown = { from, to, animation }
      animation.addEventListener('finish', () => {
        if (shown?.animation === animation) shown = null
      })
    },
    place(el) {
      settle()
      last = boxOf(el)
    },
    dispose() {
      shown?.animation.cancel()
      shown = null
      last = null
    }
  }
}
