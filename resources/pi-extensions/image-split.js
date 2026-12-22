import { createRequire } from 'node:module'
import { hasTransparentArea } from './image-alpha.js'

// 和 src/main/normalize.ts 的 isImagePart 对应：界面靠这个标记把切段收起来，只显示原图
const TAG = 'inkstone-part '
const TAG_AT = 24
const PART_HEIGHT = 1500
const OVERLAP = 100
const TAIL = 300
const MAX_PARTS = 6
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
  const body = Buffer.from(text, 'latin1')
  const head = Buffer.from([0xff, 0xfe, 0, 0])
  head.writeUInt16BE(body.length + 2, 2)
  // 放在 18 字节的 JFIF 段之后，JFIF 要求自己紧跟文件头
  return Buffer.concat([jpeg.subarray(0, 20), head, body, jpeg.subarray(20)])
}

export function partInfo(image) {
  if (image?.type !== 'image' || typeof image.data !== 'string') return null
  const head = Buffer.from(image.data.slice(0, 160), 'base64').toString('latin1')
  if (head.indexOf(TAG) !== TAG_AT) return null
  const match = /^(\d+)\/(\d+) (\d+)-(\d+)\/(\d+) (\d+)x(\d+);/.exec(head.slice(TAG_AT + TAG.length))
  if (!match) return null
  const [index, count, top, bottom, height, width, shown] = match.slice(1).map(Number)
  return { index, count, top, bottom, height, width, shown }
}

export function partLabel({ index, count, top, bottom, height, width, shown }) {
  const scale = shown < width ? `, scaled from ${width} to ${shown} px wide` : ''
  const repeat = index > 1 ? ` The top ${Math.round(OVERLAP * width / shown)} rows repeat the end of part ${index - 1}; count anything there once.` : ''
  const rest = index === count && bottom < height ? ` Rows ${bottom}-${height} are only in the overview, not in any part.` : ''
  return `[Part ${index}/${count} of the tall image above: rows ${top}-${bottom} of ${height}${scale}.${repeat}${rest}]`
}

/** 太高的图缩进限制后字就糊了，按原宽从上到下切段；不需要切或切不了时返回空数组 */
export function splitTallImage(bytes, maxHeight) {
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
    const spans = []
    for (let top = 0; spans.length < MAX_PARTS;) {
      // 剩一小截就并进这一段，不单独占一张
      const bottom = height - top <= step + tail ? height : top + step
      spans.push([top, bottom])
      if (bottom === height) break
      top = bottom - overlap
    }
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
        return { type: 'image', mimeType: 'image/jpeg', data: tagged(jpeg, `${TAG}${i + 1}/${spans.length} ${top}-${bottom}/${height} ${width}x${shown};`).toString('base64') }
      } finally {
        part.free()
      }
    })
  } finally {
    image.free()
  }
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
    return { ...message, content: message.content.flatMap((part, i) => labels[i] ? [{ type: 'text', text: partLabel(labels[i]) }, part] : [part]) }
  })
  return changed ? next : null
}
