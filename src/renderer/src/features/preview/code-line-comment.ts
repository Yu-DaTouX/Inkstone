export type CommentLang = 'zh-CN' | 'en-US'

export interface LineCommentRange {
  start: number
  end: number
}

export interface LineCommentInput {
  path: string
  start: number
  end: number
  code: string
  text: string
  lang: CommentLang
}

export const COMMENT_QUOTE_MAX_LINES = 40

export function commentRange(anchor: number, focus: number, lineCount: number): LineCommentRange | null {
  if (!Number.isInteger(anchor) || !Number.isInteger(focus)) return null
  if (!Number.isInteger(lineCount) || lineCount < 1) return null
  const first = Math.min(anchor, focus)
  const last = Math.max(anchor, focus)
  if (first < 1 || first > lineCount) return null
  return { start: first, end: Math.min(last, lineCount) }
}

export function commentQuoteLines(
  texts: readonly string[],
  firstNumber: number,
  range: LineCommentRange,
  maxLines = COMMENT_QUOTE_MAX_LINES
): string[] {
  const from = Math.max(0, range.start - firstNumber)
  const to = Math.min(texts.length - 1, range.end - firstNumber)
  if (to < from) return []
  const lines = texts.slice(from, to + 1).map((text) => text.replace(/\r$/, ''))
  if (lines.length <= maxLines) return lines
  return [...lines.slice(0, maxLines - 1), '…']
}

/** 文件内容变了：按评论原来引用的那几行，在新内容里找离原位置最近的同样一段；找不到返回 null */
export function reanchorRange(
  before: readonly string[],
  after: readonly string[],
  firstNumber: number,
  range: LineCommentRange
): LineCommentRange | null {
  const from = range.start - firstNumber
  const to = range.end - firstNumber
  if (from < 0 || to < from || to >= before.length) return null
  const block = before.slice(from, to + 1)
  const fits = (at: number): boolean => at >= 0 && at + block.length <= after.length && block.every((line, i) => after[at + i] === line)
  for (let distance = 0; distance < after.length; distance += 1) {
    for (const at of distance === 0 ? [from] : [from - distance, from + distance]) {
      if (fits(at)) return { start: at + firstNumber, end: at + block.length - 1 + firstNumber }
    }
  }
  return null
}

/** 原文找不到时把评论停在原位置附近：行号夹进新文件范围 */
export function clampRange(range: LineCommentRange, firstNumber: number, lineCount: number): LineCommentRange {
  const last = firstNumber + Math.max(0, lineCount - 1)
  const start = Math.min(Math.max(range.start, firstNumber), last)
  return { start, end: Math.min(Math.max(range.end, start), last) }
}

function quote(code: string): string {
  return code
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

export function serializeLineComment({ path, start, end, code, text, lang }: LineCommentInput): string {
  const body = String(text ?? '').trim()
  if (!body) return ''
  const target = path.replace(/\\/g, '/')
  const range = end > start
  const where =
    lang === 'en-US'
      ? range
        ? `In ${target}, lines ${start}–${end}:`
        : `In ${target}, line ${start}:`
      : range
        ? `在 ${target} 第 ${start}–${end} 行：`
        : `在 ${target} 第 ${start} 行：`
  const quoted = code.trim() ? quote(code) : ''
  return [where, quoted, body].filter(Boolean).join('\n')
}
