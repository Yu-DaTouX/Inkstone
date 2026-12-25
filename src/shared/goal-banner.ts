export type GoalStatus = 'pending' | 'active' | 'paused' | 'completed'

export interface SessionGoal {
  id: string
  sessionId: string | null
  title: string
  criterion: string
  paused: boolean
  completed: boolean
  createdAt: number
}

export function createSessionGoal(input: {
  id: string
  sessionId: string | null
  title: string
  criterion?: string
  now?: number
}): SessionGoal {
  return {
    id: input.id,
    sessionId: input.sessionId,
    title: input.title.trim().slice(0, 120),
    criterion: (input.criterion ?? '').trim().slice(0, 240),
    paused: false,
    completed: false,
    createdAt: input.now ?? Date.now()
  }
}

export function bindPendingGoal(goal: SessionGoal, sessionId: string): SessionGoal {
  if (goal.sessionId || !sessionId.trim()) return goal
  return { ...goal, sessionId: sessionId.trim() }
}

export function goalStatus(goal: SessionGoal): GoalStatus {
  if (goal.completed) return 'completed'
  if (!goal.sessionId) return 'pending'
  return goal.paused ? 'paused' : 'active'
}
