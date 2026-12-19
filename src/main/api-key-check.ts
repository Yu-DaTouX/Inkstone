import type { ApiKeyCheck } from '../shared/ipc'
import { fetchProviderModels, modelsEndpoint, providerAuthHeaders } from './custom-providers'

export interface ProviderEndpoint {
  baseUrl: string
  api?: string
  headers?: unknown
}

const WAIT_STEP_MS = 500

// 保存 Key 后 pi 要重启才会列出这家的模型，地址从它那里拿；/models 只读不计费
export async function checkProviderKey(input: {
  key: string
  endpoint: () => Promise<ProviderEndpoint | null>
  waitMs?: number
  timeoutMs?: number
}): Promise<ApiKeyCheck> {
  const key = input.key.trim()
  if (!key) return { state: 'unknown' }
  const deadline = Date.now() + (input.waitMs ?? 15_000)
  let endpoint: ProviderEndpoint | null = null
  for (;;) {
    endpoint = await input.endpoint().catch(() => null)
    if (endpoint || Date.now() >= deadline) break
    await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS))
  }
  if (!endpoint) return { state: 'unknown' }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 8_000)
  try {
    const headers = providerAuthHeaders(endpoint.api, key, endpoint.headers)
    let response = await fetchProviderModels(modelsEndpoint(endpoint.baseUrl), headers, controller.signal)
    if (response.status === 404 && endpoint.api === 'anthropic-messages' && !/\/v\d+\/*$/.test(new URL(endpoint.baseUrl).pathname)) {
      await response.body?.cancel()
      response = await fetchProviderModels(modelsEndpoint(endpoint.baseUrl, 'v1/models'), headers, controller.signal)
    }
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 401 || response.status === 403) return { state: 'rejected' }
    return response.ok ? { state: 'ok' } : { state: 'unknown' }
  } catch {
    return { state: 'unknown' }
  } finally {
    clearTimeout(timer)
  }
}
