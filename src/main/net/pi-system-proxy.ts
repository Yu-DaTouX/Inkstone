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
