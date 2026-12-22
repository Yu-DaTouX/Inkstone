// 每个词切成「相邻两字 + 末字」，任意片段都能还原成连续词项的短语查询；空白断开，短语不会跨词命中。
// SQLite 的 ascii 分词器把 ASCII 标点当分隔符，所以标点先映射到私用区再入库。

const PUNCTUATION_BASE = 0xe000

let table: string[] | undefined

function foldChar(char: string): string {
  const folded = char.toUpperCase().toLowerCase()
  return folded.length === char.length ? folded : char
}

function termChar(char: string): string {
  if (char.length > 1) return foldChar(char)
  const chars = (table ??= [])
  const code = char.charCodeAt(0)
  return (chars[code] ??= code < 128 && !/[a-z0-9]/i.test(char) ? String.fromCharCode(PUNCTUATION_BASE + code) : foldChar(char))
}

export function indexTerms(text: string): string {
  let out = ''
  let previous = ''
  for (const char of text) {
    if (char.trim() === '') {
      if (previous) out += `${previous} `
      previous = ''
      continue
    }
    const current = termChar(char)
    if (previous) out += `${previous}${current} `
    previous = current
  }
  return out + previous
}

export function matchExpression(token: string): string {
  const chars = Array.from(token, termChar)
  if (chars.length === 1) return `"${chars[0]}"*`
  return `"${chars.slice(1).map((char, i) => chars[i] + char).join(' ')}"`
}
