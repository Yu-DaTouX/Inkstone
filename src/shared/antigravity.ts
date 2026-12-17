export const ANTIGRAVITY_PROVIDER = 'antigravity'
export const ANTIGRAVITY_QUOTA_REFRESH_MS = 5 * 60_000
export const ANTIGRAVITY_QUOTA_STALE_MS = 3 * ANTIGRAVITY_QUOTA_REFRESH_MS

export interface AntigravityQuotaWindow {
  id: string
  name: string
  period: string
  remainingFraction: number
  resetAt?: number
}

export interface AntigravityQuotaGroup {
  name: string
  models: string[]
  description?: string
  windows: AntigravityQuotaWindow[]
}

export const ANTIGRAVITY_QUOTA_MIN_RESET_AT = Date.UTC(2020, 0, 1)

export function antigravityWindowResetAt(window: Pick<AntigravityQuotaWindow, 'remainingFraction' | 'resetAt'>): number | undefined {
  if (window.remainingFraction >= 1) return undefined
  if (window.resetAt === undefined || !Number.isFinite(window.resetAt) || window.resetAt < ANTIGRAVITY_QUOTA_MIN_RESET_AT) return undefined
  return window.resetAt
}

export interface AntigravityQuotaSnapshot {
  checkedAt: number
  groups: AntigravityQuotaGroup[]
  error?: string
  staleSince?: number
}

export function antigravityQuotaFailure(previous: AntigravityQuotaSnapshot | undefined, checkedAt: number, error: string): AntigravityQuotaSnapshot {
  const staleSince = previous?.staleSince ?? previous?.checkedAt
  return previous?.groups.length && staleSince !== undefined && checkedAt - staleSince < ANTIGRAVITY_QUOTA_STALE_MS
    ? { checkedAt, groups: previous.groups, error, staleSince }
    : { checkedAt, groups: [], error }
}

export interface AntigravityModel {
  id: string
  name: string
  description?: string
}

export interface AntigravityTier {
  id?: string
  name: string
  upgradeUri?: string
}

export interface AntigravityImage {
  data: string
  mimeType: string
}

export interface AntigravityModels {
  current: string | null
  available: AntigravityModel[]
  thinking?: AntigravityChoice
  thinkingKnown?: boolean
  mode?: string
  modes?: AntigravityChoice
  tier?: AntigravityTier
  supportsImages?: boolean
  supportsEmbeddedContext?: boolean
}

export interface AntigravityChoice { current: string; options: AntigravityModel[] }
export interface AntigravityContext { used: number; size: number }
export interface AntigravityUsage {
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  totalTokens?: number
  cost?: number
  visibleOutput?: number
  thought?: number
}

export interface AntigravityTurnData {
  context?: AntigravityContext
  usage?: AntigravityUsage
  outputSpanMs?: number
}

export interface AntigravitySessionView {
  thinking?: AntigravityChoice
  thinkingKnown?: boolean
  mode?: string
  modes?: AntigravityChoice
  tier?: AntigravityTier
  bridgeConfigured?: boolean
  mcpServers?: string[]
}

export const ANTIGRAVITY_APPROVAL_MODE = 'default'
export const ANTIGRAVITY_DEFAULT_MODE = 'auto'
export function isAntigravityMode(mode: unknown): mode is string {
  return mode === ANTIGRAVITY_APPROVAL_MODE || mode === 'accept-edits' || mode === ANTIGRAVITY_DEFAULT_MODE || mode === 'plan'
}

export interface AntigravityPlanEntry {
  content: string
  status: 'pending' | 'running' | 'done'
  priority?: string
}

export interface AntigravityElicitationOption {
  value: string
  label: string
}

export type AntigravityElicitationField =
  | {
      key: string
      kind: 'select' | 'multi'
      title: string
      description?: string
      required: boolean
      options: AntigravityElicitationOption[]
      otherKey?: string
    }
  | {
      key: string
      kind: 'text' | 'boolean' | 'number'
      title: string
      description?: string
      required: boolean
      min?: number
      max?: number
      integer?: boolean
    }

export type AntigravityElicitationResult =
  | { action: 'accept'; content: Record<string, string | string[] | number | boolean> }
  | { action: 'decline' | 'cancel' }

export type AntigravityEvent =
  | { type: 'text' | 'thought'; text: string }
  | ({ type: 'context' } & AntigravityContext)
  | { type: 'usage'; usage: AntigravityUsage }
  | { type: 'title'; title: string }
  | { type: 'plan'; entries: AntigravityPlanEntry[] }
  | { type: 'tool'; id: string; name?: string; title?: string; status?: string; kind?: string; args?: unknown; output?: string; diffs: Array<{ path: string; oldText: string | null; newText: string }> }
  | { type: 'models'; models: AntigravityModels }
  | { type: 'permission'; id: number; title: string; detail: string; blocked?: string; options: Array<{ id: string; name: string; allow: boolean }> }
  | { type: 'question'; id: number; title: string; options: AntigravityModel[] }
  | { type: 'permission-cleared'; id: number }
  | { type: 'elicitation'; id: number; message: string; fields: AntigravityElicitationField[] }
  | { type: 'elicitation-cleared'; id: number }
  | { type: 'closed'; error: string }

export const ANTIGRAVITY_PROMPT_LIMIT = 100_000

// Keep the mobile UIMessage → AntigravityTurnData graph independent of desktop IPC and DOM types.
export interface AntigravityBridge<TOwner> {
  discover(cwd: string): Promise<AntigravityModels>
  quota(force?: boolean): Promise<AntigravityQuotaSnapshot>
  setMode(mode: string, expected: TOwner): Promise<{ ok: boolean; error?: string }>
}
