import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { paper, PaperOffset, n } from './shapes.mjs'
import icons from './icons.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..', '..')
const OUT = join(ROOT, 'src/renderer/src/ui/icon-paths.ts')
const CHECK = process.argv.includes('--check')
const sheetAt = process.argv.indexOf('--sheet')
const SHEET = sheetAt > 0 ? process.argv[sheetAt + 1] : null

const STROKE = 1.2
const DEPTH = 0.8
const SCALE = 10.6 / 11.2
const SHIFT = 1.2 - 1.4 * SCALE
const MOTIONS = new Set([
  'nu', 'nd', 'nl', 'nr', 'nur', 'nul', 'ndl', 'ndr',
  'r45', 'r60', 'r72', 'r90', 'r180', 'rn180', 'pop', 'grow', 'shrink', 'tilt', 'tilt-r', 'lid',
  'ring', 'swing', 'write', 'draw', 'blink', 'shake', 'pulse', 'bounce', 'spin', 'flash', 'flip', 'needle', 'squeeze', 'clap', 'trace', 'flap', 'turn', 'wave', 'search', 'rise'
])
const MIRROR = { nl: 'nr', nr: 'nl', nur: 'nul', nul: 'nur', ndl: 'ndr', ndr: 'ndl', tilt: 'tilt-r', 'tilt-r': 'tilt', rn180: 'r180', r180: 'rn180' }

const problems = []
const place = new paper.Matrix().translate(SHIFT, SHIFT).scale(SCALE, SCALE)
const flip = new paper.Matrix().translate(14, 0).scale(-1, 1)

const shape = (d, m) => { const it = new paper.CompoundPath(d); if (m) it.transform(m); it.transform(place); return it }
const round = (d) => d.replace(/-?\d*\.?\d+(?:e-?\d+)?/g, (v) => n(parseFloat(v)))

function area(it, k) {
  if (k === 'solid') return it
  if (k === 'body') return PaperOffset.offset(it, STROKE / 2, { join: 'round', insert: false })
  const parts = (it.children?.length ? it.children : [it]).map((c) => PaperOffset.offsetStroke(c, STROKE / 2, { cap: 'round', join: 'round', insert: false }))
  return parts.reduce((a, b) => a.unite(b, { insert: false }))
}

function filled(it, k, a) {
  if (k === 'solid') return a
  const kids = it.children?.length ? it.children : [it]
  let out = a
  for (const c of kids) if (c.closed) out = out.unite(new paper.Path({ segments: c.segments, closed: true, insert: false }), { insert: false })
  return out
}

function build(key, def) {
  let parts = def, mirror = null
  if (def.mirror) { parts = icons[def.mirror]; mirror = flip }
  if (!Array.isArray(parts) || !parts.length) { problems.push(`${key}: 没有部件`); return [] }
  if (!parts.some((p) => p.m)) problems.push(`${key}: 没有动画部件`)
  const prepared = parts.map((p) => {
    const m = mirror ? (MIRROR[p.m] ?? p.m) : p.m
    if (m && !MOTIONS.has(m)) problems.push(`${key}: 未知动画 ${m}`)
    const o = new paper.Point(p.o[0], p.o[1])
    let op = mirror ? o.transform(mirror) : o
    op = op.transform(place)
    let ink = null, fill = null
    const shapes = p.shapes.map((s) => {
      const it = shape(s.d, mirror)
      const a = area(it, s.k)
      const f = filled(it, s.k, a)
      ink = ink ? ink.unite(a, { insert: false }) : a
      fill = fill ? fill.unite(f, { insert: false }) : f
      return [s.k === 'body' ? 0 : s.k === 'line' ? 1 : 2, round(it.pathData)]
    })
    const b = ink.bounds
    if (b.left < 0.3 || b.top < 0.3 || b.right > 12.75 || b.bottom > 12.75) problems.push(`${key}: 超出画布 ${n(b.left)},${n(b.top)} – ${n(b.right)},${n(b.bottom)}`)
    const closed = p.shapes.some((s) => s.k !== 'line' || (() => { const it = new paper.CompoundPath(s.d); return (it.children?.length ? it.children : [it]).some((c) => c.closed) })())
    return { m, op, p, shapes, fill, closed }
  })
  const flat = !prepared.some((q) => q.closed)
  const whole = prepared.filter((q) => q.m !== 'trace').map((q) => q.fill).reduce((a, b) => a.unite(b, { insert: false }))
  return prepared.map(({ m, op, p, shapes, fill }) => {
    let depth = ''
    if (m !== 'trace' && !flat) {
      const moved = fill.clone({ insert: false })
      moved.translate(new paper.Point(DEPTH, DEPTH))
      depth = round(moved.subtract(whole, { insert: false }).pathData)
    }
    return [m, n(op.x), n(op.y), p.delay, depth, shapes]
  })
}

