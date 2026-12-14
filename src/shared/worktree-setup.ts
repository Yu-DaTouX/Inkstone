export type WorktreeSetupStepKey = 'repo' | 'checkout' | 'start'

export interface WorktreeSetupStep {
  key: WorktreeSetupStepKey
  ms: number
}

export interface WorktreeSetupInfo {
  branch: string
  baseBranch?: string
  path: string
  steps: WorktreeSetupStep[]
}
