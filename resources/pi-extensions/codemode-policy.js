import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const MODES = ['auto', 'on', 'off']

export function codemodeMode() {
  const dir = process.env.YAN_DATA_DIR?.trim() || join(homedir(), '.inkstone', 'yan')
  try {
    const settings = JSON.parse(readFileSync(join(dir, 'desktop.json'), 'utf8'))
    return MODES.includes(settings.codemode) ? settings.codemode : 'auto'
  } catch (error) {
    return error?.code === 'ENOENT' ? 'auto' : 'off'
  }
}

function readMcpServers(file) {
  try {
    const servers = JSON.parse(readFileSync(file, 'utf8'))?.mcpServers
    return servers && typeof servers === 'object' && !Array.isArray(servers) ? servers : {}
  } catch {
    return {}
  }
}

export function configuredIndirectMcp(cwd, env = process.env) {
  const agentDir = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), '.inkstone', 'pi-agent')
  const global = readMcpServers(join(agentDir, 'mcp.json'))
  const project = typeof cwd === 'string' && cwd ? readMcpServers(join(cwd, '.pi', 'mcp.json')) : {}
  for (const name of new Set([...Object.keys(global), ...Object.keys(project)])) {
    const entry = { ...(global[name] ?? {}), ...(project[name] ?? {}) }
    if (entry.enabled === false || (entry.command === undefined && entry.url === undefined)) continue
    const exposures = [entry.exposure ?? 'codemode', ...Object.values(entry.toolExposure ?? {})]
    if (exposures.some(exposure => exposure === 'codemode' || exposure === 'deferred')) return true
  }
  return false
}

export function codemodeWanted(model, mode = codemodeMode()) {
  return mode === 'on' || (mode === 'auto' && model?.compat?.supportsOpenAIGrammarTools === true)
}

const PIGGYBACK_TOOLS = /^phone_/
const SCRIPT_CALLS_TOOL_SEARCH = /\btools\s*(?:\.\s*tool_search\b|\[\s*(['"`])tool_search\1\s*\])/
export const TOOL_SEARCH_IN_SCRIPT_REASON = 'tool_search cannot be called from a codemode script, and this script did not run. In a script, find tools with `await searchTools(query, { limit })`; call tool_search itself outside codemode.'

export function scriptCallsToolSearch(input) {
  return typeof input?.code === 'string' && SCRIPT_CALLS_TOOL_SEARCH.test(input.code)
}

function applyCodemodePreference(pi, names, model, cwd) {
  const all = pi.getAllTools?.() ?? []
  const available = name => all.some(tool => (typeof tool === 'string' ? tool : tool.name) === name)
  const codemode = codemodeWanted(model) && available('codemode')
  const without = names.filter(name => name !== 'codemode')
  const target = codemode ? (names.includes('codemode') ? names : [...without, 'codemode']) : without
  const hasDeferred = all.some(tool => typeof tool === 'object' && tool?.exposure === 'deferred' && !PIGGYBACK_TOOLS.test(tool.name)) || configuredIndirectMcp(cwd)
  return hasDeferred && available('tool_search') && !target.includes('tool_search') ? [...target, 'tool_search'] : target
}

export default function codemodePolicy(pi) {
  pi.on('before_agent_start', (_event, ctx) => {
    const active = (pi.getActiveTools?.() ?? []).map(tool => typeof tool === 'string' ? tool : tool.name)
    const target = applyCodemodePreference(pi, active, ctx?.model, ctx?.cwd)
    if (active.length !== target.length || active.some((name, index) => name !== target[index])) {
      pi.setActiveTools(target)
    }
  })
  pi.on('tool_call', event => {
    if (event.toolName === 'codemode' && codemodeMode() === 'off') {
      return { block: true, reason: 'Codemode is turned off in Inkstone settings.' }
    }
    if (event.toolName === 'codemode' && scriptCallsToolSearch(event.input)) {
      return { block: true, reason: TOOL_SEARCH_IN_SCRIPT_REASON }
    }
  })
}
