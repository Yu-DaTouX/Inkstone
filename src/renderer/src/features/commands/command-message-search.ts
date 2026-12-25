import type { SessionSearchHit, SessionSummary, UIMessage } from '../../../../shared/ipc'
import { queryTokens, snippetAround } from '../../../../shared/session-search-text'
import { buildContentMatches, focusSnippet, shouldSearchContent } from '../sidebar/content-search'
import { shortProject as shortPath } from '../sidebar/sidebar-model'
import { commandTokens, messageSnippet, type CommandItem, type PaletteMode } from './command-items'

export const GLOBAL_MESSAGE_QUERY_DELAY = 160
export const GLOBAL_MESSAGE_LIMIT_DEFAULT = 8
export const GLOBAL_MESSAGE_LIMIT_MODE = 24
export const CURRENT_MESSAGE_LIMIT = 12

export function shouldSearchGlobalSessions(mode: PaletteMode, term: string): boolean {
  const trimmed = term.trim()
  if (!trimmed) return false
  if (mode === 'message') return trimmed.length >= 1
  if (mode === 'default') return shouldSearchContent(trimmed)
  return false
}

export function buildCurrentSessionMessageItems(
  messages: readonly Pick<UIMessage, 'id' | 'role' | 'text'>[],
  query: string,
  roleLabelOf: (role: string) => string,
  limit = CURRENT_MESSAGE_LIMIT
): CommandItem[] {
  const tokens = commandTokens(query)
  if (!tokens.length || limit <= 0) return []
  const searchTokens = queryTokens(query)
  const matched: { item: CommandItem; score: number; order: number }[] = []

  messages.forEach((message, order) => {
    const raw = message.text.trim()
    if (!raw) return
    const lower = raw.toLowerCase()
    if (!tokens.every((token) => lower.includes(token))) return
    const firstIdx = lower.indexOf(tokens[0])
    const score = firstIdx === 0 ? 0 : firstIdx > 0 && firstIdx < 120 ? 1 : 2
    const snippet = searchTokens.length ? snippetAround(raw, searchTokens) : messageSnippet(raw)
    matched.push({
      score,
      order,
      item: {
        id: `message:${message.id}`,
        group: 'message',
        label: roleLabelOf(message.role),
        description: snippet,
        matchQuery: query,
        keywords: '',
        messageId: message.id
      }
    })
  })

  matched.sort((a, b) => a.score - b.score || a.order - b.order)
  return matched.slice(0, limit).map((entry) => entry.item)
}

export interface GlobalMessageItemOptions {
  hits: readonly SessionSearchHit[]
  sessions: readonly SessionSummary[]
  titles: Readonly<Record<string, string>>
  manualTitles: Readonly<Record<string, string>>
  query: string
  excludePaths?: readonly string[]
  limit?: number
  archivedLabel: string
  matchesSuffix: string
  fallbackTitle: (updatedAt: number) => string
}

export function buildGlobalSessionMessageItems(options: GlobalMessageItemOptions): CommandItem[] {
  const limit = options.limit ?? GLOBAL_MESSAGE_LIMIT_MODE
  const matches = buildContentMatches({
    hits: options.hits,
    sessions: options.sessions,
    shownPaths: options.excludePaths ?? [],
    titleOf: (item) => options.manualTitles[item.id] ?? options.titles[item.id] ?? item.title,
    fallbackTitle: options.fallbackTitle,
    limit
  })
  if (!matches.length) return []

  const hitByPath = new Map<string, SessionSearchHit>()
  for (const hit of options.hits) {
    hitByPath.set(hit.path.replace(/\\/g, '/').toLowerCase(), hit)
  }
  const sessionByPath = new Map<string, SessionSummary>()
  for (const session of options.sessions) {
    sessionByPath.set(session.path.replace(/\\/g, '/').toLowerCase(), session)
  }

  return matches.map((match) => {
    const key = match.path.replace(/\\/g, '/').toLowerCase()
    const hit = hitByPath.get(key)
    const session = sessionByPath.get(key)
    const snippet = focusSnippet(match.snippet, options.query)
    const metaParts: string[] = []
    if (match.archived) metaParts.push(options.archivedLabel)
    if (hit && hit.matches > 1) metaParts.push(`${hit.matches} ${options.matchesSuffix}`)
    if (session?.cwd) metaParts.push(shortPath(session.cwd))
    return {
      id: `global-msg:${match.path}`,
      group: 'globalMessage' as const,
      label: match.title,
      description: snippet,
      matchQuery: options.query,
      keywords: '',
      sessionPath: match.path,
      meta: metaParts.join(' · ')
    }
  })
}

export function findMatchingMessageId(
  messages: readonly Pick<UIMessage, 'id' | 'text'>[],
  query: string
): string | null {
  const tokens = commandTokens(query)
  if (!tokens.length) return null
  let bestId: string | null = null
  let bestOverlap = 0
  for (const message of messages) {
    if (!message.text) continue
    const lower = message.text.toLowerCase()
    let overlap = 0
    for (const token of tokens) {
      if (lower.includes(token)) overlap += 1
    }
    if (overlap === tokens.length) return message.id
    if (overlap > bestOverlap) {
      bestOverlap = overlap
      bestId = message.id
    }
  }
  return bestId
}
