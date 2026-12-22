import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { mistShape, whirlShape } from '../ink-shapes'
import { createInkStage, inkCount, type InkStage } from '../ink-stage'

const RESIZE_MS = 120

/** 水墨：spinning 时绕着中心研墨，停下来化成远处一层薄雾 */
export function InkScene({ spinning }: { spinning: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const ink = useRef<InkStage | null>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)

  useLayoutEffect(() => {
    const box = host.current
    if (!box) return
    const canvas = document.createElement('canvas')
    box.append(canvas)
    const measure = (): void => setSize({ width: box.clientWidth, height: box.clientHeight })
    measure()
    ink.current = createInkStage(canvas, inkCount(box.clientWidth, box.clientHeight), () => undefined)
    let timer = 0
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(measure, RESIZE_MS)
    })
    observer.observe(box)
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      ink.current?.dispose()
      ink.current = null
      canvas.remove()
    }
  }, [])

  useEffect(() => {
    const stage = ink.current
    if (!stage || !size) return
    const { width, height } = size
    if (spinning) stage.morph(whirlShape(stage.count, { x: width * 0.2, y: height * 0.12, width: width * 0.6, height: height * 0.56 }), { spin: { x: width / 2, y: height * 0.4 } })
    else stage.morph(mistShape(stage.count, { x: 0, y: height * 0.5, width, height: height * 0.62 }), { from: { x: width / 2, y: height * 0.4 } })
  }, [spinning, size])

  return <div ref={host} className="recap-scene" aria-hidden="true" />
}
