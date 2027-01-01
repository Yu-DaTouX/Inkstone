import { createHash, randomInt, timingSafeEqual } from 'node:crypto'
import { opaque, type WebDevices } from './devices'

// 固定官方公开 CIMD 中的成对值，不接受任意元数据 URL、回调前缀或动态注册。
export const clients = [
  { name: 'Claude', path: '/claude', id: 'https://claude.ai/oauth/mcp-oauth-client-metadata', redirect: 'https://claude.ai/api/mcp/auth_callback' },
  { name: 'ChatGPT', path: '/chatgpt', id: 'https://chatgpt.com/oauth/client.json', redirect: 'https://chatgpt.com/connector_platform_oauth_redirect' }
] as const

type Client = typeof clients[number]
interface Flow { client: Client; challenge: string; state: string | null; expiresAt: number }

export class WebLogin {
  private pin?: { code: string; expiresAt: number; attempts: number }
  private flows = new Map<string, Flow>()
  private grants = new Map<string, Flow>()

  constructor(private readonly origin: string, private readonly devices: WebDevices, private readonly now = Date.now) {}

  allow() {
    this.flows.clear()
    const code = String(randomInt(1_000_000)).padStart(6, '0')
    const expiresAt = this.now() + 300_000
    this.pin = { code, expiresAt, attempts: 0 }
    return { code, expiresAt }
  }

  clear() {
    this.pin = undefined
    this.flows.clear()
    this.grants.clear()
  }

  private client(params: URLSearchParams) {
    if (params.size !== new Set(params.keys()).size || (params.has('scope') && params.get('scope') !== 'read')) return
    return clients.find(item => item.id === params.get('client_id') && this.origin + item.path === params.get('resource') &&
      (!params.has('audience') || params.get('audience') === this.origin + item.path))
  }

  begin(params: URLSearchParams) {
    const client = this.client(params)
    const challenge = params.get('code_challenge') ?? ''
    if (!this.pin || this.now() >= this.pin.expiresAt || !client || params.get('redirect_uri') !== client.redirect ||
      params.get('response_type') !== 'code' || params.get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(challenge)) return null
    if (this.flows.size >= 32) return null
    const nonce = opaque()
    this.flows.set(nonce, { client, challenge, state: params.get('state'), expiresAt: this.pin.expiresAt })
    return { nonce, client }
  }

  confirm(nonce: string, code: string) {
    const flow = this.flows.get(nonce)
    if (!flow || !this.pin || this.now() >= flow.expiresAt) return null
    if (!/^\d{6}$/.test(code) || !timingSafeEqual(Buffer.from(this.pin.code), Buffer.from(code))) {
      if (++this.pin.attempts >= 5) this.pin = undefined
      return null
    }
    this.pin = undefined
    this.flows.clear()
    for (const [key, grant] of this.grants) if (grant.expiresAt <= this.now()) this.grants.delete(key)
    const grant = opaque()
    this.grants.set(grant, { ...flow, expiresAt: this.now() + 60_000 })
    const url = new URL(flow.client.redirect)
    url.searchParams.set('code', grant)
    url.searchParams.set('iss', this.origin)
    if (flow.state !== null) url.searchParams.set('state', flow.state)
    return url.href
  }

  async exchange(params: URLSearchParams) {
    const client = this.client(params)
    if (!client) return null
    const resource = this.origin + client.path
    if (params.get('grant_type') === 'refresh_token') return this.devices.rotate(params.get('refresh_token') ?? '', resource)
    if (params.get('grant_type') !== 'authorization_code') return null
    const code = params.get('code') ?? ''
    const grant = this.grants.get(code)
    this.grants.delete(code)
    const verifier = params.get('code_verifier') ?? ''
    if (!grant || grant.client !== client || grant.expiresAt <= this.now() || params.get('redirect_uri') !== client.redirect ||
      !/^[\w.~-]{43,128}$/.test(verifier) || createHash('sha256').update(verifier).digest('base64url') !== grant.challenge) return null
    return this.devices.issue(client.name, resource)
  }
}
