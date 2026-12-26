export const INNER_FRAME_BINARY = 0x00
export const INNER_FRAME_DEFLATE = 0x01
export const BINARY_FRAMES_FIELD = 'bin'
export const COMPRESS_FRAMES_FIELD = 'z'

const MIN_COMPRESS_BYTES = 512

export interface InnerCodecHooks {
  utf8(text: string): Uint8Array
  text(bytes: Uint8Array): string
  deflateRaw?(bytes: Uint8Array): Uint8Array
  inflateRaw?(bytes: Uint8Array): Uint8Array
}

export interface InnerFrameMessage {
  [key: string]: unknown
  b?: Uint8Array
}

const defaultEncoder = new TextEncoder()
const defaultDecoder = new TextDecoder('utf-8', { fatal: false })

export const defaultInnerHooks: InnerCodecHooks = {
  utf8: (text) => defaultEncoder.encode(text),
  text: (bytes) => defaultDecoder.decode(bytes)
}

/**
 * 编码 E2E 内层帧明文字节：
 * - 首字节 '{' (0x7b)：传统 JSON（兼容旧对端）
 * - 首字节 0x00：0x00 | u32 BE headerLen | header JSON | raw bytes（免除大图/大文件 Base64 33% 膨胀）
 * - 首字节 0x01：0x01 | deflateRaw(payload)（当协商启用压缩且有效缩减体积时）
 */
export function encodeInnerFrame(
  frame: InnerFrameMessage,
  options: { binary?: boolean; compress?: boolean; hooks?: InnerCodecHooks } = {}
): Uint8Array {
  const hooks = options.hooks ?? defaultInnerHooks
  let raw: Uint8Array

  if (options.binary && frame.b instanceof Uint8Array) {
    const { b, ...rest } = frame
    const headerBytes = hooks.utf8(JSON.stringify({ ...rest, $: 'b' }))
    raw = new Uint8Array(1 + 4 + headerBytes.length + b.length)
    raw[0] = INNER_FRAME_BINARY
    new DataView(raw.buffer).setUint32(1, headerBytes.length, false)
    raw.set(headerBytes, 5)
    raw.set(b, 5 + headerBytes.length)
  } else {
    raw = hooks.utf8(JSON.stringify(frame))
  }

  if (options.compress && hooks.deflateRaw && raw.length >= MIN_COMPRESS_BYTES) {
    const deflated = hooks.deflateRaw(raw)
    if (deflated.length + 1 < raw.length) {
      const wrapped = new Uint8Array(1 + deflated.length)
      wrapped[0] = INNER_FRAME_DEFLATE
      wrapped.set(deflated, 1)
      return wrapped
    }
  }
  return raw
}

export function decodeInnerFrame(
  bytes: Uint8Array,
  hooks: InnerCodecHooks = defaultInnerHooks
): InnerFrameMessage {
  if (!bytes.length) throw new Error('Empty inner frame')
  if (bytes[0] === INNER_FRAME_DEFLATE) {
    if (!hooks.inflateRaw) throw new Error('Compressed inner frame unsupported')
    const inflated = hooks.inflateRaw(bytes.subarray(1))
    if (inflated[0] === INNER_FRAME_DEFLATE) throw new Error('Nested compressed inner frame')
    return decodeInnerFrame(inflated, hooks)
  }
  if (bytes[0] === INNER_FRAME_BINARY) {
    if (bytes.length < 5) throw new Error('Truncated binary inner frame')
    const headerLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1, false)
    if (5 + headerLen > bytes.length) throw new Error('Invalid binary inner frame header length')
    const header = JSON.parse(hooks.text(bytes.subarray(5, 5 + headerLen))) as Record<string, unknown>
    const payload = bytes.subarray(5 + headerLen)
    const field = header.$
    delete header.$
    if (field === 'b') header.b = payload
    else if (field === 's') header.s = hooks.text(payload)
    return header as InnerFrameMessage
  }
  return JSON.parse(hooks.text(bytes)) as InnerFrameMessage
}
