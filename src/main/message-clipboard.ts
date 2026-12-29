import { clipboard, ClipboardItem, nativeImage } from 'electron'
import { readFile } from 'node:fs/promises'
import { resolveImageMime } from '../shared/image-mime'
import { CLIPBOARD_IMAGE_MIME, messageClipboardHtml, type ClipboardImage } from '../shared/message-clipboard'
import { managedAttachment } from './attachment-file'

const MAX_IMAGES = 64

async function loadImage(raw: unknown): Promise<ClipboardImage | null> {
  const image = (raw ?? {}) as { data?: unknown; mimeType?: unknown; url?: unknown }
  let data = typeof image.data === 'string' ? image.data : ''
  let mimeType = typeof image.mimeType === 'string' ? image.mimeType : ''
  if (!data) {
    const file = await managedAttachment(image.url)
    if (!file) return null
    try { data = (await readFile(file.path)).toString('base64') } catch { return null }
    mimeType = file.mimeType
  }
  mimeType = resolveImageMime(mimeType, data)
  return CLIPBOARD_IMAGE_MIME.test(mimeType) && /^[A-Za-z0-9+/]/.test(data) && !/["<>]/.test(data) ? { data, mimeType } : null
}

export async function copyMessage(text: unknown, images: unknown): Promise<{ ok: boolean; error?: string }> {
  if (typeof text !== 'string' || !Array.isArray(images) || images.length > MAX_IMAGES) return { ok: false, error: 'message:invalid' }
  const loaded = await Promise.all(images.map(loadImage))
  const first = loaded.find((image) => image !== null)
  if (!text && !first) return { ok: false, error: 'image:missing' }
  const items: Record<string, string | Blob> = {}
  if (text) items['text/plain'] = text
  if (loaded.length) items['text/html'] = messageClipboardHtml(text, loaded)
  // 有文字时不放位图：不少聊天软件见到位图就只贴图，文字反而没了
  if (first && !text) {
    const png = nativeImage.createFromBuffer(Buffer.from(first.data, 'base64')).toPNG()
    if (png.length) items['image/png'] = new Blob([new Uint8Array(png)], { type: 'image/png' })
  }
  await clipboard.write([new ClipboardItem(items)])
  return { ok: true }
}
