import type { PeekResult, SessionSyncDelta, UIMessage } from '../../../shared/ipc'
import { messageSyncSignature } from '../../../shared/session-sync'
import { sendKeyOf, ThreadLedger } from '../../../shared/thread-ledger'
import { keepLocalImages } from './keep-images'
import { latestTimestamp } from './split-snapshots'

export { sendKeyOf }

export function restorePreviewText(preview: PeekResult): PeekResult {
  if (!preview.sharedText) return preview
  const { sharedText: { blocks, fields }, ...result } = preview
  const messages = result.messages.slice()
  for (const [index, field, refs] of fields) {
    let text = ''
    for (const ref of refs) {
      if (typeof blocks[ref] !== 'string') throw new Error('Missing preview text block')
      text += blocks[ref]
    }
    if (messages[index] === result.messages[index]) messages[index] = { ...messages[index] }
    const message = messages[index]
    if (typeof field === 'number') {
      if (message.toolCalls === result.messages[index].toolCalls) message.toolCalls = message.toolCalls!.slice()
      message.toolCalls![field] = { ...message.toolCalls![field], output: text }
    } else message[field] = text
  }
  return { ...result, messages }
}

export function messageContentWeight(message: UIMessage): number {
  let weight = message.text?.length ?? 0
  if (message.thinking) weight += message.thinking.length
  for (const call of message.toolCalls ?? []) {
    weight += call.output?.length ?? 0
    if (call.argsRaw) weight += call.argsRaw.length
    if (call.images?.length) weight += call.images.length
  }
  if (message.images?.length) weight += message.images.length
  return weight
}

export function newerMessageVersion(snapshot: UIMessage, live: UIMessage): UIMessage {
  if (snapshot.entryId && live.entryId && snapshot.entryId !== live.entryId) return snapshot
  const chosen = messageContentWeight(snapshot) > messageContentWeight(live) ? snapshot : live
  return chosen.entryId || !snapshot.entryId ? chosen : { ...chosen, entryId: snapshot.entryId }
}

export function mergePeekedHistory(fromFile: UIMessage[], live: UIMessage[]): UIMessage[] {
  if (!live.length) return fromFile
  if (!fromFile.length) return live
  if (latestTimestamp(fromFile) > latestTimestamp(live)) return fromFile
  const remaining = new Map(live.map((message) => [message.id, message]))
  const merged: UIMessage[] = []
  for (const fileMessage of fromFile) {
    const liveMessage = remaining.get(fileMessage.id)
    if (!liveMessage) {
      merged.push(fileMessage)
      continue
    }
    merged.push(newerMessageVersion(fileMessage, liveMessage))
    remaining.delete(fileMessage.id)
  }
  for (const liveMessage of live) {
    if (!remaining.has(liveMessage.id)) continue
    remaining.delete(liveMessage.id)
    merged.push(liveMessage)
  }
  return merged
}

function mergeById(snapshot: UIMessage[], live: UIMessage[]): UIMessage[] {
  if (!snapshot.length || !live.length) return snapshot
  const byId = new Map(live.map((message) => [message.id, message]))
  let changed = false
  const merged = snapshot.map((message) => {
    const liveMessage = byId.get(message.id)
    if (!liveMessage) return message
    const version = newerMessageVersion(message, liveMessage)
    if (version !== message) changed = true
    return version
  })
  return changed ? merged : snapshot
}

export function applySyncDelta(
  current: UIMessage[],
  delta: SessionSyncDelta,
  protectedTailId?: string
): UIMessage[] | null {
  const at = current.findLastIndex((message) => message.id === delta.anchorId)
  if (at < 0 || at !== delta.anchorIndex) return null
  if (messageSyncSignature(current[at]) !== delta.anchorSignature) return null
  const seen = new Set<string>()
  for (const message of delta.messages) {
    if (seen.has(message.id)) return null
    seen.add(message.id)
  }
  const known = new Map(current.slice(at + 1).map((message) => [message.id, message]))
  const out = current.slice(0, at + 1)
  for (const message of delta.messages) {
    const existing = known.get(message.id)
    out.push(existing ? newerMessageVersion(message, existing) : message)
  }
  if (!protectedTailId) return out
  const tailIndex = current.findIndex((message) => message.id === protectedTailId)
  if (tailIndex < 0) return out
  const ids = new Set(out.map((message) => message.id))
  for (const message of current.slice(tailIndex)) {
    if (ids.has(message.id)) continue
    ids.add(message.id)
    out.push(message)
  }
  return out
}

// 快照与增量描述的是同一段尾巴时，只按消息取较新的版本并复用快照里的对象。
// 快照比增量多出消息时无法判断谁更新（空增量还表示截断），返回 null 交给调用方重新拉取。
export function mergeCoveredDelta(current: UIMessage[], delta: SessionSyncDelta): UIMessage[] | null {
  const at = delta.anchorIndex
  const anchor = current[at]
  if (!anchor || anchor.id !== delta.anchorId || messageSyncSignature(anchor) !== delta.anchorSignature) return null
  if (current.length !== at + 1 + delta.messages.length) return null
  let out = current
  for (let i = 0; i < delta.messages.length; i++) {
    const index = at + 1 + i
    const existing = current[index]
    const incoming = delta.messages[i]
    if (existing.id !== incoming.id) return null
    const version = newerMessageVersion(incoming, existing)
    if (version === existing) continue
    if (out === current) out = current.slice()
    out[index] = version
  }
  return out
}

export function adoptResyncSnapshot(
  snapshot: UIMessage[],
  live: UIMessage[],
  ledger?: ThreadLedger,
  requestedAt?: number
): UIMessage[] {
  const withImages = keepLocalImages(live, snapshot)
  if (!ledger || requestedAt === undefined) return withImages
  return ledger.reconcileSnapshot(live, withImages, requestedAt).messages
}

export function mergeSyncHistory(
  snapshot: UIMessage[],
  live: UIMessage[],
  protectedTailId?: string
): UIMessage[] {
  if (!snapshot.length) return []
  if (!live.length) return snapshot
  const withImages = keepLocalImages(live, snapshot)
  if (!protectedTailId) return withImages
  const merged = mergeById(withImages, live)
  const tailIndex = live.findIndex((message) => message.id === protectedTailId)
  if (tailIndex < 0) return merged
  const snapshotIds = new Set(withImages.map((message) => message.id))
  const mergedIds = new Set(merged.map((message) => message.id))
  let out = merged
  for (const message of live.slice(tailIndex)) {
    if (snapshotIds.has(message.id) || mergedIds.has(message.id)) continue
    if (out === merged) out = merged.slice()
    mergedIds.add(message.id)
    out.push(message)
  }
  return out
}
