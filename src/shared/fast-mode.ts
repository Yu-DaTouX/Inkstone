export type FastMode = boolean | 'ultrafast'
export type SpeedMode = 'standard' | 'fast' | 'ultrafast'

export function savedSpeed(value: unknown): true | 'ultrafast' | undefined {
  return value === true || value === 'ultrafast' ? value : undefined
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
  return model?.provider === 'openai-codex' && FAST_CODEX_MODEL.test(String(model.id ?? ''))
}
