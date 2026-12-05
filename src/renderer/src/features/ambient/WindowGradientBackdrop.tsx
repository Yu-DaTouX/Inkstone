import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { prefersReducedMotion, subscribeReducedMotion } from '../../lib/reduced-motion'
import { cancelClockFrame, requestClockFrame } from '../../lib/frame-clock'
import { useWindowGradient } from './window-gradient'
import { createGradientRenderer, type GradientRenderer } from './window-gradient-gl'
import './window-gradient.css'

const IDLE_FRAME_MS = 100
const HIDDEN_RELEASE_MS = 10_000

export default function WindowGradientBackdrop(): JSX.Element {
  const params = useWindowGradient()
  const motion = !useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => true)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<GradientRenderer | null>(null)
  const redrawRef = useRef<() => void>(() => undefined)
  const [failed, setFailed] = useState(false)
  const [suspended, setSuspended] = useState(() => typeof document !== 'undefined' && document.visibilityState === 'hidden')
  const { from, to, spread, brightness, floor, trail, trailSize, trailStrength, trailLife } = params

  useEffect(() => {
    let timer = 0
    const sync = (): void => {
      window.clearTimeout(timer)
      if (document.visibilityState === 'hidden') {
        timer = window.setTimeout(() => setSuspended(true), HIDDEN_RELEASE_MS)
      } else {
        setSuspended(false)
      }
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || failed || suspended) return undefined
    let renderer: GradientRenderer | null = null
    try {
      renderer = createGradientRenderer(canvas)
    } catch {
      renderer = null
    }
    if (!renderer) {
      setFailed(true)
      return undefined
    }
    rendererRef.current = renderer
    renderer.resize()
    const lost = (event: Event): void => {
      event.preventDefault()
      setFailed(true)
    }
    canvas.addEventListener('webglcontextlost', lost)
    let pending = 0
    const observer = new ResizeObserver(() => {
      window.clearTimeout(pending)
      pending = window.setTimeout(() => {
        renderer?.resize()
        redrawRef.current()
      }, 80)
    })
    observer.observe(canvas)
    return () => {
      window.clearTimeout(pending)
      observer.disconnect()
      canvas.removeEventListener('webglcontextlost', lost)
      renderer?.dispose()
      rendererRef.current = null
    }
  }, [failed, suspended])

  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer) return undefined
    renderer.setParams({ from, to, spread, brightness, floor, trail: trail && motion, trailSize, trailStrength, trailLife })
    if (!motion) {
      redrawRef.current = () => rendererRef.current?.draw(0)
      redrawRef.current()
      return () => {
        redrawRef.current = () => undefined
      }
    }
    let raf = 0
    let lastDraw = 0
    const tick = (ms: number): void => {
      raf = requestClockFrame(tick)
      const now = ms / 1000
      if (renderer.trailAlive(now) || ms - lastDraw >= IDLE_FRAME_MS) {
        renderer.draw(now)
        lastDraw = ms
      }
    }
    const start = (): void => {
      if (!raf) raf = requestClockFrame(tick)
    }
    const stop = (): void => {
      if (raf) cancelClockFrame(raf)
      raf = 0
    }
    const apply = (): void => {
      if (document.visibilityState !== 'hidden' && document.hasFocus()) start()
      else stop()
    }
    const move = (event: PointerEvent): void => renderer.pointer(event.clientX, event.clientY)
    redrawRef.current = () => renderer.draw(performance.now() / 1000)
    redrawRef.current()
    apply()
    window.addEventListener('focus', apply)
    window.addEventListener('blur', apply)
    document.addEventListener('visibilitychange', apply)
    if (trail) window.addEventListener('pointermove', move, { passive: true })
    return () => {
      stop()
      redrawRef.current = () => undefined
      window.removeEventListener('focus', apply)
      window.removeEventListener('blur', apply)
      document.removeEventListener('visibilitychange', apply)
      window.removeEventListener('pointermove', move)
    }
  }, [from, to, spread, brightness, floor, trail, trailSize, trailStrength, trailLife, motion, failed, suspended])

  return createPortal(
    <div className="v3-window-gradient" aria-hidden data-fallback={failed ? '' : undefined} style={{ '--grad-a': from, '--grad-b': to } as CSSProperties} data-testid="v3-window-gradient">
      {failed || suspended ? null : <canvas ref={canvasRef} className="v3-window-gradient__canvas" />}
    </div>,
    document.body
  )
}
