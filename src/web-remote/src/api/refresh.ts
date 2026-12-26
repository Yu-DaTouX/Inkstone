import type { RemoteEventEnvelope } from '@shared/remote-protocol'
import { isTurnCompletionEvent, sendKeyOf, ThreadLedger } from '@shared/thread-ledger'
import { RemoteHttpError, type HistoryPage } from './client'

export { isTurnCompletionEvent, sendKeyOf }

export type LoadedHistory = Pick<HistoryPage, 'messages' | 'hasMore' | 'nextBefore'>

export function mergeHistoryTail(
  previous: LoadedHistory,
  page: LoadedHistory,
  ledger?: ThreadLedger,
  requestedAt?: number
): LoadedHistory {
  const first = page.messages[0]
  const overlap = page.hasMore && first ? previous.messages.findIndex(message => message.id === first.id) : -1
  const combined = overlap >= 0
    ? { ...previous, messages: [...previous.messages.slice(0, overlap), ...page.messages] }
    : { messages: page.messages, hasMore: page.hasMore, nextBefore: page.nextBefore }
  if (!ledger || requestedAt === undefined) return combined
  const reconciled = ledger.reconcileSnapshot(previous.messages, combined.messages, requestedAt)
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

  private snapshot?: RemoteEventEnvelope[]
  private history?: { sid: string; events: RemoteEventEnvelope[]; requestedAt: number }
  private cursor?: { sid: string; seq: number }
  readonly ledger = new ThreadLedger()

  reading(sid: string): boolean {
    return this.history?.sid === sid
  }

  reset(): void {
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

  beginHistory(sid: string): ((seq?: number) => RemoteEventEnvelope[] | null) & { requestedAt: number } {
    const requestedAt = this.ledger.tick()
    const pending = { sid, events: [] as RemoteEventEnvelope[], requestedAt }
    this.history = pending
    const finish = ((seq?: number) => {
      if (this.history !== pending) return null
      this.history = undefined
      if (seq !== undefined) this.cursor = { sid, seq }
      return pending.events.filter(event => seq === undefined || !sequencedChannels.has(event.channel) || event.seq > seq)
    }) as ((seq?: number) => RemoteEventEnvelope[] | null) & { requestedAt: number }
    finish.requestedAt = requestedAt
    return finish
  }

  accept(event: RemoteEventEnvelope, sid: string | null, invalidate?: () => void): boolean {
    if (needsHistoryRead(event)) {
      invalidate?.()
      return false
    }
    if (event.channel === 'session-title' || event.channel === 'runners') this.snapshot?.push(event)
    const message = messageChannels.has(event.channel)
    if (sequencedChannels.has(event.channel) && this.cursor?.sid === sid && event.seq <= this.cursor.seq) return false
    if (message) {
      const payload = event.payload as Record<string, unknown> | null
      const id = typeof payload?.id === 'string' ? payload.id : typeof payload?.msgId === 'string' ? payload.msgId : ''
      if (id) this.ledger.markLiveWrite(id)
    }
    if (this.history && this.history.sid === sid && (message || event.channel === 'state' || event.channel === 'queue' || event.channel === 'status')) {
      this.history.events.push(event)
    }
    return true
  }
}
