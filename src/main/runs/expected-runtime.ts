import { RuntimeRef } from '../../shared/runs'

export type ExpectedRuntimeInput = RuntimeRef

export function normalizeExpectedRuntime(input: unknown): ExpectedRuntimeInput | null | 'invalid' {
  if (input === undefined || input === null) return null
  if (typeof input !== 'object') return 'invalid'
  const { sessionId, runId, generation, taskId } = input as Record<string, unknown>
  if (taskId !== undefined && (typeof taskId !== 'string' || !taskId || taskId.length > 128)) return 'invalid'
  if (sessionId !== undefined && (typeof sessionId !== 'string' || !sessionId)) return 'invalid'
  if (runId !== undefined && (typeof runId !== 'string' || !runId)) return 'invalid'
  if (generation !== undefined && (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation <= 0)) return 'invalid'
  if (sessionId === undefined && runId === undefined && generation === undefined) return 'invalid'
  return { sessionId, runId, generation, ...(taskId ? { taskId } : {}) }
}
