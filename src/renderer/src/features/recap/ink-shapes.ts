import { INK_STRIDE } from './ink-stage'

// 把文字、日历、钟面、山形变成墨点的落点。都用同样长度的数组，任意两种形状之间可以直接过渡。

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

const SPLASH_SHARE = 0.05

const gauss = (): number => (Math.random() + Math.random() + Math.random() + Math.random() - 2) * 0.86

function build(count: number, place: (i: number) => readonly [x: number, y: number, tone: number, weight: number]): Float32Array {
  const out = new Float32Array(count * INK_STRIDE)
  for (let i = 0; i < count; i++) out.set(place(i), i * INK_STRIDE)
  return out
}

function pickIndex(cumulative: readonly number[]): number {
  const hit = Math.random() * cumulative[cumulative.length - 1]
  let low = 0
  let high = cumulative.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    if (cumulative[mid] < hit) low = mid + 1
    else high = mid
  }
  return low
}

function accumulate(values: readonly number[]): number[] {
  let sum = 0
  return values.map((value) => (sum += value))
}

export function textShape(count: number, text: string, font: (size: number) => string, box: Box): Float32Array {
  const canvas = document.createElement('canvas')
  const paint = canvas.getContext('2d', { willReadFrequently: true })
  if (!paint) return mistShape(count, box)
  paint.font = font(100)
  const measured = paint.measureText(text)
  const tall = measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent || 100
  const size = Math.max(12, 100 * Math.min(box.width / Math.max(1, measured.width), box.height / tall))
  canvas.width = Math.ceil(box.width)
  canvas.height = Math.ceil(box.height)
  paint.font = font(size)
  paint.textAlign = 'center'
  const middle = box.height / 2 + ((measured.actualBoundingBoxAscent - measured.actualBoundingBoxDescent) * size) / 200
  paint.fillText(text, box.width / 2, middle)
  const pixels = paint.getImageData(0, 0, canvas.width, canvas.height).data
  const filled: number[] = []
  for (let i = 3, at = 0; i < pixels.length; i += 4, at++) if (pixels[i] > 120) filled.push(at)
  if (!filled.length) return mistShape(count, box)
  return build(count, () => {
    const at = filled[Math.floor(Math.random() * filled.length)]
    const splash = Math.random() < SPLASH_SHARE
    const spread = splash ? size * 0.16 : 0.6
    return [
      box.x + (at % canvas.width) + Math.random() + gauss() * spread,
      box.y + Math.floor(at / canvas.width) + Math.random() + gauss() * spread,
      0,
      splash ? 0.3 : 0.95
    ]
  })
}

export interface DripBar {
  value: number
  seal: boolean
}

// 一天一道墨痕，从纸的上缘垂下来，越忙垂得越长，末端聚成一滴
export function dripShape(count: number, bars: readonly DripBar[], box: Box): Float32Array {
  const max = Math.max(1, ...bars.map((bar) => bar.value))
  const step = box.width / Math.max(1, bars.length)
  const lengths = bars.map((bar) => (bar.value > 0 ? 0.04 + 0.96 * (bar.value / max) ** 0.8 : 0) * box.height)
  const share = accumulate(lengths.map((length) => length + (length > 0 ? 26 : 1)))
  const half = Math.min(3.4, step * 0.3)
  return build(count, () => {
    const i = pickIndex(share)
    const length = lengths[i]
    const middle = box.x + (i + 0.5) * step
    const tone = bars[i].seal ? 1 : 0
    if (length <= 0 || Math.random() < 0.05) return [box.x + Math.random() * box.width, box.y + gauss() * 1.6, 0, 0.5]
    if (Math.random() < 0.2) {
      const angle = Math.random() * Math.PI * 2
      const reach = Math.sqrt(Math.random()) * half * 1.5
      return [middle + Math.cos(angle) * reach, box.y + length + Math.sin(angle) * reach * 1.35, tone, 1]
    }
    const down = Math.random()
    return [middle + gauss() * half * (0.95 - down * 0.45), box.y + down * length, tone, 0.45 + down * 0.5]
  })
}

export interface MoonLayout {
  x: number
  y: number
  radius: number
}

// 24 小时的钟面：正上方是零点，向外的墨越厚说得越多；中间是一轮弦月
export function moonShape(count: number, hours: readonly number[], { x, y, radius }: MoonLayout): Float32Array {
  const max = Math.max(1, ...hours)
  const peak = hours.indexOf(max)
  const inner = radius * 0.5
  const reach = hours.map((value) => (0.06 + 0.94 * (value / max) ** 0.85) * (radius - inner))
  const share = accumulate(reach.map((length) => length * (inner + length / 2)))
  return build(count, () => {
    if (Math.random() < 0.26) {
      const angle = Math.random() * Math.PI * 2
      const r = Math.sqrt(Math.random())
      const dx = Math.cos(angle) * r
      const dy = Math.sin(angle) * r
      const lit = Math.hypot(dx - 0.46, dy + 0.16) > 0.86
      const size = inner * 0.66
      return [x + dx * size, y + dy * size, 0, lit ? 0.95 : 0.1]
    }
    const hour = pickIndex(share)
    const rows = Math.max(1, Math.round(reach[hour] / 7))
    const row = Math.floor(Math.sqrt(Math.random()) * rows)
    const turn = ((hour + (Math.random() - 0.5) * 0.74) / 24) * Math.PI * 2 - Math.PI / 2
    const r = inner + row * 7 + gauss() * 1.5
    return [x + Math.cos(turn) * r, y + Math.sin(turn) * r, hour === peak ? 1 : 0, 0.9 - (row / rows) * 0.3]
  })
}

// 研墨：几条旋臂绕着中心，转动由着色器负责
export function whirlShape(count: number, box: Box): Float32Array {
  const size = Math.min(box.width, box.height) * 0.5
  return build(count, (i) => {
    const r = 0.14 + Math.random() ** 0.8 * 0.86
    const angle = (i % 3) * ((Math.PI * 2) / 3) + Math.log(r) * 2.6 + gauss() * 0.42 * (0.4 + r)
    return [box.x + box.width / 2 + Math.cos(angle) * r * size, box.y + box.height / 2 + Math.sin(angle) * r * size, 0, 0.95 - r * 0.55]
  })
}

const ridge = (x: number, seed: number): number =>
  Math.sin(x * 2.1 + seed) * 0.5 + Math.sin(x * 5.3 + seed * 2.7) * 0.24 + Math.sin(x * 11.9 + seed * 5.1) * 0.1 + Math.abs(Math.sin(x * 3.4 + seed * 1.7)) * 0.4

// 远山：墨聚在山脊、往下化开，越远越淡
export function mistShape(count: number, box: Box): Float32Array {
  const layers = [{ base: 0.3, rise: 0.26, weight: 0.24, seed: 1.3 }, { base: 0.52, rise: 0.24, weight: 0.45, seed: 4.1 }, { base: 0.76, rise: 0.2, weight: 0.85, seed: 7.7 }]
  return build(count, (i) => {
    const layer = layers[i % layers.length]
    const across = Math.random()
    const top = layer.base - ridge(across * 2.4, layer.seed) * layer.rise * 0.6
    const down = Math.random() ** 2.6 * 0.42
    return [box.x + across * box.width, box.y + (top + down) * box.height + gauss(), 0, layer.weight * (1 - down * 1.9)]
  })
}
