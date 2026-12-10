const MAP_EDGE = 192
const RADIUS = 2

export function buildHomeTextureField(rgba: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray {
  const count = width * height
  const luminance = new Float32Array(count)
  const gradients = new Float32Array(count * 2)
  const output = new Uint8ClampedArray(count * 4)
  const index = (x: number, y: number): number => y * width + x

  for (let i = 0; i < count; i++) {
    const p = i * 4
    luminance[i] = (rgba[p] * .2126 + rgba[p + 1] * .7152 + rgba[p + 2] * .0722) / 255
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = index(x, y)
      const left = index(Math.max(0, x - 1), y)
      const right = index(Math.min(width - 1, x + 1), y)
      const top = index(x, Math.max(0, y - 1))
      const bottom = index(x, Math.min(height - 1, y + 1))
      const opacity = Math.min(rgba[left * 4 + 3], rgba[right * 4 + 3], rgba[top * 4 + 3], rgba[bottom * 4 + 3]) / 255
      gradients[i * 2] = (luminance[right] - luminance[left]) * opacity
      gradients[i * 2 + 1] = (luminance[bottom] - luminance[top]) * opacity
    }
  }
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - RADIUS)
    const y1 = Math.min(height - 1, y + RADIUS)
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - RADIUS)
      const x1 = Math.min(width - 1, x + RADIUS)
      let xx = 0, xy = 0, yy = 0
      for (let j = y0; j <= y1; j++) {
        for (let k = x0; k <= x1; k++) {
          const p = index(k, j) * 2
          const dx = gradients[p]
          const dy = gradients[p + 1]
          xx += dx * dx
          xy += dx * dy
          yy += dy * dy
        }
      }
      // Encoding the tangent at twice its angle makes opposite directions interpolate as one axis.
      const p = index(x, y) * 4
      const weight = (rgba[p + 3] / 255) / (xx + yy + .002 * (x1 - x0 + 1) * (y1 - y0 + 1))
      output[p] = 128 + 127 * (yy - xx) * weight
      output[p + 1] = 128 - 254 * xy * weight
      output[p + 3] = 255
    }
  }
  return output
}

let cached: { image: string; field: Promise<string | null> } | undefined

export function loadHomeTextureField(image: string): Promise<string | null> {
  if (cached?.image === image) return cached.field
  const field = (async (): Promise<string | null> => {
    const source = new Image()
    source.src = image
    await source.decode()
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, MAP_EDGE / Math.max(source.naturalWidth, source.naturalHeight))
    const width = canvas.width = Math.max(1, Math.round(source.naturalWidth * scale))
    const height = canvas.height = Math.max(1, Math.round(source.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, width, height)
    const pixels = ctx.getImageData(0, 0, width, height)
    pixels.data.set(buildHomeTextureField(pixels.data, width, height))
    ctx.putImageData(pixels, 0, 0)
    return canvas.toDataURL('image/png')
  })().catch(() => null)
  cached = { image, field }
  return field
}
