// 名片强调色：只取颜色的色相和彩度，明度按浅色、深色主题各自定死，换什么颜色字都看得清。

const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)

function oklch(r: number, g: number, b: number): { c: number; h: number } {
  const [lr, lg, lb] = [r, g, b].map((v) => toLinear(v / 255))
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  const h = (Math.atan2(bb, a) * 180) / Math.PI
  return { c: Math.hypot(a, bb), h: (h + 360) % 360 }
}

export function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** 把任意颜色变成名片上的强调色：浅色纸上偏深，深色纸上偏亮。几乎没有彩度的颜色就当灰色。 */
export function cardAccent(hex: string): string | null {
  const rgb = parseHex(hex)
  if (!rgb) return null
  const { c, h } = oklch(...rgb)
  const chroma = c < 0.03 ? 0 : Math.min(c, 0.15)
  const hue = h.toFixed(1)
  return `light-dark(oklch(0.5 ${chroma.toFixed(3)} ${hue}), oklch(0.8 ${chroma.toFixed(3)} ${hue}))`
}

/** 从像素里挑主色：按色相分桶、按彩度加权，取最重的一桶的平均色。全是灰色时返回 null。 */
export function dominantHex(pixels: Uint8ClampedArray): string | null {
  const bins = Array.from({ length: 24 }, () => ({ w: 0, r: 0, g: 0, b: 0 }))
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue
    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]]
    const { c, h } = oklch(r, g, b)
    if (c < 0.04) continue
    const bin = bins[Math.floor(h / 15) % 24]
    bin.w += c
    bin.r += r * c
    bin.g += g * c
    bin.b += b * c
  }
  const best = bins.reduce((a, b) => (b.w > a.w ? b : a))
  if (best.w === 0) return null
  const hex = (v: number): string => Math.round(v / best.w).toString(16).padStart(2, '0')
  return `#${hex(best.r)}${hex(best.g)}${hex(best.b)}`
}

/** 读头像的主色。头像跨域读不到像素或加载失败时返回 null，名片退回主题色。 */
export function avatarHex(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 32
        canvas.height = 32
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return resolve(null)
        ctx.drawImage(img, 0, 0, 32, 32)
        resolve(dominantHex(ctx.getImageData(0, 0, 32, 32).data))
      } catch {
        resolve(null)
      }
    }
    img.onerror = () => resolve(null)
    img.src = url
  })
}
