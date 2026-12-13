import { gunzipSync } from 'node:zlib'

// 只读 npm 包用的 ustar/pax：普通文件与目录，忽略链接和设备等其他类型
export function readTarGz(packed, maxBytes) {
  const data = gunzipSync(packed, { maxOutputLength: maxBytes })
  const files = new Map()
  let offset = 0
  let longName = null
  while (offset + 512 <= data.length) {
    const header = data.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const field = (start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '')
    const size = parseInt(field(124, 12).trim() || '0', 8)
    if (!Number.isFinite(size) || size < 0) throw new Error('程序包格式不对')
    const type = field(156, 1) || '0'
    const prefix = field(345, 155)
    const body = data.subarray(offset + 512, offset + 512 + size)
    offset += 512 + Math.ceil(size / 512) * 512
    if (type === 'x') {
      const path = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))
      longName = path ? path[1] : null
      continue
    }
    if (type === 'L') {
      longName = body.toString('utf8').replace(/\0.*$/s, '')
      continue
    }
    const name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100))
    longName = null
    if (type === '0' || type === '7') files.set(name, Buffer.from(body))
  }
  return files
}
