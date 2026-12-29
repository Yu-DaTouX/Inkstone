import { createRequire } from 'node:module'
import { hasTransparentArea } from './image-alpha.js'

// 和 src/main/normalize.ts 的 isImagePart 对应：界面靠这个标记把切段收起来，只显示原图
const TAG = 'inkstone-part '
const TAG_AT = 24
const PART_HEIGHT = 1500
const OVERLAP = 100
const TAIL = 300
const MAX_PARTS = 6
/** 超过 MAX_PARTS 段时只给头尾各几段，其余由模型用 read 的 offset 自己取 */
const EDGE_PARTS = 2
const READ_PARTS = 4
const MIN_ASPECT = 2.5
const MIN_SCALE = 0.5
const PART_BYTES = 768 * 1024

let photon
function loadPhoton() {
  // pi 没有导出裁剪能力，直接用它随包的图像库
  photon ??= createRequire(process.argv[1])('@silvia-odwyer/photon-node')
  return photon
}

/** 只读文件头；认不出的格式返回 null */
export function imageSize(bytes) {
  if (bytes.length < 30) return null
  if (bytes.readUInt32BE(0) === 0x89504e47) return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  if (bytes.readUInt16BE(0) === 0xffd8) {
    for (let at = 2; at + 9 < bytes.length && bytes[at] === 0xff;) {
      const marker = bytes[at + 1]
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) }
      at += 2 + bytes.readUInt16BE(at + 2)
    }
    return null
  }
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP') return null
  const kind = bytes.toString('latin1', 12, 16)
  if (kind === 'VP8X') return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 }
  if (kind === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
  const bits = bytes.readUInt32LE(21)
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
}

export function isTall(size, maxHeight = 2000) {
  return !!size && size.height / size.width >= MIN_ASPECT && maxHeight / size.height < MIN_SCALE
}

function tagged(jpeg, text) {
  const body = Buffer.from(text, 'utf8')
  const head = Buffer.from([0xff, 0xfe, 0, 0])
  head.writeUInt16BE(body.length + 2, 2)
  // 放在 18 字节的 JFIF 段之后，JFIF 要求自己紧跟文件头
  return Buffer.concat([jpeg.subarray(0, 20), head, body, jpeg.subarray(20)])
}

export function partInfo(image) {
  if (image?.type !== 'image' || typeof image.data !== 'string') return null
  if (Buffer.from(image.data.slice(0, 64), 'base64').indexOf(TAG, 0, 'latin1') !== TAG_AT) return null
  const length = Buffer.from(image.data.slice(0, 32), 'base64').readUInt16BE(TAG_AT - 2) - 2
  const text = Buffer.from(image.data.slice(0, Math.ceil((TAG_AT + length) / 3) * 4), 'base64').toString('utf8', TAG_AT + TAG.length, TAG_AT + length)
  const match = /^(\d+)\/(\d+) (\d+)-(\d+)\/(\d+) (\d+)x(\d+);(.*)$/.exec(text)
  if (!match) return null
  const [index, count, top, bottom, height, width, shown] = match.slice(1, 8).map(Number)
  return { index, count, top, bottom, height, width, shown, path: match[8] }
}

const readHint = (path, offset) => path
  ? ` To see them, call read with path ${JSON.stringify(path)} and offset ${offset} (for a tall image, offset is a pixel row; each call returns up to ${READ_PARTS} parts).`
  : ''

export function partLabel({ index, count, top, bottom, height, width, shown, path }, before, overview = true) {
  const scale = shown < width ? `, scaled from ${width} to ${shown} px wide` : ''
  const end = before?.bottom ?? 0
  const repeat = end > top ? ` The top ${end - top} rows repeat the end of part ${index - 1}; count anything there once.` : ''
  const overlap = Math.round(OVERLAP * width / shown)
  const gap = before && end < top ? ` Rows ${end}-${top} are missing here and unreadable in the overview.${readHint(path, end - overlap)}` : ''
  const rest = index === count && bottom < height ? ` Rows ${bottom}-${height} follow below this part.${readHint(path, bottom - overlap)}` : ''
  return `[Part ${index}/${count} of ${overview ? 'the tall image above' : 'a tall image'}: rows ${top}-${bottom} of ${height}${scale}.${repeat}${gap}${rest}]`
}

function planSpans(height, step, overlap, tail, from) {
  const all = []
  const start = from === undefined ? 0 : Math.max(0, Math.min(Math.floor(from), height - step))
  for (let top = start; ;) {
    // 剩一小截就并进这一段，不单独占一张
    const bottom = height - top <= step + tail ? height : top + step
    all.push([top, bottom])
    if (bottom === height) break
    top = bottom - overlap
  }
  if (from !== undefined) return all.slice(0, READ_PARTS)
  if (all.length <= MAX_PARTS) return all
  const end = Array.from({ length: EDGE_PARTS }, (_, i) => height - i * (step - overlap)).reverse().map((bottom) => [bottom - step, bottom])
  return [...all.slice(0, EDGE_PARTS), ...end]
}

