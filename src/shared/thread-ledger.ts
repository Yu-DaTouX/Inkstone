export interface LedgerMessageLike {
  id: string
  clientId?: string
  entryId?: string
  text?: string
  thinking?: string
  toolCalls?: readonly { output?: string; argsRaw?: string; images?: readonly unknown[] }[]
  images?: readonly unknown[]
}

export interface ReconcileResult<T extends LedgerMessageLike> {
  messages: T[]
  protectedIds: string[]
  blockedRemovals: number
}

export interface TurnEventLike {
  channel?: string
  reason?: string
}

/**
 * 列表行身份、测高与动效锚点优先使用乐观发送键 clientId，回退到服务端 id，
 * 避免乐观气泡被服务端正式消息替换时卸载重建。
 */
export function sendKeyOf(message: Pick<LedgerMessageLike, 'id' | 'clientId'>): string {
  const clientId = message.clientId?.trim()
  return clientId ? `c:${clientId}` : message.id
}

export function isTurnCompletionEvent(event: TurnEventLike | null | undefined): boolean {
  if (!event) return false
  if (event.reason === 'reset' || event.reason === 'sync') return false
  return true
}

export function ledgerContentWeight(message: LedgerMessageLike): number {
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

function mergeSingleMessage<T extends LedgerMessageLike>(snapshot: T, live: T, liveIsNewer: boolean): T {
  const clientId = snapshot.clientId ?? live.clientId
  if (snapshot.entryId && live.entryId && snapshot.entryId !== live.entryId) {
    return clientId && snapshot.clientId !== clientId ? { ...snapshot, clientId } : snapshot
  }
  const keepLive = liveIsNewer && ledgerContentWeight(live) >= ledgerContentWeight(snapshot)
  const chosen = keepLive || ledgerContentWeight(live) > ledgerContentWeight(snapshot) ? live : snapshot
  const entryId = chosen.entryId ?? snapshot.entryId
  const id = snapshot.id
  if (chosen.id === id && chosen.clientId === clientId && chosen.entryId === entryId) return chosen
  return { ...chosen, id, ...(clientId ? { clientId } : {}), ...(entryId ? { entryId } : {}) }
}

/**
 * 跨三端（桌面 / Web-PWA / Android）一致的消息状态对账账本：
 * - 实时写入调用 markLiveWrite(id)
 * - 删除/撤回调用 markTombstone(id)
 * - 发起快照拉取前采集 requestedAt = ledger.tick()
 * - 快照返回时调用 reconcileSnapshot(prev, snapshot, requestedAt)
 *   只允许移除已被墓碑标记、或最近实时写入早于 requestedAt 的旧消息；
 *   晚于 requestedAt 到达的实时消息一律保留，避免慢快照冲掉流式内容。
 */
export class ThreadLedger {
  private clock = 0
  private liveWrites = new Map<string, number>()
  private tombstones = new Set<string>()

  tick(): number {
    this.clock += 1
    return this.clock
  }

  now(): number {
    return this.clock
  }

  reset(): void {
    this.liveWrites.clear()
    this.tombstones.clear()
  }

  markLiveWrite(messageId: string, at?: number): number {
    const id = messageId.trim()
    if (!id) return this.clock
    const stamp = at !== undefined && Number.isFinite(at) ? Math.max(this.clock, Math.trunc(at)) : this.tick()
    if (stamp > this.clock) this.clock = stamp
    const prev = this.liveWrites.get(id) ?? 0
    if (stamp > prev) this.liveWrites.set(id, stamp)
    this.tombstones.delete(id)
    return stamp
  }

  markTombstone(messageId: string): void {
    const id = messageId.trim()
    if (!id) return
    this.tombstones.add(id)
    this.liveWrites.delete(id)
  }

  isTombstoned(messageId: string): boolean {
    return this.tombstones.has(messageId)
  }

  lastLiveWrite(messageId: string): number {
    return this.liveWrites.get(messageId) ?? 0
  }

  reconcileSnapshot<T extends LedgerMessageLike>(
    previous: readonly T[],
    snapshot: readonly T[],
    requestedAt: number
  ): ReconcileResult<T> {
    const prevById = new Map<string, T>()
    const prevByClient = new Map<string, T>()
    for (const item of previous) {
      prevById.set(item.id, item)
      if (item.clientId) prevByClient.set(item.clientId, item)
    }

    const matchedPrevIds = new Set<string>()
    const merged: T[] = []
    const protectedIds: string[] = []

    for (const incoming of snapshot) {
      if (this.tombstones.has(incoming.id)) continue
      const live = prevById.get(incoming.id) ?? (incoming.clientId ? prevByClient.get(incoming.clientId) : undefined)
      if (!live) {
        merged.push(incoming)
        continue
      }
      matchedPrevIds.add(live.id)
      const writeAt = Math.max(this.lastLiveWrite(incoming.id), this.lastLiveWrite(live.id))
      const liveIsNewer = writeAt > requestedAt
      if (liveIsNewer) protectedIds.push(incoming.id)
      merged.push(mergeSingleMessage(incoming, live, liveIsNewer))
    }

    let blockedRemovals = 0
    const seen = new Set(merged.map((item) => item.id))
    for (const live of previous) {
      if (matchedPrevIds.has(live.id) || seen.has(live.id)) continue
      if (this.tombstones.has(live.id)) continue
      const writeAt = this.lastLiveWrite(live.id)
      if (writeAt > requestedAt) {
        merged.push(live)
        seen.add(live.id)
        protectedIds.push(live.id)
        blockedRemovals += 1
      }
    }

    return { messages: merged, protectedIds, blockedRemovals }
  }
}
