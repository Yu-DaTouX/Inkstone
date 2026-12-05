export function responseExceedsLimit(response: Response, maxBytes: number): boolean {
  const value = response.headers?.get('content-length')
  const length = Number(value)
  return !!value && Number.isFinite(length) && length > maxBytes
}

export async function readBoundedStream(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  { ignoreCancelError = false, copyChunks = false } = {}
): Promise<Buffer | null> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        const cancellation = reader.cancel()
        await (ignoreCancelError ? cancellation.catch(() => undefined) : cancellation)
        return null
      }
      chunks.push(copyChunks ? Buffer.from(value) : value)
    }
  } finally {
    reader.releaseLock?.()
  }
  return Buffer.concat(chunks, size)
}

export async function readBoundedResponse(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  if (responseExceedsLimit(response, maxBytes)) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  if (!response.body) return new Uint8Array()
  const bytes = await readBoundedStream(response.body, maxBytes)
  return bytes && new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}
