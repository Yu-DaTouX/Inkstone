import type { MessagePatch, RuntimeEnvelope } from '../../../shared/ipc'

export interface PendingMessagePatch {
  id: string
  patch: MessagePatch
  runtime?: RuntimeEnvelope
  background?: boolean
}

export function mergeMessagePatch(previous: MessagePatch | undefined, next: MessagePatch): MessagePatch {
  if (!previous) return next
  const { textDelta: previousText, thinkingDelta: previousThinking, ...previousFields } = previous
  const { textDelta: nextText, thinkingDelta: nextThinking, ...nextFields } = next
  const merged: MessagePatch = { ...previousFields, ...nextFields }
  const fold = (
    field: 'text' | 'thinking',
    deltaKey: 'textDelta' | 'thinkingDelta',
    previousDelta: string | undefined,
    nextDelta: string | undefined
  ): void => {
    if (nextFields[field] !== undefined) return
    const base = previousFields[field]
    if (base !== undefined) {
      if (nextDelta) merged[field] = base + nextDelta
      return
    }
    if (previousDelta === undefined && nextDelta === undefined) return
    merged[deltaKey] = (previousDelta ?? '') + (nextDelta ?? '')
  }
  fold('text', 'textDelta', previousText, nextText)
  fold('thinking', 'thinkingDelta', previousThinking, nextThinking)
  return merged
}

export class MessagePatchBatch {
  private readonly pending = new Map<string, PendingMessagePatch>()
  private sealed: PendingMessagePatch[] = []
  private projectedSession: string | null | undefined

  add(id: string, patch: MessagePatch, runtime?: RuntimeEnvelope, project = true): void {
    const session = runtime?.sessionId
    const key = runtime ? 'runtime:' + session : 'view:' + id
    let item = this.pending.get(key)
    const owner = item?.runtime
    const temporary = runtime && (!session || session.startsWith('pending:') || session.startsWith('run:'))
    const changedView = project && this.projectedSession !== undefined && this.projectedSession !== (session ?? null)
    const changedOwner = item && (item.id !== id || Boolean(item.background) === project ||
      owner?.runId !== runtime?.runId || owner?.generation !== runtime?.generation ||
      owner?.taskId !== runtime?.taskId || owner?.projectId !== runtime?.projectId)
    // 临时键会被稳定身份迁移；换代、换投影视图也必须保留先后顺序。
    if (changedView || changedOwner || (temporary && (!item || this.pending.size > 1))) {
      this.seal()
      item = undefined
    }
    if (project) this.projectedSession = session ?? null
    if (item) {
      item.patch = mergeMessagePatch(item.patch, patch)
      if (runtime) {
        this.pending.delete(key)
        this.pending.set(key, item)
      }
    } else {
      this.pending.set(key, { id, patch, ...(runtime && { runtime }), ...(!project && { background: true }) })
    }
  }

  get size(): number {
    return this.sealed.length + this.pending.size
  }

  private seal(): void {
    for (const item of this.pending.values()) this.sealed.push(item)
    this.pending.clear()
    this.projectedSession = undefined
  }

  drain(): PendingMessagePatch[] {
    this.seal()
    const out = this.sealed
    this.sealed = []
    return out
  }
}

export interface FrameFlush {
  schedule(): void
  cancel(): void
}

export const FRAME_FLUSH_FALLBACK_MS = 250

export interface FrameScheduler {
  request(callback: FrameRequestCallback): number
  cancel(id: number): void
}

const animationFrames: FrameScheduler = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (id) => cancelAnimationFrame(id)
}

export function createFrameFlush(drain: () => void, frames: FrameScheduler = animationFrames): FrameFlush {
  let frame: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let scheduled = false
  let generation = 0
  const animated = typeof requestAnimationFrame === 'function'
  const clear = (): void => {
    if (!scheduled) return
    scheduled = false
    generation += 1
    if (frame !== null) frames.cancel(frame)
    if (timer !== null) clearTimeout(timer)
    frame = null
    timer = null
  }
  return {
    schedule() {
      if (scheduled) return
      scheduled = true
      const token = ++generation
      const run = (): void => {
        if (!scheduled || token !== generation) return
        clear()
        drain()
      }
      if (animated) {
        const id = frames.request(run)
        if (!scheduled || token !== generation) return
        frame = id
        timer = setTimeout(run, FRAME_FLUSH_FALLBACK_MS)
      } else {
        timer = setTimeout(run, 16)
      }
    },
    cancel: clear
  }
}
