import type { RemoteEventEnvelope } from '@shared/remote-protocol'
import { RemoteHttpError } from './client'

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

// Live events are applied immediately. Reapply only the part overwritten by a late response.
export class RemoteRefresh {
  private snapshot?: RemoteEventEnvelope[]
  private history?: { sid: string; events: RemoteEventEnvelope[] }
  private cursor?: { sid: string; seq: number }

  reset(): void {
    this.snapshot = undefined
    this.history = undefined
    this.cursor = undefined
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
      return pending.events.filter(event => seq === undefined || !messageChannels.has(event.channel) || event.seq > seq)
    }
  }

  accept(event: RemoteEventEnvelope, sid: string | null): boolean {
    if (event.channel === 'session-title' || event.channel === 'runners') this.snapshot?.push(event)
    const message = messageChannels.has(event.channel)
    if (message && this.cursor?.sid === sid && event.seq <= this.cursor.seq) return false
    if (this.history && this.history.sid === sid && (message || event.channel === 'state' || event.channel === 'queue')) {
      this.history.events.push(event)
    }
    return true
  }
}
