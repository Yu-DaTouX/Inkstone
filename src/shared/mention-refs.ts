export type MentionKind = 'file' | 'session' | 'memory' | 'artifact'

export interface ParsedMentionQuery {
  kind: MentionKind | null
  term: string
  explicitPrefix: boolean
}

export interface MentionKindHint {
  kind: MentionKind
  prefix: string
  labelZh: string
  labelEn: string
  hintZh: string
  hintEn: string
}

export interface MentionCandidate {
  id: string
  kind: MentionKind
  label: string
  description: string
  insertValue: string
}

const KIND_ALIASES: Readonly<Record<string, MentionKind>> = {
  file: 'file',
  f: 'file',
  '文件': 'file',
  session: 'session',
  chat: 'session',
  s: 'session',
  '会话': 'session',
  memory: 'memory',
  mem: 'memory',
  m: 'memory',
  '记忆': 'memory',
  artifact: 'artifact',
  art: 'artifact',
  a: 'artifact',
  '制品': 'artifact',
  '成果': 'artifact'
}

export const MENTION_KIND_HINTS: readonly MentionKindHint[] = [
  { kind: 'file', prefix: 'file:', labelZh: '@file:', labelEn: '@file:', hintZh: '按文件/目录路径筛选', hintEn: 'Filter files and folders' },
  { kind: 'session', prefix: 'session:', labelZh: '@session:', labelEn: '@session:', hintZh: '引用历史会话', hintEn: 'Reference a past session' },
  { kind: 'memory', prefix: 'memory:', labelZh: '@memory:', labelEn: '@memory:', hintZh: '引用已保存的记忆', hintEn: 'Reference a saved memory' },
  { kind: 'artifact', prefix: 'artifact:', labelZh: '@artifact:', labelEn: '@artifact:', hintZh: '引用成果制品', hintEn: 'Reference a saved artifact' }
]

export function parseMentionQuery(rawQuery: string): ParsedMentionQuery {
  const match = /^([A-Za-z\u4e00-\u9fff]{1,12})[:：](.*)$/.exec(rawQuery)
  if (!match || /^[A-Za-z]:[\\/]/.test(rawQuery)) return { kind: null, term: rawQuery, explicitPrefix: false }
  const mapped = KIND_ALIASES[match[1].toLowerCase()]
  if (!mapped) return { kind: null, term: rawQuery, explicitPrefix: false }
  return { kind: mapped, term: match[2].trim(), explicitPrefix: true }
}

export function matchingKindHints(rawQuery: string): MentionKindHint[] {
  const trimmed = rawQuery.trim().toLowerCase()
  if (!trimmed) return [...MENTION_KIND_HINTS.filter((h) => h.kind !== 'file')]
  if (trimmed.includes(':') || trimmed.includes('：')) return []
  return MENTION_KIND_HINTS.filter(
    (h) => h.prefix.startsWith(trimmed) || h.kind.startsWith(trimmed) || h.labelZh.slice(1).startsWith(trimmed)
  )
}

export function filterMentionCandidates(
  candidates: readonly MentionCandidate[],
  term: string,
  limit = 12
): MentionCandidate[] {
  const q = term.trim().toLowerCase()
  const tokens = q ? q.split(/\s+/).filter(Boolean) : []
  if (!tokens.length) return candidates.slice(0, limit)
  const matched = candidates.filter((item) => {
    const hay = `${item.label} ${item.description} ${item.insertValue}`.toLowerCase()
    return tokens.every((tok) => hay.includes(tok))
  })
  return matched.slice(0, limit)
}

export function formatMentionToken(kind: MentionKind, value: string): string {
  const clean = value.replace(/[\r\n]+/g, ' ').trim()
  if (kind === 'file') return clean
  return `${kind}:${clean}`
}
