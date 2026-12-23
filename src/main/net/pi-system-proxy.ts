import type { ChildProcess } from 'node:child_process'
import { isIP } from 'node:net'
import { isLocalHostname, isPublicAddress } from './pinned-resolver'

type ResolveRoute = (origin: string) => Promise<string>
let bridge: { extension: string; resolve: ResolveRoute } | undefined

export function configurePiSystemProxy(extension: string | undefined, resolve: ResolveRoute): void {
  bridge = extension ? { extension, resolve } : undefined
}

export function piSystemProxy() {
  return bridge
}

// pi 的 fetch 按 HTTP_PROXY 或自身 httpProxy 设置走代理，连回砚的请求也不例外；代理没开或拒绝本机地址时 pi 会起不来。
// undici 只在整个值等于 "*" 时全部直连，且优先读小写键，所以 "*" 不追加，已有的键原地追加。
export function keepHostDirect(env: NodeJS.ProcessEnv): void {
  const keys = Object.keys(env).filter((key) => /^no_proxy$/i.test(key))
  for (const key of keys.length ? keys : ['NO_PROXY']) {
    const current = env[key]?.trim() ?? ''
    if (current === '*') continue
    const listed = current.toLowerCase().split(/[,\s]+/)
    env[key] = [current, ...['127.0.0.1', 'localhost'].filter((host) => !listed.includes(host))].filter(Boolean).join(',')
  }
}

export async function piProxyRoute(origin: string, resolve: ResolveRoute): Promise<string | null> {
  const url = new URL(origin)
  if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid proxy lookup')
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (isIP(host) ? !isPublicAddress(host) : isLocalHostname(host) || !host.includes('.') || host.endsWith('.local')) return null
  // Honor the first system decision. Never silently retry a failed proxy as DIRECT.
  const route = (await resolve(origin)).split(';')[0].trim()
  if (/^DIRECT$/i.test(route)) return null
  const match = /^(PROXY|HTTPS|SOCKS5)\s+([\w.-]+|\[[\da-f:]+\]):(\d+)$/i.exec(route)
  if (!match || Number(match[3]) < 1) throw new Error('Unsupported system proxy')
  const protocol = match[1].toLowerCase()
  return new URL(`${protocol === 'proxy' ? 'http' : protocol}://${match[2]}:${match[3]}`).href
}

export function servePiProxy(child: ChildProcess, resolve: ResolveRoute): void {
  child.on('message', (message: unknown) => {
    if (!message || typeof message !== 'object') return
    const { type, id, origin } = message as Record<string, unknown>
    if (type !== 'pi-proxy' || !Number.isSafeInteger(id) || typeof origin !== 'string' || origin.length > 512) return
    const reply = (proxy: string | null | false): void => {
      if (child.connected) child.send({ type, id, proxy }, () => {})
    }
    void piProxyRoute(origin, resolve).then(reply, () => reply(false))
  })
}
