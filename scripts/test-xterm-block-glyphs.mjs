import { readFile } from 'node:fs/promises'
import { runSuite } from './lib/test-suite.mjs'
import { snapBlockGlyphRects, xtermBlockGlyphs } from './xterm-block-glyphs.mjs'

// 与 @xterm/addon-webgl CustomGlyphs.ts 中的定义一致（单位是 1/8 格）
const GLYPHS = {
  '█': [{ x: 0, y: 0, w: 8, h: 8 }],
  '▌': [{ x: 0, y: 0, w: 4, h: 8 }],
  '▛': [{ x: 0, y: 0, w: 4, h: 8 }, { x: 4, y: 0, w: 4, h: 4 }],
  '▜': [{ x: 0, y: 0, w: 8, h: 4 }, { x: 4, y: 0, w: 4, h: 8 }],
  '▙': [{ x: 0, y: 0, w: 4, h: 8 }, { x: 4, y: 4, w: 4, h: 4 }],
  '▟': [{ x: 4, y: 0, w: 4, h: 8 }, { x: 0, y: 4, w: 4, h: 4 }]
}

function patchedDrawer(source) {
  const match = /function ?([\w$]*)\(([\w$,]+)\)\{(for\(let [^{}]*\{[^{}]*fillRect\(Math\.round[^{}]*\})\}/.exec(source)
  if (!match) return null
  return new Function(...match[2].split(','), match[3])
}

function originalDrawer(source) {
  const match = /function ?([\w$]*)\(([\w$,]+)\)\{(for\(let [^{}]*\{[^{}]*fillRect\([\w$]+\+[\w$]+\.x\*[^{}]*\})\}/.exec(source)
  if (!match) return null
  return new Function(...match[2].split(','), match[3])
}

// 按面积算每个设备像素的覆盖率，多次 fillRect 按 source-over 叠加，和 Canvas 2D 抗锯齿的结果一致
function rasterize(draw, glyph, cellWidth, cellHeight) {
  const cover = Array.from({ length: cellHeight }, () => new Float64Array(cellWidth))
  const ctx = {
    fillRect(x, y, w, h) {
      for (let py = 0; py < cellHeight; py++) {
        const cy = Math.max(0, Math.min(py + 1, y + h) - Math.max(py, y))
        if (!cy) continue
        for (let px = 0; px < cellWidth; px++) {
          const cx = Math.max(0, Math.min(px + 1, x + w) - Math.max(px, x))
          const a = cx * cy
          if (a) cover[py][px] += a * (1 - cover[py][px])
        }
      }
    }
  }
  draw(ctx, GLYPHS[glyph], 0, 0, cellWidth, cellHeight)
  return cover
}

const partial = (cover) => cover.flatMap((row, y) => [...row].flatMap((v, x) => (v > 0.001 && v < 0.999 ? [{ x, y, v }] : [])))

export async function runXtermBlockGlyphTests(ok) {
  const synthetic = 'function q(i,e,t,n,s,o){for(let r=0;r<e.length;r++){let a=e[r],l=s/8,u=o/8;i.fillRect(t+a.x*l,n+a.y*u,a.w*l,a.h*u)}}var z=1;c.fillRect(0,0,1,1);'
  const patched = snapBlockGlyphRects(synthetic)
  ok(patched.count === 1, '压缩后的方块绘制循环命中一处')
  ok(patched.code.includes('i.fillRect(Math.round(t+a.x*l),Math.round(n+a.y*u),Math.round(t+(a.x+a.w)*l)-Math.round(t+a.x*l),Math.round(n+(a.y+a.h)*u)-Math.round(n+a.y*u))'), '四条边都取整到设备像素')
  ok(patched.code.endsWith('var z=1;c.fillRect(0,0,1,1);'), '其他 fillRect 不改')

  for (const file of ['addon-webgl.mjs', 'addon-webgl.js']) {
    const source = await readFile(`node_modules/@xterm/addon-webgl/lib/${file}`, 'utf8')
    const result = snapBlockGlyphRects(source)
    ok(result.count === 1, `已安装的 ${file} 正好命中一处`)

    const before = originalDrawer(source)
    const after = patchedDrawer(result.code)
    ok(before && after, `能从 ${file} 取出补丁前后的绘制函数`)

    const seam = partial(rasterize(before, '▛', 11, 25)).filter((p) => p.x === 5 && p.y < 12)
    ok(seam.length > 0 && seam.every((p) => Math.abs(p.v - 0.75) < 1e-9), `补丁前：11px 宽格里 ▛ 的上半中线是 75% 覆盖的浅缝（${file}）`)

    const sizes = [[11, 25], [9, 17], [9, 19], [9, 22], [10, 20], [13, 29], [8, 16]]
    for (const [w, h] of sizes) {
      for (const glyph of Object.keys(GLYPHS)) {
        const cover = rasterize(after, glyph, w, h)
        ok(partial(cover).length === 0, `补丁后 ${glyph} 在 ${w}×${h} 格里每个像素要么填满要么空（${file}）`)
      }
      const full = rasterize(after, '█', w, h)
      ok(full.every((row) => row.every((v) => v === 1)), `补丁后 █ 铺满 ${w}×${h} 整格（${file}）`)
    }
  }

  const plugin = xtermBlockGlyphs()
  ok(plugin.transform(synthetic, 'C:\\proj\\node_modules\\@xterm\\addon-webgl\\lib\\addon-webgl.mjs?v=1').code.includes('Math.round'), 'Windows 路径和查询串也能识别')
  ok(plugin.transform(synthetic, '/proj/node_modules/@xterm/xterm/lib/xterm.mjs') === undefined, '只改 addon-webgl')
  let threw = false
  try { plugin.transform('noop()', '/p/node_modules/@xterm/addon-webgl/lib/addon-webgl.mjs') } catch { threw = true }
  ok(threw, '升级后对不上时让构建直接报错')
}

await runSuite(import.meta.url, runXtermBlockGlyphTests)
