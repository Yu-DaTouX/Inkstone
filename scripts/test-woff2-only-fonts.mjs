import { runSuite } from './lib/test-suite.mjs'
import { stripFontFallbacks } from './design/woff2-only-fonts.mjs'

export function runWoff2OnlyFontsTests(ok) {
  const fontsource = "@font-face {\n  font-family: 'LXGW WenKai';\n  src: url(./files/a.woff2) format('woff2'), url(./files/a.woff) format('woff');\n}"
  ok(stripFontFallbacks(fontsource).includes("src: url(./files/a.woff2) format('woff2');"), '@fontsource 的 woff 后备被去掉')
  ok(!stripFontFallbacks(fontsource).includes('a.woff)'), '去掉后不再引用 woff 文件')

  const katex = '@font-face{font-display:block;src:url(fonts/K.woff2) format("woff2"),url(fonts/K.woff) format("woff"),url(fonts/K.ttf) format("truetype")}'
  ok(stripFontFallbacks(katex) === '@font-face{font-display:block;src:url(fonts/K.woff2) format("woff2")}', 'KaTeX 压缩 CSS 里以 } 结尾的 src 也能处理')

  const variable = "@font-face { src: url(./files/b.woff2) format('woff2-variations'); }"
  ok(stripFontFallbacks(variable) === variable, '只有 woff2 的 src 保持原样')

  const ttfOnly = "@font-face { src: url(./x.ttf) format('truetype'); }"
  ok(stripFontFallbacks(ttfOnly) === ttfOnly, '没有 woff2 时保留原有格式，不会把字体整个删掉')

  const local = '@font-face{src:local("Maple Mono CN"),url("./m.woff2")format("woff2");}'
  ok(stripFontFallbacks(local) === local, 'local() 和紧挨着的 format 写法保持原样')

  const commaInUrl = "@font-face { src: url('./a,b.woff2') format('woff2'), url('./a,b.woff') format('woff'); }"
  ok(stripFontFallbacks(commaInUrl) === "@font-face { src: url('./a,b.woff2') format('woff2'); }", '引号内的逗号不会被当成分隔符')

  const plain = '.a { src: url(x.woff) format("woff"); }'
  ok(stripFontFallbacks(plain) === plain, '不含 @font-face 的 CSS 不改')
}

await runSuite(import.meta.url, runWoff2OnlyFontsTests)
