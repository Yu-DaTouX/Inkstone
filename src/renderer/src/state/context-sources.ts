import type { PiContextSources } from '../../../shared/ipc'

export const SYSTEM_PART_IDS = ['prompt', 'builtin', 'mcp', 'skills', 'mcpInfo', 'memory', 'globalMemory'] as const
export type SystemPartId = (typeof SYSTEM_PART_IDS)[number]

export interface ContextSourceItem { name: string; tokens: number; deferred?: boolean }

export interface ContextSources {
  parts: Record<SystemPartId, number>
  deferred: { builtin: number; mcp: number }
  mcpTools: ContextSourceItem[]
  memoryFiles: ContextSourceItem[]
  globalMemory: ContextSourceItem[]
  skills: ContextSourceItem[]
  builtinTools: ContextSourceItem[]
  mcpServers: ContextSourceItem[]
}

// Which pi prompt sections fall in which part; the rest is the prompt. `inkstone_session_skills` and `inkstone_memory` are Inkstone's own.
const SECTION_PARTS: Record<string, SystemPartId> = {
  project_context: 'memory',
  inkstone_memory: 'globalMemory',
  skills: 'skills',
  inkstone_session_skills: 'skills',
  mcp_servers: 'mcpInfo'
}

const converted = new WeakMap<PiContextSources, ContextSources | null>()

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

function entries(value: unknown): Array<{ name: string; tokens: number }> {
  if (!Array.isArray(value)) return []
  return value.flatMap((row) => (row && typeof row.name === 'string' && row.name ? [{ ...row, name: row.name, tokens: count(row.tokens) }] : []))
}

function merged(rows: ContextSourceItem[]): ContextSourceItem[] {
  const byName = new Map<string, ContextSourceItem>()
  for (const row of rows) {
    const hit = byName.get(row.name)
    if (!hit) byName.set(row.name, { ...row })
    else hit.tokens += row.tokens
  }
  return [...byName.values()]
}

const byDeclaredThenSize = (a: ContextSourceItem, b: ContextSourceItem) => Number(!!a.deferred) - Number(!!b.deferred) || b.tokens - a.tokens
const bySize = (a: ContextSourceItem, b: ContextSourceItem) => b.tokens - a.tokens

function convert(raw: PiContextSources): ContextSources {
  const parts = Object.fromEntries(SYSTEM_PART_IDS.map((id) => [id, 0])) as Record<SystemPartId, number>
  const servers = entries(raw.mcpServers) as Array<{ name: string; tokens: number; section?: unknown }>
  const globalMemory: ContextSourceItem[] = []
  for (const section of entries(raw.sections)) {
    const part = SECTION_PARTS[section.name]
    if (part) {
      parts[part] += section.tokens
      if (part === 'globalMemory') globalMemory.push({ name: section.name, tokens: section.tokens })
      continue
    }
    // A section that lists MCP servers among other things (pi's `codemode`) counts the listings as server info.
    const listed = servers.filter((server) => server.section === section.name).reduce((n, server) => n + server.tokens, 0)
    const info = Math.min(listed, section.tokens)
    parts.mcpInfo += info
    parts.prompt += section.tokens - info
  }
  const deferred = { builtin: 0, mcp: 0 }
  const mcpTools: ContextSourceItem[] = []
  const builtinTools: ContextSourceItem[] = []
  for (const tool of entries(raw.tools) as Array<{ name: string; tokens: number; mcp?: unknown; declared?: unknown }>) {
    const kind = tool.mcp === true ? 'mcp' : 'builtin'
    const list = kind === 'mcp' ? mcpTools : builtinTools
    // Inkstone's memory tool is declared only while global memory is on; it belongs with the resident memory text.
    if (tool.declared === true && kind === 'builtin' && tool.name === 'memory') {
      parts.globalMemory += tool.tokens
      globalMemory.push({ name: tool.name, tokens: tool.tokens })
    } else if (tool.declared === true) {
      parts[kind] += tool.tokens
      list.push({ name: tool.name, tokens: tool.tokens })
    } else {
      deferred[kind] += tool.tokens
      list.push({ name: tool.name, tokens: tool.tokens, deferred: true })
    }
  }
  return {
    parts,
    deferred,
    mcpTools: merged(mcpTools).sort(byDeclaredThenSize),
    memoryFiles: merged(entries(raw.contextFiles)).sort(bySize),
    globalMemory: merged(globalMemory).sort(bySize),
    skills: merged(entries(raw.skills)).sort(bySize),
    builtinTools: merged(builtinTools).sort(byDeclaredThenSize),
    mcpServers: merged(servers.map(({ name, tokens }) => ({ name, tokens }))).sort(bySize)
  }
}

