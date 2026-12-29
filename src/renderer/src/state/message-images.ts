import type { UIMessageImage } from '../../../shared/ipc'
import { CLIPBOARD_IMAGE_MIME, MESSAGE_CLIPBOARD_IMAGE, MESSAGE_CLIPBOARD_MARK, type ClipboardImage } from '../../../shared/message-clipboard'
import { remapImageRefs } from '../features/composer/image-refs'
import { uiText } from '../i18n/ui-text'
import { queueImagesToAttachments } from './queue-images'
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES } from './slices/queue-recovery'
import { useStore } from './store'

export type MessageImages = (ClipboardImage | null)[]

/** 历史消息的图片只留附件地址，内容要读回来；读不到的留 null，位置不变 */
export function loadMessageImages(images: readonly UIMessageImage[]): Promise<MessageImages> {
  return Promise.all(images.map(async (image) => {
    if (image.data) return { data: image.data, mimeType: image.mimeType }
    const read = image.url ? await window.yan.attachments.read(image.url).catch(() => null) : null
    return read?.ok && read.data ? { data: read.data, mimeType: read.mimeType ?? image.mimeType } : null
  }))
}

export function parseMessageClipboard(html: string): MessageImages | null {
  if (!html.includes(MESSAGE_CLIPBOARD_MARK)) return null
  const root = new DOMParser().parseFromString(html, 'text/html').querySelector(`[${MESSAGE_CLIPBOARD_MARK}]`)
  const count = Number(root?.getAttribute(MESSAGE_CLIPBOARD_MARK))
  if (!root || !Number.isInteger(count) || count < 1 || count > 64) return null
  const images: (ClipboardImage | null)[] = Array.from({ length: count }, () => null)
  for (const img of root.querySelectorAll(`img[${MESSAGE_CLIPBOARD_IMAGE}]`)) {
    const n = Number(img.getAttribute(MESSAGE_CLIPBOARD_IMAGE))
    const src = img.getAttribute('src') ?? ''
    const comma = src.indexOf(',')
    const head = /^data:([a-z/]+);base64$/.exec(src.slice(0, comma))
    if (!head || !CLIPBOARD_IMAGE_MIME.test(head[1]) || !Number.isInteger(n) || n < 1 || n > count) continue
    images[n - 1] = { mimeType: head[1], data: src.slice(comma + 1) }
  }
  // 附件全丢时仍有编号和文字，不能把引用指向目标草稿原有的图片。
  return images.some(Boolean) || !root.querySelector('img') ? images : null
}

/** 把图片放进当前输入框，返回编号换算好的文字 */
export function attachMessageImages(images: MessageImages, text: string): string {
  const attached = (): string[] => useStore.getState().attachments.filter((item) => item.kind !== 'file').map((item) => item.data)
  const before = attached()
  const incoming = images.filter((image) => image !== null && !before.includes(image.data)) as ClipboardImage[]
  // addAttachments 按名字加大小去重，删图后剩下的附件仍保留旧序号。
  const names = new Set(useStore.getState().attachments.map((item) => item.name))
  let serial = before.length
  const fresh = queueImagesToAttachments(incoming, { maxCount: MAX_ATTACHMENTS, maxImageBytes: MAX_IMAGE_BYTES }, 'message')
    .map((item) => {
      let name: string
      do { name = `${uiText('state.message.imageName')} ${++serial}` } while (names.has(name))
      return { ...item, name }
    })
  if (fresh.length) useStore.getState().addAttachments(fresh)
  const after = attached()
  return remapImageRefs(text, (n) => {
    if (n < 1 || n > images.length) return n
    const image = images[n - 1]
    const at = image ? after.indexOf(image.data) : -1
    return at < 0 ? null : at + 1
  })
}
