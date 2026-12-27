import type { UIToolCall } from '../../../../shared/ipc'
import { isDangerDenial } from '../../../../shared/danger-block'
import { mcpTarget } from '../../../../shared/mcp-approval'
import type { SessionTextKey } from './text'
import { readPrimaryFileDiff } from './turn-changes'
import { firstLinePreview, readLineRange, scalarArgValues } from './tool-output'

type StepCategory = 'read' | 'bash' | 'edit' | 'delete' | 'write' | 'grep' | 'ls' | 'web' | 'other'

type StepTextKey = (key: SessionTextKey, vars?: Record<string, string | number>) => string

const CATEGORY_NAMES: Record<string, StepCategory> = {
  read: 'read', view: 'read', cat: 'read', open: 'read', read_file: 'read',
  bash: 'bash', powershell: 'bash', pwsh: 'bash', shell: 'bash', sh: 'bash', cmd: 'bash',
  run: 'bash', exec: 'bash', codemode: 'bash',
  edit: 'edit', multi_edit: 'edit', multiedit: 'edit', apply_patch: 'edit', patch: 'edit',
  str_replace: 'edit', notebook_edit: 'edit',
  write: 'write', create_file: 'write',
  grep: 'grep', rg: 'grep', ripgrep: 'grep', search: 'grep', search_files: 'grep',
  ls: 'ls', list: 'ls', list_dir: 'ls', list_directory: 'ls', list_files: 'ls',
  glob: 'ls', find: 'ls',
  web: 'web', web_search: 'web', websearch: 'web', fetch: 'web', web_fetch: 'web',
  webfetch: 'web', browse: 'web'
}

export function bareName(name: string): string {
  const tail = name.split(/__|[./:]/).filter(Boolean).pop() ?? name
  return tail.toLowerCase().replace(/-/g, '_')
}

export function stepCategory(name: string, details?: unknown): StepCategory {
  const acp = details as { antigravity?: boolean; kind?: unknown; antigravityDiffs?: Array<{ status?: string }> } | undefined
  if (!name.startsWith('mcp__') && acp?.antigravity && typeof acp.kind === 'string') {
    const kind = acp.kind.toLowerCase()
    if (kind === 'read') return 'read'
    if (kind === 'execute') return 'bash'
    if (kind === 'search') return 'grep'
    if (kind === 'fetch') return 'web'
    if (kind === 'delete') return 'delete'
    if (kind === 'edit' || kind === 'move') {
      const diffs = Array.isArray(acp.antigravityDiffs) ? acp.antigravityDiffs : []
      return diffs.length > 0 && diffs.every((diff) => diff?.status === 'created') ? 'write' : 'edit'
    }
  }
  return CATEGORY_NAMES[bareName(name)] ?? 'other'
}

const VERBS: Record<Exclude<StepCategory, 'other'>, [SessionTextKey, SessionTextKey, SessionTextKey]> = {
  read: ['stepRead', 'stepReadRunning', 'stepReadFailed'],
  bash: ['stepRan', 'stepRunning', 'stepRunFailed'],
  delete: ['stepDeleted', 'stepDeleting', 'stepDeleteFailed'],
  edit: ['stepEdited', 'stepEditing', 'stepEditFailed'],
  write: ['stepCreated', 'stepCreating', 'stepWriteFailed'],
  grep: ['stepSearched', 'stepSearching', 'stepSearchFailed'],
  ls: ['stepListed', 'stepListing', 'stepListFailed'],
  web: ['stepWebSearched', 'stepWebSearching', 'stepWebSearchFailed']
}

const DENIED_VERBS: Record<Exclude<StepCategory, 'other'>, SessionTextKey> = {
  read: 'stepReadDenied',
  bash: 'stepRunDenied',
  delete: 'stepDeleteDenied',
  edit: 'stepEditDenied',
  write: 'stepWriteDenied',
  grep: 'stepSearchDenied',
  ls: 'stepListDenied',
  web: 'stepWebSearchDenied'
}

type StepStateCall = Pick<UIToolCall, 'status' | 'cancelled' | 'denied' | 'output'>

export function isDeniedCall(call: StepStateCall): boolean {
  if (call.cancelled) return false
  if (call.denied) return true
  return call.status === 'error' && isDangerDenial(call.output)
}

export function stepState(call: StepStateCall): 'running' | 'failed' | 'done' | 'denied' {
  if (call.cancelled) return 'done'
  if (call.status === 'running' || call.status === 'pending') return 'running'
  if (isDeniedCall(call)) return 'denied'
  if (call.status === 'error') return 'failed'
  return 'done'
}

export function stepVerbKey(call: Pick<UIToolCall, 'name' | 'status' | 'cancelled' | 'denied' | 'output'> & { details?: unknown }, tt: StepTextKey): string | null {
  const category = stepCategory(call.name, call.details)
  if (category === 'other') return null
  const [done, running, failed] = VERBS[category]
  const state = stepState(call)
  return tt(state === 'running' ? running : state === 'denied' ? DENIED_VERBS[category] : state === 'failed' ? failed : done)
}

