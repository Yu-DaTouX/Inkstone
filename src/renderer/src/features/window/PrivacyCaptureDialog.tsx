import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { defineLabels } from '../../i18n/define-labels'
import { useI18n } from '../../i18n'
import { Button, CloseButton, Switch, showToast } from '../../ui'
import { Camera, Copy, Download, Undo2 } from '../../ui/icons'
import {
  activeRedactionBoxes,
  computeFramedCanvasLayout,
  detectSidebarRedactions,
  type CaptureBackdrop,
  type RedactionBox
} from '../../../../shared/privacy-capture'
import { usePrivacyCapture } from './privacy-capture-store'
import './privacy-capture.css'

const [zh, en] = defineLabels({
  title: ['隐私打码截图', 'Privacy Window Capture'],
  capturing: ['正在截取当前窗口…', 'Capturing window…'],
  redactSidebar: ['侧边栏标题打码', 'Blur sidebar titles'],
  backdrop: ['背景', 'Backdrop'],
  paper: ['暖纸', 'Paper'],
  ink: ['暗墨', 'Ink'],
  transparent: ['无边距', 'Raw'],
  dragHint: ['拖拽画面可新增打码区域，点击已有遮罩可移除', 'Drag on preview to redact areas; click a mask to remove'],
  retake: ['重拍', 'Retake'],
  undo: ['撤销打码', 'Undo mask'],
  copy: ['复制 PNG', 'Copy PNG'],
  save: ['保存 PNG…', 'Save PNG…'],
  copied: ['已复制打码截图', 'Redacted screenshot copied'],
  saved: ['已保存打码截图', 'Redacted screenshot saved'],
  failed: ['截图失败', 'Capture failed']
})

// data-private-text 由侧边栏组件标在标题、项目名等文字上，漏标由 test-privacy-capture 拦住
function collectSidebarRedactions(): RedactionBox[] {
  const items = Array.from(document.querySelectorAll<HTMLElement>('[data-private-text]'))
    .filter((el) => el.checkVisibility({ visibilityProperty: true }))
    .map((el) => {
      const clips: DOMRect[] = []
      for (let up = el.parentElement; up; up = up.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(up)
        if (overflowX !== 'visible' || overflowY !== 'visible') clips.push(up.getBoundingClientRect())
      }
      return { rect: el.getBoundingClientRect(), clips }
    })
  return detectSidebarRedactions(items, { width: window.innerWidth, height: window.innerHeight })
}

async function renderRedactedPng(
  sourceDataUrl: string,
  boxes: readonly RedactionBox[],
  backdrop: CaptureBackdrop
): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = reject
    el.src = sourceDataUrl
  })
  const layout = computeFramedCanvasLayout(img.naturalWidth, img.naturalHeight, {
    backdrop,
    padding: 36,
    radius: 16
  })
  const canvas = document.createElement('canvas')
  canvas.width = layout.canvasWidth
  canvas.height = layout.canvasHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')

  if (layout.backdropFill) {
    ctx.fillStyle = layout.backdropFill
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }

  ctx.save()
  if (layout.radius > 0) {
    const r = layout.radius
    const x = layout.imageX
    const y = layout.imageY
    const w = img.naturalWidth
    const h = img.naturalHeight
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.arcTo(x + w, y, x + w, y + h, r)
    ctx.arcTo(x + w, y + h, x, y + h, r)
    ctx.arcTo(x, y + h, x, y, r)
    ctx.arcTo(x, y, x + w, y, r)
    ctx.closePath()
    ctx.clip()
  }
  ctx.drawImage(img, layout.imageX, layout.imageY)

  for (const box of boxes) {
    // 向外取整再多盖 1 像素：边缘落在半个像素上会露出一线文字
    const bx = layout.imageX + Math.floor(box.x * img.naturalWidth) - 1
    const by = layout.imageY + Math.floor(box.y * img.naturalHeight) - 1
    const bw = layout.imageX + Math.ceil((box.x + box.width) * img.naturalWidth) + 1 - bx
    const bh = layout.imageY + Math.ceil((box.y + box.height) * img.naturalHeight) + 1 - by
    ctx.save()
    // 必须完全不透明：留一点透明度，拉高对比度就能认出底下的字
    ctx.fillStyle = backdrop === 'ink' ? 'rgb(32, 32, 36)' : 'rgb(130, 126, 120)'
    ctx.fillRect(bx, by, bw, bh)
    ctx.restore()
  }
  ctx.restore()
  return canvas.toDataURL('image/png')
}

