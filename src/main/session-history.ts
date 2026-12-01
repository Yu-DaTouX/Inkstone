import { planHistoryRead } from '../shared/session-chain'
import { readSessionMessages, type ReadResult, type SessionCompactionInfo } from './session-reader'
import type { SessionChainStore } from './session-chain-service'
import type { UIMessage } from '../shared/ipc'

export type HistorySegmentHydrator = (sessionFile: string, messages: UIMessage[]) => Promise<UIMessage[]>

export type HistoryImageLocalizer = (mimeType: string, data: string) => string

export async function historyFiles(headFile: string, chains: SessionChainStore | null | undefined): Promise<string[]> {
  if (process.env.YAN_NO_CHAIN_HISTORY === '1' || !chains) return [headFile]
  await chains.load()
  const plan = planHistoryRead(chains.chainOf(headFile))
  return plan.length ? plan : [headFile]
}

export async function readChainMessages(
  headFile: string,
  chains: SessionChainStore | null | undefined,
  hydrate?: HistorySegmentHydrator,
  localizeImage?: HistoryImageLocalizer,
  fullText?: boolean
): Promise<ReadResult | null> {
  const readOne = async (file: string): Promise<ReadResult | null> => {
    const result = await readSessionMessages(file, { localizeImage, fullText }).catch(() => null)
    if (!result) return null
    const isolated = structuredClone(result.messages)
    let messages = hydrate
      ? await hydrate(file, isolated).catch(() => isolated)
      : isolated
    if (result.sourceCwd) {
      messages = messages.map((message) => ({ ...message, sourceCwd: result.sourceCwd }))
    }
    return { ...result, messages }
  }

  if (process.env.YAN_NO_CHAIN_HISTORY === '1') return readOne(headFile)
  if (!chains) return readOne(headFile)
  const files = await historyFiles(headFile, chains)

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

  for (const file of files) {
    const result = await readOne(file)
    if (!result) {
      missing += 1
      continue
    }
    const activeFile = files.at(-1)
    messages.push(...result.messages.map(message => file === activeFile ? message : {
      ...message,
      id: `history:${result.sessionId ?? file}:${message.id}`
    }))
    total += result.total
    truncated += result.truncated
    bytes += result.bytes
    if (read === 0) sourceCwd = result.sourceCwd
    else if (sourceCwd !== result.sourceCwd) sourceCwd = undefined
    if (result.sessionId) sessionId = result.sessionId
    if (file === files.at(-1)) {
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
    segments: read,
    missing
  }
}
