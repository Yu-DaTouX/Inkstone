import { pick } from '../shared/ui-lang'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PI_AGENT_DIR } from './paths'
import { readAuthEntry } from './credentials'
import { isYanProviderId } from '../shared/custom-provider'
import { isLoopbackBaseUrl } from '../shared/model-capabilities'
import { COMMANDCODE_PROXY_PROVIDER } from '../shared/plugin-catalog'

type EnvLike = Record<string, string | undefined>

interface OfficialQuotaEndpoint {
  hosts: readonly string[]
  nativeDefaultBaseUrl?: string
}

const OFFICIAL_ENDPOINTS: Readonly<Record<string, OfficialQuotaEndpoint>> = {
  commandcode: { hosts: ['api.commandcode.ai'] },
  deepseek: { hosts: ['api.deepseek.com'], nativeDefaultBaseUrl: 'https://api.deepseek.com' },
  openrouter: { hosts: ['openrouter.ai'], nativeDefaultBaseUrl: 'https://openrouter.ai/api/v1' },
  openai: { hosts: ['api.openai.com'], nativeDefaultBaseUrl: 'https://api.openai.com/v1' },
  opencode: { hosts: ['opencode.ai'], nativeDefaultBaseUrl: 'https://opencode.ai/zen/v1' },
  'opencode-go': { hosts: ['opencode.ai'], nativeDefaultBaseUrl: 'https://opencode.ai/zen/go/v1' },
  'moonshotai-cn': { hosts: ['api.moonshot.cn'], nativeDefaultBaseUrl: 'https://api.moonshot.cn/v1' },
  moonshotai: { hosts: ['api.moonshot.ai'], nativeDefaultBaseUrl: 'https://api.moonshot.ai/v1' },
  'vercel-ai-gateway': { hosts: ['ai-gateway.vercel.sh'], nativeDefaultBaseUrl: 'https://ai-gateway.vercel.sh/v1' }
}

const NATIVE_ENV_NAMES: Readonly<Record<string, string>> = {
  commandcode: 'COMMANDCODE_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  openai: 'OPENAI_API_KEY',
  opencode: 'OPENCODE_API_KEY',
  'opencode-go': 'OPENCODE_API_KEY',
  'vercel-ai-gateway': 'AI_GATEWAY_API_KEY'
}

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

function plainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function resolveNativeConfigValue(value: string, env: EnvLike = process.env): string | undefined {
  if (value.startsWith('!')) return undefined
  let out = ''
  let index = 0
  while (index < value.length) {
    const dollar = value.indexOf('$', index)
    if (dollar < 0) {
      out += value.slice(index)
      break
    }
    out += value.slice(index, dollar)
    const next = value[dollar + 1]
    if (next === '$' || next === '!') {
      out += next
      index = dollar + 2
      continue
    }
    if (next === '{') {
      const end = value.indexOf('}', dollar + 2)
      if (end < 0) {
        out += '$'
        index = dollar + 1
        continue
      }
      const name = value.slice(dollar + 2, end)
      if (!ENV_NAME_RE.test(name)) {
        out += value.slice(dollar, end + 1)
        index = end + 1
        continue
      }
      const resolved = env[name]
      if (resolved === undefined) return undefined
      out += resolved
      index = end + 1
      continue
    }
    let cursor = dollar + 1
    while (cursor < value.length && /[A-Za-z0-9_]/.test(value[cursor])) cursor++
    const name = value.slice(dollar + 1, cursor)
    if (name && ENV_NAME_RE.test(name)) {
      const resolved = env[name]
      if (resolved === undefined) return undefined
      out += resolved
      index = cursor
      continue
    }
    out += '$'
    index = dollar + 1
  }
  return out
}

