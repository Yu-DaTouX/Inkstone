import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
export const paper = require('paper')
export const { PaperOffset } = require('paperjs-offset')
paper.setup(new paper.Size(64, 64))

export const n = (v) => {
  const s = (Math.round(v * 100) / 100).toFixed(2).replace(/\.?0+$/, '')
  return s === '-0' ? '0' : s
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]]
const len = (a) => Math.hypot(a[0], a[1])
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l] }

function rounded(points, radii, closed) {
  const k = points.length
  const r = (i) => (Array.isArray(radii) ? radii[i] ?? 0 : radii)
  const corners = points.map((p, i) => {
    if (!closed && (i === 0 || i === k - 1)) return { a: p, b: p, r: 0 }
    const p0 = points[(i - 1 + k) % k], p2 = points[(i + 1) % k]
    const v1 = unit(sub(p0, p)), v2 = unit(sub(p2, p))
    const th = Math.acos(Math.max(-1, Math.min(1, v1[0] * v2[0] + v1[1] * v2[1])))
    const ri = r(i)
    if (!ri || th < 1e-3 || Math.PI - th < 1e-3) return { a: p, b: p, r: 0 }
    const lim = Math.min(len(sub(p0, p)), len(sub(p2, p))) / 2
    const t = Math.min(ri / Math.tan(th / 2), lim)
    const rr = t * Math.tan(th / 2)
    const sweep = -v1[0] * v2[1] + v1[1] * v2[0] > 0 ? 1 : 0
    return { a: [p[0] + v1[0] * t, p[1] + v1[1] * t], b: [p[0] + v2[0] * t, p[1] + v2[1] * t], r: rr, sweep }
  })
  let d = ''
  corners.forEach((c, i) => {
    d += `${i ? 'L' : 'M'}${n(c.a[0])} ${n(c.a[1])}`
    if (c.r > 0) d += `A${n(c.r)} ${n(c.r)} 0 0 ${c.sweep} ${n(c.b[0])} ${n(c.b[1])}`
  })
  return closed ? d + 'Z' : d
}

export const P = (points, r = 0) => rounded(points, r, true)
export const O = (points, r = 0) => rounded(points, r, false)
export const L = (...points) => points.map((p, i) => `${i ? 'L' : 'M'}${n(p[0])} ${n(p[1])}`).join('')
export const R = (x, y, w, h, r = 0) => P([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], r)
export const C = (cx, cy, r) => `M${n(cx - r)} ${n(cy)}A${n(r)} ${n(r)} 0 1 1 ${n(cx + r)} ${n(cy)}A${n(r)} ${n(r)} 0 1 1 ${n(cx - r)} ${n(cy)}Z`
export const E = (cx, cy, rx, ry) => `M${n(cx - rx)} ${n(cy)}A${n(rx)} ${n(ry)} 0 1 1 ${n(cx + rx)} ${n(cy)}A${n(rx)} ${n(ry)} 0 1 1 ${n(cx - rx)} ${n(cy)}Z`

const rad = (deg) => (deg * Math.PI) / 180
export const polar = (cx, cy, r, deg) => [cx + r * Math.cos(rad(deg)), cy + r * Math.sin(rad(deg))]

export function A(cx, cy, r, a0, a1) {
  const [x0, y0] = polar(cx, cy, r, a0)
  const [x1, y1] = polar(cx, cy, r, a1)
  const large = a1 - a0 > 180 ? 1 : 0
  return `M${n(x0)} ${n(y0)}A${n(r)} ${n(r)} 0 ${large} 1 ${n(x1)} ${n(y1)}`
}

export function head(tip, deg, size = 2.8) {
  const back = deg + 180
  return O([polar(tip[0], tip[1], size, back - 45), tip, polar(tip[0], tip[1], size, back + 45)])
}

export function arcHead(cx, cy, r, deg, size = 2.6) {
  const tip = polar(cx, cy, r, deg)
  return head(tip, deg + 90, size)
}

const item = (d) => new paper.CompoundPath(d)
const data = (it) => it.pathData

export function tf(d, { rot = 0, x = 0, y = 0, sx = 1, sy = 1, ox = 7, oy = 7 } = {}) {
  const it = item(d)
  const m = new paper.Matrix().translate(x, y).translate(ox, oy).rotate(rot).scale(sx, sy).translate(-ox, -oy)
  it.transform(m)
  return data(it)
}

export function union(...ds) {
  let u = item(ds[0])
  for (const d of ds.slice(1)) u = u.unite(item(d), { insert: false })
  return data(u)
}

export function minus(d, ...cuts) {
  let u = item(d)
  for (const c of cuts) u = u.subtract(item(c), { insert: false })
  return data(u)
}

export function smooth(d, convex = 0, concave = 0) {
  let it = item(d)
  const off = (x, v) => PaperOffset.offset(x, v, { join: 'round', insert: false })
  if (concave > 0) it = off(off(it, concave), -concave)
  if (convex > 0) it = off(off(it, -convex), convex)
  return data(it)
}

export function star(cx, cy, ro, ri, points, rot = -90) {
  const pts = []
  for (let i = 0; i < points * 2; i++) pts.push(polar(cx, cy, i % 2 ? ri : ro, rot + (i * 180) / points))
  return pts
}

export const body = (d) => ({ k: 'body', d })
export const line = (d) => ({ k: 'line', d })
export const solid = (d) => ({ k: 'solid', d })
export const dot = (cx, cy, r = 0.85) => solid(C(cx, cy, r))
export const part = (m, o, ...shapes) => ({ m, o: o ?? [7, 7], shapes, delay: 0 })
export const still = (...shapes) => ({ m: '', o: [7, 7], shapes, delay: 0 })
export const later = (p, ms) => ({ ...p, delay: ms })
