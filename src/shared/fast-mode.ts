import { isCodexProvider } from './codex-provider'

export type FastMode = boolean | 'ultrafast'
export type SpeedMode = 'standard' | 'fast' | 'ultrafast'

export function savedSpeed(value: unknown): true | 'ultrafast' | undefined {
  return value === true || value === 'ultrafast' ? value : undefined
}

export type SessionSpeeds = Record<string, FastMode>

export function sessionSpeed(speeds: SessionSpeeds | undefined, id?: string): FastMode {
  return (id && speeds && Object.hasOwn(speeds, id) && savedSpeed(speeds[id])) || false
}

export function cleanSessionSpeeds(value: unknown): SessionSpeeds | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value).filter(([id, mode]) => id && savedSpeed(mode))
  return entries.length ? Object.fromEntries(entries) : undefined
}

export function withSessionSpeed(speeds: SessionSpeeds | undefined, id: string, mode: FastMode): SessionSpeeds {
  const next = { ...speeds, [id]: mode }
  if (!mode) delete next[id]
  return next
}

export function fastModeEnv(mode?: FastMode): string {
  return mode === 'ultrafast' ? mode : mode === true ? '1' : '0'
}

export function fastModeFromEnv(value?: string): FastMode {
  return value === 'ultrafast' ? value : value === '1'
}

export function activeSpeed(mode: FastMode | undefined, ultrafastSupported: boolean): SpeedMode {
  if (mode === 'ultrafast' && ultrafastSupported) return mode
  return mode === true ? 'fast' : 'standard'
}

const FAST_CODEX_MODEL = /^gpt-6(?:\.\d+)?-(?:sol|terra|astra|luna)(?:$|-)/

export function fastModeSupported(model: { provider?: string; id?: string } | null | undefined): boolean {
  return isCodexProvider(model?.provider) && FAST_CODEX_MODEL.test(String(model?.id ?? ''))
}
