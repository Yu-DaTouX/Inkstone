export interface CompactionArchiveMessage {
  id: string
  role: string
  text?: string
  thinking?: string
  timestamp?: number
  toolCalls?: readonly {
    id: string
    name: string
    args?: unknown
    output?: string
    status?: string
  }[]
}

export interface CompactionIdentifier {
  token: string
  line: string
}

export const MAX_COMPACTION_IDENTIFIERS = 200
const MAX_LINE_CHARS = 160

const CODE_SPAN_RE = /`([^`\r\n]{2,120})`/g
const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]}]+/g
const PATH_OR_VER_RE = /(?:[A-Za-z]:\\[^\s"'`<>|]+|(?:\/[\w.-]+){2,}|\bv?\d+\.\d+\.\d+(?:-[\w.-]+)?\b|\b[a-f0-9]{7,40}\b)/g

const NOISE_TOKENS = new Set([
  'true', 'false', 'null', 'undefined', 'string', 'number', 'boolean', 'object',
  'return', 'const', 'let', 'var', 'async', 'await', 'function', 'import', 'export'
])

function looksLikeHandle(raw: string): boolean {
  const s = raw.trim()
  if (s.length < 2 || s.length > 120) return false
  if (NOISE_TOKENS.has(s.toLowerCase())) return false
  return /[\\/:._-]|^\d+\.\d+|\b[a-f0-9]{7,40}\b|^[A-Z][a-zA-Z0-9]{2,}/.test(s)
}

function clipLine(line: string): string {
  const compact = line.replace(/\s+/g, ' ').trim()
  if (compact.length <= MAX_LINE_CHARS) return compact
  return `${compact.slice(0, MAX_LINE_CHARS - 1)}…`
}

/**
 * 从即将被压缩的历史消息中用代码确定性地提取关键标识符（路径、URL、版本号、分支/提交哈希、符号名），
 * 每个标识符保留其最后一次被提及的上下文行，供压缩模型核对不遗漏。
 */
export function extractCompactionIdentifiers(
  messages: readonly CompactionArchiveMessage[],
  maxCount = MAX_COMPACTION_IDENTIFIERS
): CompactionIdentifier[] {
  const latest = new Map<string, { token: string; line: string; order: number }>()
  let seq = 0

  const scanText = (text: string): void => {
    for (const rawLine of text.split(/\r?\n/)) {
      const line = clipLine(rawLine)
      if (!line) continue
      const record = (token: string): void => {
        const clean = token.trim().replace(/[.,;:!?)'"]+$/, '')
        if (!looksLikeHandle(clean)) return
        seq += 1
        latest.set(clean, { token: clean, line, order: seq })
      }
      CODE_SPAN_RE.lastIndex = 0
      for (const m of rawLine.matchAll(CODE_SPAN_RE)) record(m[1])
      URL_RE.lastIndex = 0
      for (const m of rawLine.matchAll(URL_RE)) record(m[0])
      PATH_OR_VER_RE.lastIndex = 0
      for (const m of rawLine.matchAll(PATH_OR_VER_RE)) record(m[0])
    }
  }

  for (const msg of messages) {
    if (msg.text) scanText(msg.text)
    for (const call of msg.toolCalls ?? []) {
      if (call.args !== undefined) {
        const serialized = typeof call.args === 'string' ? call.args : JSON.stringify(call.args)
        if (serialized && serialized.length <= 2000) scanText(serialized)
      }
    }
  }

  const all = [...latest.values()]
  const kept = all.length > maxCount ? all.slice(all.length - maxCount) : all
  kept.sort((a, b) => a.order - b.order)
  return kept.map(({ token, line }) => ({ token, line }))
}

export function buildCompactionArchiveMarkdown(
  sessionId: string,
  messages: readonly CompactionArchiveMessage[],
  identifiers: readonly CompactionIdentifier[],
  archivedAt: Date = new Date()
): string {
  const lines: string[] = [
    `# Compaction Archive (${sessionId})`,
    '',
    `- Archived at: ${archivedAt.toISOString()}`,
    `- Messages: ${messages.length}`,
    `- Extracted identifiers: ${identifiers.length}`,
    ''
  ]

  if (identifiers.length > 0) {
    lines.push('## Identifiers', '')
    for (const item of identifiers) {
      lines.push(`- \`${item.token}\` — ${item.line}`)
    }
    lines.push('')
  }

  lines.push('## Transcript', '')
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]
    const stamp = msg.timestamp ? new Date(msg.timestamp).toISOString() : ''
    lines.push(`### ${i + 1}. ${msg.role}${stamp ? ` (${stamp})` : ''} [${msg.id}]`, '')
    if (msg.text?.trim()) {
      lines.push(msg.text.trim(), '')
    }
    for (const call of msg.toolCalls ?? []) {
      lines.push(`#### Tool: ${call.name} (${call.status ?? 'done'})`, '')
      if (call.args !== undefined) {
        lines.push('```json', typeof call.args === 'string' ? call.args : JSON.stringify(call.args, null, 2), '```', '')
      }
      if (call.output?.trim()) {
        lines.push('```text', call.output.trim(), '```', '')
      }
    }
  }

  return `${lines.join('\n').trimEnd()}\n`
}

export function formatCompactionArchiveHint(
  archivePaths: readonly string[],
  identifiers: readonly CompactionIdentifier[],
  maxListedIdentifiers = 40
): string {
  const parts: string[] = []
  if (archivePaths.length > 0) {
    parts.push(
      'Full pre-compaction transcript archived locally (keep these paths verbatim in the summary so omitted details can be read/grepped later):',
      ...archivePaths.map((p) => `- ${p}`)
    )
  }
  if (identifiers.length > 0) {
    const tail = identifiers.slice(-maxListedIdentifiers)
    parts.push(
      '<identifiers>',
      ...tail.map((item) => `- ${item.token}`),
      '</identifiers>'
    )
  }
  return parts.join('\n')
}
