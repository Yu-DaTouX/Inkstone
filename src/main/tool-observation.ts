import { AsyncLocalStorage } from 'node:async_hooks'
import type { FileDiff } from '../shared/ipc'

// pi emits tool_execution_start before preflight. Only the authenticated host
// handler gives us an independent execution boundary for a host-backed call.
export interface ToolObservation {
  callId: string
  tool?: string
  attempt: number
  requestedAt?: number
  endedAt?: number
  elapsedMs: number
  outcome: 'pending' | 'ok' | 'error' | 'cancelled' | 'denied'
  executed?: boolean
  hostCalls?: number
  hostMs?: number
  resourceWaitMs?: number
  approvalId?: string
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

  start(callId: string, tool?: string, requestedAt = Date.now()): void {
    if (!callId || this.calls.has(callId)) return
    this.calls.set(callId, {
      start: performance.now(),
      observation: {
        callId,
        ...(tool ? { tool } : {}),
        attempt: this.attempt,
        requestedAt,
        elapsedMs: 0,
        outcome: 'pending'
      }
    })
  }

  approval(callId: string, decision: ToolObservation['approval'], waitMs: number, approvalId?: string): void {
    const call = this.calls.get(callId)?.observation
    if (!call || call.outcome !== 'pending') return
    call.approval = decision
    call.approvalMs = (call.approvalMs ?? 0) + Math.max(0, waitMs)
    if (approvalId) call.approvalId = approvalId
  }

  async host<T>(callId: string | undefined, run: () => Promise<T>): Promise<T> {
    const call = callId ? this.calls.get(callId)?.observation : undefined
    if (!call || call.outcome !== 'pending') return run()
    call.hostCalls = (call.hostCalls ?? 0) + 1
    call.executed = true
    const start = performance.now()
    try {
      return await current.run(call, run)
    } finally {
      call.hostMs = (call.hostMs ?? 0) + Math.round(performance.now() - start)
    }
  }

  end(callId: string, outcome: ToolObservation['outcome'], fileStatus?: FileDiff['status'], endedAt = Date.now()): void {
    const match = this.calls.get(callId)
    if (!match || match.observation.outcome !== 'pending') return
    match.observation.outcome = outcome
    match.observation.elapsedMs = Math.round(performance.now() - match.start)
    match.observation.endedAt = endedAt
    if (match.observation.executed === undefined) {
      match.observation.executed = outcome === 'ok' || outcome === 'error' || (match.observation.hostCalls ?? 0) > 0
    }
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
