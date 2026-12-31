import { readOptionalText, writeIfUnchanged } from '../persisted-document'
import { join } from 'node:path'
import { serializeModels } from '../custom-providers'
import { noteModelsWritten } from '../models-watch'
import { PI_AGENT_DIR } from '../paths'
import { isRestoredReadonly, restoredReadonlyMessage } from '../restored-readonly'
import { pick } from '../../shared/ui-lang'
import type {
  PiCustomActionResult,
  PiCustomModelCompat,
  PiCustomModelEntry,
  PiCustomProviderEntry,
  PiModelsJsonView,
  PiSaveCustomProviderRequest
} from '../../shared/pi-custom'

type JsonObj = Record<string, unknown>
const isObj = (v: unknown): v is JsonObj => !!v && typeof v === 'object' && !Array.isArray(v)
const PROVIDER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const SENSITIVE_HEADER_RE = /(?:authorization|auth|cookie|token|secret|key|password|passwd|credential|signature|session)/i
const ALLOWED_APIS = new Set([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai'
])

function isDynamicRef(value: string): boolean {
  const t = value.trim()
  return t.startsWith('!') || /\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(t) || /^[A-Z][A-Z0-9_]{2,}$/.test(t)
}

function isSensitiveHeader(name: string): boolean {
  return SENSITIVE_HEADER_RE.test(name)
}

function isDynamicHeaderRef(value: string): boolean {
  const t = value.trim()
  return t.startsWith('!') || /^(?:(?:bearer|basic|token)\s+)?\$\{[A-Za-z_][A-Za-z0-9_]*\}$/i.test(t)
}

function modelsFile(agentDir = PI_AGENT_DIR): string {
  return join(agentDir, 'models.json')
}

function parseCompat(raw: unknown): PiCustomModelCompat | undefined {
  if (!isObj(raw)) return undefined
  const out: PiCustomModelCompat = {}
  if (typeof raw.supportsDeveloperRole === 'boolean') out.supportsDeveloperRole = raw.supportsDeveloperRole
  if (typeof raw.supportsStore === 'boolean') out.supportsStore = raw.supportsStore
  if (typeof raw.supportsReasoningEffort === 'boolean') out.supportsReasoningEffort = raw.supportsReasoningEffort
  if (typeof raw.supportsOpenAIGrammarTools === 'boolean') out.supportsOpenAIGrammarTools = raw.supportsOpenAIGrammarTools
  if (typeof raw.sendSessionAffinityHeaders === 'boolean') out.sendSessionAffinityHeaders = raw.sendSessionAffinityHeaders
  return Object.keys(out).length ? out : undefined
}

function parseModel(raw: unknown): PiCustomModelEntry | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id.trim()) return null
  const input = Array.isArray(raw.input)
    ? raw.input.filter((x): x is 'text' | 'image' => x === 'text' || x === 'image')
    : undefined
  const compat = parseCompat(raw.compat)
  return {
    id: raw.id.trim(),
    ...(typeof raw.name === 'string' && raw.name.trim() ? { name: raw.name.trim() } : {}),
    ...(typeof raw.reasoning === 'boolean' ? { reasoning: raw.reasoning } : {}),
    ...(input && input.length > 0 ? { input } : {}),
    ...(typeof raw.contextWindow === 'number' && Number.isFinite(raw.contextWindow) && raw.contextWindow > 0 ? { contextWindow: Math.floor(raw.contextWindow) } : {}),
    ...(typeof raw.maxTokens === 'number' && Number.isFinite(raw.maxTokens) && raw.maxTokens > 0 ? { maxTokens: Math.floor(raw.maxTokens) } : {}),
    ...(compat ? { compat } : {})
  }
}

