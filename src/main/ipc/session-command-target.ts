import type { ExpectedRuntimeOwner } from '../../shared/ipc'
import type { SessionHost } from '../session-host'
import { requiredSessionActionAgent, sessionActionAgent, sessionActionChanged } from './session-action-target'

export async function abortBashFor(host: Pick<SessionHost, 'ac' | 'runners'>, expected: ExpectedRuntimeOwner): Promise<void> {
  const agent = requiredSessionActionAgent(host, expected)
  if (!agent) throw new Error(sessionActionChanged())
  await agent.abortBash()
}

export async function lastAssistantTextFor(host: Pick<SessionHost, 'ac' | 'runners'>, expected?: ExpectedRuntimeOwner): Promise<string | null> {
  return sessionActionAgent(host, expected)?.lastAssistantText() ?? null
}
