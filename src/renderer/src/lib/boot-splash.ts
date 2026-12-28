import { clamp } from '../../../shared/clamp'
import { bootMedia, mountBootMedia, readBootOptions } from './boot-media'
import { prefersReducedMotion, subscribeReducedMotion } from './reduced-motion'

const LIMIT_MS = 8000
const KEY = 'yan.boot.ms'
const MIN_MS = 360
const MAX_MS = 1600
// 页面就绪后留给片头收尾的时间上限；还没播完的部分用平滑加速补上，避免把绘制截断
const TAIL_MS = 200
const MIN_DRAW_MS = 240
const SNAP_FALLBACK_MS = 120
let done = false
let releaseMedia: (() => void) | undefined

const splashMs = (n: number): number => clamp(Math.round(n), MIN_MS, MAX_MS)

function readLast(): number {
  try {
    const n = Number(localStorage.getItem(KEY))
    return Number.isFinite(n) && n > 0 ? splashMs(n) : 0
  } catch {
    return 0
  }
}

const bootEl = (): HTMLElement | null => document.getElementById('boot')

// 设置页在开屏撤下后才挂载，保留同一份标记供预览使用。
const mark = bootEl()?.querySelector('.boot-mark')?.cloneNode(true)
export const cloneBootMark = (): Node | undefined => mark?.cloneNode(true)

const frameEl = (el: HTMLElement): Element | null => el.querySelector('.boot-frame')

function snapMs(el: HTMLElement): number {
  const n = parseFloat(getComputedStyle(el).getPropertyValue('--dur-snap'))
  return Number.isFinite(n) && n > 0 ? n : SNAP_FALLBACK_MS
}

function applyDrawTime(): void {
  const el = bootEl()
  const total = readLast()
  if (!el || !total) return
  // 片头（绘制 + 提示符 + 光标）对齐上一轮的就绪时间，绘制提前一个 snap 收笔
  el.style.setProperty('--boot-ms', clamp(total - snapMs(el), MIN_DRAW_MS, MAX_MS) + 'ms')
}

// 动画开始时刻与 performance.now() 同一时间原点，因此就绪时间要减去这段启动偏移
function animationStart(el: HTMLElement): number {
  const start = frameEl(el)?.getAnimations()[0]?.startTime
  return typeof start === 'number' && Number.isFinite(start) ? start : performance.now()
}

function finiteAnimations(el: HTMLElement): { anim: Animation; left: number }[] {
  const out: { anim: Animation; left: number }[] = []
  for (const anim of el.getAnimations({ subtree: true })) {
    const end = anim.effect?.getComputedTiming().endTime
    const now = anim.currentTime
    if (typeof end !== 'number' || !Number.isFinite(end) || typeof now !== 'number') continue
    out.push({ anim, left: Math.max(0, (end - now) / (anim.playbackRate || 1)) })
  }
  return out
}

export function dismissBootSplash(): void {
  if (done) return
  done = true
  performance.mark('yan:splash-dismiss')
  const el = bootEl()
  if (!el) return
  const custom = el.hasAttribute('data-boot-media')
  if (el.dataset.bootMedia === 'pending') releaseMedia?.()
  const animAt = animationStart(el)
  performance.measure('yan:splash-anim-start', { start: animAt })
  try {
    localStorage.setItem(KEY, String(splashMs(performance.now() - animAt)))
  } catch { }
  armDrawEndMark()
  let faded = false
  const fade = (): void => {
    if (faded) return
    faded = true
    // 收笔事件可能比最后一帧迟到；淡出时动画若已跑完，按此刻记收笔
    armDrawEndMark()
    performance.mark('yan:splash-fade')
    el.classList.add('out')
    const remove = (): void => {
      releaseMedia?.()
      releaseMedia = undefined
      el.remove()
    }
    el.addEventListener('animationend', (e) => { if (e.target === el) remove() })
    window.setTimeout(remove, 400)
  }
  if (custom || prefersReducedMotion()) {
    fade()
    return
  }
  const anims = finiteAnimations(el)
  const left = anims.reduce((max, a) => Math.max(max, a.left), 0)
  if (left <= 0) {
    fade()
    return
  }
  if (left > TAIL_MS) {
    // 还没播完的部分平滑加速（updatePlaybackRate 不跳帧），把收笔压到 TAIL 以内
    for (const { anim, left: remaining } of anims) {
      if (remaining <= TAIL_MS) continue
      const rate = remaining / TAIL_MS
      if (typeof anim.updatePlaybackRate === 'function') anim.updatePlaybackRate(rate)
      else anim.playbackRate = rate
    }
  }
  // 等片头真正收笔再淡出；线程被占住时事件会迟到，兜底定时器保证一定会撤
  const pending = anims.filter((a) => a.left > 0).map((a) => a.anim.finished.catch(() => undefined))
  const guard = window.setTimeout(fade, (left > TAIL_MS ? TAIL_MS : left) + 600)
  void Promise.all(pending).then(() => {
    window.clearTimeout(guard)
    fade()
  })
}

// 记录绘制收笔时刻，供 bootspeed 探针判断片头是否在淡出前播完；只记第一次
let drawEndMarked = false
function markDrawEnd(): void {
  if (drawEndMarked) return
  drawEndMarked = true
  performance.mark('yan:splash-draw-end')
}

function armDrawEndMark(): void {
  if (drawEndMarked) return
  const el = bootEl()
  const anim = el ? frameEl(el)?.getAnimations()[0] : null
  if (!anim) return
  if (anim.playState === 'finished') markDrawEnd()
  else anim.addEventListener('finish', markDrawEnd)
}

function startCustomSplash(): void {
  const el = bootEl()
  const options = readBootOptions()
  if (!el || !options.enabled) return
  // 读取期间不闪过默认图标；慢磁盘或解码失败时恢复描边，绝不阻塞主界面。
  el.dataset.bootMedia = 'pending'
  let dispose: (() => void) | undefined
  let unsubscribe: (() => void) | undefined
  const fallback = (): void => {
    clearTimeout(timer)
    unsubscribe?.()
    dispose?.()
    if (!done) delete el.dataset.bootMedia
    releaseMedia = undefined
  }
  const timer = window.setTimeout(fallback, 450)
  releaseMedia = fallback
  void bootMedia().then((media) => {
    if (done || !el.dataset.bootMedia) return
    if (!media) return fallback()
    const mount = (): void => {
      if (done) return
      dispose?.()
      dispose = mountBootMedia(el, media, options, prefersReducedMotion(), () => {
        if (done) return
        clearTimeout(timer)
        el.dataset.bootMedia = 'ready'
        performance.mark('yan:splash-media-ready')
      }, fallback)
    }
    mount()
    unsubscribe = subscribeReducedMotion(mount)
  }).catch(fallback)
}

startCustomSplash()
applyDrawTime()
requestAnimationFrame(armDrawEndMark)
window.setTimeout(dismissBootSplash, LIMIT_MS)
