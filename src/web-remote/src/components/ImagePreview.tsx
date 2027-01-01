import { useLayoutEffect, useRef, type PointerEvent, type ReactElement } from 'react'
import { CloseIcon } from './Icons'

type Point = { x: number; y: number }

function gesture(points: Map<number, Point>): Point & { span: number } {
  const [a, b = a] = points.values()
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(a.x - b.x, a.y - b.y) }
}

export function ImagePreview({ url, onClose }: { url: string; onClose: () => void }): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const points = useRef(new Map<number, Point>()).current
  const view = useRef({ x: 0, y: 0, scale: 1 })
  const tap = useRef<Point | null>(null)

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    const observer = new ResizeObserver(() => {
      view.current = { x: 0, y: 0, scale: 1 }
      if (image.current) image.current.style.transform = ''
    })
    observer.observe(el)
    return () => { observer.disconnect(); el.close() }
  }, [])

  const move = (event: PointerEvent<HTMLDialogElement>): void => {
    const img = image.current
    if (!img || !points.has(event.pointerId)) return
    const { clientX: x, clientY: y, currentTarget: el } = event
    if (tap.current && Math.hypot(x - tap.current.x, y - tap.current.y) > 6) tap.current = null
    const from = gesture(points)
    points.set(event.pointerId, { x, y })
    const to = gesture(points)
    const old = view.current
    const scale = Math.max(1, Math.min(6, old.scale * (from.span ? to.span / from.span : 1)))
    // 以双指中点下的图像像素为锚，抬起一指后可继续拖动。
    const offset = (axis: 'x' | 'y', viewport: number, length: number): number => {
      const bound = Math.max(0, (length * scale - viewport) / 2)
      const next = to[axis] - viewport / 2 - (from[axis] - viewport / 2 - old[axis]) * scale / old.scale
      return Math.max(-bound, Math.min(bound, next))
    }
    const dx = offset('x', el.clientWidth, img.offsetWidth)
    const dy = offset('y', el.clientHeight, img.offsetHeight)
    view.current = { x: dx, y: dy, scale }
    img.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`
  }

  return (
    <dialog ref={dialog} className="v3w-lightbox" aria-label="图片预览" onCancel={onClose}
      onPointerDown={event => {
        if (event.button !== 0 || (event.target as Element).closest('button')) return
        event.currentTarget.setPointerCapture(event.pointerId)
        const point = { x: event.clientX, y: event.clientY }
        tap.current = points.size ? null : point
        points.set(event.pointerId, point)
      }}
      onPointerMove={move}
      onPointerUp={event => {
        if (!points.delete(event.pointerId)) return
        if (tap.current && Math.hypot(event.clientX - tap.current.x, event.clientY - tap.current.y) <= 6) onClose()
        tap.current = null
      }}
      onLostPointerCapture={event => { if (points.delete(event.pointerId)) tap.current = null }}
    >
      <img ref={image} src={url} alt="预览图片" draggable={false} />
      <button type="button" className="rw-round" aria-label="关闭图片预览" onClick={onClose}><CloseIcon size={18} /></button>
    </dialog>
  )
}
