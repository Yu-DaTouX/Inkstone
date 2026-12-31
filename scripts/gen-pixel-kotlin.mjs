import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const DATA = resolve('src/shared/pixel-animations.ts')
const CSS = resolve('src/renderer/src/ui/Terminal.css')
export const PIXELS_OUT = resolve('android/app/src/main/java/com/yudatoux/yan/mobile/core/PixelsGenerated.kt')

// 关键帧只有 opacity 和 scale 两个量；某一帧没写 scale 就是 1
export function parseKeyframes(css) {
  const out = {}
  for (const [, name, body] of css.matchAll(/@keyframes ui-px-(\w+) \{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
    const stops = []
    for (const [, at, rule] of body.matchAll(/([\d%,\s]+)\{([^{}]*)\}/g)) {
      const opacity = Number(/opacity:\s*([\d.]+)/.exec(rule)?.[1])
      if (!Number.isFinite(opacity)) throw new Error(`ui-px-${name} 有一帧读不出 opacity`)
      const scale = Number(/scale\(([\d.]+)\)/.exec(rule)?.[1] ?? 1)
      for (const part of at.split(',')) stops.push([Number.parseFloat(part) / 100, opacity, scale])
    }
    out[name] = stops.sort((a, b) => a[0] - b[0])
  }
  return out
}

const f = (n) => `${Number(n.toFixed(4))}f`

export async function renderPixelsKotlin() {
  const { PIXEL_ANIMATIONS, GROUP_ANIMATION } = await import(pathToFileURL(DATA).href)
  const frames = parseKeyframes(readFileSync(CSS, 'utf8'))
  for (const [name, a] of Object.entries(PIXEL_ANIMATIONS)) if (!frames[a.keyframe]) throw new Error(`${name} 用到的 ui-px-${a.keyframe} 不在 Terminal.css`)
  return `// Auto-generated from src/shared/pixel-animations.ts and Terminal.css by scripts/gen-pixel-kotlin.mjs. Do not edit manually.
package com.yudatoux.yan.mobile.core

object PixelsGenerated {
    /** 每三个数一帧：位置、不透明度、缩放 */
    val keyframes: Map<String, FloatArray> = mapOf(
${Object.entries(frames).map(([k, stops]) => `        "${k}" to floatArrayOf(${stops.map((s) => s.map(f).join(', ')).join(', ')})`).join(',\n')}
    )
    val animations: Map<String, PixelAnimation> = mapOf(
${Object.entries(PIXEL_ANIMATIONS).map(([k, a]) => `        "${k}" to PixelAnimation("${a.rows.join('/')}", "${a.keyframe}", ${a.period}, ${a.step})`).join(',\n')}
    )
    val groups: Map<String, String> = mapOf(
${Object.entries(GROUP_ANIMATION).map(([k, v]) => `        "${k}" to "${v}"`).join(',\n')}
    )
}
`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(PIXELS_OUT, await renderPixelsKotlin())
  console.log(`已写入 ${PIXELS_OUT}`)
}
