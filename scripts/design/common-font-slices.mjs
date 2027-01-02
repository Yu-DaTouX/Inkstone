// Maple Mono CN 收了两万多个汉字，切成 239 片、9.3 MB；代码里用得到的基本都在 GB2312 里。
// 只留含 GB2312 汉字或任何非汉字（标点、全角符号、连字、框线、图标字形）的片，留下的文件原样不动；
// 其余生僻字和繁体字落到字体栈里的思源黑体。

const PACKAGE_CSS = '/node_modules/@mogeko/maple-mono-cn/dist/font/result.css'

function gb2312Han() {
  const decoder = new TextDecoder('gbk')
  const codes = new Set()
  for (let lead = 0xb0; lead <= 0xf7; lead++) {
    for (let trail = 0xa1; trail <= 0xfe; trail++) {
      if (lead === 0xd7 && trail > 0xf9) continue
      codes.add(decoder.decode(Uint8Array.of(lead, trail)).codePointAt(0))
    }
  }
  return codes
}

const isHan = (code) => (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff) || code >= 0x20000

export function unicodeRange(text) {
  const codes = []
  for (const [, first, last] of text.matchAll(/U\+([0-9a-f]+)(?:-([0-9a-f]+))?/gi)) {
    for (let code = parseInt(first, 16), end = parseInt(last ?? first, 16); code <= end; code++) codes.push(code)
  }
  return codes
}

export function dropRareSlices(css) {
  const common = gb2312Han()
  return css.replace(/@font-face\s*\{[^}]*\}\s*/g, (face) => {
    const range = /unicode-range\s*:\s*([^;}]+)/.exec(face)?.[1]
    if (!range) return face
    return unicodeRange(range).some((code) => common.has(code) || !isHan(code)) ? face : ''
  })
}

export function commonFontSlices() {
  return {
    name: 'common-font-slices',
    enforce: 'pre',
    transform(code, id) {
      if (!id.replaceAll('\\', '/').split('?')[0].endsWith(PACKAGE_CSS)) return undefined
      return { code: dropRareSlices(code), map: null }
    }
  }
}
