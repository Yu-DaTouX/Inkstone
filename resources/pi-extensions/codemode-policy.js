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
export const TOOL_SEARCH_IN_SCRIPT_REASON = 'tool_search cannot be called from a codemode script, and this script did not run. In a script, find tools with `await api({ query })`; call tool_search itself outside codemode.'

function skipWsAndComments(code, start) {
  let i = start
  while (i < code.length) {
    const ch = code[i]
    if (/\s/.test(ch)) { i++; continue }
    if (ch === '/' && code[i + 1] === '/') {
      i += 2
      while (i < code.length && code[i] !== '\n') i++
      continue
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2)
      i = end < 0 ? code.length : end + 2
      continue
    }
    break
  }
  return i
}

function readIdent(code, start) {
  if (!/[A-Za-z_$]/.test(code[start] ?? '')) return null
  let i = start + 1
  while (i < code.length && /[\w$]/.test(code[i])) i++
  return { name: code.slice(start, i), end: i }
}

function readSimpleString(code, start) {
  const quote = code[start]
  if (quote !== "'" && quote !== '"' && quote !== '`') return null
  let i = start + 1
  let value = ''
  while (i < code.length) {
    const ch = code[i]
    if (ch === '\\') { value += code[i + 1] ?? ''; i += 2; continue }
    if (quote === '`' && ch === '$' && code[i + 1] === '{') return null
    if (ch === quote) return { value, end: i + 1 }
    value += ch
    i++
  }
  return null
}

// 词法扫描 JS 代码：跳过注释与字符串字面量，仅检测真实可执行代码里的 tools.tool_search / tools['tool_search']
export function scriptCallsToolSearch(input) {
  const code = input?.code
  if (typeof code !== 'string' || !code.includes('tool_search')) return false
  const templateDepths = []
  let braceDepth = 0
  for (let i = 0; i < code.length; ) {
    const ch = code[i]
    if (ch === '/' && code[i + 1] === '/') {
      i += 2
      while (i < code.length && code[i] !== '\n') i++
      continue
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2)
      i = end < 0 ? code.length : end + 2
      continue
    }
    if (ch === "'" || ch === '"') {
      i++
      while (i < code.length) {
        if (code[i] === '\\') { i += 2; continue }
        if (code[i] === ch) { i++; break }
        i++
      }
      continue
    }
    if (ch === '`') {
      i++
      while (i < code.length) {
        if (code[i] === '\\') { i += 2; continue }
        if (code[i] === '$' && code[i + 1] === '{') {
          templateDepths.push(braceDepth)
          braceDepth++
          i += 2
          break
        }
        if (code[i] === '`') { i++; break }
        i++
      }
      continue
    }
    if (ch === '{') { braceDepth++; i++; continue }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1)
      i++
      if (templateDepths.length && templateDepths[templateDepths.length - 1] === braceDepth) {
        templateDepths.pop()
        while (i < code.length) {
          if (code[i] === '\\') { i += 2; continue }
          if (code[i] === '$' && code[i + 1] === '{') {
            templateDepths.push(braceDepth)
            braceDepth++
            i += 2
            break
          }
          if (code[i] === '`') { i++; break }
          i++
        }
      }
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const ident = readIdent(code, i)
      if (ident.name === 'tools') {
        const afterTools = skipWsAndComments(code, ident.end)
        if (code[afterTools] === '.') {
          const prop = readIdent(code, skipWsAndComments(code, afterTools + 1))
          if (prop?.name === 'tool_search') return true
        } else if (code[afterTools] === '[') {
          const str = readSimpleString(code, skipWsAndComments(code, afterTools + 1))
          if (str?.value === 'tool_search' && code[skipWsAndComments(code, str.end)] === ']') return true
        }
      }
      i = ident.end
      continue
    }
    i++
  }
  return false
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
