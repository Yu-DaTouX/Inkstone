import { pick } from './ui-lang'

export const WINDOWS_MCP_SERVER_ID = 'windows-mcp'

export type PiMcpExposure = 'codemode' | 'deferred' | 'direct' | 'hidden'
export const PI_MCP_EXPOSURES: readonly PiMcpExposure[] = ['codemode', 'deferred', 'direct', 'hidden']
export const PI_MCP_STATELESS_PROTOCOL = '2025-11-25'

export interface PiMcpOAuthConfig {
  clientId?: string
  clientSecret?: string
  callbackPort?: number
  callbackUrl?: string
  scope?: string
  clientName?: string
  clientRegistration?: 'auto' | 'dcr' | 'cimd'
  authServerMetadataUrl?: string
}

export interface PiMcpAuthConfig {
  provider: string
}

export interface PiMcpServerConfig {
  type?: 'stdio' | 'http' | 'streamable-http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  oauth?: PiMcpOAuthConfig
  auth?: PiMcpAuthConfig
  exposure?: PiMcpExposure
  toolExposure?: Record<string, PiMcpExposure>
  description?: string
  timeout?: number
  protocol?: string
  enabled?: boolean
}

export interface PiMcpProjectOverride {
  enabled?: boolean
  exposure?: PiMcpExposure
  toolExposure?: Record<string, PiMcpExposure>
}

export interface NativeMcpServerView {
  name: string
  scope: 'global' | 'project'
  path: string
  transport: 'stdio' | 'http'
  command?: string
  argCount: number
  endpointOrigin?: string
  exposure?: string
  enabled: boolean
  overriddenBy?: string
}

const NATIVE_SERVER_NAME = /^[A-Za-z0-9_-]+$/
const EXPOSURE_SET = new Set<string>(PI_MCP_EXPOSURES)
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

