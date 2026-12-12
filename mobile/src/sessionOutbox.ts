import { useCallback, useSyncExternalStore } from 'react'
import { pick } from '../../src/shared/ui-lang'
import { idempotencyKey, RemoteHttpError, type RemoteClient } from './api/client'
import type { PhotoDraft } from './device'
import { composerSendPlan, type SendChoice } from './sessionActions'

type Runner = { sessionId?: string; running: boolean; compacting?: boolean }
type Draft = { text: string; photos: PhotoDraft[] }
type Intent = { draft: Draft; key: string; mode?: SendChoice }
interface Composer {
  draft: Draft
  choice: SendChoice
  pending?: { intent: Intent; held: boolean }
  retry?: Intent
  error?: string
  sent?: string
}
const empty: Composer = { draft: { text: '', photos: [] }, choice: 'steer' }

// One outbox per paired client, not per screen. Edits replace the draft object:
// an old acknowledgement may clear only the exact revision it submitted.
export class SessionOutbox {
  private readonly sessions = new Map<string, Composer>()
  private readonly listeners = new Map<string, Set<() => void>>()
  constructor(private readonly client: Pick<RemoteClient, 'send'>) {}

  get(id: string): Composer { return this.sessions.get(id) ?? empty }

  subscribe(id: string, listener: () => void): () => void {
    const group = this.listeners.get(id) ?? new Set<() => void>()
    group.add(listener)
    this.listeners.set(id, group)
    return () => {
      group.delete(listener)
      if (!group.size) this.listeners.delete(id)
    }
  }

  private put(id: string, value: Composer): void {
    this.sessions.set(id, value)
    for (const listener of this.listeners.get(id) ?? []) listener()
  }

  edit(id: string, patch: Partial<Draft>): void {
    const state = this.get(id)
    const draft = { ...state.draft, ...patch }
    if (draft.text === state.draft.text && draft.photos === state.draft.photos) return
    this.put(id, { ...state, draft, retry: undefined, error: undefined })
  }

  choose(id: string, choice: SendChoice): void {
    const state = this.get(id)
    if (!state.pending && !state.retry) this.put(id, { ...state, choice })
  }

  submit(id: string, expected: Composer, runner?: Runner): void {
    const state = this.get(id)
    const { draft, choice } = state
    if (state !== expected || state.pending || (!draft.text.trim() && !draft.photos.length)) return
    const plan = composerSendPlan({ running: !!runner?.running, compacting: !!runner?.compacting, choice })
    // A lost response must retry with the same body, including mode, even if the
    // desktop has since changed from busy to idle (or vice versa).
    const intent = state.retry ?? { draft, key: idempotencyKey(), mode: plan.action === 'hold' ? choice : plan.mode }
    if (plan.action === 'hold') this.put(id, { ...state, pending: { intent, held: true }, error: undefined })
    else void this.dispatch(id, intent)
  }

  cancelHold(id: string): void {
    const state = this.get(id)
    if (state.pending?.held) this.put(id, { ...state, pending: undefined })
  }

  resume(runners: Runner[]): void {
    for (const [id, state] of this.sessions) {
      if (!state.pending?.held) continue
      const runner = runners.find((entry) => entry.sessionId === id)
      if (runner?.compacting) continue
      const { intent } = state.pending
      void this.dispatch(id, state.retry || runner?.running ? intent : { ...intent, mode: undefined })
    }
  }

  private async dispatch(id: string, intent: Intent): Promise<void> {
    const { draft, key, mode } = intent
    const pending = { intent, held: false }
    // Synchronous lock also covers two taps before React has committed a render.
    this.put(id, { ...this.get(id), pending, error: undefined, retry: undefined })
    try {
      const images = draft.photos.length ? draft.photos.map(({ mimeType, data }) => ({ mimeType, data })) : undefined
      await this.client.send(id, draft.text.trim(), key, images, mode)
      const current = this.get(id)
      if (current.pending !== pending) return
      const next = current.draft === draft ? empty.draft : {
        ...current.draft,
        // A delayed keyboard event can retain the old array. Never attach an
        // already delivered image to the next message without a new selection.
        photos: current.draft.photos.filter((photo) => !draft.photos.includes(photo))
      }
      this.put(id, { ...current, pending: undefined, sent: key, draft: next })
    } catch (err) {
      const current = this.get(id)
      if (current.pending !== pending) return
      const retry = err instanceof RemoteHttpError && err.status === 0 && current.draft === draft ? intent : undefined
      const error = err instanceof RemoteHttpError ? err.message : pick('没发出去，请重试', 'Not sent. Try again.')
      this.put(id, { ...current, pending: undefined, retry, error })
    }
  }
}

export function useComposer(outbox: SessionOutbox, id: string) {
  return useSyncExternalStore(
    useCallback((listener) => outbox.subscribe(id, listener), [outbox, id]),
    () => outbox.get(id)
  )
}
