import { readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pick } from '../shared/ui-lang'
import { detectImageMimeFromBytes, resolveImageMime } from '../shared/image-mime'
import type { UIMessage, UIMessageImage } from '../shared/ui-message'
import { CapabilityCommandError } from './capability-server'

export interface SubagentImage { data: string; mimeType: string }

const MAX_SUBAGENT_IMAGES = 10
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_BYTES = 40 * 1024 * 1024
const SUPPORTED = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
// prev:图2 是再往前一条带图消息里的图2，prev2: 再往前两条
const SESSION_REF = /^@?(?:prev(\d{0,2})[:：]\s*)?(?:图|img)?\s*(\d{1,2})$/i

export const NO_IMAGE_INPUT_CODE = 'subagent_model_no_images'
export const noImageInputError = (model = ''): string => pick(`${model} 看不了图片，没有发出。去掉 images，把图里要紧的内容写进文字；或者问用户要不要换能看图的模型`, `${model} cannot view images, so nothing was sent. Drop images and describe what matters in text, or ask the user about switching to a model that can`)

type ImageMessage = Pick<UIMessage, 'role' | 'images' | 'timestamp' | 'text'>

export function parseSubagentImageRefs(value: unknown): string[] {
  if (value === undefined || value === null || value === '') return []
  const items = typeof value === 'string' ? value.split(/[,，]/) : Array.isArray(value) ? value : typeof value === 'number' ? [value] : null
  if (!items || items.some((item) => typeof item !== 'string' && typeof item !== 'number')) {
    throw new CapabilityCommandError('subagent_image_invalid', pick('images 写成数组，例如 ["图1","图3","docs/mock.png"]；命令行用 --images 图1,图3', 'images must be an array such as ["img1","img3","docs/mock.png"]; on the command line use --images img1,img3'))
  }
  const refs = [...new Set(items.map((item) => String(item).trim()).filter(Boolean))]
  if (refs.length > MAX_SUBAGENT_IMAGES) throw new CapabilityCommandError('subagent_image_invalid', pick(`一次最多附 ${MAX_SUBAGENT_IMAGES} 张图（收到 ${refs.length} 张），只附这个任务用得到的`, `At most ${MAX_SUBAGENT_IMAGES} images at once (got ${refs.length}); attach only the ones this task needs`))
  return refs
}

export const isSessionImageRef = (ref: string): boolean => SESSION_REF.test(ref)

async function storedImage(image: UIMessageImage, label: string): Promise<SubagentImage> {
  if (image.data) return { data: image.data, mimeType: resolveImageMime(image.mimeType, image.data) }
  try {
    const bytes = await readFile(fileURLToPath(image.url ?? ''))
    return { data: bytes.toString('base64'), mimeType: resolveImageMime(image.mimeType, bytes) }
  } catch {
    throw new CapabilityCommandError('subagent_image_missing', pick(`${label} 的原图文件已经不在了，让用户重新发一次`, `The file behind ${label} is gone; ask the user to send it again`))
  }
}

async function fileImage(path: string, given: string): Promise<SubagentImage> {
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) throw new CapabilityCommandError('subagent_image_missing', pick(`找不到图片：${given}（用户发的图写 图1、图2；文件写路径）`, `Image not found: ${given} (use img1, img2 for images the user sent, or a file path)`))
  if (info.size > MAX_IMAGE_BYTES) throw new CapabilityCommandError('subagent_image_invalid', pick(`图片超过 20 MB：${given}`, `Image exceeds 20 MB: ${given}`))
  const bytes = await readFile(path)
  const mimeType = detectImageMimeFromBytes(bytes)
  if (!mimeType || !SUPPORTED.has(mimeType)) throw new CapabilityCommandError('subagent_image_invalid', pick(`只能附 PNG、JPEG、GIF、WebP：${given}`, `Only PNG, JPEG, GIF and WebP can be attached: ${given}`))
  return { data: bytes.toString('base64'), mimeType }
}

/** before：工作流按启动那一刻算「最近一条带图消息」，跑到一半用户又发图也不串 */
export async function resolveSubagentImages(
  refs: readonly string[],
  source: { cwd: string; messages: readonly ImageMessage[] | undefined; before?: number }
): Promise<{ images: SubagentImage[]; labels: string[]; from?: string }> {
  const sent = (source.messages ?? []).filter((message) => message.role === 'user' && !!message.images?.length &&
    (source.before === undefined || message.timestamp === undefined || message.timestamp <= source.before))
  const images: SubagentImage[] = []
  const labels: string[] = []
  const used = new Set<string>()
  // 回执里带上取自哪条消息，主会话才看得出取错了
  const from = new Set<string>()
  for (const ref of refs) {
    const match = SESSION_REF.exec(ref)
    if (!match) {
      const path = resolve(source.cwd, ref)
      if (used.has(path)) continue
      used.add(path)
      images.push(await fileImage(path, ref))
      labels.push(basename(path))
      continue
    }
    if (!source.messages) throw new CapabilityCommandError('subagent_image_missing', pick(`派它的会话没有打开，取不到 ${ref}；改用图片文件的路径`, `The parent session is not open, so ${ref} cannot be read; use a file path instead`))
    const back = ref.toLowerCase().includes('prev') ? Number(match[1] || 1) : 0
    const number = Number(match[2])
    if (used.has(`${back}:${number}`)) continue
    used.add(`${back}:${number}`)
    const message = sent[sent.length - 1 - back]
    const label = `${back ? pick(`前${back}条的`, `prev${back}:`) : ''}${pick('图', 'img')}${number}`
    if (!message) throw new CapabilityCommandError('subagent_image_missing', back
      ? pick(`往前数没有第 ${back} 条带图的消息（本会话共 ${sent.length} 条）`, `There is no earlier message ${back} back with images (${sent.length} in this session)`)
      : pick('本会话里用户还没发过图；要附文件就写图片路径', 'The user has not sent any image in this session; give a file path to attach a file'))
    const image = message.images?.[number - 1]
    if (!image) throw new CapabilityCommandError('subagent_image_missing', pick(`没有 ${label}：那条消息只有 ${message.images?.length ?? 0} 张图；更早一条消息里的图写 prev:图1`, `There is no ${label}: that message has ${message.images?.length ?? 0} image(s); for an earlier message use prev:img1`))
    images.push(await storedImage(image, label))
    labels.push(label)
    const text = message.text.replace(/\s+/g, ' ').trim()
    from.add(text.length > 40 ? `${text.slice(0, 40)}…` : text || pick('（只有图片）', '(images only)'))
  }
  if (images.reduce((total, image) => total + image.data.length, 0) * 3 / 4 > MAX_TOTAL_BYTES) throw new CapabilityCommandError('subagent_image_invalid', pick('附图加起来超过 40 MB，少附几张', 'The attached images exceed 40 MB in total; attach fewer'))
  return { images, labels, ...(from.size ? { from: [...from].join(' / ') } : {}) }
}
