export type DetectedImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/bmp' | 'image/avif'

const BASE64_TABLE = new Int16Array(128).fill(-1)
const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
for (let i = 0; i < BASE64_CHARS.length; i += 1) {
  BASE64_TABLE[BASE64_CHARS.charCodeAt(i)] = i
}

function decodeBase64Prefix(input: string, maxBytes = 32): Uint8Array | null {
  let start = 0
  const trimmed = input.trimStart()
  if (trimmed.startsWith('data:')) {
    const comma = trimmed.indexOf(',')
    if (comma < 0) return null
    start = comma + 1
  }
  const out = new Uint8Array(maxBytes)
  let outLen = 0
  let buf = 0
  let bits = 0
  for (let i = start; i < trimmed.length && outLen < maxBytes; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code === 61) break
    if (code === 32 || code === 9 || code === 10 || code === 13) continue
    if (code >= 128) return null
    const val = BASE64_TABLE[code]
    if (val < 0) return null
    buf = (buf << 6) | val
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[outLen] = (buf >> bits) & 0xff
      outLen += 1
    }
  }
  return outLen > 0 ? out.subarray(0, outLen) : null
}

function matchAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false
  }
  return true
}

export function detectImageMimeFromBytes(bytes: Uint8Array): DetectedImageMime | null {
  if (bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (matchAscii(bytes, 0, 'GIF87a') || matchAscii(bytes, 0, 'GIF89a')) {
    return 'image/gif'
  }
  if (bytes.length >= 12 && matchAscii(bytes, 0, 'RIFF') && matchAscii(bytes, 8, 'WEBP')) {
    return 'image/webp'
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp'
  }
  if (bytes.length >= 12 && matchAscii(bytes, 4, 'ftyp')) {
    if (matchAscii(bytes, 8, 'avif') || matchAscii(bytes, 8, 'avis')) return 'image/avif'
    for (let pos = 16; pos + 4 <= bytes.length; pos += 4) {
      if (matchAscii(bytes, pos, 'avif') || matchAscii(bytes, pos, 'avis')) return 'image/avif'
    }
  }
  return null
}

export function detectImageMimeFromBase64(data: string): DetectedImageMime | null {
  const bytes = decodeBase64Prefix(data, 32)
  return bytes ? detectImageMimeFromBytes(bytes) : null
}

export function normalizeImageMime(mimeType: string | undefined): string {
  const cleaned = String(mimeType ?? '').split(';')[0].trim().toLowerCase()
  if (cleaned === 'image/jpg' || cleaned === 'image/pjpeg') return 'image/jpeg'
  if (cleaned === 'image/x-png') return 'image/png'
  return cleaned
}

export function resolveImageMime(
  declaredMime: string | undefined,
  data: Uint8Array | string,
  fallback = 'image/png'
): string {
  const detected = typeof data === 'string'
    ? detectImageMimeFromBase64(data)
    : detectImageMimeFromBytes(data)
  if (detected) return detected
  return normalizeImageMime(declaredMime) || fallback
}
