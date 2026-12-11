// @fontsource 与 KaTeX 的 @font-face 在 woff2 后面还列了 woff/ttf 后备。
// Electron 的 Chromium 一定支持 woff2，后备文件永远不会加载，只会被打进安装包（lxgw-wenkai 两个 woff 就有 21 MB）。

const FALLBACK_FORMAT = /format\(\s*['"]?(woff|truetype|opentype)['"]?\s*\)/i
const WOFF2_FORMAT = /format\(\s*['"]?woff2(-variations)?['"]?\s*\)/i

function splitSources(list) {
  const parts = []
  let depth = 0
  let quote = ''
  let start = 0
  for (let i = 0; i < list.length; i++) {
    const ch = list[i]
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (ch === ',' && depth === 0) {
      parts.push(list.slice(start, i))
      start = i + 1
    }
  }
  parts.push(list.slice(start))
  return parts
}

export function stripFontFallbacks(css) {
  if (!css.includes('@font-face') || !css.includes('woff2')) return css
  return css.replace(/(\bsrc\s*:\s*)([^;}]+)/g, (whole, head, list) => {
    const parts = splitSources(list)
    if (!parts.some((part) => WOFF2_FORMAT.test(part))) return whole
    const kept = parts.filter((part) => !FALLBACK_FORMAT.test(part))
    return kept.length === parts.length ? whole : head + kept.map((part) => part.trim()).join(', ')
  })
}

export function woff2OnlyFonts() {
  return {
    name: 'woff2-only-fonts',
    enforce: 'pre',
    transform(code, id) {
      const path = id.replaceAll('\\', '/').split('?')[0]
      if (!path.endsWith('.css') || !path.includes('/node_modules/')) return undefined
      const next = stripFontFallbacks(code)
      return next === code ? undefined : { code: next, map: null }
    }
  }
}
