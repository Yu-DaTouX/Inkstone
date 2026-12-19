// 文件版本不变时，用单字与相邻两字的哈希位图排除不可能命中的会话，不再重读原文件。
// 位图是有损指纹，不能还原文本；只会多判“可能命中”，不会漏掉正则能匹配到的文件。

let foldTable: Uint16Array | undefined

// 与非 unicode 模式 /i 的 Canonicalize 一致：单码元大写映射，非 ASCII 不折成 ASCII
function folds(): Uint16Array {
  if (foldTable) return foldTable
  const table = new Uint16Array(65536)
  for (let code = 0; code < 65536; code++) {
    const upper = String.fromCharCode(code).toUpperCase()
    const folded = upper.length === 1 ? upper.charCodeAt(0) : code
    table[code] = code >= 128 && folded < 128 ? code : folded
  }
  return (foldTable = table)
}

const MIN_BITS = 1 << 13
const MAX_BITS = 1 << 18
const UNIGRAM_SALT = 0x9e3779b9

function mix(key: number): number {
  let h = Math.imul(key ^ (key >>> 16), 0x7feb352d)
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b)
  return (h ^ (h >>> 16)) >>> 0
}

export function buildSearchSignature(text: string): Uint32Array {
  const table = folds()
  let bits = MIN_BITS
  while (bits < text.length && bits < MAX_BITS) bits <<= 1
  const words = new Uint32Array(bits >>> 5)
  const mask = bits - 1
  let previous = -1
  for (let i = 0; i < text.length; i++) {
    const current = table[text.charCodeAt(i)]
    let at = mix(current ^ UNIGRAM_SALT) & mask
    words[at >>> 5] |= 1 << (at & 31)
    if (previous >= 0) {
      at = mix(((previous << 16) | current) >>> 0) & mask
      words[at >>> 5] |= 1 << (at & 31)
    }
    previous = current
  }
  return words
}

function has(words: Uint32Array, key: number): boolean {
  const at = mix(key) & (words.length * 32 - 1)
  return (words[at >>> 5] & (1 << (at & 31))) !== 0
}

export function signatureMayMatch(words: Uint32Array, tokens: readonly string[]): boolean {
  const table = folds()
  for (const token of tokens) {
    if (!token) continue
    if (token.length === 1) {
      if (!has(words, table[token.charCodeAt(0)] ^ UNIGRAM_SALT)) return false
      continue
    }
    for (let i = 1; i < token.length; i++) {
      const key = ((table[token.charCodeAt(i - 1)] << 16) | table[token.charCodeAt(i)]) >>> 0
      if (!has(words, key)) return false
    }
  }
  return true
}
