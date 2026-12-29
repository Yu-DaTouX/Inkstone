export interface ClipboardImage {
  data: string
  mimeType: string
}

export const MESSAGE_CLIPBOARD_MARK = 'data-inkstone-message'
export const MESSAGE_CLIPBOARD_IMAGE = 'data-inkstone-image'
export const CLIPBOARD_IMAGE_MIME = /^image\/(png|jpeg|webp|gif)$/

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }

/** 序号跟着图片走：缺了一张，后面的「@图N」仍指向原来那张 */
export function messageClipboardHtml(text: string, images: readonly (ClipboardImage | null)[]): string {
  const body = text ? `<p>${text.replace(/[&<>"]/g, (c) => ESCAPES[c]).replace(/\r\n?|\n/g, '<br>')}</p>` : ''
  const pictures = images.map((image, i) => image
    ? `<p><img ${MESSAGE_CLIPBOARD_IMAGE}="${i + 1}" src="data:${image.mimeType};base64,${image.data}"></p>`
    : '').join('')
  return `<div ${MESSAGE_CLIPBOARD_MARK}="${images.length}">${body}${pictures}</div>`
}
