export type GoalStatus = 'pending' | 'active' | 'paused' | 'budget_reached' | 'completed'

export interface SessionGoal {
  id: string
  sessionId: string | null
  title: string
  criterion: string
  maxChecks: number
  checksDone: number
  maxTokens: number
  baselineTokens: number
  paused: boolean
  completed: boolean
  createdAt: number
}

export interface GoalEvaluation {
  status: GoalStatus
  usedTokens: number
  tokenRatio: number | null
  checkRatio: number | null
  overTokens: boolean
  overChecks: boolean
}

export function createSessionGoal(input: {
  id: string
  sessionId: string | null
  title: string
  criterion?: string
  maxChecks?: number
  maxTokens?: number
  baselineTokens?: number
  now?: number
}): SessionGoal {
  return {
    id: input.id,
    sessionId: input.sessionId,
    title: input.title.trim().slice(0, 120),
    criterion: (input.criterion ?? '').trim().slice(0, 240),
    maxChecks: Math.max(0, Math.round(input.maxChecks ?? 10)),
    checksDone: 0,
    maxTokens: Math.max(0, Math.round(input.maxTokens ?? 0)),
    baselineTokens: Math.max(0, Math.round(input.baselineTokens ?? 0)),
    paused: false,
    completed: false,
    createdAt: input.now ?? Date.now()
  }
}

export function bindPendingGoal(goal: SessionGoal, sessionId: string, currentTokens = 0): SessionGoal {
  if (goal.sessionId || !sessionId.trim()) return goal
  return {
    ...goal,
    sessionId: sessionId.trim(),
    baselineTokens: Math.max(0, Math.round(currentTokens))
  }
}

export function recordGoalCheck(goal: SessionGoal): SessionGoal {
  if (goal.paused || goal.completed) return goal
  return { ...goal, checksDone: goal.checksDone + 1 }
}

export function raiseGoalBudget(goal: SessionGoal, extraChecks = 5, extraTokens = 200_000): SessionGoal {
  return {
    ...goal,
    maxChecks: goal.maxChecks > 0 ? goal.maxChecks + Math.max(1, Math.round(extraChecks)) : goal.maxChecks,
    maxTokens: goal.maxTokens > 0 ? goal.maxTokens + Math.max(10_000, Math.round(extraTokens)) : goal.maxTokens,
    paused: false
  }
}

export function evaluateGoalBudget(goal: SessionGoal, totalSessionTokens: number): GoalEvaluation {
  const usedTokens = Math.max(0, Math.round(totalSessionTokens) - goal.baselineTokens)
  const overTokens = goal.maxTokens > 0 && usedTokens >= goal.maxTokens
  const overChecks = goal.maxChecks > 0 && goal.checksDone >= goal.maxChecks
  const tokenRatio = goal.maxTokens > 0 ? Math.min(1, usedTokens / goal.maxTokens) : null
  const checkRatio = goal.maxChecks > 0 ? Math.min(1, goal.checksDone / goal.maxChecks) : null

  let status: GoalStatus
  if (goal.completed) status = 'completed'
  else if (!goal.sessionId) status = 'pending'
  else if (overTokens || overChecks) status = 'budget_reached'
  else if (goal.paused) status = 'paused'
  else status = 'active'

  return { status, usedTokens, tokenRatio, checkRatio, overTokens, overChecks }
}