export function PrivacyCaptureDialog(): ReactElement | null {
  const open = usePrivacyCapture((s) => s.open)
  const hide = usePrivacyCapture((s) => s.hide)
  const { lang } = useI18n()
  const text = lang === 'en-US' ? en : zh

  const [hiddenForShot, setHiddenForShot] = useState(false)
  const [shot, setShot] = useState<{ dataUrl: string; width: number; height: number } | null>(null)
  const [boxes, setBoxes] = useState<RedactionBox[]>([])
  const [redactSidebar, setRedactSidebar] = useState(true)
  const [backdrop, setBackdrop] = useState<CaptureBackdrop>('paper')
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)

  const takeShot = useCallback(async () => {
    setBusy(true)
    setHiddenForShot(true)
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    try {
      const sidebarBoxes = collectSidebarRedactions()
      const res = await window.yan.canvas.capture({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight })
      if (!res.ok) {
        showToast(text.failed, { tone: 'danger', description: res.error })
        hide()
        return
      }
      setShot({ dataUrl: `data:image/png;base64,${res.data}`, width: res.width, height: res.height })
      setBoxes(sidebarBoxes)
    } finally {
      setHiddenForShot(false)
      setBusy(false)
    }
  }, [hide, text.failed])

  useEffect(() => {
    if (!open) {
      setShot(null)
      setBoxes([])
      return
    }
    void takeShot()
  }, [open, takeShot])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        hide()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, hide])

  if (!open || hiddenForShot) return null

  const visibleBoxes = activeRedactionBoxes(boxes, redactSidebar)

  const toNorm = (e: PointerEvent<HTMLDivElement>): { x: number; y: number } | null => {
    const el = stageRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return null
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))
    }
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if ((e.target as HTMLElement).dataset.maskId) return
    const pt = toNorm(e)
    if (!pt) return
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y })
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    if (!drag) return
    const pt = toNorm(e)
    if (pt) setDrag((prev) => (prev ? { ...prev, x1: pt.x, y1: pt.y } : null))
  }

  const onPointerUp = (): void => {
    if (!drag) return
    const x = Math.min(drag.x0, drag.x1)
    const y = Math.min(drag.y0, drag.y1)
    const width = Math.abs(drag.x1 - drag.x0)
    const height = Math.abs(drag.y1 - drag.y0)
    setDrag(null)
    if (width >= 0.01 && height >= 0.01) {
      setBoxes((prev) => [...prev, { id: `m-${Date.now()}`, source: 'manual', x, y, width, height }])
    }
  }

  const removeBox = (id: string): void => setBoxes((prev) => prev.filter((item) => item.id !== id))
  const undoManual = (): void => {
    setBoxes((prev) => {
      const idx = prev.findLastIndex((item) => item.source === 'manual')
      return idx < 0 ? prev : prev.filter((_, i) => i !== idx)
    })
  }

  const copyPng = async (): Promise<void> => {
    if (!shot) return
    setBusy(true)
    try {
      const out = await renderRedactedPng(shot.dataUrl, visibleBoxes, backdrop)
      const res = await window.yan.copyImage(out)
      if (res.ok) showToast(text.copied, { tone: 'success' })
      else showToast(text.failed, { tone: 'danger', description: res.error })
    } catch {
      showToast(text.failed, { tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const savePng = async (): Promise<void> => {
    if (!shot) return
    setBusy(true)
    try {
      const out = await renderRedactedPng(shot.dataUrl, visibleBoxes, backdrop)
      const res = await window.yan.saveImage(out, 'inkstone-capture.png')
      if (res.ok && !res.canceled) showToast(text.saved, { tone: 'success' })
      else if (!res.ok) showToast(text.failed, { tone: 'danger', description: res.error })
    } finally {
      setBusy(false)
    }
  }

  const hasManual = boxes.some((b) => b.source === 'manual')

  return createPortal(
    <div className="privacy-capture-overlay" role="presentation" onClick={hide} data-testid="privacy-capture-dialog">
      <div className="privacy-capture-dialog" role="dialog" aria-modal="true" aria-label={text.title} onClick={(e) => e.stopPropagation()}>
        <header className="privacy-capture-head">
          <h2>{text.title}</h2>
          <div className="privacy-capture-controls">
            <label className="privacy-capture-toggle">
              <Switch isSelected={redactSidebar} onChange={setRedactSidebar} />
              <span>{text.redactSidebar}</span>
            </label>
            <div className="privacy-capture-backdrops" role="group" aria-label={text.backdrop}>
              {(['paper', 'ink', 'transparent'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className="privacy-capture-chip"
                  data-active={backdrop === kind ? 'true' : undefined}
                  onClick={() => setBackdrop(kind)}
                >
                  {text[kind]}
                </button>
              ))}
            </div>
            <CloseButton onPress={hide} />
          </div>
        </header>

        <div className="privacy-capture-body" data-backdrop={backdrop}>
          {shot ? (
            <div
              ref={stageRef}
              className="privacy-capture-stage"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
            >
              <img src={shot.dataUrl} alt="" draggable={false} />
              {visibleBoxes.map((box) => (
                <button
                  key={box.id}
                  type="button"
                  data-mask-id={box.id}
                  data-source={box.source}
                  className="privacy-capture-mask"
                  style={{
                    left: `${box.x * 100}%`,
                    top: `${box.y * 100}%`,
                    width: `${box.width * 100}%`,
                    height: `${box.height * 100}%`
                  }}
                  onClick={() => removeBox(box.id)}
                  aria-label="Remove mask"
                />
              ))}
              {drag ? (
                <div
                  className="privacy-capture-draft"
                  style={{
                    left: `${Math.min(drag.x0, drag.x1) * 100}%`,
                    top: `${Math.min(drag.y0, drag.y1) * 100}%`,
                    width: `${Math.abs(drag.x1 - drag.x0) * 100}%`,
                    height: `${Math.abs(drag.y1 - drag.y0) * 100}%`
                  }}
                />
              ) : null}
            </div>
          ) : (
            <p className="privacy-capture-empty">{text.capturing}</p>
          )}
        </div>

        <footer className="privacy-capture-foot">
          <span className="privacy-capture-hint">{text.dragHint}</span>
          <div className="privacy-capture-actions">
            <Button variant="ghost" size="sm" icon={<Camera />} isDisabled={busy} onPress={takeShot}>{text.retake}</Button>
            <Button variant="ghost" size="sm" icon={<Undo2 />} isDisabled={busy || !hasManual} onPress={undoManual}>{text.undo}</Button>
            <Button variant="secondary" size="sm" icon={<Copy />} isDisabled={busy || !shot} onPress={copyPng}>{text.copy}</Button>
            <Button variant="primary" size="sm" icon={<Download />} isDisabled={busy || !shot} onPress={savePng}>{text.save}</Button>
          </div>
        </footer>
      </div>
    </div>,
    document.body
  )
}
