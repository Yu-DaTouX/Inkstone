import { registerImageLimit } from './image-limit.js'
import { partInfo } from './image-split.js'

const LEGEND_EN = /\(Images are numbered in attachment order: [^\n]*\)/
const LEGEND_ZH = /（附图按添加顺序编号：[^\n]*）/

function detectImageMime(data) {
  if (typeof data !== 'string' || !data) return null
  let raw = data.trimStart()
  if (raw.startsWith('data:')) {
    const comma = raw.indexOf(',')
    if (comma < 0) return null
    raw = raw.slice(comma + 1)
  }
  const head = raw.slice(0, 64).replace(/[ \t\r\n]/g, '')
  const usable = Math.floor(head.length / 4) * 4
  if (usable < 4) return null
  const bytes = Buffer.from(head.slice(0, usable), 'base64')
  if (bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6) {
    const sig = bytes.toString('ascii', 0, 6)
    if (sig === 'GIF87a' || sig === 'GIF89a') return 'image/gif'
  }
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp'
  }
  return null
}

function fixImageMimeTypes(content) {
  if (!Array.isArray(content)) return null
  let changed = false
  const next = content.map((part) => {
    if (part?.type !== 'image' || typeof part.data !== 'string') return part
    const detected = detectImageMime(part.data)
    if (!detected || detected === part.mimeType) return part
    changed = true
    return { ...part, mimeType: detected }
  })
  return changed ? next : null
}

function messageText(content) {
  return content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n')
}

function labelImageContent(content) {
  if (!Array.isArray(content)) return null
  const numbered = (part) => part?.type === 'image' && !partInfo(part)
  const imageCount = content.filter(numbered).length
  if (imageCount === 0) return null
  const text = messageText(content)
  const english = LEGEND_EN.test(text)
  if (imageCount < 2 && !english && !LEGEND_ZH.test(text)) return null
  let n = 0
  const labeled = []
  for (const part of content) {
    if (numbered(part)) {
      n += 1
      labeled.push({ type: 'text', text: english ? `img${n}:` : `图${n}：` })
    }
    labeled.push(part)
  }
  return labeled
}

function labelImageMessages(messages) {
  if (!Array.isArray(messages)) return null
  let changed = false
  const next = messages.map((message) => {
    if (!message || !Array.isArray(message.content)) return message
    const fixed = fixImageMimeTypes(message.content)
    const base = fixed ?? message.content
    const labeled = message.role === 'user' ? labelImageContent(base) : null
    if (!fixed && !labeled) return message
    changed = true
    return { ...message, content: labeled ?? base }
  })
  return changed ? next : null
}

export default function imageLabelsExtension(pi) {
  registerImageLimit(pi)
  pi.on('context', (event) => {
    const messages = labelImageMessages(event?.messages)
    return messages ? { messages } : undefined
  })
}
