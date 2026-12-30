import { blockedQuotaWindows } from '../../../../shared/quota-resume'
import { uiText } from '../../i18n/ui-text'
import { useStore, type Store } from '../store'
import { pushNotice, type SliceContext } from './shared'

export async function stopRetryWhenQuotaWindowFull(): Promise<void> {
  const state = useStore.getState()
  const provider = state.session?.model?.provider
  if (!provider) return
  const snapshot = await window.yan
    .providerQuota(provider, state.settings?.providerBudgets?.[provider])
    .catch(() => null)
  if (!snapshot?.windows?.length || snapshot.staleError) return
  if (!blockedQuotaWindows(snapshot.windows).length) return
  if (useStore.getState().session?.sessionId !== state.session?.sessionId) return
  await useStore.getState().abortRetry()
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
    cancelQuotaResume: async (id = get().session?.sessionId) => {
      const wait = id && get().quotaResume?.[id]
      if (!wait) return false
      return window.yan.quotaResume('cancel', id, wait.armedAt).catch(() => false)
    }
  }
}
