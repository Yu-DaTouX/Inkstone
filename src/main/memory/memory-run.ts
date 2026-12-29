import type { CapabilityCommandResult } from '../capability-server'
import type { MemoryContext, ProjectMemory } from './project-memory'

interface Owner {
  sessionId?: string
  file?: string
  cwd: string
  current: () => boolean
  recentUserMessages?: () => Promise<readonly { entryId?: string; text: string; at?: number }[]>
}

const START_WAIT_MS = 1500
const EXTERNAL_TOOL_RE = /^(?:web_|mcp|browser)/i
const EXTERNAL_COMMANDS = new Set([
  'search.query',
  'search.fetch',
  'search.docs',
  'mcp.call',
  'session.search',
  'session.read',
  'office.read'
])

export class MemoryRun {
  private scope?: MemoryContext
  private calls = new Set<string>()
  private waiting = new Map<string, () => void>()
  private generation = 0
  /** 本轮是否已读过网页、外部工具或历史会话 */
  private tainted = false

  constructor(private readonly store: ProjectMemory) {}

  reset(): void {
    this.scope = undefined
    this.calls.clear()
    this.generation++
    this.tainted = false
  }

  tool(id: string, start: boolean): void {
    if (!start) {
      this.calls.delete(id)
      return
    }
    this.calls.add(id)
    this.waiting.get(id)?.()
  }

  /** 本轮任意原生外部工具开始执行时打污点标记（与 memory toolCall 注册分开） */
  markTool(toolName: string): void {
    if (EXTERNAL_TOOL_RE.test(toolName)) {
      this.tainted = true
    }
  }

  /** 拦截经 yan CLI (capability-server) 触发的外部内容读取，补齐 bash 通道污点检测 */
  markCommand(command: string): void {
    if (EXTERNAL_COMMANDS.has(command) || command.startsWith('browser.')) {
      this.tainted = true
    }
  }

  isTainted(): boolean {
    return this.tainted
  }

  // The tool's HTTP request and pi's start event use different pipes, and the RPC reader may still hold the event.
  private async started(id: string): Promise<boolean> {
    if (this.calls.has(id)) return true
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, START_WAIT_MS)
      this.waiting.set(id, () => { clearTimeout(timer); resolve() })
    })
    this.waiting.delete(id)
    return this.calls.has(id)
  }

  async command(command: string, params: Record<string, unknown>, owner: Owner, _busy: boolean, signal?: AbortSignal): Promise<CapabilityCommandResult> {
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
    if (command === 'memory.checkpoint') {
      // 压缩摘要不再写入记忆
      return { summary: {} }
    }
    const id = (params.toolCall as { id?: string })?.id
    if (!id || command !== 'memory.use' || !params.input || typeof params.input !== 'object' || !await this.started(id) || !scope.current()) {
      throw new Error('Inactive memory call')
    }
    const current = () => scope.current() && this.calls.has(id) && !signal?.aborted
    const liveUserMessages = await owner.recentUserMessages?.().catch(() => undefined)
    return {
      summary: await this.store.use(
        { ...scope, tainted: this.tainted, ...(liveUserMessages ? { liveUserMessages } : {}), current },
        params.input as Record<string, unknown>,
        leaf
      )
    }
  }

  finish(_leaf: () => Promise<string | null | undefined>): void {
    // 压缩摘要不再写入记忆；保留空方法兼容宿主调用
  }
}
