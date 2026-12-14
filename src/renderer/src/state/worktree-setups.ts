import { create } from 'zustand'
import type { WorktreeSetupInfo, WorktreeSetupStep } from '../../../shared/worktree-setup'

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
