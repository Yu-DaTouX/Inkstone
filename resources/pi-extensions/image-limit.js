import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { hasTransparentArea } from './image-alpha.js'
import { imageSize, isTall, labelParts, partInfo, splitTallImage } from './image-split.js'
import { loadPiCore, modelSeesImages } from './pi-core.js'

// 按 base64 后的字节算，和 pi 的 maxBytes 同口径
export const IMAGE_MAX_BYTES = 1024 * 1024
const PI_DEFAULT_MAX_BYTES = 4.5 * 1024 * 1024

const resizeOf = (ctx) => ctx?.model?.inputLimits?.images?.resize

async function autoResize(ctx) {
  const { SettingsManager } = await loadPiCore()
  return SettingsManager.create(ctx.cwd).getImageAutoResize()
}

/**
 * 图片每次请求都会重发，而服务商限制整个请求的字节数，pi 只按 token 压缩上下文。
 * 在图片进历史之前压到 1 MiB 以内；只降编码质量，要缩尺寸才放得下的留给 pi 按它的上限处理。
 */
export async function compactImage(image) {
  if (image.mimeType === 'image/gif') return image
  try {
    const bytes = Buffer.from(image.data, 'base64')
    if (hasTransparentArea(bytes)) return image
    const { resizeImage } = await loadPiCore()
    const next = await resizeImage(bytes, image.mimeType, { maxBytes: IMAGE_MAX_BYTES })
    if (!next || next.width !== next.originalWidth || next.height !== next.originalHeight) return image
    return { ...image, data: next.data, mimeType: next.mimeType }
  } catch {
    return image
  }
}

const isImage = (part) => part?.type === 'image' && typeof part.data === 'string' && !!part.data
const isLarge = (part) => part.data.length >= IMAGE_MAX_BYTES

function headSize(part) {
  // JPEG 的尺寸可能排在很长的 EXIF 后面
  try { return imageSize(Buffer.from(part.data.slice(0, 256 * 1024), 'base64')) } catch { return null }
}

function split(bytes, ctx) {
  try { return splitTallImage(bytes, resizeOf(ctx)?.maxHeight) } catch { return [] }
}

async function fitImages(parts, ctx) {
  if (!Array.isArray(parts)) return null
  const current = resizeOf(ctx)?.maxBytes
  // models.json 里自己定过上限的听用户的
  const compact = current === undefined || current === PI_DEFAULT_MAX_BYTES
  const tall = (part) => modelSeesImages(ctx?.model) && isTall(headSize(part), resizeOf(ctx)?.maxHeight)
  const todo = parts.map((part) => isImage(part) && !partInfo(part) ? { compact: compact && isLarge(part), split: tall(part) } : null)
  if (!todo.some((item) => item?.compact || item?.split) || !await autoResize(ctx)) return null
  const next = []
  for (const [i, part] of parts.entries()) {
    next.push(todo[i]?.compact ? await compactImage(part) : part)
    if (todo[i]?.split) next.push(...split(Buffer.from(part.data, 'base64'), ctx))
  }
  return next.length > parts.length || next.some((part, i) => part !== parts[i]) ? next : null
}

/** read 交出来的图已经缩过，要回到原文件切 */
async function readParts(event, ctx) {
  const path = event.input?.path
  if (event.toolName !== 'read' || typeof path !== 'string' || !modelSeesImages(ctx?.model)) return []
  const note = event.content?.map((part) => part.type === 'text' ? /\[Image: original (\d+)x(\d+), displayed at/.exec(part.text) : null).find(Boolean)
  const size = note && { width: Number(note[1]), height: Number(note[2]) }
  if (!isTall(size, resizeOf(ctx)?.maxHeight)) return []
  try {
    const bytes = await readFile(resolve(ctx.cwd, path.replace(/^~(?=[\\/])/, homedir())))
    const actual = imageSize(bytes)
    return actual?.width === size.width && actual.height === size.height ? split(bytes, ctx) : []
  } catch {
    return []
  }
}

export function registerImageLimit(pi) {
  pi.on('context', (event) => {
    const messages = labelParts(event.messages)
    return messages ? { messages } : undefined
  })
  pi.on('input', async (event, ctx) => {
    const images = await fitImages(event.images, ctx)
    return images ? { action: 'transform', text: event.text, images } : undefined
  })
  pi.on('tool_result', async (event, ctx) => {
    // 脚本里调用的工具，图片先交给脚本；真正发给模型的那次由外层结果再过一遍
    if (event.parentToolCallId) return undefined
    const fitted = await fitImages(event.content, ctx)
    const extra = await readParts(event, ctx)
    if (!fitted && !extra.length) return undefined
    const content = [...(fitted ?? event.content), ...extra]
    const structured = event.structuredContent
    if (structured === undefined) return { content }
    const first = event.content.findIndex((part) => part.type === 'image')
    const same = first >= 0 && event.content[first].data === structured?.data
    return { content, structuredContent: same ? { ...structured, data: content[first].data, mimeType: content[first].mimeType } : structured }
  })
}
