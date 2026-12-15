import { COMPUTER_TOOLS } from './computer-spec.mjs'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { callHostTool, hostToolsAvailable, toolText } from './host-tool-call.js'

export const COMPUTER_USE_SERVER = 'windows-mcp'

export function computerUseEnabled(env = process.env) {
  try {
    const dir = env.YAN_DATA_DIR?.trim() || join(homedir(), '.inkstone', 'yan')
    const file = env.YAN_MCP_SERVERS_FILE?.trim() || join(dir, 'mcp-servers.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.servers) ? raw.servers : []
    return list.some((server) => server?.id === COMPUTER_USE_SERVER && server.enabled !== false)
  } catch {
    return false
  }
}

function unwrapText(text) {
  return text
    .split('\n')
    .map((line) => {
      if (!line.startsWith('["') || !line.endsWith('"]')) return line
      try {
        const parts = JSON.parse(line)
        return Array.isArray(parts) && parts.every((part) => typeof part === 'string') ? parts.join('\n') : line
      } catch {
        return line
      }
    })
    .join('\n')
}

export function computerResult(outcome) {
  if (!outcome.ok) return toolText(outcome.cancelled ? 'Computer action cancelled.' : `Computer action failed: ${outcome.error}`, { code: outcome.code }, !outcome.cancelled)
  const data = outcome.data ?? {}
  const text = typeof data.text === 'string' && data.text ? unwrapText(data.text) : JSON.stringify(outcome.summary ?? {})
  const details = { ...(Array.isArray(data.images) ? { images: data.images } : {}), ...(data.resultFile ? { resultFile: data.resultFile } : {}) }
  return toolText(text, details, data.toolError === true)
}

export function createComputerTools(call = callHostTool) {
  return COMPUTER_TOOLS.map(({ action, tool, description, properties, required }) => ({
    name: `computer_${action}`,
    label: `Computer ${action.replace('_', ' ')}`,
    description,
    parameters: { type: 'object', properties, ...(required ? { required } : {}), additionalProperties: false },
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const request = { server: COMPUTER_USE_SERVER, tool, arguments: params ?? {}, via: `computer_${action}` }
      return computerResult(await call({ command: 'mcp.call', params: request, toolCallId, cwd: ctx?.cwd, signal }))
    }
  }))
}

export default function computerTools(pi) {
  if (process.platform !== 'win32' || !hostToolsAvailable() || typeof pi.registerTool !== 'function' || !computerUseEnabled()) return
  for (const tool of createComputerTools()) pi.registerTool(tool)
}
