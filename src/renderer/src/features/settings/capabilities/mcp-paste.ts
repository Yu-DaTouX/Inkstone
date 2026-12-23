export interface PastedMcpServer {
  name: string
  transport: 'local' | 'remote'
  command: string
  args: string[]
  url: string
  env: Record<string, string>
  // 仅记有无，值可能是令牌，不外传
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

// 认 Claude / Cursor 的 mcpServers、VS Code 的 servers、单个「名称: 配置」和不带名称的单个配置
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
  return {
    name: name.trim(),
    transport: command ? 'local' : 'remote',
    command,
    args,
    url: command ? '' : url,
    env: stringMap(server.env),
    hasHeaders: !command && Object.keys(stringMap(server.headers)).length > 0,
    count: entries.length
  }
}
