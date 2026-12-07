function stripHeadingStars(line: string): string {
  const match = /^\*\*([^\s*][^*]*?)\*\*[:：]?$/.exec(line)
  return match ? match[1].trim() : line
}

export function livePeekText(text: string): string {
  const lines = text.trim().split(/\r?\n/)
  let heading = ''
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim()
    const match = /^\*\*([^\s*][^*]*?)\*\*[:：]?$/.exec(trimmed)
    if (match) {
      heading = match[1].trim()
      break
    }
  }
  if (heading) return heading.length > 160 ? heading.slice(0, 160) : heading
  const paragraphs = text.trim().split(/\n\s*\n/)
  const line = stripHeadingStars((paragraphs.at(-1) ?? '').split('\n').find((item) => item.trim())?.trim() ?? '')
  return line.length > 160 ? line.slice(0, 160) : line
}

const SENTENCE_BREAK = /(?<=[.!?])\s+|(?<=[。！？])/
const PEEK_MIN_CHARS = 40

// 收起后的预览取最后一行的末句并从句首开始，不再从半个词中间截；末句太短就往前补一两句。
export function peekText(text: string): string {
  const lines = text.trimEnd().split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = stripHeadingStars(lines[i].trim())
    if (!line) continue
    const sentences = line.split(SENTENCE_BREAK).map((part) => part.trim()).filter(Boolean)
    let out = sentences.at(-1) ?? line
    for (let k = sentences.length - 2; k >= 0 && out.length < PEEK_MIN_CHARS; k--) {
      out = `${sentences[k]}${/[。！？]$/.test(sentences[k]) ? '' : ' '}${out}`
    }
    return out.length > 160 ? out.slice(0, 160) : out
  }
  return ''
}
