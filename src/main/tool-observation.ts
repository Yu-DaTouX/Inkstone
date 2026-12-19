import { AsyncLocalStorage } from 'node:async_hooks'
import type { FileDiff } from '../shared/ipc'

// pi emits tool_execution_start before preflight. Only the authenticated host
// handler gives us an independent execution boundary for a host-backed call.
export interface ToolObservation {
  callId: string
  attempt: number
  elapsedMs: number
  outcome: 'pending' | 'ok' | 'error' | 'cancelled' | 'denied'
  hostCalls?: number
  hostMs?: number
  resourceWaitMs?: number
  approvalMs?: number
  approval?: 'deny' | 'allow' | 'timeout' | 'cancelled'
  fileStatus?: FileDiff['status']
}

const current = new AsyncLocalStorage<ToolObservation>()

export function resourceWaitTimer(): (() => void) | undefined {
  const call = current.getStore()
  if (!call) return undefined
  const start = performance.now()
  return () => {
    call.resourceWaitMs = (call.resourceWaitMs ?? 0) + Math.round(performance.now() - start)
  }
}

export class ToolObservations {
  private readonly calls = new Map<string, { start: number; observation: ToolObservation }>()
  attempt = 0

  start(callId: string): void {
    if (!callId || this.calls.has(callId)) return
    this.calls.set(callId, {
      start: performance.now(),
      observation: { callId, attempt: this.attempt, elapsedMs: 0, outcome: 'pending' }
    })
  }

  approval(callId: string, decision: ToolObservation['approval'], waitMs: number): void {
    const call = this.calls.get(callId)?.observation
    if (!call || call.outcome !== 'pending') return
    call.approval = decision
    call.approvalMs = (call.approvalMs ?? 0) + Math.max(0, waitMs)
  }

  async host<T>(callId: string | undefined, run: () => Promise<T>): Promise<T> {
    const call = callId ? this.calls.get(callId)?.observation : undefined
    if (!call || call.outcome !== 'pending') return run()
    call.hostCalls = (call.hostCalls ?? 0) + 1
    const start = performance.now()
    try {
      return await current.run(call, run)
    } finally {
      call.hostMs = (call.hostMs ?? 0) + Math.round(performance.now() - start)
    }
  }

  end(callId: string, outcome: ToolObservation['outcome'], fileStatus?: FileDiff['status']): void {
    const match = this.calls.get(callId)
    if (!match || match.observation.outcome !== 'pending') return
    match.observation.outcome = outcome
    match.observation.elapsedMs = Math.round(performance.now() - match.start)
    if (fileStatus) match.observation.fileStatus = fileStatus
  }

  cancelPending(): void {
    for (const { observation } of this.calls.values()) {
      if (observation.outcome === 'pending') this.end(observation.callId, 'cancelled')
    }
  }

  snapshot(): ToolObservation[] {
    const now = performance.now()
    return Array.from(this.calls.values(), ({ start, observation }) => ({
      ...observation,
      elapsedMs: observation.outcome === 'pending' ? Math.round(now - start) : observation.elapsedMs
    }))
  }
}
