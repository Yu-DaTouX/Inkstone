import { codexNumber } from '../shared/codex-provider'
import { isAuthRejected, isOAuthRefreshFailure } from '../shared/model-errors'
import { readAuthEntry } from './credentials'

export const AUTH_BLIP_RETRY_MS = 5000

export function isAuthBlip(errorText: unknown, state: { retried: boolean; continued: boolean }): boolean {
  return !state.retried && !state.continued && isAuthRejected(errorText)
}

export function isAuthBlipRecoverable(errorText: unknown): boolean {
  return !isOAuthRefreshFailure(errorText)
}

export async function providerUsesOAuth(provider: string): Promise<boolean> {
  // 编号槽位仅由 ChatGPT OAuth 账号池分配；裸 openai-codex 仍查 auth.json，不改变订阅登录检测语义
  if (codexNumber(provider)) return true
  const entry = await readAuthEntry(provider).catch(() => undefined) as { type?: unknown } | undefined
  return entry?.type === 'oauth'
}

export function providerOfModelLabel(model: string | undefined): string | undefined {
  const cut = model?.indexOf('/') ?? -1
  return model && cut > 0 ? model.slice(0, cut) : undefined
}

export function waitAuthBlip(ms: number = AUTH_BLIP_RETRY_MS): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}