function officialLiteralBaseUrlAllowed(provider: string, value: unknown): boolean {
  const official = OFFICIAL_ENDPOINTS[provider]
  if (!official) return false
  if (typeof value !== 'string') return false
  const raw = value.trim()
  if (!raw) return false
  if (raw.startsWith('!') || raw.includes('$')) return false
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  if (url.port && url.port !== '443') return false
  return official.hosts.includes(url.hostname.toLowerCase())
}

function commandCodeProxyEntry(id: string, entry: unknown): boolean {
  if (id !== COMMANDCODE_PROXY_PROVIDER || !plainObject(entry) || !isLoopbackBaseUrl(entry.baseUrl)) return false
  const models = entry.models
  return models === undefined || (Array.isArray(models) && models.every((model) => plainObject(model) && (model.baseUrl === undefined || model.baseUrl === null)))
}

function entryEndpointAllowed(provider: string, entry: unknown): boolean {
  const official = OFFICIAL_ENDPOINTS[provider]
  if (!official) return false
  if (!plainObject(entry)) return false
  const baseUrl = entry.baseUrl
  const missingBase = baseUrl === undefined || baseUrl === null || (typeof baseUrl === 'string' && !baseUrl.trim())
  if (missingBase) {
    if (!official.nativeDefaultBaseUrl) return false
  } else if (!officialLiteralBaseUrlAllowed(provider, baseUrl)) {
    return false
  }
  const models = entry.models
  if (models !== undefined) {
    if (!Array.isArray(models)) return false
    for (const model of models) {
      if (!plainObject(model)) return false
      const modelBase = model.baseUrl
      if (modelBase === undefined || modelBase === null) continue
      if (!officialLiteralBaseUrlAllowed(provider, modelBase)) return false
    }
  }
  return true
}

export function extractModelsJsonQuotaKey(
  provider: string,
  entry: unknown,
  env: EnvLike = process.env
): string | undefined {
  const id = provider.trim().toLowerCase()
  if (!OFFICIAL_ENDPOINTS[id]) return undefined
  if (!entryEndpointAllowed(id, entry)) return undefined
  const apiKey = (entry as Record<string, unknown>).apiKey
  if (typeof apiKey !== 'string' || !apiKey.trim()) return undefined
  const resolved = resolveNativeConfigValue(apiKey, env)
  return resolved && resolved.trim() ? resolved : undefined
}

type ModelsEntryLookup =
  | { kind: 'absent' }
  | { kind: 'invalid' }
  | { kind: 'entry'; entry: unknown }

export function parseModelsJson(raw: string): unknown {
  const json = raw.replace(/^\uFEFF/, '').replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, (part) => part.startsWith('/') ? ' ' : part)
  return JSON.parse(json)
}

export async function customCommandCodeQuotaProviders(agentDir = PI_AGENT_DIR): Promise<string[]> {
  try {
    const parsed = parseModelsJson(await readFile(join(agentDir, 'models.json'), 'utf8'))
    if (!plainObject(parsed) || !plainObject(parsed.providers)) return []
    return Object.entries(parsed.providers)
      .filter(([id, entry]) => isYanProviderId(id) && (entryEndpointAllowed('commandcode', entry) || commandCodeProxyEntry(id, entry)))
      .map(([id]) => id)
  } catch {
    return []
  }
}

async function readModelsEntry(provider: string, agentDir?: string): Promise<ModelsEntryLookup> {
  let raw: string
  try {
    raw = await readFile(join(agentDir ?? PI_AGENT_DIR, 'models.json'), 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'invalid' }
  }
  let parsed: unknown
  try {
    parsed = parseModelsJson(raw)
  } catch {
    return { kind: 'invalid' }
  }
  if (!plainObject(parsed)) return { kind: 'invalid' }
  const providers = parsed.providers
  if (providers === undefined) return { kind: 'absent' }
  if (!plainObject(providers)) return { kind: 'invalid' }
  if (!(provider in providers)) return { kind: 'absent' }
  const entry = providers[provider]
  if (!plainObject(entry)) return { kind: 'invalid' }
  return { kind: 'entry', entry }
}