/** 太高的图缩进限制后字就糊了，按原宽从上到下切段；不需要切或切不了时返回空数组
 * @param {Uint8Array | Buffer} bytes
 * @param {{ maxHeight?: number, path?: string, from?: number }} [options]
 */
export function splitTallImage(bytes, { maxHeight, path = '', from } = {}) {
  const size = imageSize(bytes)
  if (!isTall(size, maxHeight) || hasTransparentArea(bytes)) return []
  const lib = loadPhoton()
  const image = lib.PhotonImage.new_from_byteslice(bytes)
  try {
    const { width, height } = size
    if (image.get_width() !== width || image.get_height() !== height) return []
    const shown = Math.min(width, PART_HEIGHT)
    const step = Math.round(PART_HEIGHT * width / shown)
    const overlap = Math.round(OVERLAP * width / shown)
    const tail = Math.round(TAIL * width / shown)
    const spans = planSpans(height, step, overlap, tail, from)
    return spans.map(([top, bottom], i) => {
      let part = lib.crop(image, 0, top, width, bottom)
      try {
        if (shown < width) {
          const small = lib.resize(part, shown, Math.round((bottom - top) * shown / width), lib.SamplingFilter.Lanczos3)
          part.free()
          part = small
        }
        let jpeg
        for (const quality of [85, 70, 55]) {
          jpeg = Buffer.from(part.get_bytes_jpeg(quality))
          if (jpeg.length <= PART_BYTES) break
        }
        return { type: 'image', mimeType: 'image/jpeg', data: tagged(jpeg, `${TAG}${i + 1}/${spans.length} ${top}-${bottom}/${height} ${width}x${shown};${path}`).toString('base64') }
      } finally {
        part.free()
      }
    })
  } finally {
    image.free()
  }
}

/** pi 缩图后写的坐标换算说明，格式见 pi 的 formatDimensionNote */
const isScaleNote = (line, { width, height }) => line.startsWith(`[Image: original ${width}x${height}, displayed at `)

/** 切段连续盖满整图时缩略图可以不发：第 1 段的位置 → 缩略图的位置。只盖住一部分时缩略图是唯一的全貌，不算在内 */
function coveredOverviews(content, labels) {
  const covered = new Map()
  labels.forEach((first, i) => {
    if (first?.index !== 1) return
    const run = labels.slice(i, i + first.count)
    const joined = run.every((label, n) => label?.index === n + 1 && label.top <= (run[n - 1]?.bottom ?? 0))
    if (!joined || run.length !== first.count || run.at(-1).bottom !== first.height) return
    // read 把说明放在缩略图前面，其他工具的图由 pi 把说明插在缩略图后面
    const noted = content[i - 1]?.type === 'text' && content[i - 1].text.split('\n').some((line) => isScaleNote(line, first))
    const at = noted ? i - 2 : i - 1
    if (content[at]?.type === 'image' && !labels[at]) covered.set(i, at)
  })
  return covered
}

/** 缩略图不发时，它的坐标换算说明会误导模型 */
function rewriteScaleNote(text, overviews) {
  return text.split('\n').map((line) => {
    const hit = overviews.find((label) => isScaleNote(line, label))
    return hit ? `[Image: original ${hit.width}x${hit.height}, shown below in ${hit.count} parts.]` : line
  }).join('\n')
}

/** 说明只在发请求时补，不写进会话，用户看到的消息和排队比对都不受影响 */
export function labelParts(messages) {
  if (!Array.isArray(messages)) return null
  let changed = false
  const next = messages.map((message) => {
    if (!Array.isArray(message?.content)) return message
    const labels = message.content.map(partInfo)
    if (!labels.some(Boolean)) return message
    changed = true
    const covered = message.role === 'toolResult' ? coveredOverviews(message.content, labels) : new Map()
    const dropped = new Set(covered.values())
    const overviews = [...covered.keys()].map((i) => labels[i])
    return {
      ...message,
      content: message.content.flatMap((part, i) => {
        if (dropped.has(i)) return []
        const label = labels[i]
        if (label) return [{ type: 'text', text: partLabel(label, label.index > 1 ? labels[i - 1] : undefined, !covered.has(i - label.index + 1)) }, part]
        if (overviews.length && part?.type === 'text') return [{ ...part, text: rewriteScaleNote(part.text, overviews) }]
        return [part]
      })
    }
  })
  return changed ? next : null
}
