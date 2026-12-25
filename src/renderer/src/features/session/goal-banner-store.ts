import { create } from 'zustand'
import {
  bindPendingGoal,
  createSessionGoal,
  raiseGoalBudget,
  recordGoalCheck,
  type SessionGoal
} from '../../../../shared/goal-banner'

interface GoalBannerState {
  composerOpen: boolean
  pending: SessionGoal | null
  bySession: Record<string, SessionGoal>
  openComposer: () => void
  closeComposer: () => void
  setGoal: (input: { sessionId: string | null; title: string; criterion?: string; maxChecks?: number; maxTokens?: number; baselineTokens?: number }) => void
  bindIfPending: (sessionId: string, currentTokens?: number) => void
  noteCheck: (sessionId: string) => void
  togglePause: (sessionId: string | null) => void
  raiseBudget: (sessionId: string | null) => void
  completeGoal: (sessionId: string | null) => void
  clearGoal: (sessionId: string | null) => void
}

export const useGoalBanner = create<GoalBannerState>((set) => ({
  composerOpen: false,
  pending: null,
  bySession: {},
  openComposer: () => set({ composerOpen: true }),
  closeComposer: () => set({ composerOpen: false }),
  setGoal: ({ sessionId, title, criterion, maxChecks, maxTokens, baselineTokens }) => {
    const goal = createSessionGoal({
      id: `goal-${Date.now()}`,
      sessionId,
      title,
      criterion,
      maxChecks,
      maxTokens,
      baselineTokens
    })
    set((s) => (sessionId
      ? { composerOpen: false, bySession: { ...s.bySession, [sessionId]: goal } }
      : { composerOpen: false, pending: goal }))
  },
  bindIfPending: (sessionId, currentTokens = 0) => {
    set((s) => {
      if (!s.pending || !sessionId || s.bySession[sessionId]) return s
      const bound = bindPendingGoal(s.pending, sessionId, currentTokens)
      return { pending: null, bySession: { ...s.bySession, [sessionId]: bound } }
    })
  },
  noteCheck: (sessionId) => {
    set((s) => {
      const current = s.bySession[sessionId]
      if (!current) return s
      return { bySession: { ...s.bySession, [sessionId]: recordGoalCheck(current) } }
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
  raiseBudget: (sessionId) => {
    set((s) => {
      if (!sessionId) return s.pending ? { pending: raiseGoalBudget(s.pending) } : s
      const current = s.bySession[sessionId]
      if (!current) return s
      return { bySession: { ...s.bySession, [sessionId]: raiseGoalBudget(current) } }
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
      if (!sessionId) return { pending: null, composerOpen: false }
      const next = { ...s.bySession }
      delete next[sessionId]
      return { bySession: next, composerOpen: false }
    })
  }
}))
