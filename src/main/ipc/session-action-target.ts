import { pick } from '../../shared/ui-lang'
import type { ExpectedRuntimeOwner } from '../../shared/ipc'
import type { SessionHost } from '../session-host'

export const sessionActionChanged = (): string => pick('会话已切换，操作已取消', 'Session changed; action canceled')

export function sessionActionAgent(host: Pick<SessionHost, 'ac' | 'runners'>, expected?: ExpectedRuntimeOwner) {
  if (expected === undefined) return host.ac()
  if (!expected || typeof expected.runId !== 'string' || !expected.runId || !Number.isSafeInteger(expected.generation)) return null
  const registry = host.runners()
  const status = registry?.statuses().find(item => (item.runId ?? item.id) === expected.runId)
  if (!status || status.generation !== expected.generation || (expected.sessionId && status.sessionId !== expected.sessionId) || (expected.projectId && status.projectId !== expected.projectId)) return null
  const agent = registry?.agentOf(expected.runId)
  const state = agent?.getState()
  if (!agent || (expected.sessionId && state?.sessionId !== expected.sessionId) ||
    (expected.taskId && state?.taskId !== expected.taskId)) return null
  const retry = expected.retryOwner
  if (retry && (state?.model?.provider !== retry.provider || state.taskId !== expected.taskId ||
    state.retry?.at !== retry.at || state.retry?.attempt !== retry.attempt)) return null
  return agent
}

export function requiredSessionActionAgent(host: Pick<SessionHost, 'ac' | 'runners'>, expected: ExpectedRuntimeOwner) {
  return expected === undefined ? null : sessionActionAgent(host, expected)
}
