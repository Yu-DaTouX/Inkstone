export const ONBOARDING_STEP_IDS = ['welcome', 'auth', 'alerts', 'start'] as const

export type OnboardingStepId = (typeof ONBOARDING_STEP_IDS)[number]

export interface OnboardingStepDef {
  readonly id: OnboardingStepId
  readonly skippable: boolean
}

export const ONBOARDING_STEPS: readonly OnboardingStepDef[] = [
  { id: 'welcome', skippable: false },
  { id: 'auth', skippable: true },
  { id: 'alerts', skippable: true },
  { id: 'start', skippable: false }
]

export const ONBOARDING_STEP_COUNT = ONBOARDING_STEPS.length

export function clampStepIndex(index: number): number {
  if (!Number.isFinite(index)) return 0
  const i = Math.trunc(index)
  if (i < 0) return 0
  if (i >= ONBOARDING_STEP_COUNT) return ONBOARDING_STEP_COUNT - 1
  return i
}

export function stepAt(index: number): OnboardingStepDef {
  return ONBOARDING_STEPS[clampStepIndex(index)]
}

export function stepIndexOf(id: OnboardingStepId): number {
  return ONBOARDING_STEP_IDS.indexOf(id)
}

export function nextStepIndex(index: number): number {
  return clampStepIndex(clampStepIndex(index) + 1)
}

export function prevStepIndex(index: number): number {
  return clampStepIndex(clampStepIndex(index) - 1)
}

export function isFirstStep(index: number): boolean {
  return clampStepIndex(index) === 0
}

export function isLastStep(index: number): boolean {
  return clampStepIndex(index) === ONBOARDING_STEP_COUNT - 1
}

export function isSkippableStep(index: number): boolean {
  return stepAt(index).skippable
}

export function stepProgress(index: number): { n: number; total: number } {
  return { n: clampStepIndex(index) + 1, total: ONBOARDING_STEP_COUNT }
}

export type OnboardingTheme = 'light' | 'dark' | 'oled'

export function themeChoiceOf(settings: { theme?: string; darkStyle?: string; themeFollowSystem?: boolean } | null | undefined): OnboardingTheme | null {
  if (settings?.themeFollowSystem) return null
  if (settings?.theme === 'light') return 'light'
  return settings?.darkStyle === 'oled' ? 'oled' : 'dark'
}

export function themePatch(choice: OnboardingTheme) {
  return choice === 'light'
    ? { theme: 'light', themeFollowSystem: false } as const
    : { theme: 'dark', darkStyle: choice === 'oled' ? 'oled' : 'gray', themeFollowSystem: false } as const
}

export const FEATURED_KEY_PROVIDERS: Record<'zh-CN' | 'en-US', readonly string[]> = {
  'zh-CN': ['deepseek', 'moonshotai-cn', 'zai-coding-cn', 'volcengine-ark', 'minimax-cn', 'openai', 'google'],
  'en-US': ['openai', 'google', 'deepseek', 'openrouter-key', 'xai-api', 'mistral', 'moonshotai']
}

export function orderKeyProviders<T extends { id: string }>(providers: readonly T[], featured: readonly string[]): { featured: T[]; rest: T[] } {
  const byId = new Map(providers.map((p) => [p.id, p]))
  const top = featured.map((id) => byId.get(id)).filter((p): p is T => p !== undefined)
  const picked = new Set(top.map((p) => p.id))
  return { featured: top, rest: providers.filter((p) => !picked.has(p.id)) }
}
