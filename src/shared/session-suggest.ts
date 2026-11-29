import { ANTIGRAVITY_PROVIDER } from './antigravity'
import type { SessionState } from './ipc'
import type { UIToolCall } from './ui-message'

export type InheritStep =
  | { kind: 'model'; provider: string; modelId: string }
  | { kind: 'mode'; mode: string }
  | { kind: 'thinking'; level: string }
  | { kind: 'ultracode'; on: true }

export function inheritSteps(source: Pick<SessionState, 'model' | 'thinkingLevel' | 'ultracode' | 'antigravity'> | null | undefined): InheritStep[] {
  const model = source?.model
  if (!source || !model?.provider || !model.id) return []
  const steps: InheritStep[] = [{ kind: 'model', provider: model.provider, modelId: model.id }]
  if (model.provider === ANTIGRAVITY_PROVIDER) {
    const mode = source.antigravity?.mode
    const effort = source.antigravity?.thinking?.current
    if (mode) steps.push({ kind: 'mode', mode })
    if (effort) steps.push({ kind: 'thinking', level: effort })
    return steps
  }
  if (source.thinkingLevel) steps.push({ kind: 'thinking', level: source.thinkingLevel })
  if (source.ultracode) steps.push({ kind: 'ultracode', on: true })
  return steps
}

export interface SuggestedTask {
  toolCallId: string
  title: string
  task: string
}

const SUGGEST_COMMAND = /(^|[\s;&|(])yan(\.cmd|\.exe)?\s+session\s+suggest\b/

function commandOf(args: unknown): string {
  if (!args || typeof args !== 'object') return ''
  const command = (args as { command?: unknown }).command
  return typeof command === 'string' ? command : ''
}

function suggestionIn(output: string): { title: string; task: string } | null {
  for (const raw of output.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim()
    if (!line.startsWith('{') || !line.endsWith('}') || !line.includes('session-suggest')) continue
    try {
      const parsed = JSON.parse(line) as { ok?: unknown; summary?: { kind?: unknown; title?: unknown; task?: unknown } }
      const summary = parsed?.summary
      if (parsed?.ok !== true || summary?.kind !== 'session-suggest') continue
      const title = typeof summary.title === 'string' ? summary.title.trim() : ''
      const task = typeof summary.task === 'string' ? summary.task.trim() : ''
      if (title && task) return { title, task }
    } catch {
      continue
    }
  }
  return null
}

export function suggestedTasks(tools: readonly UIToolCall[]): SuggestedTask[] {
  const found: SuggestedTask[] = []
  for (const tool of tools) {
    if (tool.status !== 'ok' || !tool.output || !SUGGEST_COMMAND.test(commandOf(tool.args))) continue
    const suggestion = suggestionIn(tool.output)
    if (suggestion) found.push({ toolCallId: tool.id, ...suggestion })
  }
  return found
}
