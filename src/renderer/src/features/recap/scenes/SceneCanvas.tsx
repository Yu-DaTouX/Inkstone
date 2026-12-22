import { useEffect, useRef, useState, type ReactNode } from 'react'
import { prefersReducedMotion, subscribeReducedMotion } from '../../../lib/reduced-motion'
import type { Scene, SceneFactory } from './gl-kit'

const MAX_DPR = 1.75
const MIN_SCALE = 0.45
const SLOW_FRAME_MS = 24
const SAMPLE_FRAMES = 30
// 减少动态时直接画入场动画结束后的样子
const SETTLED_S = 12

interface SceneCanvasProps {
  create: SceneFactory
  /** 正在被下一页盖住，停在当前这一帧 */
  frozen: boolean
  /** 显卡画不了时直接写出来的字 */
  fallback: ReactNode
}

export function SceneCanvas({ create, frozen, fallback }: SceneCanvasProps) {
  const host = useRef<HTMLDivElement>(null)
  const held = useRef(frozen)
  const wake = useRef<() => void>(() => undefined)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    held.current = frozen
    wake.current()
  }, [frozen])

  useEffect(() => {
    const box = host.current
    if (!box) return
    // 上下文释放后同一张画布不能再用，所以每次都新建
    const canvas = document.createElement('canvas')
    box.append(canvas)
    let scene: Scene | null = null
    try {
      scene = create(canvas)
    } catch (error) {
      console.warn('[recap] scene failed', error)
    }
    if (!scene) {
      canvas.remove()
      setFailed(true)
      return
    }
    const active = scene
    const pointer = { x: 0, y: 0, toX: 0, toY: 0 }
    let scale = Math.min(MAX_DPR, window.devicePixelRatio || 1)
    let still = prefersReducedMotion()
    let time = 0
    let last = 0
    let frame = 0
    let slow = 0
    let sampled = 0

    const resize = (): void => {
      canvas.width = Math.max(1, Math.round(box.clientWidth * scale))
      canvas.height = Math.max(1, Math.round(box.clientHeight * scale))
      active.resize(canvas.width, canvas.height)
    }
    const paint = (at: number): void => active.draw({ time: at, width: canvas.width, height: canvas.height, pointer })
    const tick = (now: number): void => {
      frame = 0
      const elapsed = last ? now - last : 16
      last = now
      time += Math.min(0.05, elapsed / 1000)
      const follow = Math.min(1, elapsed * 0.004)
      pointer.x += (pointer.toX - pointer.x) * follow
      pointer.y += (pointer.toY - pointer.y) * follow
      paint(time)
      // 跟不上时降低清晰度，不掉帧
      if (elapsed < 400) {
        slow += elapsed
        if (++sampled === SAMPLE_FRAMES) {
          if (slow / SAMPLE_FRAMES > SLOW_FRAME_MS && scale > MIN_SCALE) {
            scale = Math.max(MIN_SCALE, scale * 0.72)
            resize()
          }
          slow = sampled = 0
        }
      }
      schedule()
    }
    const schedule = (): void => {
      if (!frame && !still && !held.current && !document.hidden) frame = requestAnimationFrame(tick)
    }
    const redraw = (): void => {
      last = 0
      if (still) requestAnimationFrame(() => paint(SETTLED_S))
      else schedule()
    }
    const onPointer = (event: PointerEvent): void => {
      pointer.toX = (event.clientX / window.innerWidth) * 2 - 1
      pointer.toY = (event.clientY / window.innerHeight) * 2 - 1
    }
    const unsubscribe = subscribeReducedMotion(() => {
      still = prefersReducedMotion()
      redraw()
    })
    const sizes = new ResizeObserver(() => {
      resize()
      if (still || held.current) requestAnimationFrame(() => paint(still ? SETTLED_S : time))
    })
    wake.current = redraw
    resize()
    sizes.observe(box)
    window.addEventListener('pointermove', onPointer)
    document.addEventListener('visibilitychange', redraw)
    redraw()
    return () => {
      wake.current = () => undefined
      still = true
      cancelAnimationFrame(frame)
      sizes.disconnect()
      unsubscribe()
      window.removeEventListener('pointermove', onPointer)
      document.removeEventListener('visibilitychange', redraw)
      active.dispose()
      canvas.remove()
    }
  }, [create])

  return <div ref={host} className="recap-scene" aria-hidden="true">{failed ? <p className="recap-plain">{fallback}</p> : null}</div>
}