const out = {}
for (const [key, def] of Object.entries(icons)) out[key] = build(key, def)

if (problems.length) {
  console.error('✗ 图标校验失败：')
  for (const p of problems) console.error('   ' + p)
  process.exit(1)
}

const keys = Object.keys(out).sort()
const body = keys.map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(out[k].map(([m, ox, oy, delay, depth, shapes]) => [m, Number(ox), Number(oy), delay, depth, shapes]))}`).join(',\n')
const ts = `/* 由 scripts/design/icons/stone/build.mjs 生成，不要手改。 */
export type IconShape = readonly [kind: 0 | 1 | 2, d: string]
export type IconPart = readonly [motion: string, ox: number, oy: number, delay: number, depth: string, shapes: readonly IconShape[]]

export const ICON_PARTS = {
${body}
} as const satisfies Record<string, readonly IconPart[]>

export type IconKey = keyof typeof ICON_PARTS
`

const prev = existsSync(OUT) ? readFileSync(OUT, 'utf8') : null
if (CHECK) {
  if (prev !== ts) { console.error('✗ icon-paths.ts 需要重新生成'); process.exit(1) }
  console.log(`✓ 已是最新 · ${keys.length} 个图标`)
} else {
  if (prev !== ts) writeFileSync(OUT, ts, 'utf8')
  console.log(`${prev === ts ? '✓ 无变化' : '✓ 已写入'} · ${keys.length} 个图标 · ${(Buffer.byteLength(ts) / 1024).toFixed(1)} KB`)
}

if (SHEET) {
  mkdirSync(dirname(SHEET), { recursive: true })
  writeFileSync(SHEET, sheet(keys), 'utf8')
  console.log('预览：' + SHEET)
}

function svg(key, size) {
  const parts = out[key].map(([m, ox, oy, delay, depth, shapes]) => {
    const style = m ? ` style="transform-origin:${ox}px ${oy}px;--yd:${delay}ms"` : ''
    const inner = (depth ? `<path class="yi-depth" d="${depth}" fill="currentColor" fill-opacity=".38" stroke="none"/>` : '') +
      shapes.map(([k, d]) => k === 0 ? `<path d="${d}"/>` : k === 1 ? `<path d="${d}" fill="none"${m === 'draw' || m === 'trace' ? ' pathLength="1"' : ''}/>` : `<path d="${d}" fill="currentColor" stroke="none"/>`).join('')
    return `<g${m ? ` class="yi-${m}"` : ''}${style}>${inner}</g>`
  }).join('')
  return `<svg class="ui-icon" viewBox="0 0 14 14" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${STROKE}" stroke-linecap="round" stroke-linejoin="round">${parts}</svg>`
}

function sheet(list) {
  const css = readFileSync(join(ROOT, 'src/renderer/src/ui/icons.css'), 'utf8').replace(/@layer[^{;]*;/, '').replace(/@layer primitives \{([\s\S]*)\}\s*$/, '$1')
  const cell = (k) => `<div class="cell" tabindex="0" role="button"><div class="big">${svg(k, 56)}</div><div class="row">${svg(k, 14)}${svg(k, 16)}${svg(k, 20)}</div><span>${k}</span></div>`
  const grid = list.map(cell).join('')
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>砚 · 石刻图标</title><style>
:root{--dur-quick:150ms;--ease:cubic-bezier(.165,.84,.44,1);--ease-spring:cubic-bezier(.34,1.3,.64,1);--dur-slow:450ms}
*{box-sizing:border-box;margin:0}body{font:12px/16px "Segoe UI","Microsoft YaHei UI",sans-serif;padding:20px}
.t{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:8px;padding:16px;border-radius:12px;margin-bottom:16px}
.dark{background:#0F0F0F;color:#F5F5F5}.light{background:#FAF9F5;color:#1F1E1C}
.cell{display:grid;justify-items:center;gap:6px;padding:10px 4px;border-radius:8px}.cell:hover{background:rgba(127,127,127,.12)}
.row{display:flex;gap:10px;align-items:center}.cell span{opacity:.6;font-size:11px}
.loop .yi-depth{}
${css}
</style><body><div class="t dark">${grid}</div><div class="t light">${grid}</div></body></html>`
}
