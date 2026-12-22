import { INK_STRIDE } from './ink-stage'

// 把形状变成墨点的落点。都用同样长度的数组，任意两种形状之间可以直接过渡。

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

const gauss = (): number => (Math.random() + Math.random() + Math.random() + Math.random() - 2) * 0.86

function build(count: number, place: (i: number) => readonly [x: number, y: number, tone: number, weight: number]): Float32Array {
  const out = new Float32Array(count * INK_STRIDE)
  for (let i = 0; i < count; i++) out.set(place(i), i * INK_STRIDE)
  return out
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
