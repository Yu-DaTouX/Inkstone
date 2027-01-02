import type { FastMode } from './fast-mode'
import type { SubagentBrief, SubagentResult } from './subagent-brief'
import type { SessionContextUsage, UIMessage, UIMessageImage } from './ui-message'

export type SubagentReviewState = 'none' | 'pending' | 'conflict' | 'merged' | 'discarded' | 'archived'

export interface SubagentDiffSummary {
  files: number
  additions: number
  deletions: number
  paths: string[]
  truncated: boolean
  patchPath?: string
  skippedLinks?: string[]
  skippedLinkCount?: number
}

export interface SubagentUsageTotals {
  input: number | null
  output: number | null
  cacheRead: number | null
  cacheWrite: number | null
  totalTokens: number | null
  cost: number | null
  reportedMessages: number
}

/** 已从列表清除或自动清理的运行花掉的用量；按归属会话合并，会话合计仍要算进去 */
export interface ClearedSubagentUsage {
  parentSessionId?: string
  parentRunId?: string
  tokens: number
  cost: number
}

export type SubagentEndReason = 'completed' | 'timeout' | 'budget' | 'model-error' | 'startup' | 'exited' | 'failed' | 'stopped' | 'interrupted'

export interface SubagentStopResult {
  ok: boolean
  error?: string
  noop?: boolean
  before?: SubagentRun['status']
}

export interface SubagentRun {
  id: string
  task: string
  images?: UIMessageImage[]
  followUp?: string
  userMessages?: string[]
  pendingMessages?: string[]
  quotaWait?: SubagentQuotaWait
  cwd: string
  parentSessionId?: string
  parentRunId?: string
  parentGeneration?: number
  parentTaskId?: string
  parentMessageId?: string
  parentMessageIds?: string[]
  anchoredAt?: number
  projectId?: string
  isolation: 'worktree' | 'controlled-cwd' | 'shared-cwd'
  fork?: boolean
  sideQuestion?: boolean
  resultPath?: string
  savedOutputsPath?: string
  pendingOutputs?: { path: string; files: string[] }
  model?: string
  modelPinned?: boolean
  mcp?: boolean
  thinkingLevel?: string
  fastMode?: FastMode
  contextUsage?: SessionContextUsage
  status: 'starting' | 'running' | 'done' | 'error' | 'cancelled'
  startedAt: number
  endedAt?: number
  // 本轮起算点（额度等待会顺延）；activeMs 是之前各轮累计的运行时长，续派间隔不计入
  activeSince?: number
  activeMs?: number
  latestActivity?: string
  progressWarning?: string
  transcript: UIMessage[]
  transcriptOmitted?: boolean
  diff?: SubagentDiffSummary
  review: SubagentReviewState
  worktreeNeedsReview?: true
  error?: string
  endReason?: SubagentEndReason
  launchFailed?: boolean
  dismissedAt?: number
  toolCalls?: number
  wrapUp?: { reason: 'timeout' | 'budget'; since: number }
  recovery?: SubagentRecovery
  usage?: SubagentUsageTotals
  brief?: SubagentBrief
  result?: SubagentResult
  resumable?: { ok: boolean; reason?: string }
}

export function subagentActiveMs(run: Pick<SubagentRun, 'startedAt' | 'endedAt' | 'activeSince' | 'activeMs' | 'quotaWait'>, now: number): number {
  const end = run.endedAt ?? run.quotaWait?.since ?? now
  return (run.activeMs ?? 0) + Math.max(0, end - (run.activeSince ?? run.startedAt))
}

export interface SubagentQuotaWait {
  since: number
  resetAt?: number
  accounts: number
  needsAccount?: boolean
}

export function subagentQuotaProvider(model: string | undefined): string | undefined {
  const slash = model?.indexOf('/') ?? -1
  return slash > 0 ? model?.slice(0, slash).trim().toLowerCase() || undefined : undefined
}

export function subagentQuotaAttentionProviders(runs: readonly Pick<SubagentRun, 'model' | 'status' | 'quotaWait'>[]): Set<string> {
  const providers = new Set<string>()
  for (const run of runs) {
    if (run.status !== 'running' || !run.quotaWait?.needsAccount) continue
    const provider = subagentQuotaProvider(run.model)
    if (provider) providers.add(provider)
  }
  return providers
}

export interface SubagentRecovery {
  piRetries?: number
  piMaxRetries?: number
  resumed?: boolean
}