import { redactCommandSecrets } from '../../../../shared/command-redact'
export { REDACTED, redactCommandSecrets } from '../../../../shared/command-redact'

function commandText(call: Pick<UIToolCall, 'args'>): string {
  const args = call.args as Record<string, unknown> | undefined
  if (!args || typeof args !== 'object') return ''
  for (const key of ['command', 'CommandLine', 'cmd', 'script', 'code']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return ''
}

function textArg(call: Pick<UIToolCall, 'args'>, keys: readonly string[]): string {
  const args = call.args as Record<string, unknown> | undefined
  if (!args || typeof args !== 'object') return ''
  for (const key of keys) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return ''
}

export function fileBaseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

const DESCRIPTION_MAX = 120

export function stepDescription(call: Pick<UIToolCall, 'args'>): string {
  const value = textArg(call, ['description', 'toolSummary']).replace(/\s+/g, ' ').trim()
  return value.length > DESCRIPTION_MAX ? `${value.slice(0, DESCRIPTION_MAX - 1)}\u2026` : value
}

export function toolTarget(call: Pick<UIToolCall, 'name' | 'args'> & { details?: unknown }): string {
  const category = stepCategory(call.name, call.details)
  if (category === 'bash') return stepDescription(call) || redactCommandSecrets(commandText(call))
  if (category === 'read' || category === 'edit' || category === 'delete' || category === 'write') {
    const path = textArg(call, ['file_path', 'path', 'file', 'Path', 'FilePath', 'TargetFile'])
    if (path) return fileBaseName(path)
  }
  if (category === 'grep') {
    const pattern = textArg(call, ['pattern', 'query', 'regex', 'Query', 'Pattern'])
    if (pattern) return pattern
  }
  if (category === 'ls') {
    const path = textArg(call, ['path', 'dir', 'directory', 'cwd', 'Path', 'DirectoryPath'])
    if (path) return path.length > 1 ? path.replace(/[\\/]+$/, '') : path
  }
  if (category === 'web') {
    const target = textArg(call, ['url', 'query', 'q', 'pattern', 'Url', 'Query'])
    if (target) return target
  }
  const args = call.args as Record<string, unknown> | undefined
  if (!args || typeof args !== 'object') return ''
  if (typeof args.code === 'string') return args.code.split('\n').map((line) => line.trim()).find(Boolean) ?? ''
  if (typeof args.file_path === 'string') return fileBaseName(args.file_path)
  if (typeof args.path === 'string') return fileBaseName(args.path)
  if (typeof args.Path === 'string') return fileBaseName(args.Path)
  if (typeof args.pattern === 'string') return args.pattern
  if (typeof args.query === 'string') return args.query
  if (typeof args.url === 'string') return args.url
  return scalarArgValues(args).join(' \u00b7 ')
}

export interface ToolStepTitle {
  label: string
  meta: string
  code: boolean
  hint?: string
}

const COMMAND_PREVIEW = 60

function readRangeText(call: Pick<UIToolCall, 'args'>, tt: StepTextKey): string {
  const range = readLineRange(call.args)
  if (!range) return ''
  return range.to === null ? tt('stepLinesFrom', { a: range.from }) : tt('stepLines', { a: range.from, b: range.to })
}

const TODO_NAMES = new Set(['todo', 'todos', 'todo_write', 'update_todos'])

function todoStepTitle(call: Pick<UIToolCall, 'args'>, tt: StepTextKey): ToolStepTitle {
  const args = call.args as Record<string, unknown> | undefined
  const items = args && typeof args === 'object' ? (Array.isArray(args.items) ? args.items : Array.isArray(args.todos) ? args.todos : null) : null
  return { label: tt('stepTodo'), meta: items?.length ? tt('stepTodoItems', { n: items.length }) : '', code: false }
}

export function toolStepTitle(
  call: Pick<UIToolCall, 'name' | 'args' | 'status' | 'cancelled' | 'denied' | 'output'> & { details?: unknown },
  tt: StepTextKey
): ToolStepTitle {
  if (TODO_NAMES.has(bareName(call.name))) return todoStepTitle(call, tt)
  const category = stepCategory(call.name, call.details)
  const description = category === 'bash' ? stepDescription(call) : ''
  if (description) return { label: description, meta: firstLinePreview(redactCommandSecrets(commandText(call)), COMMAND_PREVIEW), code: true }
  const overwrote = category === 'write' && stepState(call) === 'done' && readPrimaryFileDiff(call.details)?.status === 'modified'
  const verb = overwrote ? tt('stepOverwrote') : stepVerbKey(call, tt)
  const target = toolTarget(call)
  if (category === 'read') {
    const range = readRangeText(call, tt)
    return { label: verb ?? call.name, meta: [target, range].filter(Boolean).join(' \u00b7 '), code: false }
  }
  if (category === 'other' && call.name.startsWith('mcp__')) {
    const { server, tool } = mcpTarget(call.name)
    return { label: tool || call.name, meta: target, code: false, hint: server ? tt('stepMcpServer', { server }) : undefined }
  }
  return {
    label: verb ?? call.name,
    meta: target,
    code: category === 'bash'
  }
}
