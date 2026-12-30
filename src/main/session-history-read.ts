import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { isForkDirective, isHostTextNotice } from '../shared/host-notice-text'
import { redactSecretText } from '../shared/redact-diagnostic'
import { isNoOutputReply } from '../shared/reply-guards'
import { isMailedMessage, parseAgentMessage } from '../shared/session-message'
import type { VisibleMessageRole } from '../shared/session-search-text'
import { isSubagentNotice, SUBAGENT_NOTICE_TAG } from '../shared/subagent-notice'
import { visibleTextOfBlock } from '../shared/thinking-narration'

export const AROUND_DEFAULT_WINDOW = 5
export const AROUND_MAX_WINDOW = 20
export const AROUND_MESSAGE_MAX_CHARS = 2_000
export const AROUND_TOOL_MAX_CHARS = 1_500
export const AROUND_TOTAL_MAX_CHARS = 16_000

export interface SessionHistoryToolSummary {
  name: string
  ok: boolean
  output?: string
}

export interface SessionHistoryTurn {
  message: string
  at: string
  from: VisibleMessageRole
  sender?: string
  text: string
  truncated?: boolean
  tools?: SessionHistoryToolSummary[]
}

export interface SessionAroundResult {
  around: string
  window: number
  messages: SessionHistoryTurn[]
  prevMessage: string | null
  nextMessage: string | null
  hasMoreBefore: boolean
  hasMoreAfter: boolean
  truncatedByBudget: boolean
}

interface RawEntry {
  id: string
  parentId: string | null
  type: string
  timestamp?: string
  message?: {
    role?: string
    content?: unknown
    toolName?: string
    isError?: boolean
  }
}

function isInjected(raw: string): boolean {
  return raw.trimStart().startsWith(`<${SUBAGENT_NOTICE_TAG}`) || isSubagentNotice(raw) || isHostTextNotice(raw) || isForkDirective(raw) || isMailedMessage(raw)
}

// 先预留足够装下整份私钥的窗口再遮蔽，避免几百 KB base64/日志触发正则平方级耗时
const REDACT_PAD_CHARS = 8_000

function clipText(raw: string, maxChars: number): { text: string; truncated: boolean } {
  const preCut = raw.length > maxChars + REDACT_PAD_CHARS
  const head = preCut ? raw.slice(0, maxChars + REDACT_PAD_CHARS) : raw
  const safe = redactSecretText(head).trim()
  const chars = Array.from(safe)
  if (chars.length <= maxChars) return { text: safe, truncated: preCut }
  return { text: `${chars.slice(0, maxChars - 1).join('')}…`, truncated: true }
}

function extractText(role: string, content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (role === 'assistant') {
      const text = visibleTextOfBlock(part)
      if (typeof text === 'string' && text) parts.push(text)
    } else if ((part as { type?: unknown }).type === 'text' && typeof (part as { text?: unknown }).text === 'string') {
      parts.push((part as { text: string }).text)
    }
  }
  return parts.join('\n')
}

async function readEntries(file: string): Promise<RawEntry[]> {
  const entries: RawEntry[] = []
  const input = createReadStream(file, { encoding: 'utf8' })
  const reader = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of reader) {
      if (!line.trim()) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }
      if (!parsed || typeof parsed !== 'object') continue
      const raw = parsed as Record<string, unknown>
      if (raw.type === 'session' || typeof raw.id !== 'string' || !raw.id) continue
      entries.push({
        id: raw.id,
        parentId: typeof raw.parentId === 'string' ? raw.parentId : null,
        type: String(raw.type ?? ''),
        timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : undefined,
        message: raw.message && typeof raw.message === 'object' ? (raw.message as RawEntry['message']) : undefined
      })
    }
  } finally {
    reader.close()
    input.destroy()
  }
  return entries
}

/** 沿目标消息所在的 parentId 分支还原完整前后链路，避免跨分叉串线 */
function buildBranchContaining(entries: readonly RawEntry[], targetId: string): RawEntry[] | null {
  const byId = new Map<string, RawEntry>()
  const children = new Map<string, RawEntry[]>()
  for (const entry of entries) {
    byId.set(entry.id, entry)
    if (entry.parentId) {
      const list = children.get(entry.parentId)
      if (list) list.push(entry)
      else children.set(entry.parentId, [entry])
    }
  }
  if (!byId.has(targetId)) return null

  const ancestors: RawEntry[] = []
  const visited = new Set<string>()
  for (let id: string | null = targetId; id;) {
    if (visited.has(id)) break
    visited.add(id)
    const entry = byId.get(id)
    if (!entry) break
    ancestors.push(entry)
    id = entry.parentId
  }
  ancestors.reverse()

  const descendants: RawEntry[] = []
  let cursor = targetId
  for (;;) {
    const nexts = children.get(cursor)
    if (!nexts?.length) break
    // 若后续有分叉，优先沿着最近追加的那支往下读
    const next = nexts[nexts.length - 1]
    if (visited.has(next.id)) break
    visited.add(next.id)
    descendants.push(next)
    cursor = next.id
  }
  return [...ancestors, ...descendants]
}

