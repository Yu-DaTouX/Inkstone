import type { CapabilityCommandResult } from '../capability-server'
import type { MemoryContext, ProjectMemory } from './project-memory'

interface Owner {
  sessionId?: string
  file?: string
  cwd: string
  current: () => boolean
}

const START_WAIT_MS = 1500

export class MemoryRun {
  private scope?: MemoryContext
  private checkpoint?: string
  private calls = new Set<string>()
  private waiting = new Map<string, () => void>()
  private generation = 0

  constructor(private readonly store: ProjectMemory) {}

  reset(): void {
    this.scope = undefined
    this.checkpoint = undefined
    this.calls.clear()
    this.generation++
  }

  tool(id: string, start: boolean): void {
    if (!start) {
      this.calls.delete(id)
      return
    }
    this.calls.add(id)
    this.waiting.get(id)?.()
  }

  // The tool's HTTP request and pi's start event use different pipes, and the RPC reader may still hold the event.
  private async started(id: string): Promise<boolean> {
    if (this.calls.has(id)) return true
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, START_WAIT_MS)
      this.waiting.set(id, () => { clearTimeout(timer); resolve() })
    })
    this.waiting.delete(id)
    return this.calls.has(id)
  }

  async command(command: string, params: Record<string, unknown>, owner: Owner, busy: boolean, signal?: AbortSignal): Promise<CapabilityCommandResult> {
    const { sessionId, file } = owner
    const leaf = typeof params.leaf === 'string' ? params.leaf : null
    if (!sessionId || !file || sessionId !== params.sessionId || !owner.current()) throw new Error('Memory session changed')
    if (command === 'memory.scope') {
      this.reset()
      const generation = this.generation
      const current = () => generation === this.generation && owner.current()
      const scope = await this.store.begin(owner.cwd, sessionId, file, leaf, current, params.automated === true)
      if (current() && !signal?.aborted) this.scope = scope
      const enabled = !!scope && current()
      return { summary: { enabled, profile: enabled ? scope.profile : '' } }
    }
    if (command === 'memory.rewind') {
      this.reset()
      await this.store.rewind(sessionId)
      return { summary: {} }
    }
    const scope = this.scope
    if (!scope || scope.sessionId !== sessionId || !scope.current()) throw new Error('Memory disabled or stale')
    if (command === 'memory.checkpoint' && typeof params.id === 'string') {
      if (!scope.record) return { summary: {} }
      this.checkpoint = params.id
      if (!busy) await this.settle(scope, params.id)
      return { summary: {} }
    }
    const id = (params.toolCall as { id?: string })?.id
    if (!id || command !== 'memory.use' || !params.input || typeof params.input !== 'object' || !await this.started(id) || !scope.current()) {
      throw new Error('Inactive memory call')
    }
    const current = () => scope.current() && this.calls.has(id) && !signal?.aborted
    return { summary: await this.store.use({ ...scope, current }, params.input as Record<string, unknown>, leaf) }
  }

  finish(leaf: () => Promise<string | null | undefined>): void {
    const scope = this.scope
    if (!scope?.record || !scope.current()) return
    void leaf().then(end => end && scope.current() ? this.settle(scope, end) : undefined).catch(() => undefined)
  }

  private async settle(scope: MemoryContext, end: string): Promise<void> {
    const checkpoint = this.checkpoint
    this.checkpoint = undefined
    await this.store.settled(scope, end, checkpoint)
    if (scope.current()) this.scope = { ...scope, before: end }
    if (checkpoint) void this.store.tick().catch(() => undefined)
  }
}
