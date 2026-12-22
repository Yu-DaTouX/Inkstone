import { readFile, stat } from 'node:fs/promises'
import type { SessionSelection } from '../shared/ipc'
import { readAntigravityPreference } from './antigravity-preferences'

const MAX_FILE_BYTES = 256 * 1024 * 1024
const HEAD_BYTES = 400
const ENTRY_HEAD = /^\{"type":"([A-Za-z_]+)","id":"([^"\\]+)","parentId":(?:null|"([^"\\]*)")/

type Entry = {
  type?: string
  id?: string
  parentId?: string | null
  thinkingLevel?: unknown
  provider?: unknown
  modelId?: unknown
  message?: { role?: unknown; provider?: unknown; model?: unknown }
}

function modelOf(provider: unknown, id: unknown): string | undefined {
  return typeof provider === 'string' && provider && typeof id === 'string' && id ? `${provider}/${id}` : undefined
}

// 与 pi 恢复会话的规则一致：最后一条是叶子，沿 parentId 往回找最近的模型与档位；别的分支上的设置不算。
export function selectionOfBranch(file: Buffer): SessionSelection {
  let model: string | undefined
  let thinkingLevel: string | undefined
  let wanted: string | undefined
  for (let end = file.length; end > 0 && (!model || !thinkingLevel);) {
    const start = file.lastIndexOf(10, end - 1) + 1
    const line = file.subarray(start, end)
    end = start - 1
    if (!line.length) continue
    const head = ENTRY_HEAD.exec(line.toString('utf8', 0, HEAD_BYTES))
    if (head && wanted !== undefined && head[2] !== wanted) continue
    let entry: Entry
    const relevant = !head || head[1] === 'thinking_level_change' || head[1] === 'model_change' || (head[1] === 'message' && !model)
    if (relevant) {
      try { entry = JSON.parse(line.toString('utf8')) as Entry } catch { continue }
    } else entry = { type: head[1], id: head[2], parentId: head[3] ?? null }
    if (!entry || entry.type === 'session') continue
    if (wanted !== undefined && entry.id !== wanted) continue
    if (entry.type === 'thinking_level_change' && !thinkingLevel && typeof entry.thinkingLevel === 'string') thinkingLevel = entry.thinkingLevel
    else if (entry.type === 'model_change') model ??= modelOf(entry.provider, entry.modelId)
    else if (entry.type === 'message' && entry.message?.role === 'assistant') model ??= modelOf(entry.message.provider, entry.message.model)
    if (entry.parentId === null) break
    wanted = entry.parentId
  }
  return { ...(model ? { model } : {}), ...(thinkingLevel ? { thinkingLevel } : {}) }
}

export async function readSessionSelection(target: { sessionFile?: string; sessionId?: string }): Promise<SessionSelection | undefined> {
  const antigravity = target.sessionId ? readAntigravityPreference(target.sessionId) : undefined
  if (antigravity) return {
    model: `antigravity/${antigravity.model.id}`,
    ...(antigravity.thinking ? {
      thinkingLevel: antigravity.thinking.current,
      thinkingOptions: antigravity.thinking.options.map(({ id, name }) => ({ id, name }))
    } : {}),
    ...(antigravity.thinkingKnown !== undefined ? { thinkingKnown: antigravity.thinkingKnown } : {})
  }
  if (!target.sessionFile) return undefined
  try {
    const info = await stat(target.sessionFile)
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return undefined
    return selectionOfBranch(await readFile(target.sessionFile))
  } catch {
    return undefined
  }
}
