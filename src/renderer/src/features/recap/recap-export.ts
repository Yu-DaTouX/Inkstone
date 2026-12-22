import { showToast } from '../../ui'
import type { RecapText } from './recap-text'

async function capture(element: HTMLElement): Promise<string> {
  const box = element.getBoundingClientRect()
  // 主进程按界面缩放再取整一次，往里收一像素才不会带进背后的墨点
  const x = Math.ceil(box.left) + 1
  const y = Math.ceil(box.top) + 1
  const result = await window.yan.canvas.capture({ x, y, width: Math.floor(box.right) - 1 - x, height: Math.floor(box.bottom) - 1 - y })
  if (!result.ok) throw new Error(result.error)
  return result.data
}

export async function exportPoster(element: HTMLElement, kind: 'copy' | 'save', year: number, text: RecapText): Promise<void> {
  try {
    const data = await capture(element)
    if (kind === 'copy') {
      const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0))
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })])
      showToast(text.copied, { tone: 'success' })
      return
    }
    const saved = await window.yan.saveImage(`data:image/png;base64,${data}`, `inkstone-${year}.png`)
    if (!saved.ok) throw new Error(saved.error)
    if (!saved.canceled) showToast(text.saved, { tone: 'success' })
  } catch (error) {
    showToast(text.imageFailed, { tone: 'danger', description: error instanceof Error ? error.message : String(error) })
  }
}