function isRec(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isStrMap(value: unknown): value is Record<string, string> {
  return isRec(value) && Object.values(value).every((v) => typeof v === 'string')
}

export function isPiMcpExposure(value: unknown): value is PiMcpExposure {
  return typeof value === 'string' && EXPOSURE_SET.has(value)
}

export function normalizePiExposure(value: unknown): PiMcpExposure | undefined {
  if (value === 'codemode-deferred') return 'codemode'
  return isPiMcpExposure(value) ? value : undefined
}

export function nativeMcpServerName(id: string): { ok: true; name: string } | { ok: false; reason: string } {
  const name = id.trim()
  if (!name) return { ok: false, reason: pick('服务 id 为空，不能作为 pi 原生服务名', 'Service id is empty and cannot be a pi native service name') }
  if (!NATIVE_SERVER_NAME.test(name)) {
    return {
      ok: false,
      reason: pick(`服务 id「${id}」含 pi 不接受的字符（只允许字母、数字、_ 和 -）；不会自动改名，请先在砚里改名`, `Service id "${id}" has characters pi does not accept (letters, digits, _ and - only); it is not renamed automatically, so rename it in Inkstone first`)
    }
  }
  return { ok: true, name }
}

function validateOAuth(raw: unknown): { ok: true; oauth?: PiMcpOAuthConfig } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true }
  if (!isRec(raw)) return { ok: false, error: pick('oauth 必须是对象', 'oauth must be an object') }
  const out: PiMcpOAuthConfig = {}
  if (raw.clientId !== undefined) {
    if (typeof raw.clientId !== 'string') return { ok: false, error: pick('oauth.clientId 必须是字符串', 'oauth.clientId must be a string') }
    if (raw.clientId.trim()) out.clientId = raw.clientId.trim()
  }
  if (raw.clientSecret !== undefined) {
    if (typeof raw.clientSecret !== 'string') return { ok: false, error: pick('oauth.clientSecret 必须是字符串', 'oauth.clientSecret must be a string') }
    if (raw.clientSecret.trim()) out.clientSecret = raw.clientSecret.trim()
  }
  if (raw.callbackPort !== undefined) {
    if (typeof raw.callbackPort !== 'number' || !Number.isInteger(raw.callbackPort) || raw.callbackPort < 1 || raw.callbackPort > 65535) {
      return { ok: false, error: pick('oauth.callbackPort 必须是 1~65535 的端口整数', 'oauth.callbackPort must be an integer port between 1 and 65535') }
    }
    out.callbackPort = raw.callbackPort
  }
  if (raw.callbackUrl !== undefined) {
    if (typeof raw.callbackUrl !== 'string') return { ok: false, error: pick('oauth.callbackUrl 必须是字符串', 'oauth.callbackUrl must be a string') }
    const trimmed = raw.callbackUrl.trim()
    if (trimmed) {
      let parsed: URL
      try { parsed = new URL(trimmed) } catch { return { ok: false, error: pick('oauth.callbackUrl 不是合法 URI', 'oauth.callbackUrl is not a valid URI') } }
      if (parsed.protocol !== 'http:' || !LOOPBACK_HOSTS.has(parsed.hostname) || parsed.search || parsed.hash) {
        return { ok: false, error: pick('oauth.callbackUrl 必须是 localhost/127.0.0.1/[::1] 上的 http 地址且不含查询或锚点', 'oauth.callbackUrl must be an http loopback URI without query or fragment') }
      }
      if (parsed.port && out.callbackPort !== undefined && Number(parsed.port) !== out.callbackPort) {
        return { ok: false, error: pick('oauth.callbackUrl 与 oauth.callbackPort 指定的端口不一致', 'oauth.callbackUrl and oauth.callbackPort specify different ports') }
      }
      out.callbackUrl = trimmed
    }
  }
  if (raw.scope !== undefined) {
    if (typeof raw.scope !== 'string') return { ok: false, error: pick('oauth.scope 必须是字符串', 'oauth.scope must be a string') }
    if (raw.scope.trim()) out.scope = raw.scope.trim()
  }
  if (raw.clientName !== undefined) {
    if (typeof raw.clientName !== 'string' || !raw.clientName.trim()) return { ok: false, error: pick('oauth.clientName 必须是非空字符串', 'oauth.clientName must be a non-empty string') }
    out.clientName = raw.clientName.trim()
  }
  if (raw.clientRegistration !== undefined) {
    if (raw.clientRegistration !== 'auto' && raw.clientRegistration !== 'dcr' && raw.clientRegistration !== 'cimd') {
      return { ok: false, error: pick('oauth.clientRegistration 必须是 "auto"、"dcr" 或 "cimd"', 'oauth.clientRegistration must be "auto", "dcr", or "cimd"') }
    }
    if (raw.clientRegistration === 'cimd') {
      if (out.clientId !== undefined || out.clientName !== undefined) {
        return { ok: false, error: pick('clientRegistration="cimd" 不能同时设置 clientId 或 clientName', 'clientRegistration="cimd" cannot be combined with clientId or clientName') }
      }
      if (out.callbackUrl) {
        const parsed = new URL(out.callbackUrl)
        if (parsed.hostname === '[::1]' || parsed.pathname !== '/callback') {
          return { ok: false, error: pick('cimd 模式要求 callbackUrl 位于 localhost 或 127.0.0.1 且路径为 /callback', 'cimd requires callbackUrl on localhost or 127.0.0.1 with path /callback') }
        }
      }
    }
    out.clientRegistration = raw.clientRegistration
  }
  if (raw.authServerMetadataUrl !== undefined) {
    if (typeof raw.authServerMetadataUrl !== 'string') return { ok: false, error: pick('oauth.authServerMetadataUrl 必须是字符串', 'oauth.authServerMetadataUrl must be a string') }
    const trimmed = raw.authServerMetadataUrl.trim()
    if (trimmed) {
      let parsed: URL
      try { parsed = new URL(trimmed) } catch { return { ok: false, error: pick('oauth.authServerMetadataUrl 不是合法 URL', 'oauth.authServerMetadataUrl is invalid') } }
      if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname))) {
        return { ok: false, error: pick('oauth.authServerMetadataUrl 必须是 https 或本机回环 http 地址', 'oauth.authServerMetadataUrl must be https or loopback http') }
      }
      out.authServerMetadataUrl = trimmed
    }
  }
  return { ok: true, oauth: out }
}

function validateExposureFields(raw: Record<string, unknown>): {
  ok: true
  exposure?: PiMcpExposure
  toolExposure?: Record<string, PiMcpExposure>
} | { ok: false; error: string } {
  let exposure: PiMcpExposure | undefined
  if (raw.exposure !== undefined) {
    const norm = normalizePiExposure(raw.exposure)
    if (!norm) return { ok: false, error: pick('exposure 必须是 codemode / deferred / direct / hidden 之一', 'exposure must be one of codemode, deferred, direct, or hidden') }
    exposure = norm
  }
  let toolExposure: Record<string, PiMcpExposure> | undefined
  if (raw.toolExposure !== undefined) {
    if (!isRec(raw.toolExposure)) return { ok: false, error: pick('toolExposure 必须是工具名到暴露模式的键值对象', 'toolExposure must map tool names or wildcards to exposures') }
    const next: Record<string, PiMcpExposure> = {}
    for (const [tool, value] of Object.entries(raw.toolExposure)) {
      const key = tool.trim()
      if (!key) continue
      const norm = normalizePiExposure(value)
      if (!norm) return { ok: false, error: pick(`toolExposure["${key}"] 无效，需为 codemode / deferred / direct / hidden`, `toolExposure["${key}"] must be codemode, deferred, direct, or hidden`) }
      next[key] = norm
    }
    if (Object.keys(next).length > 0) toolExposure = next
  }
  return { ok: true, exposure, toolExposure }
}

