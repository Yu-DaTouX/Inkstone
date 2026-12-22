import { inflateSync } from 'node:zlib'

const INVISIBLE_ALPHA = 64
const INVISIBLE_SHARE = 0.005

/** 8 位 RGBA PNG 里几乎看不见的像素占比；过滤器按通道独立，只还原 alpha 就够 */
function invisibleShare(idat, width, height) {
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * 4 + 1
  let above = new Uint8Array(width)
  let invisible = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[y * stride]
    const row = new Uint8Array(width)
    for (let x = 0; x < width; x++) {
      const a = x ? row[x - 1] : 0
      const b = above[x]
      const c = x ? above[x - 1] : 0
      let predicted = 0
      if (filter === 1) predicted = a
      else if (filter === 2) predicted = b
      else if (filter === 3) predicted = (a + b) >> 1
      else if (filter === 4) {
        const pa = Math.abs(b - c)
        const pb = Math.abs(a - c)
        const pc = Math.abs(a + b - 2 * c)
        predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      row[x] = raw[y * stride + 1 + x * 4 + 3] + predicted
      if (row[x] < INVISIBLE_ALPHA) invisible++
    }
    above = row
  }
  return invisible / (width * height)
}

/** 转 JPEG 会丢掉 alpha，透明处露出底下的颜色（多半是黑）。圆角和半透明窗口材质不算 */
export function hasTransparentArea(bytes) {
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    const kind = bytes.toString('latin1', 12, 16)
    return kind === 'VP8X' ? (bytes[20] & 0x10) !== 0 : kind === 'VP8L' && (bytes[24] & 0x10) !== 0
  }
  if (bytes.length < 33 || bytes.readUInt32BE(0) !== 0x89504e47) return false
  const idat = []
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(at)
    const type = bytes.toString('latin1', at + 4, at + 8)
    if (type === 'tRNS') return true
    if (type === 'IDAT') idat.push(bytes.subarray(at + 8, at + 8 + length))
    at += length + 12
  }
  const [depth, color, , , interlace] = bytes.subarray(24, 29)
  if (color !== 4 && color !== 6) return false
  if (color === 4 || depth !== 8 || interlace) return true
  return invisibleShare(idat, bytes.readUInt32BE(16), bytes.readUInt32BE(20)) > INVISIBLE_SHARE
}