export async function readPiModelsJson(agentDir = PI_AGENT_DIR): Promise<PiModelsJsonView> {
  const path = modelsFile(agentDir)
  try {
    const raw = await readOptionalText(path)
    if (raw === null) return { ok: true, path, exists: false, providers: [] }
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (!isObj(parsed)) {
      return { ok: false, path, exists: true, providers: [], error: pick('models.json 顶层必须是 JSON 对象', 'models.json must be a JSON object') }
    }
    const providersObj = isObj(parsed.providers) ? parsed.providers : {}
    const providers: PiCustomProviderEntry[] = []
    for (const [id, value] of Object.entries(providersObj)) {
      if (!isObj(value)) continue
      const baseUrl = typeof value.baseUrl === 'string' ? value.baseUrl.trim() : ''
      const rawKey = typeof value.apiKey === 'string' ? value.apiKey.trim() : ''
      const rawHeaders = isObj(value.headers)
        ? Object.entries(value.headers).filter((e): e is [string, string] => typeof e[1] === 'string')
        : []
      const visibleHeaders: Record<string, string> = {}
      const maskedHeaders: string[] = []
      for (const [k, v] of rawHeaders) {
        if (isSensitiveHeader(k) && v.trim() && !isDynamicHeaderRef(v)) {
          maskedHeaders.push(k)
        } else {
          visibleHeaders[k] = v
        }
      }
      const models = Array.isArray(value.models)
        ? value.models.map(parseModel).filter((m): m is PiCustomModelEntry => m !== null)
        : []
      providers.push({
        id,
        baseUrl,
        ...(typeof value.api === 'string' && value.api.trim() ? { api: value.api.trim() } : {}),
        ...(rawKey
          ? isDynamicRef(rawKey)
            ? { apiKeyRef: rawKey }
            : { hasLiteralKey: true }
          : {}),
        ...(Object.keys(visibleHeaders).length > 0 ? { headers: visibleHeaders } : {}),
        ...(maskedHeaders.length > 0 ? { maskedHeaders } : {}),
        models
      })
    }
    return { ok: true, path, exists: true, providers }
  } catch (error) {
    return { ok: false, path, exists: true, providers: [], error: error instanceof Error ? error.message : String(error) }
  }
}

