import type { RemoteEventEnvelope } from '@shared/remote-protocol'
import { isTurnCompletionEvent, sendKeyOf, ThreadLedger } from '@shared/thread-ledger'
import { RemoteHttpError, type HistoryPage } from './client'

export { isTurnCompletionEvent, sendKeyOf }

export type LoadedHistory = Pick<HistoryPage, 'messages' | 'hasMore' | 'nextBefore'>

// 读历史期间到的增量由 beginHistory 的 finish() 交回重放，这里一律以快照为准；再保留实时内容就会加两遍
export function mergeHistoryTail(previous: LoadedHistory, page: LoadedHistory, ledger?: ThreadLedger): LoadedHistory {
  const first = page.messages[0]
  // 位置 id 可能在新分支里复用；双方都有 entryId 且不一致时不能沿用旧分支前缀
  const overlap = page.hasMore && first
    ? previous.messages.findIndex(message => message.id === first.id && (!message.entryId || !first.entryId || message.entryId === first.entryId))
    : -1
  const combined = overlap >= 0
    ? { ...previous, messages: [...previous.messages.slice(0, overlap), ...page.messages] }
    : { messages: page.messages, hasMore: page.hasMore, nextBefore: page.nextBefore }
  if (!ledger) return combined
  const reconciled = ledger.reconcileSnapshot(previous.messages, combined.messages, ledger.now())
  return { ...combined, messages: reconciled.messages }
}

// A reconnect may invalidate the first read after a resync. Never retry writes here.
export async function readForSync<T>(read: () => Promise<T>, current: () => boolean): Promise<T> {
  try {
    return await read()
  } catch (error) {
    if (!(error instanceof RemoteHttpError) || error.status !== 0 || !current()) throw error
    await new Promise(resolve => setTimeout(resolve, 500))
    if (!current()) throw error
    return read()
  }
}

const messageChannels = new Set(['msg-add', 'msg-update', 'tool'])
// 这些内容历史里也带着；重连会整段重放旧事件，只认比历史新的
const sequencedChannels = new Set([...messageChannels, 'status'])

// A reply can race an event for the next question. Always replace any superseded read.
export async function settleQuestion(
  reply: Promise<unknown>, current: () => boolean, remove: () => void, refresh: () => void
): Promise<void> {
  try {
    await reply
    if (current()) remove()
  } finally {
    if (current()) refresh()
  }
}

// Desktop broadcasts only invalidate private content. Never replay a redacted payload as data.
function needsHistoryRead(event: RemoteEventEnvelope): boolean {
  const p = event.payload as Record<string, unknown> | null
  switch (event.channel) {
    case 'todos': return !Array.isArray(event.payload)
    case 'queue': return !p?.items
    case 'msg-add': return !p?.id || !p.role
    case 'msg-update': return !p?.id || !p.patch
    case 'tool': return !p?.msgId || !p.call
    default: return false
  }
}

// Live events are applied immediately. Reapply only the part overwritten by a late response.
export class RemoteRefresh {
  private delay = 500

  get readDelay(): number { return this.delay }

  recordRead(success: boolean): void {
    this.delay = success ? 500 : Math.min(8000, this.delay * 2)
  }

  private directoryTimer?: ReturnType<typeof setTimeout>
  private snapshot?: RemoteEventEnvelope[]
  private history?: { sid: string; events: RemoteEventEnvelope[] }
  private cursor?: { sid: string; seq: number }
  readonly ledger = new ThreadLedger()

  reading(sid: string): boolean {
    return this.history?.sid === sid
  }

  reset(): void {
    clearTimeout(this.directoryTimer)
    this.directoryTimer = undefined
    this.delay = 500
    this.snapshot = undefined
    this.history = undefined
    this.cursor = undefined
    this.ledger.reset()
  }

  beginSnapshot(): () => RemoteEventEnvelope[] | null {
    const events: RemoteEventEnvelope[] = []
    this.snapshot = events
    return () => {
      if (this.snapshot !== events) return null
      this.snapshot = undefined
      return events
    }
  }

  beginHistory(sid: string): (seq?: number) => RemoteEventEnvelope[] | null {
    const pending = { sid, events: [] as RemoteEventEnvelope[] }
    this.history = pending
    return (seq) => {
      if (this.history !== pending) return null
      this.history = undefined
      if (seq !== undefined) this.cursor = { sid, seq }
      return pending.events.filter(event => seq === undefined || !sequencedChannels.has(event.channel) || event.seq > seq)
    }
  }

  accept(event: RemoteEventEnvelope, sid: string | null, invalidate?: (scope: 'sessions' | 'history') => void): boolean {
    if (event.channel === 'todos' && !sid) return false
    const p = event.payload as Record<string, unknown> | null
    const blankTitle = event.channel === 'session-title' && (typeof p?.title !== 'string' || !p.title.trim())
    if (event.channel === 'sessions-changed' || blankTitle) {
      // 重连时目录变更会整批重放，不能让快照请求耗尽隧道的并发名额。
      if (invalidate && this.directoryTimer === undefined) {
        this.directoryTimer = setTimeout(() => {
          this.directoryTimer = undefined
          invalidate('sessions')
        }, 250)
      }
      return false
    }
    if (sequencedChannels.has(event.channel) && this.cursor && this.cursor.sid === sid && event.seq <= this.cursor.seq) return false
    if (needsHistoryRead(event)) {
      invalidate?.('history')
      return false
    }
    if (event.channel === 'session-title' || event.channel === 'runners' || event.channel === 'turn-settled' || event.channel === 'session-seen') {
      this.snapshot?.push(event)
    }
    const message = messageChannels.has(event.channel)
    // 网页端按 messageSeq 重放，不需要长期持有每个实时消息的写入时间。
    if (this.history && this.history.sid === sid && (message || event.channel === 'state' || event.channel === 'queue' || event.channel === 'todos' || event.channel === 'status' || event.channel === 'session-seen')) {
      this.history.events.push(event)
    }
    return true
  }
}
