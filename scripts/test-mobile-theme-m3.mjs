import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const themeTsPath = fileURLToPath(new URL('../mobile/src/theme.ts', import.meta.url))

const stubReactNative = {
  name: 'stub-react-native',
  setup(api) {
    const stubs = {
      'react-native': 'export const NativeModules = {}; export const AppState = { addEventListener() { return { remove() {} } } }; export const useColorScheme = () => "light"',
      react: 'export const useMemo = (fn) => fn(); export const useSyncExternalStore = (_subscribe, get) => get()'
    }
    api.onResolve({ filter: /^react(-native)?$/ }, (args) => ({ path: args.path, namespace: 'stub' }))
    api.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: stubs[args.path], loader: 'js' }))
  }
}

async function loadTs(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'esm', plugins: [stubReactNative] })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}

const theme = await loadTs(themeTsPath)
const m3 = await loadTs(fileURLToPath(new URL('../mobile/src/m3.ts', import.meta.url)))

const themeTs = readFileSync(themeTsPath, 'utf8')
const paletteBody = /export interface Palette extends M3Scheme \{([\s\S]*?)\}/.exec(themeTs)
assert.ok(paletteBody, 'theme.ts 里找不到 Palette 接口')
const m3Body = /export interface M3Scheme \{([\s\S]*?)\}/.exec(readFileSync(new URL('../mobile/src/m3.ts', import.meta.url), 'utf8'))
const declared = [...paletteBody[1].matchAll(/^\s*(\w+)\s*:/gm), ...m3Body[1].matchAll(/^\s*(\w+)\s*:/gm)].map((m) => m[1])
assert.ok(declared.length > 50, `Palette 键太少，疑似解析失败：${declared.join(', ')}`)

function lab(hex) {
  const n = parseInt(hex.slice(1, 7), 16)
  const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  const y = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
  return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y
}

// 插值出的色调应落在目标 L* 附近（M3 色调即 L*）
for (const target of [4, 6, 12, 17, 22, 24, 45, 65, 87, 92, 94, 96, 98]) {
  const hex = m3.tone(m3.BRAND_PALETTES.neutral, target)
  assert.ok(Math.abs(lab(hex) - target) < 1.5, `中性色调 ${target} 插值偏差过大：${hex} L*=${lab(hex).toFixed(1)}`)
}

// 模拟 Android 12+ 系统色阶（0,10,50,100…1000）：取品牌色板对应色调
const SYSTEM = [100, 99, 95, 90, 80, 70, 60, 50, 40, 30, 20, 10, 0]
const fromBrand = (palette) => SYSTEM.map((t) => m3.tone(palette, t))
const system = m3.palettesFromSystem({
  accent1: fromBrand(m3.BRAND_PALETTES.primary),
  accent2: fromBrand(m3.BRAND_PALETTES.secondary),
  accent3: fromBrand(m3.BRAND_PALETTES.tertiary),
  neutral1: fromBrand(m3.BRAND_PALETTES.neutral),
  neutral2: fromBrand(m3.BRAND_PALETTES.neutralVariant)
})
assert.ok(system, '合法的系统色阶应能解析')
assert.equal(m3.palettesFromSystem(null), null, '无动态色时回退')
assert.equal(m3.palettesFromSystem({ accent1: ['#FFF'] }), null, '色阶不完整时回退')

function contrast(a, b) {
  const y = (hex) => { const l = lab(hex); return l > 8 ? ((l + 16) / 116) ** 3 : l / (24389 / 27) }
  const [hi, lo] = [y(a), y(b)].sort((x, z) => z - x)
  return (hi + 0.05) / (lo + 0.05)
}

let checked = 0
for (const [source, palettes] of [['品牌回退', m3.BRAND_PALETTES], ['系统动态', system]]) {
  for (const mode of ['light', 'dark']) {
    const p = theme.mapPalette(palettes, mode)
    for (const key of declared) assert.match(String(p[key]), /^#[0-9A-F]{6}([0-9A-F]{2})?$/i, `${source}/${mode}.${key} 不是十六进制颜色：${p[key]}`)
    const pairs = [
      [p.fg, p.bg0, '正文 / surface'], [p.fg, p.bg1, '正文 / 列表侧栏'], [p.fg, p.surfaceContainerHigh, '正文 / 卡片'],
      [p.fgDim, p.bg0, '次要文字 / surface'], [p.fgDim, p.bg1, '次要文字 / 侧栏'],
      [p.fgMute, p.bg0, '元信息 / surface'], [p.fgMute, p.bg1, '元信息 / 侧栏'],
      [p.onPrimary, p.primary, '主按钮'], [p.onPrimaryContainer, p.primaryContainer, '主色容器'],
      [p.onSecondaryContainer, p.secondaryContainer, '选中项'], [p.onTertiaryContainer, p.tertiaryContainer, '待回答卡片'],
      [p.onErrorContainer, p.errorContainer, '错误条'], [p.fg, p.bubble, '用户气泡'],
      [p.accent, p.bg0, '链接'], [p.err, p.bg0, '失败文字']
    ]
    for (const [fg, bg, name] of pairs) {
      const ratio = contrast(fg, bg)
      assert.ok(ratio >= 4.5, `${source}/${mode} ${name}：对比度 ${ratio.toFixed(2)}:1 < 4.5`)
      checked++
    }
  }
}

const tokens = JSON.parse(readFileSync(new URL('../src/renderer/src/design/tokens.json', import.meta.url), 'utf8'))
assert.deepEqual(theme.projectData.light, tokens.data.map((row) => row[0]), '项目浅色保持设计令牌的顺序')
assert.deepEqual(theme.projectData.dark, tokens.data.map((row) => row[1]), '项目深色保持设计令牌的顺序')

console.log(`✓ 手机端 M3 色彩方案检查通过 · ${declared.length} 个角色 × 2 来源 × 2 主题，${checked} 组对比度 ≥4.5:1`)