export async function savePiCustomProvider(
  request: PiSaveCustomProviderRequest,
  agentDir = PI_AGENT_DIR
): Promise<PiCustomActionResult> {
  if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
  const id = String(request.id ?? '').trim()
  if (!PROVIDER_ID_RE.test(id)) {
    return { ok: false, error: pick('Provider ID 只允许字母、数字、. _ -（最长 64 字符）', 'Provider ID may only contain letters, digits, . _ -') }
  }
  const baseUrl = String(request.baseUrl ?? '').trim()
  try {
    const parsedUrl = new URL(baseUrl)
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') throw new Error('protocol')
    if (parsedUrl.username || parsedUrl.password) {
      return { ok: false, error: pick('Base URL 不要内嵌账号密码，请把密钥填在 API Key 栏', 'Base URL must not embed credentials; put the key in the API Key field') }
    }
  } catch {
    return { ok: false, error: pick('baseUrl 必须是合法的 http 或 https 地址', 'baseUrl must be a valid http or https URL') }
  }
  const api = request.api?.trim()
  if (api && !ALLOWED_APIS.has(api)) {
    return { ok: false, error: pick(`不支持的协议 api「${api}」`, `Unsupported api "${api}"`) }
  }
  if (!Array.isArray(request.models) || request.models.length === 0) {
    return { ok: false, error: pick('请至少配置 1 个模型 ID', 'Add at least 1 model entry') }
  }
  const models = request.models.map(parseModel).filter((m): m is PiCustomModelEntry => m !== null)
  if (models.length !== request.models.length) {
    return { ok: false, error: pick('模型列表存在空的模型 ID', 'Model list contains an empty model id') }
  }

  return serializeModels(async () => {
    const path = modelsFile(agentDir)
    let doc: JsonObj = {}
    let snapshot: string | null
    try {
      snapshot = await readOptionalText(path)
      if (snapshot !== null) {
        const parsed: unknown = JSON.parse(snapshot.replace(/^\uFEFF/, ''))
        if (!isObj(parsed) || (parsed.providers !== undefined && !isObj(parsed.providers))) return { ok: false, error: pick('models.json 顶层必须是 JSON 对象', 'models.json must be a JSON object') }
        doc = { ...parsed }
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }

    const providers = isObj(doc.providers) ? { ...doc.providers } : {}
    const prev = isObj(providers[id]) ? { ...providers[id] } : {}
    const nextEntry: JsonObj = {
      ...prev,
      baseUrl,
      ...(api ? { api } : {}),
      models: models.map((m) => {
        const prevModel = Array.isArray(prev.models)
          ? (prev.models as unknown[]).find((pm) => isObj(pm) && pm.id === m.id)
          : undefined
        return {
          ...(isObj(prevModel) ? prevModel : {}),
          ...m
        }
      })
    }
    if (!api) delete nextEntry.api

    const prevHeaders = isObj(prev.headers)
      ? Object.fromEntries(Object.entries(prev.headers).filter((e): e is [string, string] => typeof e[1] === 'string'))
      : {}
    const keepList = Array.isArray(request.keepExistingHeaders)
      ? request.keepExistingHeaders.filter((name): name is string => typeof name === 'string' && name.trim().length > 0).map((name) => name.trim())
      : []
    const keepSet = new Set(keepList.map((name) => name.toLowerCase()))
    const cleanHeaders: Record<string, string> = {}
    for (const name of keepList) {
      if (name in prevHeaders) {
        cleanHeaders[name] = prevHeaders[name]
      } else {
        const found = Object.entries(prevHeaders).find(([k]) => k.toLowerCase() === name.toLowerCase())
        if (found) cleanHeaders[found[0]] = found[1]
      }
    }
    if (isObj(request.headers)) {
      for (const [rawK, v] of Object.entries(request.headers)) {
        const k = rawK.trim()
        if (!k || typeof v !== 'string') continue
        if (!v.trim() && keepSet.has(k.toLowerCase())) continue
        for (const existingKey of Object.keys(cleanHeaders)) {
          if (existingKey !== k && existingKey.toLowerCase() === k.toLowerCase()) delete cleanHeaders[existingKey]
        }
        cleanHeaders[k] = v
      }
    }
    if (Object.keys(cleanHeaders).length > 0) nextEntry.headers = cleanHeaders
    else delete nextEntry.headers

    const keyInput = typeof request.apiKey === 'string' ? request.apiKey.trim() : ''
    if (keyInput) {
      nextEntry.apiKey = keyInput
    } else if (!request.keepExistingKey) {
      delete nextEntry.apiKey
    }

    providers[id] = nextEntry
    const text = `${JSON.stringify({ ...doc, providers }, null, 2)}\n`
    await writeIfUnchanged(path, snapshot, text)
    noteModelsWritten(text)
    return {
      ok: true,
      path,
      message: pick(`已将 Provider「${id}」保存到 pi 原生 models.json。`, `Saved provider "${id}" to pi-native models.json.`)
    }
  })
}

export async function removePiCustomProvider(id: string, agentDir = PI_AGENT_DIR): Promise<PiCustomActionResult> {
  if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
  const cleanId = String(id ?? '').trim()
  if (!cleanId) return { ok: false, error: pick('未找到目标 Provider', 'Provider not found') }
  return serializeModels(async () => {
    const path = modelsFile(agentDir)
    try {
      const snapshot = await readOptionalText(path)
      if (snapshot === null) return { ok: false, error: pick('未找到目标 Provider', 'Provider not found') }
      const parsed: unknown = JSON.parse(snapshot.replace(/^\uFEFF/, ''))
      if (!isObj(parsed) || !isObj(parsed.providers) || !(cleanId in parsed.providers)) {
        return { ok: false, error: pick(`models.json 中不存在「${cleanId}」`, `Provider "${cleanId}" not found in models.json`) }
      }
      const providers = { ...parsed.providers }
      delete providers[cleanId]
      const text = `${JSON.stringify({ ...parsed, providers }, null, 2)}\n`
      await writeIfUnchanged(path, snapshot, text)
      noteModelsWritten(text)
      return { ok: true, path, message: pick(`已从 models.json 移除「${cleanId}」。`, `Removed "${cleanId}" from models.json.`) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