async function readAuthKey(
  provider: string,
  options: { readAuth?: (provider: string) => Promise<unknown> }
): Promise<string | undefined> {
  let entry: unknown
  try {
    entry = await (options.readAuth ?? readAuthEntry)(provider)
  } catch {
    return undefined
  }
  if (typeof entry === 'string') return entry.trim() ? entry : undefined
  if (!plainObject(entry)) return undefined
  for (const field of ['key', 'access', 'access_token'] as const) {
    const value = entry[field]
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

function readNativeEnv(provider: string, env: EnvLike): string | undefined {
  const name = NATIVE_ENV_NAMES[provider]
  if (!name) return undefined
  const value = env[name]
  return typeof value === 'string' && value.trim() ? value : undefined
}

export async function resolveQuotaProviderCredential(
  rawProvider: string,
  options: {
    agentDir?: string
    env?: EnvLike
    readAuth?: (provider: string) => Promise<unknown>
    quotaProvider?: string
  } = {}
): Promise<{ secret?: string; error?: string }> {
  const provider = rawProvider.trim().toLowerCase()
  const quotaProvider = options.quotaProvider ?? provider
  if (!provider || !OFFICIAL_ENDPOINTS[quotaProvider]) return {}
  const env = options.env ?? process.env

  const lookup = await readModelsEntry(provider, options.agentDir)
  const fromAuth = await readAuthKey(provider, options)
  const fromEnv = readNativeEnv(provider, env)
  if (lookup.kind === 'invalid') return fromAuth || fromEnv
    ? { error: pick('无法读取 models.json，请检查文件格式与读取权限后刷新额度。', 'Cannot read models.json. Check its format and permissions, then refresh quota.') }
    : {}
  let entry: Record<string, unknown> | undefined
  if (lookup.kind === 'entry') {
    if (!entryEndpointAllowed(quotaProvider, lookup.entry) && !(quotaProvider === 'commandcode' && commandCodeProxyEntry(provider, lookup.entry))) return { error: pick('模型配置中的服务地址无法确认为官方地址，未发送额度凭据。请在模型设置中检查服务地址。', 'The service URL in the model config cannot be confirmed as official. Quota credentials were not sent. Check the URL in model settings.') }
    entry = lookup.entry as Record<string, unknown>
  }

  if (fromAuth) return { secret: fromAuth }

  if (entry) {
    const rawApiKey = entry.apiKey
    if (rawApiKey !== undefined && rawApiKey !== null) {
      if (typeof rawApiKey !== 'string' || !rawApiKey.trim()) return { error: pick('模型配置中的 API Key 为空或格式无效，请在模型设置中补充。', 'The API key in the model config is empty or invalid. Fill it in model settings.') }
      const resolved = resolveNativeConfigValue(rawApiKey, env)
      if (resolved && resolved.trim()) return { secret: resolved }
      return { error: rawApiKey.startsWith('!')
        ? pick('额度查询不执行 API Key 命令，请在模型设置中填写 Key 或使用环境变量引用。', 'Quota queries do not run API key commands. Enter the key in model settings or use an environment variable reference.')
        : pick('模型配置引用的 API Key 环境变量未找到，请检查后刷新额度。', 'The environment variable for the API key was not found. Check it, then refresh quota.') }
    }
    if (!OFFICIAL_ENDPOINTS[quotaProvider].nativeDefaultBaseUrl) return { error: pick('模型配置中未填写 API Key，请在模型设置中补充。', 'No API key in the model config. Fill it in model settings.') }
  }

  return fromEnv ? { secret: fromEnv } : {}
}

export async function resolveQuotaProviderSecret(
  provider: string,
  options: Parameters<typeof resolveQuotaProviderCredential>[1] = {},
): Promise<string | undefined> {
  return (await resolveQuotaProviderCredential(provider, options)).secret
}
