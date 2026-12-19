export interface ExecutionState {
  taskId?: string
  sessionId?: string
  sessionFile?: string
  cwd?: string
  isAgentRunning?: boolean
  isCompacting?: boolean
  isStreaming?: boolean
  pendingMessageCount?: number
}

export interface RunIdentity {
  id: string
  projectId?: string
  generation: number
}

export interface RunObservation extends RunIdentity {
  cwd: string
  createdAt: number
  lastActiveAt: number
  state: ExecutionState | null
  pendingUiCount: number
  conn: 'starting' | 'ready' | 'exited' | 'error'
  isActive: boolean
  isolation?: { state: 'waiting' | 'ready'; branch: string }
}

export function executionBusy(state: ExecutionState | null, hasRunningBash: () => boolean, pendingUiCount: () => number): boolean {
  if (state?.isAgentRunning === true || state?.isCompacting === true || state?.isStreaming === true) return true
  if ((state?.pendingMessageCount ?? 0) > 0) return true
  if (hasRunningBash()) return true
  return pendingUiCount() > 0
}

export function runEnvelope(run: RunIdentity, state: ExecutionState | null) {
  return {
    sessionId: state?.sessionId || `pending:${run.id}`,
    runId: run.id,
    ...(state?.taskId ? { taskId: state.taskId } : {}),
    ...(run.projectId ? { projectId: run.projectId } : {}),
    generation: run.generation
  }
}

export function runStatus(run: RunObservation) {
  return {
    id: run.id,
    runId: run.id,
    sessionFile: run.state?.sessionFile,
    ...(run.state?.taskId ? { taskId: run.state.taskId } : {}),
    sessionId: run.state?.sessionId,
    projectId: run.projectId,
    generation: run.generation,
    cwd: run.state?.cwd ?? run.cwd,
    running: run.state?.isAgentRunning === true,
    waiting: run.pendingUiCount > 0,
    failed: run.conn === 'error' || run.conn === 'exited',
    conn: run.conn,
    createdAt: run.createdAt,
    lastActiveAt: run.lastActiveAt,
    isActive: run.isActive,
    ...(run.isolation ? { isolation: run.isolation.state, isolationBranch: run.isolation.branch } : {})
  }
}
