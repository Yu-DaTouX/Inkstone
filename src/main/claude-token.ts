import { pick } from '../shared/ui-lang'
import type { TokenFetch } from './codex-token'

// 与 pi 的 Claude 登录是同一个 OAuth 应用，刷新令牌才通用
const CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'
const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token'
const EXPIRY_MARGIN_MS = 5 * 60_000

export interface ClaudeTokens {
  access: string
  refresh: string
  expires: number
}

export async function refreshClaudeTokens(refresh: string, request: TokenFetch): Promise<ClaudeTokens> {
  const res = await request(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: refresh }),
    signal: AbortSignal.timeout(15_000)
  })
  if (!res.ok) throw new Error(res.status === 400 || res.status === 401
    ? pick('登录已失效，请重新登录这个账号', 'Sign-in expired; sign in to this account again')
    : pick(`刷新登录失败（${res.status}）`, `Sign-in refresh failed (${res.status})`))
  const json = (await res.json().catch(() => null)) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } | null
  if (!json || typeof json.access_token !== 'string' || typeof json.refresh_token !== 'string' || typeof json.expires_in !== 'number') {
    throw new Error(pick('刷新登录的响应缺字段', 'Sign-in refresh response is missing fields'))
  }
  return { access: json.access_token, refresh: json.refresh_token, expires: Date.now() + json.expires_in * 1000 - EXPIRY_MARGIN_MS }
}
