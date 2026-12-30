import { boundCodex } from './codex-bindings'
import { CODEX } from '../shared/codex-provider'
import { readFile, stat } from 'node:fs/promises'
import type { SessionSelection } from '../shared/ipc'
import { readAntigravityPreference } from './antigravity-preferences'
import { compactionInfo } from './compaction'
import { branchEntries } from './session-branch'
import { contextOfBranch } from './session-context'

const MAX_FILE_BYTES = 256 * 1024 * 1024

function modelOf(provider: unknown, id: unknown): string | undefined {
  return typeof provider === 'string' && provider && typeof id === 'string' && id ? `${provider}/${id}` : undefined
}

export function selectionOfBranch(file: Buffer): SessionSelection {
  let model: string | undefined
  let thinkingLevel: string | undefined
  for (const entry of branchEntries(file, (type) => type === 'thinking_level_change' || type === 'model_change' || (type === 'message' && !model))) {
    if (entry.type === 'thinking_level_change' && !thinkingLevel && typeof entry.thinkingLevel === 'string') thinkingLevel = entry.thinkingLevel
    else if (entry.type === 'model_change') model ??= modelOf(entry.provider, entry.modelId)
    else if (entry.type === 'message' && entry.message?.role === 'assistant') model ??= modelOf(entry.message.provider, entry.message.model)
    if (model && thinkingLevel) break
  }
  return { ...(model ? { model } : {}), ...(thinkingLevel ? { thinkingLevel } : {}) }
}

async function readSessionFile(sessionFile: string | undefined): Promise<Buffer | undefined> {
  if (!sessionFile) return undefined
  try {
    const info = await stat(sessionFile)
    return info.isFile() && info.size <= MAX_FILE_BYTES ? await readFile(sessionFile) : undefined
  } catch {
    return undefined
  }
}

export async function readSessionSelection(target: { sessionFile?: string; sessionId?: string }, cwd?: string): Promise<SessionSelection | undefined> {
  const [file, compaction] = await Promise.all([
    readSessionFile(target.sessionFile),
    cwd ? compactionInfo(cwd, 0) : undefined
  ])
  const autoCompaction = compaction ? { autoCompactionEnabled: compaction.enabled } : {}
  const antigravity = target.sessionId ? readAntigravityPreference(target.sessionId) : undefined
  if (antigravity) {
    const context = file && contextOfBranch(file, antigravity.model.id)
    return {
      model: `antigravity/${antigravity.model.id}`,
      ...autoCompaction,
      ...(context ? { context } : {}),
      ...(antigravity.thinking ? {
        thinkingLevel: antigravity.thinking.current,
        thinkingOptions: antigravity.thinking.options.map(({ id, name }) => ({ id, name }))
      } : {}),
      ...(antigravity.thinkingKnown !== undefined ? { thinkingKnown: antigravity.thinkingKnown } : {})
    }
  }
  if (!file) return undefined
  const context = contextOfBranch(file)
  const selection = selectionOfBranch(file)
  if (target.sessionId && selection.model?.startsWith(`${CODEX}/`)) {
    const slot = await boundCodex(target.sessionId)
    if (slot) selection.model = slot + selection.model.slice(CODEX.length)
  }
  return { ...selection, ...autoCompaction, ...(context ? { context } : {}) }
}
