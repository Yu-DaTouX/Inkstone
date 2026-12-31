import { readFileSync } from 'node:fs'
import type { MainPush, UIMessage } from '../shared/ipc'
import { blockedQuotaWindows, isQuotaWaitError, isRateLimitError, QUOTA_RESUME_PROMPT } from '../shared/quota-resume'
import type { AgentController } from './agent'
import { atomicWriteFileSync } from './atomic-write'
import { providerQuota } from './quota'
import { QuotaResumes } from './quota-resume'
import { bindQuotaResumes } from './quota-resume-link'
import { resolveChainSession, withRemoteSession } from './remote-host'
import { isSafeSessionId } from './session-id'
import { isSessionArchived } from './session-layout'
import { getSettings } from './settings'

export function quotaTail(messages: UIMessage[], rate = false): number | undefined {
  const tail = messages.findLast(m => m.role === 'assistant' || m.role === 'user')
  if (tail?.role !== 'assistant' || !tail.error) return
  const error = tail.error.split(' 原因：').at(-1)
  if (isQuotaWaitError(error) || (rate && isRateLimitError(error))) return tail.timestamp
}

export function createQuotaHost(file: string, push: (msg: MainPush) => void, error: (e: unknown) => void, setQuotaWaiting: (waiting: boolean) => void) {
  const quota = async (provider: string) => providerQuota(provider, (await getSettings()).providerBudgets?.[provider])
  const service: QuotaResumes = new QuotaResumes({
    save: json => atomicWriteFileSync(file, json, { durable: true }),
    publish: payload => {
      setQuotaWaiting(payload.length > 0)
      push({ ch: 'quota-resumes', payload })
      push({ ch: 'sessions-changed', payload: null })
    },
    error,
    isArchived: isSessionArchived,
    quota,
    async resume(target, claim, pending, rejected) {
      const { sessionId, errorAt, provider } = target
      const resolved = await resolveChainSession(sessionId, { allowUnsaved: true })
      if (!pending()) return
      if (!resolved.ok || resolved.summary.id !== sessionId || resolved.summary.archivedAt) return service.cancel(sessionId)
      await withRemoteSession(sessionId, async (agent, _run, summary, generation, current) => {
        const matches = () => {
          const state = agent.getState()
          return current() && state?.model?.provider === provider && !state.isAgentRunning && !state.isStreaming && !state.pendingMessageCount
        }
        const tail = quotaTail(await agent.getMessages(), target.manual)
        if (!pending()) return { ok: false }
        if (summary.archivedAt || !matches() || tail !== errorAt) {
          service.cancel(sessionId)
          return { ok: false }
        }
        const result = await agent.send(QUOTA_RESUME_PROMPT, undefined, undefined, undefined, generation, undefined, () => matches() && claim())
        if (result.quotaRejected && matches() && !await isSessionArchived(sessionId)) {
          const latest = quotaTail(await agent.getMessages(), target.manual)
          if (latest === errorAt && matches()) rejected()
        }
        return result
      }, false, true)
    }
  })
  return {
    service,
    start(enabled: boolean) {
      bindQuotaResumes(service)
      let json = ''
      try { json = readFileSync(file, 'utf8') } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') error(e) }
      service.suspend()
      service.start(json, enabled)
    },
    async command(action: string, id: string | undefined, armedAt: number | undefined, agent: AgentController | null): Promise<boolean> {
      if (action === 'sync') {
        push({ ch: 'quota-resumes', payload: service.snapshot() })
        return true
      }
      if (!isSafeSessionId(id)) return false
      if (action === 'cancel') {
        return !!armedAt && service.cancelArmed(id, armedAt)
      }
      if (action !== 'arm' || !agent) return false
      const state = agent.getState()
      const provider = state?.model?.provider
      if (!provider || state?.sessionId !== id || state.isAgentRunning || state.isStreaming) return false
      const messages = await agent.getMessages()
      const errorAt = quotaTail(messages, true)
      if (!errorAt) return false
      if (!quotaTail(messages)) {
        const snapshot = await quota(provider)
        if (snapshot.staleError || !blockedQuotaWindows(snapshot.windows ?? []).length) return false
      }
      if (await isSessionArchived(id) || quotaTail(await agent.getMessages(), true) !== errorAt || agent.getState() !== state) return false
      return service.arm({ sessionId: id, provider, errorAt }, true)
    }
  }
}