/** 对齐 pi-runtime 1.12.0 的 validateMcpServerConfig 校验规则 */
export function validatePiMcpConfig(raw: unknown): { ok: true; config: PiMcpServerConfig } | { ok: false; error: string } {
  if (!isRec(raw)) return { ok: false, error: pick('MCP 服务配置必须是 JSON 对象', 'MCP server config must be a JSON object') }
  if (raw.type === 'sse') {
    return { ok: false, error: pick('pi 原生不支持旧版 SSE（type: "sse"），请改用 Streamable HTTP 地址', 'Legacy SSE transport (type: "sse") is not supported by pi; use the Streamable HTTP URL') }
  }
  const hasUrl = typeof raw.url === 'string' && raw.url.trim().length > 0
  const hasCmd = typeof raw.command === 'string' && raw.command.trim().length > 0
  if (hasUrl === hasCmd) {
    return { ok: false, error: pick('请填写启动命令（command）或远程地址（url），且二者不能同时填写', 'Specify either a start command (stdio) or a service URL (http), not both') }
  }

  const out: PiMcpServerConfig = {}
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') return { ok: false, error: pick('enabled 必须是布尔值', 'enabled must be a boolean') }
    out.enabled = raw.enabled
  }
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') return { ok: false, error: pick('description 必须是字符串', 'description must be a string') }
    if (raw.description.trim()) out.description = raw.description.trim()
  }
  if (raw.timeout !== undefined) {
    if (typeof raw.timeout !== 'number' || !Number.isFinite(raw.timeout) || raw.timeout <= 0) {
      return { ok: false, error: pick('timeout 必须是大于 0 的秒数', 'timeout must be a positive number of seconds') }
    }
    out.timeout = raw.timeout
  }
  if (raw.protocol !== undefined) {
    if (raw.protocol !== 'auto' && raw.protocol !== PI_MCP_STATELESS_PROTOCOL) {
      return { ok: false, error: pick(`protocol 必须是 "auto" 或 "${PI_MCP_STATELESS_PROTOCOL}"`, `protocol must be "auto" or "${PI_MCP_STATELESS_PROTOCOL}"`) }
    }
    out.protocol = raw.protocol
  }

  const exp = validateExposureFields(raw)
  if (!exp.ok) return exp
  if (exp.exposure) out.exposure = exp.exposure
  if (exp.toolExposure) out.toolExposure = exp.toolExposure

  if (hasUrl) {
    if (raw.type !== undefined && raw.type !== 'http' && raw.type !== 'streamable-http') {
      return { ok: false, error: pick('远程服务 type 需为 "http" 或 "streamable-http"', 'Remote server type must be "http" or "streamable-http"') }
    }
    const urlStr = (raw.url as string).trim()
    let parsed: URL
    try { parsed = new URL(urlStr) } catch { return { ok: false, error: pick('服务地址不是合法的 HTTP/HTTPS URL', 'Service URL must be a valid HTTP or HTTPS URL') } }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: pick('服务地址必须是 HTTP 或 HTTPS', 'Service URL must be HTTP or HTTPS') }
    }
    if (raw.type === 'http' || raw.type === 'streamable-http') out.type = raw.type
    out.url = urlStr
    if (raw.headers !== undefined) {
      if (!isStrMap(raw.headers)) return { ok: false, error: pick('headers 必须是字符串键值对象', 'headers must map header names to strings') }
      const cleaned = Object.fromEntries(Object.entries(raw.headers).filter(([k]) => k.trim().length > 0))
      if (Object.keys(cleaned).length > 0) out.headers = cleaned
    }
    const oauthRes = validateOAuth(raw.oauth)
    if (!oauthRes.ok) return oauthRes
    if (oauthRes.oauth !== undefined) out.oauth = oauthRes.oauth
    if (raw.auth !== undefined) {
      if (!isRec(raw.auth) || typeof raw.auth.provider !== 'string' || !raw.auth.provider.trim()) {
        return { ok: false, error: pick('auth.provider 必须是非空字符串', 'auth.provider must be a non-empty provider name') }
      }
      if (parsed.protocol !== 'https:' && !LOOPBACK_HOSTS.has(parsed.hostname)) {
        return { ok: false, error: pick('auth.provider 要求使用 https 地址或本机回环 http 地址', 'auth requires an https URL or loopback http URL') }
      }
      out.auth = { provider: raw.auth.provider.trim() }
    }
  } else {
    if (raw.type !== undefined && raw.type !== 'stdio') {
      return { ok: false, error: pick('本地服务 type 需为 "stdio"', 'Local server type must be "stdio"') }
    }
    if (raw.type === 'stdio') out.type = 'stdio'
    out.command = (raw.command as string).trim()
    if (raw.args !== undefined) {
      if (!Array.isArray(raw.args) || !raw.args.every((arg) => typeof arg === 'string')) {
        return { ok: false, error: pick('启动参数（args）必须是字符串数组', 'Start arguments (args) must be an array of strings') }
      }
      if (raw.args.length > 0) out.args = [...raw.args]
    }
    if (raw.env !== undefined) {
      if (!isStrMap(raw.env)) return { ok: false, error: pick('环境变量（env）必须是字符串键值对象', 'Environment variables (env) must be string key-values') }
      const cleaned = Object.fromEntries(Object.entries(raw.env).filter(([k]) => k.trim().length > 0))
      if (Object.keys(cleaned).length > 0) out.env = cleaned
    }
    if (raw.cwd !== undefined) {
      if (typeof raw.cwd !== 'string') return { ok: false, error: pick('工作目录（cwd）必须是字符串', 'Working directory (cwd) must be a string') }
      if (raw.cwd.trim()) out.cwd = raw.cwd.trim()
    }
  }

  return { ok: true, config: out }
}

