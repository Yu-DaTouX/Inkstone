import './lib/test-isolate.mjs'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { runSuite } from './lib/test-suite.mjs'
import { dropRareSlices, unicodeRange } from './design/common-font-slices.mjs'

const WENKAI = 'src/renderer/src/assets/fonts/lxgw-wenkai'
const MAPLE = 'node_modules/@mogeko/maple-mono-cn/dist/font'
const KNOWN_TAGS = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB']

function woff2Table(path, wanted) {
  const file = readFileSync(path)
  let at = 48
  const base128 = () => {
    let value = 0
    for (;;) {
      const byte = file[at++]
      value = value * 128 + (byte & 0x7f)
      if (!(byte & 0x80)) return value
    }
  }
  const tables = []
  for (let index = 0; index < file.readUInt16BE(12); index++) {
    const flags = file[at++]
    let tag = KNOWN_TAGS[flags & 0x3f]
    if ((flags & 0x3f) === 0x3f) {
      tag = file.toString('latin1', at, at + 4)
      at += 4
    }
    const original = base128()
    const version = flags >> 6
    const transformed = tag === 'glyf' || tag === 'loca' ? version !== 3 : version !== 0
    tables.push({ tag, length: transformed ? base128() : original })
  }
  const data = brotliDecompressSync(file.subarray(at, at + file.readUInt32BE(20)))
  let start = 0
  for (const table of tables) {
    if (table.tag === wanted) return data.subarray(start, start + table.length)
    start += table.length
  }
  throw new Error(`${path} 里没有 ${wanted} 表`)
}

function codePoints(path) {
  const cmap = woff2Table(path, 'cmap')
  const codes = new Set()
  for (let index = 0; index < cmap.readUInt16BE(2); index++) {
    const at = cmap.readUInt32BE(4 + index * 8 + 4)
    if (cmap.readUInt16BE(at) !== 12) continue
    for (let group = 0; group < cmap.readUInt32BE(at + 12); group++) {
      const entry = at + 16 + group * 12
      for (let code = cmap.readUInt32BE(entry); code <= cmap.readUInt32BE(entry + 4); code++) codes.add(code)
    }
  }
  return codes
}

function doubleByte(encoding, leads, trails) {
  const decoder = new TextDecoder(encoding)
  const text = []
  for (let lead = leads[0]; lead <= leads[1]; lead++) {
    for (const [first, last] of trails) for (let trail = first; trail <= last; trail++) text.push(decoder.decode(Uint8Array.of(lead, trail)))
  }
  return text.filter((char) => /^\p{Script=Han}$/u.test(char))
}

const gb2312 = doubleByte('gbk', [0xb0, 0xf7], [[0xa1, 0xfe]]).filter((char) => char !== '\u3007')
const big5Common = doubleByte('big5', [0xa4, 0xc6], [[0x40, 0x7e], [0xa1, 0xfe]])
// 都在《通用规范汉字表》里、不在 GB2312 里的姓名地名用字，抽查
const names = [...'喆堃珺祎玥犇镕昇翀旻彧琤璟赟烜燊婠嫄洺垚甪滘䶮𬱖𬭎𬀩𫖯']
const marks = [...'，。！？；：、“”‘’（）《》〈〉【】「」『』—…·～￥％０１２３４５６７８９ＡＺａｚ〇①⑩※→←↑↓■□●○◆★│─┌┐└┘├┤┬┴┼°±×÷≤≥≠≈∞αβγΩабвáéñüçßあいうアイウ', ...Array.from({ length: 94 }, (_, index) => String.fromCharCode(33 + index))]
const missing = (codes, chars) => chars.filter((char) => !codes.has(char.codePointAt(0)))

await runSuite(import.meta.url, async (ok) => {
  ok(gb2312.length === 6763 && big5Common.length >= 5401, `字表本身读对了：GB2312 ${gb2312.length} 字，Big5 常用 ${big5Common.length} 字`)
  for (const name of ['LXGWWenKai-Light.woff2', 'LXGWWenKai-Bold.woff2']) {
    const codes = codePoints(join(WENKAI, name))
    const lost = missing(codes, [...gb2312, ...big5Common, ...names, ...marks])
    ok(lost.length === 0, `${name}：GB2312、常用繁体、姓名用字、标点和符号都在${lost.length ? `，缺 ${lost.slice(0, 20).join('')}` : ''}`)
    ok(statSync(join(WENKAI, name)).size < 3_500_000, `${name}：没有换回 7 MB 以上的全量字体`)
  }
  ok(readdirSync(WENKAI).includes('OFL.txt'), '文楷的许可文件和字体放在一起')

  const css = readFileSync(join(MAPLE, 'result.css'), 'utf8')
  const kept = dropRareSlices(css)
  const ranges = (text) => new Set([...text.matchAll(/unicode-range:([^;}]+)/g)].flatMap((match) => unicodeRange(match[1])))
  const before = ranges(css)
  const after = ranges(kept)
  ok(missing(after, gb2312).length === 0, 'Maple：GB2312 汉字一个不少')
  const droppedOther = [...before].filter((code) => !after.has(code) && !/^\p{Script=Han}$/u.test(String.fromCodePoint(code)))
  ok(droppedOther.length === 0, `Maple：标点、全角符号、连字、框线和图标字形都留着${droppedOther.length ? `，少了 ${droppedOther.length} 个` : ''}`)
  const bytes = [...kept.matchAll(/url\("\.\/([^"]+\.woff2)"\)/g)].reduce((total, match) => total + statSync(join(MAPLE, match[1])).size, 0)
  ok(bytes > 1_000_000 && bytes < 3_500_000, `Maple：随包切片共 ${(bytes / 1e6).toFixed(1)} MB（全量 9.3 MB）`)
  ok(dropRareSlices('@font-face{src:url("./a.woff2")}') === '@font-face{src:url("./a.woff2")}', '没写 unicode-range 的字体不动')
})
