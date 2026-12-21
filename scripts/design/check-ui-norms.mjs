#!/usr/bin/env node
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const renderer = 'src/renderer/src'

const PALETTE = 'white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const COLOR_UTILITY = 'text|bg|border(?:-[trblxyse])?|ring|outline|fill|stroke|from|via|to|shadow|inset-shadow|divide|decoration|placeholder|caret|accent'
const paletteClass = new RegExp(`(?<=^|[\\s"'\`:])(?:${COLOR_UTILITY})-(?:${PALETTE})(?:-\\d{2,3})?(?:\\/\\d+)?(?![\\w-])`, 'g')
const arbitraryLiteral = /\[[^\]\s]*(?:rgba?\(|hsla?\(|oklch\(|#[0-9a-fA-F]{3,8}\b|--theme\(--color-)[^\]\s]*\]/g
const transitionAllClass = /(?<=^|[\s"'`:])transition-all(?![\w-])/g
const cssTransitionAll = /transition(?:-property)?\s*:\s*all\b/g
const cssColorLiteral = /rgba?\(|hsla?\(|oklch\(|#[0-9a-fA-F]{3,8}\b/g

const files = (pattern) => globSync(pattern, { cwd: root }).map((file) => file.split(sep).join('/')).filter((file) => !file.includes('.stories.'))
const lineOf = (text, index) => text.slice(0, index).split('\n').length

const problems = []
const report = (file, text, index, message) => problems.push(`${file}:${lineOf(text, index)}  ${message}`)

function scanAll(file, text, re, message) {
  for (const match of text.matchAll(re)) report(file, text, match.index, `${message}：${match[0]}`)
}

function tagEnd(text, start) {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{') depth++
    else if (ch === '}') depth--
    else if (ch === '>' && depth === 0) return i
  }
  return text.length
}

function iconButtonsWithoutLabel(file, text) {
  for (const match of text.matchAll(/<(?:Button|T3Button)\b/g)) {
    if (/render=\{\s*$/.test(text.slice(Math.max(0, match.index - 12), match.index))) continue
    const tag = text.slice(match.index, tagEnd(text, match.index) + 1)
    if (!/\bsize=["']icon/.test(tag)) continue
    if (/aria-label(?:ledby)?=/.test(tag) || /\{\.\.\.[^}]+\}/.test(tag) || /\brender=/.test(tag)) continue
    report(file, text, match.index, '只有图标的按钮缺 aria-label')
  }
}

for (const file of files(`${renderer}/**/*.{ts,tsx}`)) {
  const text = readFileSync(resolve(root, file), 'utf8')
  if (file.startsWith(`${renderer}/t3/`) || text.includes('className')) {
    scanAll(file, text, paletteClass, '用了 Tailwind 调色板色，改用令牌（如 text-(--ok-t)）')
    scanAll(file, text, arbitraryLiteral, '方括号里写死了颜色或阴影，改用令牌')
    scanAll(file, text, transitionAllClass, '不要 transition-all，写明要过渡的属性')
  }
  if (file.endsWith('.tsx')) iconButtonsWithoutLabel(file, text)
}

for (const file of files(`${renderer}/**/*.css`)) {
  const text = readFileSync(resolve(root, file), 'utf8')
  scanAll(file, text, cssTransitionAll, '不要 transition: all')
  if (file.startsWith(`${renderer}/t3/`) && file.endsWith('.css')) scanAll(file, text, cssColorLiteral, 't3 版面 CSS 只能引用令牌，不能写死颜色')
}

// 棘轮：设计系统 v2 要收敛的写法按“文件 × 规则”计数，只许比基线少（新文件为 0）。规则：
// ease = 过渡/动画里的非 linear 缓动；layout-transition = 过渡布局属性；radius-literal = 圆角写字面量；
// shadow-literal = 阴影不引用令牌；icon-size = TSX 里 size={N} 不在 12/14/16/20/24；weight-700 = 字重 700/bold。
// 确需更新基线用 --update，并在提交说明里写原因。
const BASELINE = resolve(root, 'scripts/design/ui-norms-baseline.json')
const LAYOUT_PROPS = /(?<![\w-])(?:width|height|max-height|min-height|max-width|min-width|grid-template-rows|grid-template-columns|margin(?:-[a-z-]+)?|padding(?:-[a-z-]+)?|top|left|right|bottom|inset(?:-[a-z-]+)?|flex-basis)(?![\w-])/g
const EASE_CSS = /var\(--ease(?!-linear)[\w-]*|cubic-bezier\(|(?<![\w-])ease(?:-in|-out|-in-out)?(?![\w-])/g
const EASE_TSX = /var\(--ease(?!-linear)[\w-]*|cubic-bezier\(|(?<![\w-])ease-(?:in|out|in-out)(?![\w-])/g
const ICON_SIZES = new Set([12, 14, 16, 20, 24])
const counts = {}
const bump = (rule, file, n) => {
  if (!n) return
  counts[rule] ??= {}
  counts[rule][file] = (counts[rule][file] ?? 0) + n
}
const countOf = (text, re) => [...text.matchAll(re)].length

for (const file of files(`${renderer}/**/*.css`)) {
  if (file.endsWith('tokens.generated.css')) continue
  const text = readFileSync(resolve(root, file), 'utf8')
  for (const m of text.matchAll(/(?<![\w-])(transition|transition-property|transition-timing-function|animation|animation-timing-function)\s*:\s*([^;{}]*)/g)) {
    bump('ease', file, countOf(m[2], EASE_CSS))
    if (m[1].startsWith('transition')) bump('layout-transition', file, countOf(m[2], LAYOUT_PROPS))
  }
  for (const m of text.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;{}]*)/g)) {
    if (/\d(?:px|rem|em)\b/.test(m[1]) && !m[1].includes('var(')) bump('radius-literal', file, 1)
  }
  for (const m of text.matchAll(/box-shadow\s*:\s*([^;{}]*)/g)) {
    const value = m[1].trim()
    if (!value.includes('var(') && !/^(?:none|inherit|initial|unset)\b/.test(value)) bump('shadow-literal', file, 1)
  }
  bump('weight-700', file, countOf(text, /font-weight\s*:\s*(?:700|bold)\b/g))
}

for (const file of files(`${renderer}/**/*.{ts,tsx}`)) {
  const text = readFileSync(resolve(root, file), 'utf8')
  bump('ease', file, countOf(text, EASE_TSX))
  for (const m of text.matchAll(/transition-\[([^\]]+)\]|\[transition:([^\]]+)\]/g)) bump('layout-transition', file, countOf((m[1] ?? m[2]).replaceAll('_', ' ').replaceAll(',', ' '), LAYOUT_PROPS))
  bump('radius-literal', file, countOf(text, /rounded(?:-[a-z]+)?-\[[\d.]+(?:px|rem)\]/g))
  if (file.endsWith('.tsx')) for (const m of text.matchAll(/(?<![\w-])size=\{(\d+)\}/g)) if (!ICON_SIZES.has(Number(m[1]))) bump('icon-size', file, 1)
}

if (process.argv.includes('--update')) {
  const sorted = Object.fromEntries(Object.keys(counts).sort().map((rule) => [rule, Object.fromEntries(Object.entries(counts[rule]).sort(([a], [b]) => a.localeCompare(b)))]))
  writeFileSync(BASELINE, JSON.stringify(sorted, null, 2) + '\n')
  console.log(`已写入棘轮基线 ${relative(root, BASELINE)}`)
} else {
  const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {}
  let improved = 0
  for (const [rule, byFile] of Object.entries(counts)) {
    for (const [file, n] of Object.entries(byFile)) {
      const allowed = baseline[rule]?.[file] ?? 0
      if (n > allowed) problems.push(`${file}  棘轮 ${rule}：${n} 处，基线 ${allowed}（只许减少，规则说明在本脚本的“棘轮”注释）`)
    }
  }
  for (const [rule, byFile] of Object.entries(baseline)) for (const [file, n] of Object.entries(byFile)) improved += Math.max(0, n - (counts[rule]?.[file] ?? 0))
  if (improved) console.log(`棘轮：比基线少 ${improved} 处，可用 --update 收紧基线`)
}

if (problems.length) {
  console.error(problems.join('\n'))
  console.error(`\nUI 规范检查：${problems.length} 处不合规（规则见 .local-docs 的 UI 风格规范；颜色、阴影来自 src/renderer/src/design/tokens.json）`)
  process.exit(1)
}
console.log(`UI 规范检查通过：${relative(root, resolve(root, renderer))} 下无调色板色、写死阴影、transition-all，T3 版面 CSS 只引用令牌`)
