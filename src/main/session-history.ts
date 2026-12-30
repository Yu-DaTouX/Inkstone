import { normalizeChainKey, planHistoryRead } from '../shared/session-chain'
import { readSessionMessages, type ReadResult, type SessionCompactionInfo } from './session-reader'
import type { SessionChainStore } from './session-chain-service'
import type { UIMessage } from '../shared/ipc'

export type HistorySegmentHydrator = (sessionFile: string, messages: UIMessage[]) => Promise<UIMessage[]>

export type HistoryImageLocalizer = (mimeType: string, data: string) => string

// Clone mutable JSON containers without serializing large immutable strings.
function mutableMessages(messages: UIMessage[]): UIMessage[] {
  const copies = new WeakMap<object, object>()
  function copy(value: unknown): unknown {
    if (!value || typeof value !== 'object') return value
    const cached = copies.get(value)
    if (cached) return cached
    if (Array.isArray(value)) {
      const result: unknown[] = new Array(value.length)
      copies.set(value, result)
      for (let i = 0; i < value.length; i++) result[i] = copy(value[i])
      return result
    }
    const result = { ...value } as Record<string, unknown>
    copies.set(value, result)
    for (const key of Object.keys(result)) {
      const child = result[key]
      if (child && typeof child === 'object') result[key] = copy(child)
    }
    return result
  }
  return copy(messages) as UIMessage[]
}

export async function historyFiles(headFile: string, chains: SessionChainStore | null | undefined): Promise<string[]> {
  if (process.env.YAN_NO_CHAIN_HISTORY === '1' || !chains) return [headFile]
  await chains.load()
  const plan = planHistoryRead(chains.chainOf(headFile))
  return plan.length ? plan : [headFile]
}

export async function readChainMessages(
  headFile: string,
  chains: SessionChainStore | null | undefined,
  hydrate?: HistorySegmentHydrator | { readOnly: HistorySegmentHydrator },
  localizeImage?: HistoryImageLocalizer,
  fullText?: boolean,
  leafId?: string | null
): Promise<ReadResult | null> {
  const readOne = async (file: string, selectedLeaf?: string | null): Promise<ReadResult | null> => {
    const result = await readSessionMessages(file, { localizeImage, fullText, leafId: selectedLeaf }).catch(() => null)
    if (!result) return null
    // Legacy hydrators and callers may mutate nested tool arguments. Only opt-in readers share snapshots.
    const shared = typeof hydrate === 'object'
    const prepare = shared ? hydrate.readOnly : hydrate
    const input = shared || fullText || selectedLeaf !== undefined ? result.messages : mutableMessages(result.messages)
    let messages = prepare ? await prepare(file, input).catch(() => input) : input
    if (result.sourceCwd) {
      messages = messages.map((message) => ({ ...message, sourceCwd: result.sourceCwd }))
    }
    return { ...result, messages }
  }

  if (process.env.YAN_NO_CHAIN_HISTORY === '1' || !chains) return readOne(headFile, leafId)
  const history = await historyFiles(headFile, chains)
  const targetIndex = leafId === undefined ? -1 : history.indexOf(normalizeChainKey(headFile) ?? headFile)
  const files = leafId === undefined ? history : targetIndex >= 0 ? history.slice(0, targetIndex + 1) : [headFile]
  const activeFile = files.at(-1)

  const messages: ReadResult['messages'] = []
  let total = 0
  let truncated = 0
  let bytes = 0
  let sessionId: string | undefined
  let sourceCwd: string | undefined
  let contextFrom: ReadResult['contextFrom']
  let compaction: SessionCompactionInfo | undefined
  let read = 0
  let missing = 0
  let damaged: ReadResult['damaged']

  for (const file of files) {
    const result = await readOne(file, file === activeFile ? leafId : undefined)
    if (!result) {
      if (file === activeFile && leafId !== undefined) return null
      missing += 1
      continue
    }
    messages.push(...result.messages.map(message => file === activeFile ? message : {
      ...message,
      id: `history:${result.sessionId ?? file}:${message.id}`
    }))
    // 只有实际续写的文件缺头才拦截，旧段不可读不影响当前段激活。
    if (result.damaged) {
      if (file !== activeFile) damaged = 'partial'
      else if (!damaged || result.damaged !== 'tail') damaged = result.damaged
    }
    total += result.total
    truncated += result.truncated
    bytes += result.bytes
    if (read === 0) sourceCwd = result.sourceCwd
    else if (sourceCwd !== result.sourceCwd) sourceCwd = undefined
    if (result.sessionId) sessionId = result.sessionId
    if (file === activeFile) {
      contextFrom = result.contextFrom
      compaction = result.compaction
    }
    read += 1
  }

  if (!read) return fullText ? null : readOne(headFile)
  return {
    messages,
    total,
    truncated,
    bytes,
    ...(sessionId ? { sessionId } : {}),
    ...(sourceCwd ? { sourceCwd } : {}),
    ...(contextFrom ? { contextFrom } : {}),
    ...(compaction ? { compaction } : {}),
    ...(damaged ? { damaged } : {}),
    segments: read,
    missing
  }
}