function projectBranchTurns(entries: readonly RawEntry[], includeTools: boolean): SessionHistoryTurn[] {
  const turns: SessionHistoryTurn[] = []
  const seen = new Set<string>()
  let pendingTools: SessionHistoryToolSummary[] = []

  const flushTools = (): void => {
    if (!pendingTools.length) return
    const last = turns.at(-1)
    if (last && last.from === 'assistant') {
      last.tools = [...(last.tools ?? []), ...pendingTools]
    } else {
      turns.push({
        message: '',
        at: '',
        from: 'assistant',
        text: '',
        tools: [...pendingTools]
      })
    }
    pendingTools = []
  }

  for (const entry of entries) {
    if (entry.type !== 'message' || !entry.message) continue
    const role = entry.message.role
    if (role === 'toolResult') {
      const name = typeof entry.message.toolName === 'string' && entry.message.toolName.trim() ? entry.message.toolName.trim() : 'tool'
      const ok = entry.message.isError !== true
      const summary: SessionHistoryToolSummary = { name, ok }
      if (includeTools) {
        const rawOut = extractText('toolResult', entry.message.content)
        if (rawOut.trim()) summary.output = clipText(rawOut, AROUND_TOOL_MAX_CHARS).text
      }
      pendingTools.push(summary)
      continue
    }
    if (role !== 'user' && role !== 'assistant') continue
    if (role === 'user') flushTools()

    const rawText = extractText(role, entry.message.content)
    const agent = role === 'user' ? parseAgentMessage(rawText) : null
    const body = agent ? agent.body : rawText
    const trimmed = body.trim()
    if (!trimmed) {
      if (role === 'assistant' && pendingTools.length) flushTools()
      continue
    }
    if (role === 'assistant' && isNoOutputReply(trimmed)) continue

    const at = entry.timestamp ?? ''
    const from: VisibleMessageRole = agent ? 'agent' : role === 'user' && isInjected(rawText) ? 'notice' : role
    const dedupeKey = `${from}\u0000${at}\u0000${trimmed}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)

    const clipped = clipText(body, AROUND_MESSAGE_MAX_CHARS)
    const turn: SessionHistoryTurn = {
      message: entry.id,
      at,
      from,
      ...(agent ? { sender: agent.agent } : {}),
      text: clipped.text,
      ...(clipped.truncated ? { truncated: true } : {})
    }
    if (role === 'assistant' && pendingTools.length) {
      turn.tools = [...pendingTools]
      pendingTools = []
    }
    turns.push(turn)
  }
  flushTools()
  return turns.filter((item) => item.message || item.tools?.length)
}

function turnBudgetChars(turn: SessionHistoryTurn): number {
  let total = turn.text.length + (turn.sender?.length ?? 0) + 48
  for (const tool of turn.tools ?? []) {
    total += tool.name.length + (tool.output?.length ?? 0) + 24
  }
  return total
}

export async function readSessionAroundFiles(
  files: readonly string[],
  options: { around: string; window?: number; tools?: boolean }
): Promise<SessionAroundResult | null> {
  const target = options.around.trim()
  if (!target) return null
  const requested = Math.floor(Number(options.window))
  const window = Number.isFinite(requested) && requested > 0 ? Math.min(AROUND_MAX_WINDOW, requested) : AROUND_DEFAULT_WINDOW
  const includeTools = options.tools === true

  const segmentTurns: SessionHistoryTurn[][] = []
  let foundIndex = -1
  let cursorOffset = 0

  for (const file of files) {
    let entries: RawEntry[]
    try {
      entries = await readEntries(file)
    } catch {
      continue
    }
    if (!entries.length) continue
    const branch = buildBranchContaining(entries, target)
    if (branch) {
      const turns = projectBranchTurns(branch, includeTools)
      const localIdx = turns.findIndex((item) => item.message === target)
      if (localIdx >= 0) foundIndex = cursorOffset + localIdx
      segmentTurns.push(turns)
      cursorOffset += turns.length
    } else {
      // 其他接续段按其最新分支取全量，以便跨段前后翻页
      const leaf = entries[entries.length - 1]?.id
      const active = leaf ? buildBranchContaining(entries, leaf) ?? entries : entries
      const turns = projectBranchTurns(active, includeTools)
      segmentTurns.push(turns)
      cursorOffset += turns.length
    }
  }

  if (foundIndex < 0) return null
  const all = segmentTurns.flat()
  const rawStart = Math.max(0, foundIndex - window)
  const rawEnd = Math.min(all.length - 1, foundIndex + window)

  // 从命中消息为中心向两侧扩展，严格控制在 16,000 字总预算内
  let start = foundIndex
  let end = foundIndex
  let used = turnBudgetChars(all[foundIndex])
  let truncatedByBudget = false

  while (start > rawStart || end < rawEnd) {
    let expanded = false
    if (start > rawStart) {
      const cost = turnBudgetChars(all[start - 1])
      if (used + cost <= AROUND_TOTAL_MAX_CHARS) {
        start--
        used += cost
        expanded = true
      }
    }
    if (end < rawEnd) {
      const cost = turnBudgetChars(all[end + 1])
      if (used + cost <= AROUND_TOTAL_MAX_CHARS) {
        end++
        used += cost
        expanded = true
      }
    }
    if (!expanded) {
      truncatedByBudget = true
      break
    }
  }

  const slice = all.slice(start, end + 1)
  let prevMessage: string | null = null
  for (let i = start - 1; i >= 0; i--) {
    if (all[i].message) {
      prevMessage = all[i].message
      break
    }
  }
  let nextMessage: string | null = null
  for (let i = end + 1; i < all.length; i++) {
    if (all[i].message) {
      nextMessage = all[i].message
      break
    }
  }

  return {
    around: target,
    window,
    messages: slice,
    prevMessage,
    nextMessage,
    hasMoreBefore: start > 0,
    hasMoreAfter: end < all.length - 1,
    truncatedByBudget
  }
}