/** 校验项目级轻量覆写补丁（只允许 enabled / exposure / toolExposure） */
export function validatePiMcpOverride(raw: unknown): { ok: true; patch: PiMcpProjectOverride } | { ok: false; error: string } {
  if (!isRec(raw)) return { ok: false, error: pick('项目覆盖补丁必须是对象', 'Project override patch must be an object') }
  const allowed = new Set(['enabled', 'exposure', 'toolExposure'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return { ok: false, error: pick(`项目轻量覆盖不支持字段「${key}」`, `Unsupported field "${key}" in project override`) }
  }
  const exp = validateExposureFields(raw)
  if (!exp.ok) return exp
  const patch: PiMcpProjectOverride = {}
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') return { ok: false, error: pick('enabled 必须是布尔值', 'enabled must be a boolean') }
    patch.enabled = raw.enabled
  }
  if (exp.exposure) patch.exposure = exp.exposure
  if (exp.toolExposure) patch.toolExposure = exp.toolExposure
  return { ok: true, patch }
}

export function buildNativeMcpDocument(options: {
  existing: unknown
  name: string
  server: Record<string, unknown>
}): { ok: true; document: Record<string, unknown> } | { ok: false; code: 'target_shape' | 'name_conflict'; reason: string } {
  const { existing, name, server } = options
  if (existing === undefined) {
    return { ok: true, document: { mcpServers: { [name]: server } } }
  }
  if (existing === null) {
    return { ok: false, code: 'target_shape', reason: pick('pi 原生 mcp.json 解析结果是 JSON null（坏配置），拒绝覆盖', 'pi\'s native mcp.json parses to JSON null (bad config); not overwritten') }
  }
  if (typeof existing !== 'object' || Array.isArray(existing)) {
    return { ok: false, code: 'target_shape', reason: pick('pi 原生 mcp.json 顶层必须是 JSON 对象', 'pi\'s native mcp.json must be a JSON object at the top level') }
  }
  const record = existing as Record<string, unknown>
  const current = record.mcpServers
  if (current !== undefined && (typeof current !== 'object' || current === null || Array.isArray(current))) {
    return { ok: false, code: 'target_shape', reason: pick('pi 原生 mcp.json 里的 mcpServers 必须是对象，拒绝改写成其它形状', 'mcpServers in pi\'s native mcp.json must be an object; not rewritten') }
  }
  const servers = (current ?? {}) as Record<string, unknown>
  if (Object.prototype.hasOwnProperty.call(servers, name)) {
    return { ok: false, code: 'name_conflict', reason: pick(`pi 原生 mcp.json 已经有同名服务「${name}」，拒绝覆盖`, `pi's native mcp.json already has a service named "${name}"; not overwritten`) }
  }
  return { ok: true, document: { ...record, mcpServers: { ...servers, [name]: server } } }
}
