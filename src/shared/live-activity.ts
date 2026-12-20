import { baseName, clipVar, type StatusCopyGroup, type StatusCopyVars } from './status-copy'

export type LiveActivityKind = 'think' | 'tool' | 'memory' | 'reply'
export type MemoryAction = 'search' | 'read' | 'write' | 'update' | 'forget'
const MEMORY_GROUP: Record<MemoryAction, StatusCopyGroup> = {
  search: 'memSearch',
  read: 'memRead',
  write: 'memWrite',
  update: 'memUpdate',
  forget: 'memForget'
}

export const CATEGORY_GROUP: Readonly<Record<string, StatusCopyGroup>> = {
  command: 'command',
  code: 'code',
  read: 'read',
  edit: 'edit',
  create: 'create',
  delete: 'delete',
  search: 'search',
  list: 'list',
  web: 'web',
  fetch: 'fetch',
  agent: 'agent',
  todo: 'todo',
  other: 'other'
}

const QUESTION = new Set(['question', 'ask', 'ask_user', 'ask_question', 'ask_user_question'])
const BROWSER_COMMAND = /(^|[\s;&|(])yan(\.cmd|\.exe)?\s+browser\b/
const IMAGE_COMMAND = /(^|[\s;&|(])yan(\.cmd|\.exe)?\s+image\s+(generate|edit)\b/

type Args = Record<string, unknown>

function argsOf(args: unknown): Args {
  return args && typeof args === 'object' ? (args as Args) : {}
}

function text(args: Args, keys: readonly string[]): string {
  for (const key of keys) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function commandText(args: Args): string {
  return text(args, ['command', 'CommandLine', 'cmd', 'script', 'code'])
}

export function isMemoryTool(name: string): boolean {
  return !name.startsWith('mcp__') && name.toLowerCase() === 'memory'
}

export function memoryAction(args: unknown): MemoryAction {
  const a = argsOf(args)
  if (a.action === 'write') return typeof a.id === 'string' && a.id ? 'update' : 'write'
  if (a.action === 'forget') return 'forget'
  if (a.action === 'read') return 'read'
  return 'search'
}

export function memoryGroup(action: MemoryAction): StatusCopyGroup {
  return MEMORY_GROUP[action]
}

function mcpParts(name: string): { server: string; tool: string } | null {
  if (!name.startsWith('mcp__')) return null
  const [server = '', ...rest] = name.slice(5).split('__')
  return { server, tool: rest.join('__') || server }
}

// 在通用分类之前识别：记忆、MCP、内置浏览器、生成图片、提问工具
export function specialGroup(name: string, args: unknown): StatusCopyGroup | null {
  if (isMemoryTool(name)) return memoryGroup(memoryAction(args))
  if (mcpParts(name)) return 'mcp'
  if (QUESTION.has(name.toLowerCase())) return 'question'
  const command = commandText(argsOf(args))
  if (BROWSER_COMMAND.test(command)) return 'browser'
  if (IMAGE_COMMAND.test(command)) return 'image'
  return null
}

export function callCopyVars(name: string, args: unknown): StatusCopyVars {
  const a = argsOf(args)
  const mcp = mcpParts(name)
  const path = text(a, ['path', 'file_path', 'filePath', 'file', 'Path', 'FilePath'])
  const command = commandText(a).split(/\r?\n/)[0] ?? ''
  const subagents = command.match(/\byan(\.cmd|\.exe)?\s+subagent\s+start\b/g)?.length
  return {
    tool: clipVar(mcp?.tool ?? name, 20),
    server: mcp ? clipVar(mcp.server, 16) : undefined,
    command: command ? clipVar(command, 28) : undefined,
    file: path ? clipVar(baseName(path), 24) : undefined,
    path: path ? clipVar(path, 28) : undefined,
    query: clipVar(text(a, ['query', 'pattern', 'Query', 'q']), 20) || undefined,
    url: clipVar(text(a, ['url', 'Url', 'href']).replace(/^https?:\/\//, ''), 28) || undefined,
    title: clipVar(text(a, ['title']), 20) || undefined,
    count: subagents ? subagents : undefined
  }
}
