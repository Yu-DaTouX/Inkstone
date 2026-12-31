import type { RuntimeEnvelope } from '../../../../shared/ipc'
import { composerSubmitIdentity } from '../composer-recovery'
import { expectedRuntimeFor } from './runtime'
import { blockedQuotaWindows } from '../../../../shared/quota-resume'
import { uiText } from '../../i18n/ui-text'
import { viewingSessionId } from '../push-routing'
import { useStore, type Store } from '../store'
import { pushNotice, type SliceContext } from './shared'

export async function stopRetryWhenQuotaWindowFull(runtime?: RuntimeEnvelope): Promise<void> {
  const state = useStore.getState()
  const provider = state.session?.model?.provider
  const identity = composerSubmitIdentity(state)
  const owner = runtime ?? expectedRuntimeFor(state, identity)
  if (!provider || !owner || owner.generation === undefined) return
  const taskId = runtime?.taskId ?? state.session?.taskId ?? identity.taskId
  const retry = state.session?.retry
  const current = (): boolean => {
    const view = useStore.getState()
    const session = view.session
    const id = composerSubmitIdentity(view)
    return !!session && viewingSessionId(view) === owner.sessionId && session.model?.provider === provider &&
      id.runId === owner.runId && id.generation === owner.generation && (session.taskId ?? id.taskId) === taskId &&
      session.retry?.at === retry?.at && session.retry?.attempt === retry?.attempt
  }
  if (!current()) return
  const snapshot = await window.yan
    .providerQuota(provider, state.settings?.providerBudgets?.[provider])
    .catch(() => null)
  if (!snapshot?.windows?.length || snapshot.staleError) return
  if (!blockedQuotaWindows(snapshot.windows).length) return
  if (!current()) return
  await window.yan.abortRetry({ ...owner, taskId, retryOwner: { provider, at: retry?.at, attempt: retry?.attempt } })
    .catch(() => useStore.getState().notify('error', uiText('state.error.commandFailed')))
}

export type QuotaResumeSlice = Pick<Store, 'quotaResume' | 'armQuotaResume' | 'cancelQuotaResume'>

export function createQuotaResumeSlice({ set, get }: SliceContext): QuotaResumeSlice {
  return {
    quotaResume: null,
    armQuotaResume: async () => {
      const id = get().session?.sessionId
      if (!id) return false
      const armed = await window.yan.quotaResume('arm', id).catch(() => false)
      if (!armed && get().session?.sessionId === id) {
        set({ notices: pushNotice(get().notices, 'error', uiText('state.quota.noWindows')) })
      }
      return armed
    },
    cancelQuotaResume: async (id = viewingSessionId(get()), expectedArmedAt) => {
      const wait = id && get().quotaResume?.[id]
      if (!wait || (expectedArmedAt !== undefined && wait.armedAt !== expectedArmedAt)) return false
      return window.yan.quotaResume('cancel', id, wait.armedAt).catch(() => false)
    }
  }
}
