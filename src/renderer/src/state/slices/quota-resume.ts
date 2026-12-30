import type { QuotaWindow } from '../../../../shared/ipc'
import { blockedQuotaWindows, decideQuotaResume, QUOTA_RESUME_MAX_ATTEMPTS, QUOTA_RESUME_POLL_MS, QUOTA_RESUME_PROMPT, quotaHoldUntil } from '../../../../shared/quota-resume'
import { uiText } from '../../i18n/ui-text'
import { useStore, type Store } from '../store'
import { pushNotice, type SliceContext } from './shared'

let quotaResumeGen = 0

let quotaResumeTimer: ReturnType<typeof setTimeout> | undefined

// 用户取消后，到下一条用户消息出现前不再自动续跑；resumed 记录自动续跑后连续再失败的次数
let suppressed: { sessionId: string; userMsgId: string | undefined } | null = null
let resumed: { sessionId: string; at: number; failures: number } | null = null

const RESUME_FAILURE_WINDOW_MS = 30 * 60_000

function latestUserMessageId(): string | undefined {
  return useStore.getState().messages.findLast((m) => m.role === 'user')?.id
}

export function quotaAutoBlocked(sessionId: string | undefined): boolean {
  if (!sessionId) return true
  if (suppressed?.sessionId === sessionId && suppressed.userMsgId === latestUserMessageId()) return true
  return resumed?.sessionId === sessionId && Date.now() - resumed.at < RESUME_FAILURE_WINDOW_MS && resumed.failures >= QUOTA_RESUME_MAX_ATTEMPTS
}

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

async function runQuotaResumeCheck(gen: number, known?: QuotaWindow[]): Promise<void> {
  const wait = useStore.getState().quotaResume
  if (gen !== quotaResumeGen || !wait) return
  let windows = known
  if (!windows) {
    try {
      const next = await window.yan.providerQuota(wait.provider, useStore.getState().settings?.providerBudgets?.[wait.provider])
      if (gen !== quotaResumeGen) return
      if (!next.supported) {
        quotaResumeGen++
        useStore.setState((s) => ({ quotaResume: null, notices: pushNotice(s.notices, 'info', uiText('state.quota.noWindows')) }))
        return
      }
      windows = next.staleError ? undefined : next.windows
    } catch {
      windows = undefined
    }
  }
  if (!windows?.length) {
    quotaResumeTimer = setTimeout(() => void runQuotaResumeCheck(gen), QUOTA_RESUME_POLL_MS)
    return
  }
  const decision = decideQuotaResume(windows, Date.now(), wait.holdUntil)
  if (!decision.ready) {
    useStore.setState({ quotaResume: { ...wait, resetAt: decision.resetAt } })
    quotaResumeTimer = setTimeout(() => void runQuotaResumeCheck(gen), Math.max(1000, decision.nextCheckAt - Date.now()))
    return
  }
  quotaResumeGen++
  useStore.setState({ quotaResume: null })
  if (useStore.getState().session?.sessionId !== wait.sessionId) {
    if (!wait.sessionFile) return
    await useStore.getState().switchSession(wait.sessionFile)
    if (useStore.getState().session?.sessionId !== wait.sessionId) return
  }
  if (useStore.getState().session?.isAgentRunning || useStore.getState().session?.isStreaming) return
  resumed = { sessionId: wait.sessionId, at: Date.now(), failures: resumed?.sessionId === wait.sessionId ? resumed.failures : 0 }
  await useStore.getState().send(QUOTA_RESUME_PROMPT, undefined, undefined, undefined, [])
}

export function installQuotaWaitReporter(): () => void {
  let last: boolean | null = null
  const report = (): void => {
    const waiting = useStore.getState().quotaResume !== null
    if (waiting === last) return
    last = waiting
    try { window.yan.setQuotaWaiting(waiting) } catch {}
  }
  report()
  return useStore.subscribe(report)
}

export type QuotaResumeSlice = Pick<Store, 'quotaResume' | 'armQuotaResume' | 'cancelQuotaResume'>

export function createQuotaResumeSlice({ set, get }: SliceContext): QuotaResumeSlice {
  return {
  quotaResume: null,
  armQuotaResume: async (ifWindowFull = false) => {
    const session = get().session
    const provider = session?.model?.provider
    if (!session || !provider) return false
    const waiting = get().quotaResume
    if (waiting) {
      if (waiting.sessionId === session.sessionId) return true
      set({ notices: pushNotice(get().notices, 'info', uiText('state.quota.otherWaiting')) })
      return false
    }
    const armGen = quotaResumeGen
    const snapshot = await window.yan
      .providerQuota(provider, get().settings?.providerBudgets?.[provider])
      .catch(() => null)
    if (armGen !== quotaResumeGen) return get().quotaResume?.sessionId === session.sessionId
    if (ifWindowFull) {
      if (!snapshot?.windows?.length || snapshot.staleError || !blockedQuotaWindows(snapshot.windows).length) return false
      if (get().quotaResume) return get().quotaResume?.sessionId === session.sessionId
      if (get().session?.sessionId === session.sessionId) await get().abortRetry()
    }
    if (!snapshot) {
      set({ notices: pushNotice(get().notices, 'error', uiText('state.error.unknownError')) })
      return false
    }
    if (!snapshot.windows?.length || snapshot.staleError) {
      set({ notices: pushNotice(get().notices, 'error', snapshot.staleError ?? snapshot.error ?? uiText('state.quota.noWindows')) })
      return false
    }
    const gen = ++quotaResumeGen
    const now = Date.now()
    if (suppressed?.sessionId === session.sessionId) suppressed = null
    const again = resumed?.sessionId === session.sessionId && now - resumed.at < RESUME_FAILURE_WINDOW_MS
    if (again && resumed) resumed = { ...resumed, failures: resumed.failures + 1 }
    else resumed = null
    const holdUntil = quotaHoldUntil(snapshot.windows, now, resumed?.failures ?? 0)
    set({
      quotaResume: {
        sessionId: session.sessionId,
        sessionFile: session.sessionFile,
        provider,
        armedAt: now,
        holdUntil,
        resetAt: decideQuotaResume(snapshot.windows, now, holdUntil).resetAt
      }
    })
    void runQuotaResumeCheck(gen, snapshot.windows)
    return true
  },
  cancelQuotaResume: (sessionId) => {
    const wait = get().quotaResume
    if (wait && sessionId && wait.sessionId !== sessionId) return
    if (wait) suppressed = { sessionId: wait.sessionId, userMsgId: latestUserMessageId() }
    quotaResumeGen++
    clearTimeout(quotaResumeTimer)
    set({ quotaResume: null })
  },
  }
}
