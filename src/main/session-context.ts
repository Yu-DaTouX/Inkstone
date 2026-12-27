import type { SessionSelection } from '../shared/ipc'
import { compactedContextEstimate, contextFromEntry, estimatePiTokens } from './compaction'
import { entryMessage } from './normalize'
import { branchEntries } from './session-branch'

type Context = NonNullable<SessionSelection['context']>
type Message = Record<string, unknown>

interface BranchCompaction {
  summary: string
  from: ReturnType<typeof contextFromEntry>
  keptFound?: boolean
}

const positive = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)

// 与 pi 的 getContextUsage 同口径：中止、出错或全零的用量不算。
function usageTokens(message: Message): number {
  if (message.role !== 'assistant' || message.stopReason === 'aborted' || message.stopReason === 'error') return 0
  const usage = message.usage as Record<string, unknown> | undefined
  if (!usage) return 0
  return positive(usage.totalTokens) ||
    positive(usage.input) + positive(usage.output) + positive(usage.cacheRead) + positive(usage.cacheWrite)
}

function antigravityContext(message: Message, modelId: string): Context | undefined {
  if (message.provider !== 'antigravity' || message.model !== modelId) return undefined
  const context = (message.yanAntigravityTurn as { context?: { used?: unknown; size?: unknown } } | undefined)?.context
  const contextWindow = positive(context?.size)
  return typeof context?.used === 'number' && context.used >= 0 && contextWindow ? { tokens: context.used, contextWindow } : undefined
}

// 没有运行进程时从会话文件恢复最后一次已知的上下文占用；没有依据时返回 undefined，不凭空估算。
export function contextOfBranch(file: Buffer, antigravityModel?: string): Context | undefined {
  let measured: Context | undefined
  let compaction: BranchCompaction | undefined
  const after: Message[] = []
  const kept: Message[] = []
  for (const entry of branchEntries(file, (type) =>
    type === 'compaction' || (!measured && (type === 'message' || type === 'custom_message' || type === 'branch_summary')))) {
    if (entry.type === 'compaction' && !compaction) {
      compaction = { summary: typeof entry.summary === 'string' ? entry.summary : '', from: contextFromEntry(entry) }
      if (measured || antigravityModel) break
      if (!compaction.from?.firstKeptEntryId) break
      continue
    }
    if (measured) continue
    // 改写过的上下文与之前的用量对不上，要等下一次回复。
    if (entry.type === 'context_edit') return undefined
    const message = entryMessage(entry) as Message | null
    if (message && !compaction) {
      if (antigravityModel && message.role === 'assistant') {
        measured = antigravityContext(message, antigravityModel)
        if (!measured) return undefined
        continue
      }
      const tokens = antigravityModel ? 0 : usageTokens(message)
      if (tokens) {
        const trailing = estimatePiTokens(after)
        measured = { tokens: tokens + trailing, ...(trailing ? { estimated: true as const } : {}) }
        continue
      }
    }
    if (message) (compaction ? kept : after).push(message)
    if (compaction && entry.id === compaction.from?.firstKeptEntryId) {
      compaction.keptFound = true
      break
    }
  }
  const from = compaction?.from ? { contextFrom: compaction.from } : {}
  if (measured) return { ...measured, ...from }
  if (!compaction?.summary || antigravityModel) return undefined
  const tokens = compactedContextEstimate([
    { role: 'compactionSummary', summary: compaction.summary },
    ...(compaction.keptFound ? kept : []),
    ...after
  ])
  return tokens === undefined ? undefined : { tokens, estimated: true, ...from }
}
