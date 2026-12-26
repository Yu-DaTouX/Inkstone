import { normalizePiExposure, type PiMcpAuthConfig, type PiMcpExposure, type PiMcpOAuthConfig } from '../../../../../shared/mcp-native'

export interface PastedMcpServer {
  name: string
  transport: 'local' | 'remote'
  command: string
  args: string[]
  cwd?: string
  url: string
  env: Record<string, string>
  headers?: Record<string, string>
  oauth?: PiMcpOAuthConfig
  auth?: PiMcpAuthConfig
  exposure?: PiMcpExposure
  toolExposure?: Record<string, PiMcpExposure>
  timeout?: number
  description?: string
  protocol?: string
  // 保留字段供既有校验/提示使用
  hasHeaders: boolean
  // 片段里一共有几个服务；只预填第一个
  count: number
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function looksLikeServer(value: unknown): boolean {
  const box = record(value)
  return !!box && (typeof box.command === 'string' || typeof box.url === 'string' || typeof box.serverUrl === 'string')
}

function parseLoose(text: string): unknown {
  const trimmed = text.trim().replace(/,\s*([}\]])/g, '$1')
  try {
    return JSON.parse(trimmed)
  } catch {
  }
  // README 里常只贴 `"mcpServers": { ... }` 或 `"name": { ... }` 这一段，缺最外层花括号
  try {
    return JSON.parse(`{${trimmed.replace(/,\s*$/, '')}}`)
  } catch {
    return null
  }
}

function stringMap(value: unknown): Record<string, string> {
  const box = record(value)
  if (!box) return {}
  return Object.fromEntries(Object.entries(box).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

function parseToolExposure(value: unknown): Record<string, PiMcpExposure> | undefined {
  const box = record(value)
  if (!box) return undefined
  const out: Record<string, PiMcpExposure> = {}
  for (const [k, v] of Object.entries(box)) {
    const norm = normalizePiExposure(v)
    if (norm) out[k] = norm
  }
  return Object.keys(out).length ? out : undefined
}

export function parseMcpPaste(text: string): PastedMcpServer | null {
  const root = record(parseLoose(text))
  if (!root) return null
  const map = record(root.mcpServers) ?? record(root.servers) ?? record(record(root.mcp)?.servers) ?? (looksLikeServer(root) ? { '': root } : root)
  const entries = Object.entries(map).filter(([, value]) => looksLikeServer(value))
  if (entries.length === 0) return null
  const [name, raw] = entries[0]
  const server = record(raw)!
  const url = typeof server.url === 'string' ? server.url : typeof server.serverUrl === 'string' ? server.serverUrl : ''
  const command = typeof server.command === 'string' ? server.command : ''
  const args = Array.isArray(server.args) ? server.args.filter((arg): arg is string => typeof arg === 'string') : []
  const headers = !command ? stringMap(server.headers) : {}
  const exposure = normalizePiExposure(server.exposure)
  const toolExposure = parseToolExposure(server.toolExposure)
  const oauth = !command && record(server.oauth) ? server.oauth as PiMcpOAuthConfig : undefined
  const authBox = !command ? record(server.auth) : null
  const auth = authBox && typeof authBox.provider === 'string' && authBox.provider.trim()
    ? { provider: authBox.provider.trim() }
    : undefined
  return {
    name: name.trim(),
    transport: command ? 'local' : 'remote',
    command,
    args,
    ...(typeof server.cwd === 'string' && server.cwd.trim() ? { cwd: server.cwd.trim() } : {}),
    url: command ? '' : url,
    env: stringMap(server.env),
    ...(Object.keys(headers).length ? { headers } : {}),
    ...(oauth ? { oauth } : {}),
    ...(auth ? { auth } : {}),
    ...(exposure ? { exposure } : {}),
    ...(toolExposure ? { toolExposure } : {}),
    ...(typeof server.timeout === 'number' && Number.isFinite(server.timeout) && server.timeout > 0 ? { timeout: server.timeout } : {}),
    ...(typeof server.description === 'string' && server.description.trim() ? { description: server.description.trim() } : {}),
    ...(typeof server.protocol === 'string' && server.protocol.trim() ? { protocol: server.protocol.trim() } : {}),
    hasHeaders: Object.keys(headers).length > 0,
    count: entries.length
  }
}