/** The breakdown of pi's `contextSources` from session stats, or null before pi reports one. */
export function contextSourcesFromStats(raw: PiContextSources | null | undefined): ContextSources | null {
  if (!raw || typeof raw !== 'object') return null
  if (converted.has(raw)) return converted.get(raw) ?? null
  let result: ContextSources | null = null
  try {
    result = convert(raw)
  } catch {
    result = null
  }
  converted.set(raw, result)
  return result
}

export function sourceItems(sources: ContextSources | null | undefined, id: string): ContextSourceItem[] {
  if (!sources) return []
  switch (id) {
    case 'builtin': return sources.builtinTools.filter((item) => !item.deferred)
    case 'mcp': return sources.mcpTools.filter((item) => !item.deferred)
    case 'deferredBuiltin': return sources.builtinTools.filter((item) => item.deferred)
    case 'deferredMcp': return sources.mcpTools.filter((item) => item.deferred)
    case 'skills': return sources.skills
    case 'mcpInfo': return sources.mcpServers
    case 'memory': return sources.memoryFiles
    case 'globalMemory': return sources.globalMemory
    default: return []
  }
}

export function scaledSourceItems(sources: ContextSources | null | undefined, id: string, shownTokens: number): ContextSourceItem[] {
  const items = sourceItems(sources, id)
  const estimate = sources && (SYSTEM_PART_IDS as readonly string[]).includes(id) ? sources.parts[id as SystemPartId] : 0
  if (!items.length || estimate <= 0 || shownTokens <= 0 || shownTokens === estimate) return items
  const factor = shownTokens / estimate
  return items.map((item) => ({ ...item, tokens: Math.round(item.tokens * factor) }))
}

export function sourceItemLabel(name: string, id: string, residentMemory = name): string {
  if (id === 'globalMemory' && name === 'inkstone_memory') return residentMemory
  if (id === 'memory') return name.split(/[\\/]/).filter(Boolean).slice(-2).join('/') || name
  if (id === 'mcp' || id === 'deferredMcp' || id === 'mcpInfo') return name.replace(/^mcp__/i, '').split('__').filter(Boolean).join(' › ') || name
  return name
}

export function sourcesTotal(sources: ContextSources | null | undefined): number {
  return sources ? SYSTEM_PART_IDS.reduce((sum, id) => sum + sources.parts[id], 0) : 0
}

export function scaleParts<K extends string>(parts: ReadonlyArray<{ id: K; tokens: number }>, total: number): Array<{ id: K; tokens: number }> {
  const sum = parts.reduce((n, p) => n + p.tokens, 0)
  if (sum <= 0 || total <= 0) return parts.map((p) => ({ id: p.id, tokens: 0 }))
  const exact = parts.map((p) => (p.tokens * total) / sum)
  const out = exact.map((value, index) => ({ id: parts[index].id, tokens: Math.floor(value) }))
  let rest = total - out.reduce((n, p) => n + p.tokens, 0)
  const order = exact.map((value, index) => ({ index, frac: value - Math.floor(value) })).sort((a, b) => b.frac - a.frac)
  for (let i = 0; rest > 0 && order.length; i = (i + 1) % order.length, rest -= 1) out[order[i].index].tokens += 1
  return out
}

export function splitSystem(
  systemTokens: number,
  sources: ContextSources | null | undefined,
  compacted: boolean
): Array<{ id: SystemPartId | 'summary'; tokens: number }> | null {
  const estimate = sourcesTotal(sources)
  if (!sources || estimate <= 0 || systemTokens <= 0) return null
  const parts = SYSTEM_PART_IDS.map((id) => ({ id, tokens: sources.parts[id] }))
  if (compacted && systemTokens > estimate) return [...parts, { id: 'summary' as const, tokens: systemTokens - estimate }]
  return scaleParts(parts, systemTokens)
}
