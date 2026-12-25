import type {
  MessageId,
  OrchestrationV2ProviderFailureClass,
  OrchestrationV2RunStatus,
  PendingSubagentRequest,
  ProviderInstanceId,
  RunId
} from './contracts'

export interface ThreadRunSummary {
  readonly runId: RunId
  readonly status: OrchestrationV2RunStatus
  readonly requestedAt: string | null
  readonly startedAt: string | null
  readonly completedAt: string | null
  readonly assistantMessageId: MessageId | null
  readonly turnEnded?: boolean
}

export interface ThreadRuntimeSummary {
  readonly status: OrchestrationV2RunStatus | 'idle'
  readonly activeRunId: RunId | null
  readonly activityStartedAt?: string | null
  readonly providerInstanceId: ProviderInstanceId
  readonly providerName: string | null
  readonly lastError: string | null
  readonly lastErrorClass?: OrchestrationV2ProviderFailureClass | null
  readonly lastErrorCode?: string | null
  readonly usageLimitResetAt?: string | null
  readonly updatedAt: string
}

export type ThreadStructureRuntime = Omit<ThreadRuntimeSummary, 'updatedAt'>

const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  'preparing',
  'queued',
  'starting',
  'running',
  'waiting'
])

export function threadRuntimeIsActive(runtime: ThreadStructureRuntime | null | undefined): boolean {
  return runtime !== null && runtime !== undefined && ACTIVE_RUN_STATUSES.has(runtime.status)
}

export interface EnvironmentThreadShell {
  readonly id: string
  readonly projectId: string
  readonly title: string
  readonly interactionMode: 'default' | 'plan'
  readonly branch: string | null
  readonly worktreePath: string | null
  readonly latestRun: ThreadRunSummary | null
  readonly runtime: ThreadRuntimeSummary | null
  readonly blockedOnThreadWait: boolean
  readonly latestUserAuthoredMessageAt: string | null
  readonly hasPendingApprovals: boolean
  readonly hasPendingUserInput: boolean
  readonly pendingSubagentRequest: PendingSubagentRequest | null
  readonly pendingGuestMessageCount: number
  readonly hasActionableProposedPlan: boolean
  readonly itemCount: number
  readonly createdAt: string
  readonly updatedAt: string
  readonly archivedAt: string | null
  readonly snoozedUntil: string | null
  readonly snoozedAt: string | null
  readonly pinnedAt: string | null
  readonly lastVisitedAt: string | null
}
