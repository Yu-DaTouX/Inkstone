export type WorktreeSetupStepKey = 'repo' | 'checkout' | 'start'

export interface WorktreeSetupStep {
  key: WorktreeSetupStepKey
  ms: number
}

export interface WorktreeSetupProgress {
  id: string
  step: WorktreeSetupStepKey
  branch?: string
}

export interface WorktreeSetupInfo {
  branch: string
  baseBranch?: string
  path: string
  steps: WorktreeSetupStep[]
}
