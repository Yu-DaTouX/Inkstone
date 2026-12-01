import './lib/test-isolate.mjs'
import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  await runAppearanceTests(ok)
})

export async function runAppearanceTests(ok) {
  await build({ entryPoints: ['src/shared/appearance.ts'], outfile: 'out/test/appearance.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const a = await import(pathToFileURL('out/test/appearance.mjs').href)

  ok(a.sanitizeFontName('  Microsoft   YaHei UI ') === 'Microsoft YaHei UI', '字体名：收空白')
  ok(a.sanitizeFontName('思源黑体 CN') === '思源黑体 CN', '字体名：允许汉字')
  ok(a.sanitizeFontName('x"; background:red') === undefined && a.sanitizeFontName('a{b}') === undefined, '字体名：引号、分号、括号拒绝')
  ok(a.sanitizeFontName('x'.repeat(65)) === undefined && a.sanitizeFontName(3) === undefined, '字体名：超长与非字符串拒绝')
  ok(a.sanitizeFontList('Helix Mono, Inter Variable') === 'Helix Mono, Inter Variable', '字体列表：保留顺序')
  ok(a.sanitizeFontList(' Helix Mono，Inter Variable、思源黑体 CN ') === 'Helix Mono, Inter Variable, 思源黑体 CN', '字体列表：中英文逗号与顿号都分隔，去空白')
  ok(a.sanitizeFontList('Inter, inter, INTER') === 'Inter', '字体列表：忽略大小写重复')
  ok(a.sanitizeFontList('Inter,') === 'Inter' && a.sanitizeFontList(' , ') === undefined, '字体列表：忽略空项，全空无效')
  ok(a.sanitizeFontList('Inter, x"; background:red') === undefined, '字体列表：任一项含非法字符就拒绝')
  ok(a.sanitizeFontList('A, B, C, D, E') === undefined && a.sanitizeFontList('A, B, C, D') === 'A, B, C, D', '字体列表：最多四个')
  ok(a.fontStackFromList('Helix Mono, Inter Variable', 'sans-serif') === '"Helix Mono", "Inter Variable", sans-serif', '字体栈：按顺序拼接并保留后备')
  ok(a.fontStackFromList('', 'sans-serif') === null && a.fontStackFromList('Inter, bad;name', 'sans-serif') === null, '字体栈：空或非法时不覆盖')
  ok(a.sanitizeFontUiPreset('maple') === 'maple' && a.sanitizeFontUiPreset('sans') === undefined && a.sanitizeFontUiPreset('serif') === 'serif' && a.sanitizeFontUiPreset('comic') === undefined, '界面字体预设：系统无衬线缺省，终端风格可落盘，未知值丢弃')
  ok(a.sanitizeFontCodePreset('maple') === 'maple' && a.sanitizeFontCodePreset('custom') === 'custom' && a.sanitizeFontCodePreset('mono') === undefined && a.sanitizeFontCodePreset('sans') === undefined, '代码字体预设：系统等宽缺省，Maple 与自定义可落盘，未知值丢弃')
  ok(a.sanitizeFontSize(15, 12, 22, 15) === undefined, '字号：等于缺省不落盘')
  ok(a.sanitizeFontSize(40, 12, 22, 15) === 22 && a.sanitizeFontSize(3, 12, 22, 15) === 12 && a.sanitizeFontSize(16.6, 12, 22, 15) === 17, '字号：夹进区间并取整')
  ok(a.sanitizeFontSize('abc', 12, 22, 15) === undefined && a.sanitizeFontSize(0, 12, 22, 15) === undefined, '字号：脏值丢弃')
  ok(a.resolveUiDensity(undefined) === 'compact' && a.resolveUiDensity('standard') === 'compact' && a.resolveUiDensity('compact') === 'compact', '密度：缺省、旧「标准」与紧凑都落到紧凑')
  ok(a.resolveUiDensity('comfortable') === 'comfortable' && a.resolveUiDensity('compact', 11) === 'compact', '密度：旧「宽松」映射为舒适，小字号保持紧凑')
  ok(a.resolveUiDensity('standard', 14) === 'comfortable' && a.resolveUiDensity('compact', 16) === 'comfortable' && a.resolveUiDensity(undefined, 13) === 'compact', '密度：旧界面字号调大（≥14）迁移为舒适')
  ok(a.resolveUiDensity('weird', 'abc') === 'compact', '密度：脏值回退紧凑')
  ok(a.sanitizeSessionBarOpacity(0) === 0 && a.sanitizeSessionBarOpacity(62) === 60 && a.sanitizeSessionBarOpacity(140) === 100 && a.sanitizeSessionBarOpacity('x') === undefined, '会话栏底色：0 可落盘，按 5 取整并夹进区间，脏值丢弃')
  ok(a.WINDOW_GLASS_DEFAULT === 'off' && a.sanitizeWindowGlass('gradient') === 'gradient' && a.sanitizeWindowGlass('side') === 'side' && a.sanitizeWindowGlass('off') === undefined && a.sanitizeWindowGlass('rainbow') === undefined, '窗口玻璃：纯色缺省，仅左栏与渐变可落盘，未知值丢弃')
  ok(a.sanitizeDarkStyle('oled') === 'oled' && a.sanitizeDarkStyle('gray') === undefined && a.sanitizeDarkStyle('black') === undefined && a.sanitizeDarkStyle(undefined) === undefined, '深色风格：OLED 黑可落盘，中性灰缺省，未知值丢弃')
  ok(a.sanitizeWindowGradient(undefined) === undefined && a.sanitizeWindowGradient({ ...a.WINDOW_GRADIENT_DEFAULT }) === undefined, '渐变：缺省值不落盘')
  ok(a.sanitizeWindowGradient({ from: '#ff7700' })?.from === '#FF7700' && a.sanitizeWindowGradient({ from: '#ff7700' })?.to === a.WINDOW_GRADIENT_DEFAULT.to, '渐变：颜色统一大写，缺的字段补缺省')
  ok(a.resolveWindowGradient({ from: 'red', to: '#12345', spread: 'x' }).from === a.WINDOW_GRADIENT_DEFAULT.from && a.resolveWindowGradient({ to: '#12345' }).to === a.WINDOW_GRADIENT_DEFAULT.to, '渐变：非六位十六进制颜色回退缺省')
  ok(a.resolveWindowGradient({ spread: 9, brightness: 0 }).spread === a.WINDOW_GRADIENT_SPREAD_MAX && a.resolveWindowGradient({ spread: 9, brightness: 0 }).brightness === a.WINDOW_GRADIENT_BRIGHTNESS_MIN, '渐变：柔化与亮度夹进区间')
  ok(a.resolveWindowGradient({ floor: 0 }).floor === 0 && a.resolveWindowGradient({ floor: 2 }).floor === a.WINDOW_GRADIENT_FLOOR_MAX && a.resolveWindowGradient({ trailSize: 0 }).trailSize === a.WINDOW_GRADIENT_TRAIL_SIZE_MIN && a.resolveWindowGradient({ trailStrength: 9 }).trailStrength === a.WINDOW_GRADIENT_TRAIL_STRENGTH_MAX && a.resolveWindowGradient({ trailLife: 0.1 }).trailLife === a.WINDOW_GRADIENT_TRAIL_LIFE_MIN, '渐变：最暗下限与拖尾参数夹进区间')
  ok(a.resolveWindowGradient({ from: '#112233', spread: 1.2, brightness: 1 }).trailLife === a.WINDOW_GRADIENT_DEFAULT.trailLife && a.sanitizeWindowGradient({ trailStrength: 1 }) === undefined && a.sanitizeWindowGradient({ trailStrength: 2 })?.trailStrength === 2, '渐变：旧存档缺新字段补缺省，仅缺省值时不落盘')
  ok(a.resolveWindowGradient({ spread: 1.234 }).spread === 1.25 && a.sanitizeWindowGradient({ trail: false })?.trail === false, '渐变：按 0.05 取整，拖尾可关')
}
