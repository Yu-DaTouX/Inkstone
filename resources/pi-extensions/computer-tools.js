import { COMPUTER_TOOLS } from './computer-spec.mjs'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { loadPiCore, modelSeesImages } from './pi-core.js'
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
    const projectId = env.YAN_PROJECT_ID
    return list.some((server) => {
      if (server?.id !== COMPUTER_USE_SERVER) return false
      const scope = typeof server.projectScope === 'string' ? server.projectScope.trim() : ''
      if (scope) return scope === projectId && server.enabled !== false
      const override = projectId && server.projectEnabled?.[projectId]
      return typeof override === 'boolean' ? override : server.enabled !== false
    })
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

async function attachScreenshot(result, signal) {
  const files = result.details.images
  if (result.isError || files?.length !== 1 || signal?.aborted) return
  const [file] = files
  try {
    const { resizeImage, formatDimensionNote, detectSupportedImageMimeTypeFromFile } = await loadPiCore()
    const mimeType = await detectSupportedImageMimeTypeFromFile(file)
    if (!mimeType) return
    const bytes = await readFile(file, { signal })
    const image = await resizeImage(bytes, mimeType)
    if (!image || signal?.aborted) return
    const text = result.content[0]
    const note = formatDimensionNote(image)
    const marker = text.text.indexOf(file + '. Models that accept images')
    if (marker >= 0) {
      const end = text.text.indexOf(']', marker + file.length)
      if (end >= 0) text.text = text.text.slice(0, marker + file.length) + '. Image attached.' + text.text.slice(end)
    }
    if (note) text.text += '\n' + note
    result.content.push({ type: 'image', data: image.data, mimeType: image.mimeType })
  } catch {
    // Keep the host's saved path and read instructions when inline conversion fails.
  }
}

export function createComputerTools(call = callHostTool) {
  return COMPUTER_TOOLS.map(({ action, tool, description, properties, required }) => ({
    name: `computer_${action}`,
    label: `Computer ${action.replace('_', ' ')}`,
    description,
    // 桌面只有一份，宿主按次加锁；同批并行时后面的调用等不到锁就会失败。
    executionMode: 'sequential',
    parameters: { type: 'object', properties, ...(required ? { required } : {}), additionalProperties: false },
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const request = { server: COMPUTER_USE_SERVER, tool, arguments: params ?? {}, via: `computer_${action}` }
      const result = computerResult(await call({ command: 'mcp.call', params: request, toolCallId, cwd: ctx?.cwd, signal }))
      if ((action === 'screenshot' || (action === 'snapshot' && params?.use_vision)) && modelSeesImages(ctx?.model)) {
        await attachScreenshot(result, signal)
      }
      return result
    }
  }))
}

export default function computerTools(pi) {
  if (process.platform !== 'win32' || !hostToolsAvailable() || typeof pi.registerTool !== 'function' || !computerUseEnabled()) return
  for (const tool of createComputerTools()) pi.registerTool(tool)
}
