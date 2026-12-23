import { session, type Session } from 'electron'
import { pick } from '../shared/ui-lang'
import { attachPinnedNetworkGuard, reloadSystemProxy } from './net/pinned-network'

const pending = new Set<Promise<unknown>>()
let recovery: Promise<void> | undefined

function recover(ses: Session): Promise<void> {
  // 只等待本批实际读取，不等待外层重试；防止关闭连接时打断其他账号或仍在读取的响应体。
  recovery ??= Promise.allSettled([...pending]).then(async () => {
    await reloadSystemProxy()
    await ses.closeAllConnections()
  }).finally(() => { recovery = undefined })
  return recovery
}

function isNetworkError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' ||
    /\bERR_(?:BLOCKED_BY_CLIENT|NETWORK_CHANGED|INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|DNS_TIMED_OUT|TIMED_OUT|CONNECTION_(?:CLOSED|RESET|REFUSED|ABORTED|FAILED|TIMED_OUT)|ADDRESS_UNREACHABLE|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|SOCKS_CONNECTION_FAILED|EMPTY_RESPONSE)\b/.test(error.message))
}

type Endpoint = 'usage' | 'rate-limit-reset-credits'

async function read(ses: Session, endpoint: Endpoint, headers: Record<string, string>): Promise<unknown> {
  const signal = AbortSignal.timeout(endpoint === 'usage' ? 10_000 : 12_000)
  try {
    const response = await ses.fetch(`https://chatgpt.com/backend-api/wham/${endpoint}`, {
      headers, signal, credentials: 'omit', cache: 'no-store', redirect: 'error'
    })
    if (!response.ok) {
      const status = response.status
      throw new Error(status === 401 || status === 403 ? pick(`登录已失效（HTTP ${status}）`, `Sign-in expired (HTTP ${status})`) : `HTTP ${status}`)
    }
    return await response.json()
  } catch (error) {
    throw signal.aborted ? signal.reason : error
  }
}

export async function fetchCodexQuotaJson(endpoint: Endpoint, headers: Record<string, string>): Promise<unknown> {
  const ses = session.fromPartition('yan-codex-quota', { cache: false })
  const guard = await attachPinnedNetworkGuard(ses)
  if (guard.status !== 'attached') {
    throw new Error(pick('网络防护未就绪，请检查系统代理后刷新额度', 'Network protection is not ready. Check your system proxy and refresh usage.'))
  }
  for (let attempt = 0; ; attempt++) {
    while (recovery) await recovery
    const request = read(ses, endpoint, headers)
    pending.add(request)
    try {
      return await request
    } catch (error) {
      if (attempt > 0 || !isNetworkError(error)) throw error
      await recover(ses)
    } finally {
      pending.delete(request)
    }
  }
}
