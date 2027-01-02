import { isLiveTerminalJob, type TerminalJob } from '../../../../shared/terminal-jobs'
import type { Store } from '../../state/store'

export function terminalAwaitingConfirm(approvals: Store['approvals'], sessionId: string | null): boolean {
  return approvals.some((request) => request.tool === 'terminal' && !request.subagentId && request.phase !== 'resolved' && (!request.sessionId || !sessionId || request.sessionId === sessionId))
}

export function isLiveAgentJob(job: TerminalJob): boolean {
  return job.kind !== 'bash' && isLiveTerminalJob(job)
}

interface TerminalPaneJob {
  command: string
  startedAt: number
}

type TerminalPaneJobs = ReadonlyMap<string, TerminalPaneJob>

/** 每个终端里 Agent 还在跑的那条命令 */
export function createTerminalPaneJobsSelector() {
  let previousJobs: readonly TerminalJob[] | undefined
  let previousIds: readonly string[] = []
  let previous: TerminalPaneJobs = new Map()
  return (jobs: readonly TerminalJob[], ids: readonly string[]): TerminalPaneJobs => {
    if (jobs === previousJobs && ids.length === previousIds.length && ids.every((id, index) => id === previousIds[index])) return previous
    previousJobs = jobs
    previousIds = ids
    const next = new Map<string, TerminalPaneJob>()
    const paneIds = new Set(ids)
    for (const job of jobs) {
      if (!paneIds.has(job.terminalId) || !isLiveAgentJob(job) || next.has(job.terminalId)) continue
      next.set(job.terminalId, { command: job.command, startedAt: job.startedAt })
    }
    const same = next.size === previous.size && [...next].every(([id, job]) => previous.get(id)?.command === job.command && previous.get(id)?.startedAt === job.startedAt)
    if (!same) previous = next
    return previous
  }
}
