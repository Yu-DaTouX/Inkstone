import type { ClearedSubagentUsage, SubagentRun } from '../../../shared/ipc'
import { usageCost, usageTokenTotal } from '../../../shared/subagent-usage'
import { isLiveSubagentRun } from '../../../shared/subagent-task-rows'

export interface SubagentScope {
  sessionIds: string[]
  runIds?: string[]
}

export interface SubagentGroups {
  attached: SubagentRun[]
  detached: SubagentRun[]
  foreign: SubagentRun[]
  unattributed: SubagentRun[]
  all: SubagentRun[]
  running: number
}

export function dedupeRuns(runs: SubagentRun[]): SubagentRun[] {
  const byId = new Map<string, SubagentRun>()
  for (const run of runs) byId.set(run.id, run)
  return [...byId.values()]
}

export function normalizeSubagentPath(value?: string): string {
  return (value ?? '').trim().replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase()
}

export interface SubagentRunnerRef {
  id: string
  runId?: string
  sessionId?: string
  sessionFile?: string
  projectId?: string
  generation?: number
}

export interface SubagentViewInput {
  peekedSessionId: string | null
  peekedPath: string | null
  session: { sessionId?: string; sessionFile?: string; conversationId?: string } | null
  runners: readonly SubagentRunnerRef[]
}

export function subagentScopeForView(input: SubagentViewInput): SubagentScope {
  const peeking = !!(input.peekedSessionId || input.peekedPath)
  const sessionId = peeking ? input.peekedSessionId ?? undefined : input.session?.sessionId ?? undefined
  const path = peeking ? input.peekedPath ?? undefined : input.session?.sessionFile ?? undefined
  const conversationId = peeking ? undefined : input.session?.conversationId
  const sessionIds = [sessionId, conversationId].filter((v): v is string => !!v)
  const viewRunner = findViewRunner(input, sessionId, path)
  const viewRunnerId = viewRunner ? viewRunner.runId ?? viewRunner.id : undefined
  return { sessionIds, runIds: viewRunnerId ? [viewRunnerId] : [] }
}

function findViewRunner(
  input: SubagentViewInput,
  sessionId: string | undefined,
  path: string | undefined
): SubagentRunnerRef | undefined {
  return input.runners.find(
    (runner) =>
      (!!sessionId && sessionId.startsWith('pending:') && (runner.runId ?? runner.id) === sessionId.slice('pending:'.length)) ||
      (!!sessionId && !sessionId.startsWith('pending:') && runner.sessionId === sessionId) ||
      (!!path && !!runner.sessionFile && normalizeSubagentPath(runner.sessionFile) === normalizeSubagentPath(path))
  )
}

function belongsToScope(run: Pick<SubagentRun, 'parentSessionId' | 'parentRunId'>, ids: Set<string>, runIds: Set<string>): boolean | null {
  if (run.parentSessionId) return ids.has(run.parentSessionId)
  if (run.parentRunId && runIds.has(run.parentRunId)) return true
  return null
}

export function selectSubagentRuns(runs: SubagentRun[], scope: SubagentScope): SubagentGroups {
  const ids = new Set(scope.sessionIds.filter(Boolean))
  const runIds = new Set(scope.runIds ?? [])
  const attached: SubagentRun[] = []
  const detached: SubagentRun[] = []
  const foreign: SubagentRun[] = []
  const unattributed: SubagentRun[] = []
  for (const run of dedupeRuns(runs)) {
    const owned = belongsToScope(run, ids, runIds)
    if (owned === null) unattributed.push(run)
    else if (!owned) foreign.push(run)
    else if (run.parentMessageId) attached.push(run)
    else detached.push(run)
  }
  const all = [...attached, ...detached]
  return {
    attached,
    detached,
    foreign,
    unattributed,
    all,
    running: all.filter((run) => run.status === 'running' || run.status === 'starting').length
  }
}

export function viewSubagentRuns(input: SubagentViewInput & { subagents: SubagentRun[] }): SubagentRun[] {
  return selectSubagentRuns(input.subagents, subagentScopeForView(input)).all
}

type SubagentViewMetrics = Readonly<{ total: number; live: number; tokens: number; cost: number }>

const NO_CLEARED: ClearedSubagentUsage[] = []

interface KeptMetrics {
  cleared: ClearedSubagentUsage[]
  runners: SubagentViewInput['runners']
  sessionId: string | undefined
  path: string | undefined
  conversationId: string | undefined
  metrics: SubagentViewMetrics
}

const VIEW_METRICS_KEPT = 6
const viewMetrics = new WeakMap<SubagentRun[], KeptMetrics[]>()

export function viewSubagentMetrics(input: SubagentViewInput & { subagents: SubagentRun[]; clearedSubagentUsage?: ClearedSubagentUsage[] }): SubagentViewMetrics {
  const peeking = !!(input.peekedSessionId || input.peekedPath)
  const sessionId = peeking ? input.peekedSessionId ?? undefined : input.session?.sessionId
  const path = peeking ? input.peekedPath ?? undefined : input.session?.sessionFile
  const conversationId = peeking ? undefined : input.session?.conversationId
  const { subagents, runners, clearedSubagentUsage: cleared = NO_CLEARED } = input
  const kept = viewMetrics.get(subagents) ?? []
  const cached = kept.find((item) => item.cleared === cleared && item.runners === runners && item.sessionId === sessionId && item.path === path && item.conversationId === conversationId)
  if (cached) return cached.metrics
  const runs = viewSubagentRuns(input)
  const scope = subagentScopeForView(input)
  const ids = new Set(scope.sessionIds)
  const runIds = new Set(scope.runIds ?? [])
  const spent = cleared.filter((item) => belongsToScope(item, ids, runIds))
  const metrics = {
    total: runs.length,
    live: runs.filter(isLiveSubagentRun).length,
    tokens: spent.reduce((sum, item) => sum + item.tokens, subagentTokens(runs)),
    cost: spent.reduce((sum, item) => sum + item.cost, subagentCost(runs))
  }
  viewMetrics.set(subagents, [{ cleared, runners, sessionId, path, conversationId, metrics }, ...kept].slice(0, VIEW_METRICS_KEPT))
  return metrics
}

export interface TurnSubagentScope {
  sessionIds: string[]
  parentRunIds?: string[]
}

export function subagentRunsForTurnScope(runs: SubagentRun[], scope: TurnSubagentScope): SubagentRun[] {
  const ids = new Set(scope.sessionIds.filter(Boolean))
  const parents = new Set((scope.parentRunIds ?? []).filter(Boolean))
  return dedupeRuns(runs).filter(
    (run) => (!!run.parentSessionId && ids.has(run.parentSessionId)) || (!!run.parentRunId && parents.has(run.parentRunId))
  )
}

export function subagentCost(runs: readonly SubagentRun[]): number {
  return dedupeRuns([...runs]).reduce((sum, run) => sum + usageCost(run.usage), 0)
}

export function subagentTokens(runs: readonly SubagentRun[]): number {
  return runs.reduce((sum, run) => sum + usageTokenTotal(run.usage), 0)
}
