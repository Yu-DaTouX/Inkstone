import type { CapabilityCommandResult } from '../capability-server'
import type { MemoryContext, ProjectMemory } from './project-memory'

interface Owner {
  sessionId?: string
  file?: string
  cwd: string
  current: () => boolean
}

export class MemoryRun {
  private scope?: MemoryContext
  private checkpoint?: string
  private calls = new Set<string>()
  private generation = 0

  constructor(private readonly store: ProjectMemory) {}

  reset(): void {
    this.scope = undefined
    this.checkpoint = undefined
    this.calls.clear()
    this.generation++
  }

  tool(id: string, start: boolean): void {
    if (start) this.calls.add(id)
    else this.calls.delete(id)
  }

  async command(command: string, params: Record<string, unknown>, owner: Owner, busy: boolean, signal?: AbortSignal): Promise<CapabilityCommandResult> {
    const { sessionId, file } = owner
    const leaf = typeof params.leaf === 'string' ? params.leaf : null
    if (!sessionId || !file || sessionId !== params.sessionId || !owner.current()) throw new Error('Memory session changed')
    if (command === 'memory.scope') {
      this.reset()
      const generation = this.generation
      const current = () => generation === this.generation && owner.current()
      const scope = params.automated ? undefined : await this.store.begin(owner.cwd, sessionId, file, leaf, current)
      if (current() && !signal?.aborted) this.scope = scope
      return { summary: { enabled: !!scope && current() } }
    }
    if (command === 'memory.rewind') {
      this.reset()
      await this.store.rewind(sessionId)
      return { summary: {} }
    }
    const scope = this.scope
    if (!scope || scope.sessionId !== sessionId || !scope.current()) throw new Error('Memory disabled or stale')
    if (command === 'memory.checkpoint' && typeof params.id === 'string') {
      this.checkpoint = params.id
      if (!busy) await this.settle(scope, params.id)
      return { summary: {} }
    }
    const id = (params.toolCall as { id?: string })?.id
    if (!id || !this.calls.has(id) || command !== 'memory.use' || !params.input || typeof params.input !== 'object') throw new Error('Inactive memory call')
    const current = () => scope.current() && this.calls.has(id) && !signal?.aborted
    return { summary: await this.store.use({ ...scope, current }, params.input as Record<string, unknown>, leaf) }
  }

  finish(leaf: () => Promise<string | null | undefined>): void {
    const scope = this.scope
    if (!scope?.current()) return
    void leaf().then(end => end && scope.current() ? this.settle(scope, end) : undefined).catch(() => undefined)
  }

  private async settle(scope: MemoryContext, end: string): Promise<void> {
    const checkpoint = this.checkpoint
    this.checkpoint = undefined
    await this.store.settled(scope, end, checkpoint)
    if (scope.current()) this.scope = { ...scope, before: end }
    if (checkpoint) void this.store.tick(true).catch(() => undefined)
  }
}
