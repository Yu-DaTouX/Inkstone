import { escapeRegExp } from './escape'
import { visibleTextOfBlock } from './thinking-narration'

const HEAD_KEEP = 100 * 1024
const TAIL_KEEP = 300 * 1024
const MAX_TOKENS = 6
const SNIPPET_RADIUS = 36

function visibleText(line: string): string {
  if (!line.includes('"message"')) return ''
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return ''
  }
  const message = (parsed as { message?: { role?: unknown; content?: unknown } } | null)?.message
  if (!message || (message.role !== 'user' && message.role !== 'assistant')) return ''
  const content = message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const part of content) {
    const text = message.role === 'assistant' ? visibleTextOfBlock(part) : part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' ? (part as { text?: unknown }).text : null
    if (typeof text === 'string' && text.trim()) parts.push(text)
  }
  return parts.join('\n')
}

export function createSearchTextCollector(): { append(line: string): void; finish(): string } {
  let head = ''
  const tail: string[] = []
  let first = 0
  let tailLength = 0
  let length = 0
  return {
    append(line) {
      const text = visibleText(line).replace(/\s+/g, ' ').trim()
      if (!text) return
      const part = `${length ? '\n' : ''}${text}`
      if (head.length < HEAD_KEEP) head += part.slice(0, HEAD_KEEP - head.length)
      tail.push(part)
      tailLength += part.length
      while (tailLength > TAIL_KEEP) {
        const excess = tailLength - TAIL_KEEP
        if (tail[first].length <= excess) {
          tailLength -= tail[first].length
          tail[first++] = ''
        } else { tail[first] = tail[first].slice(excess); tailLength -= excess }
      }
      if (first >= 1024 && first * 2 >= tail.length) {
        tail.splice(0, first)
        first = 0
      }
      length += part.length
    },
    finish() {
      const end = tail.join('')
      if (length <= TAIL_KEEP) return end
      if (length <= HEAD_KEEP + TAIL_KEEP) return head + end.slice(HEAD_KEEP + TAIL_KEEP - length)
      return `${head}\n…\n${end}`
    }
  }
}

export function extractSearchText(jsonl: string): string {
  const collector = createSearchTextCollector()
  let offset = 0
  while (offset < jsonl.length) {
    const end = jsonl.indexOf('\n', offset)
    collector.append(jsonl.slice(offset, end < 0 ? undefined : end))
    if (end < 0) break
    offset = end + 1
  }
  return collector.finish()
}

export function queryTokens(query: string): string[] {
  return [...new Set(query.trim().split(/\s+/).filter(Boolean))].slice(0, MAX_TOKENS)
}

export function searchPatterns(tokens: string[]): RegExp[] {
  return tokens.filter(Boolean).map(token => new RegExp(escapeRegExp(token), 'gi'))
}

export function matchText(text: string, tokens: string[] | RegExp[]): { matches: number; snippet: string } | null {
  if (!tokens.length) return null
  let matches = 0
  let first = Number.POSITIVE_INFINITY
  for (const token of tokens) {
    const re = typeof token === 'string' ? new RegExp(escapeRegExp(token), 'gi') : token
    re.lastIndex = 0
    let found = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      if (!m[0].length) return null
      found += 1
      first = Math.min(first, m.index)
      if (found >= 20) break
    }
    if (!found) return null
    matches += found
  }
  const start = Math.max(0, first - SNIPPET_RADIUS)
  const end = Math.min(text.length, first + SNIPPET_RADIUS * 2)
  const slice = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return { matches, snippet: `${start > 0 ? '…' : ''}${slice}${end < text.length ? '…' : ''}` }
}
