import { create } from 'zustand'
import type { WorktreeSetupInfo, WorktreeSetupProgress, WorktreeSetupStep, WorktreeSetupStepKey } from '../../../shared/worktree-setup'

export type WorktreeSetupRecord = WorktreeSetupInfo & { at: number }
type Records = Record<string, WorktreeSetupRecord>

const STORAGE_KEY = 'yan.worktreeSetups'
const LIMIT = 40
const STEP_KEYS = new Set(['repo', 'checkout', 'start'])

function validRecord(value: unknown): value is WorktreeSetupRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<WorktreeSetupRecord>
  return typeof record.branch === 'string' && typeof record.path === 'string' && typeof record.at === 'number' &&
    Array.isArray(record.steps) && record.steps.every((step: Partial<WorktreeSetupStep>) => STEP_KEYS.has(String(step?.key)) && typeof step.ms === 'number')
}

function load(): Records {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    if (!raw || typeof raw !== 'object') return {}
    return Object.fromEntries(Object.entries(raw).filter(([, value]) => validRecord(value))) as Records
  } catch {
    return {}
  }
}

export const useWorktreeSetups = create<Records>(() => load())

export interface WorktreeLaunch {
  id: string
  messageId: string
  step: WorktreeSetupStepKey
  stepAt: number
  steps: WorktreeSetupStep[]
  branch?: string
  sessionId?: string
}

export const useWorktreeLaunches = create<Record<string, WorktreeLaunch>>(() => ({}))

function patchLaunch(id: string, patch: (launch: WorktreeLaunch) => WorktreeLaunch): void {
  const launch = useWorktreeLaunches.getState()[id]
  if (launch) useWorktreeLaunches.setState({ [id]: patch(launch) })
}

export function beginWorktreeLaunch(id: string, messageId: string): void {
  useWorktreeLaunches.setState({ [id]: { id, messageId, step: 'repo', stepAt: performance.now(), steps: [] } })
}

const STEP_ORDER: WorktreeSetupStepKey[] = ['repo', 'checkout', 'start']

export function advanceWorktreeLaunch(progress: WorktreeSetupProgress): void {
  patchLaunch(progress.id, (launch) => {
    if (STEP_ORDER.indexOf(progress.step) <= STEP_ORDER.indexOf(launch.step)) return progress.branch ? { ...launch, branch: progress.branch } : launch
    const now = performance.now()
    return {
      ...launch,
      step: progress.step,
      stepAt: now,
      steps: [...launch.steps, { key: launch.step, ms: Math.round(now - launch.stepAt) }],
      branch: progress.branch ?? launch.branch
    }
  })
}

export function settleWorktreeLaunch(id: string, sessionId: string): void {
  patchLaunch(id, (launch) => ({ ...launch, sessionId }))
}

export function endWorktreeLaunch(id: string): void {
  if (!useWorktreeLaunches.getState()[id]) return
  const next = { ...useWorktreeLaunches.getState() }
  delete next[id]
  useWorktreeLaunches.setState(next, true)
}

export function rememberWorktreeSetup(sessionId: string, info: WorktreeSetupInfo): void {
  const next: Records = { ...useWorktreeSetups.getState(), [sessionId]: { ...info, at: Date.now() } }
  const stale = Object.keys(next).sort((a, b) => next[a].at - next[b].at).slice(0, Math.max(0, Object.keys(next).length - LIMIT))
  for (const key of stale) delete next[key]
  useWorktreeSetups.setState(next, true)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
  }
}
