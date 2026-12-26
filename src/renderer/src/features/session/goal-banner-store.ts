import { create } from 'zustand'
import {
  bindPendingGoal,
  createSessionGoal,
  type SessionGoal
} from '../../../../shared/goal-banner'
import type { ComposerSubmitIdentity } from '../../state/composer-recovery'

interface GoalBannerState {
  composerOpen: boolean
  /** 空会话里先设好的目标，只在设它的那个会话里显示和生效 */
  pending: SessionGoal | null
  pendingFor: ComposerSubmitIdentity | null
  bySession: Record<string, SessionGoal>
  openComposer: () => void
  closeComposer: () => void
  setGoal: (input: { sessionId: string | null; title: string; criterion?: string; pendingFor?: ComposerSubmitIdentity }) => void
  /** 首条消息改在新工作树会话里发出时，目标跟过去 */
  movePending: (from: ComposerSubmitIdentity, to: ComposerSubmitIdentity) => void
  bindIfPending: (sessionId: string) => void
  togglePause: (sessionId: string | null) => void
  completeGoal: (sessionId: string | null) => void
  clearGoal: (sessionId: string | null) => void
}

export const useGoalBanner = create<GoalBannerState>((set) => ({
  composerOpen: false,
  pending: null,
  pendingFor: null,
  bySession: {},
  openComposer: () => set({ composerOpen: true }),
  closeComposer: () => set({ composerOpen: false }),
  setGoal: ({ sessionId, title, criterion, pendingFor }) => {
    const goal = createSessionGoal({
      id: `goal-${Date.now()}`,
      sessionId,
      title,
      criterion
    })
    set((s) => (sessionId
      ? { composerOpen: false, bySession: { ...s.bySession, [sessionId]: goal } }
      : { composerOpen: false, pending: goal, pendingFor: pendingFor ?? null }))
  },
  movePending: (from, to) => {
    set((s) => (s.pending && s.pendingFor?.draftKey === from.draftKey ? { pendingFor: to } : s))
  },
  bindIfPending: (sessionId) => {
    set((s) => {
      if (!s.pending || !sessionId || s.bySession[sessionId]) return s
      const bound = bindPendingGoal(s.pending, sessionId)
      return { pending: null, pendingFor: null, bySession: { ...s.bySession, [sessionId]: bound } }
    })
  },
  togglePause: (sessionId) => {
    set((s) => {
      if (!sessionId) {
        return s.pending ? { pending: { ...s.pending, paused: !s.pending.paused } } : s
      }
      const current = s.bySession[sessionId]
      if (!current) return s
      return { bySession: { ...s.bySession, [sessionId]: { ...current, paused: !current.paused } } }
    })
  },
  completeGoal: (sessionId) => {
    set((s) => {
      if (!sessionId) return s.pending ? { pending: { ...s.pending, completed: true } } : s
      const current = s.bySession[sessionId]
      if (!current) return s
      return { bySession: { ...s.bySession, [sessionId]: { ...current, completed: true } } }
    })
  },
  clearGoal: (sessionId) => {
    set((s) => {
      if (!sessionId) return { pending: null, pendingFor: null, composerOpen: false }
      const next = { ...s.bySession }
      delete next[sessionId]
      return { bySession: next, composerOpen: false }
    })
  }
}))
