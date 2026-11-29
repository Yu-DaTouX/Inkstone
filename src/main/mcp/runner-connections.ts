import { pick } from '../../shared/ui-lang'
import type { McpServerConfig, McpServerStatus } from '../../shared/mcp'
import type { CapabilityMcpServerSettingView } from '../../shared/ipc'
import { McpConnectionManager, type McpCloseOutcome, type McpSyncServersOptions } from './connection-manager'
import { hostMcpServersForProject, loadMcpServers, type McpConfigLoadResult } from './config'

export interface RunnerMcpConnectionsDeps {
  projectId(): string | undefined
  loadServers?(): McpConfigLoadResult
  createManager?(configs: readonly McpServerConfig[]): McpConnectionManager
}

function endpointOriginOf(server: { transport: string; url?: string }): string | undefined {
  if (server.transport !== 'http' || !server.url) return undefined
  try {
    const origin = new URL(server.url).origin
    return origin === 'null' ? undefined : origin
  } catch {
    return undefined
  }
}

export interface RunnerMcpSyncOptions {
  immediate?: boolean
  cancelInFlight?: string
}

export class RunnerMcpConnections {
  private manager?: McpConnectionManager
  private retired: McpConnectionManager[] = []
  private releasing = new Map<string, Promise<McpCloseOutcome>>()
  private retiredCloseTail: Promise<void> = Promise.resolve()
  private lastConfigError?: string
  private deferredOn?: McpConnectionManager

  constructor(private readonly deps: RunnerMcpConnectionsDeps) {}

  configError(): string | undefined {
    return this.lastConfigError
  }

  current(): McpConnectionManager | undefined {
    return this.manager
  }

  connectionManager(syncOptions: McpSyncServersOptions = {}): McpConnectionManager {
    const loaded = this.load()
    this.lastConfigError = loaded.error
    const configs = hostMcpServersForProject(loaded.servers, this.deps.projectId())
    if (!this.manager) {
      this.manager = this.deps.createManager ? this.deps.createManager(configs) : new McpConnectionManager(configs)
      return this.manager
    }
    const releases = this.manager.syncServers(configs, syncOptions)
    for (const { serverId, release } of releases) {
      this.releasing.set(serverId, release)
      void release.then(
        (outcome) => {
          if (outcome.confirmed && this.releasing.get(serverId) === release) this.releasing.delete(serverId)
        },
        () => {
        }
      )
    }
    return this.manager
  }

  holderSnapshot(): { services: Array<{ serverId: string; status: McpServerStatus }> } {
    const services: Array<{ serverId: string; status: McpServerStatus }> = []
    for (const manager of this.legacyManagers()) {
      for (const serverId of manager.listServerIds()) {
        if (services.some((service) => service.serverId === serverId)) continue
        services.push({ serverId, status: manager.statusOf(serverId).status })
      }
    }
    for (const serverId of this.releasing.keys()) {
      if (services.some((service) => service.serverId === serverId)) continue
      services.push({ serverId, status: 'connecting' })
    }
    return { services }
  }

  async settingsServers(): Promise<CapabilityMcpServerSettingView[]> {
    const manager = this.connectionManager()
    await this.closeRetired()
    const servers: CapabilityMcpServerSettingView[] = []
    for (const server of manager.list()) {
      const endpointOrigin = endpointOriginOf(server)
      servers.push({
        id: server.id,
        title: server.title ?? server.id,
        transport: server.transport,
        enabled: server.enabled !== false,
        effect: server.effect ?? 'unknown',
        projectScoped: Boolean(server.projectScope),
        ...(endpointOrigin ? { endpointOrigin } : {}),
        status: manager.statusOf(server.id).status,
        toolCount: manager.toolCountOf(server.id),
        ownedBy: 'pi'
      })
    }
    return servers
  }

  async verify(serverId: string): Promise<{ status: McpServerStatus; toolCount: number; error?: string }> {
    const manager = this.connectionManager()
    await this.closeRetired()
    if (!manager.listServerIds().includes(serverId)) throw new Error(pick('当前 runner 没有这个 MCP 服务', 'This runner has no such MCP server'))
    const tools = await manager.listToolsCached(serverId, { refresh: true })
    const state = manager.statusOf(serverId)
    return { status: state.status, toolCount: tools.length, ...(state.error ? { error: state.error } : {}) }
  }

  async disconnect(serverId: string): Promise<boolean> {
    return this.connectionManager().disconnect(serverId)
  }

  async syncChanged(options: RunnerMcpSyncOptions = {}): Promise<'none' | 'synced' | 'deferred'> {
    const manager = this.manager
    if (!manager) return 'none'
    if (options.cancelInFlight) manager.abortComputerCalls(options.cancelInFlight)
    if (options.immediate) {
      await this.applySync(options.cancelInFlight)
      return 'synced'
    }
    if (manager.isBusy()) {
      if (this.deferredOn !== manager) {
        this.deferredOn = manager
        manager.onceIdle(() => {
          if (this.deferredOn === manager) this.deferredOn = undefined
          if (this.manager === manager) void this.applySync()
        })
      }
      return 'deferred'
    }
    await this.applySync()
    return 'synced'
  }

  private async applySync(cancelInFlight?: string): Promise<void> {
    try {
      this.connectionManager(cancelInFlight ? { cancelInFlight } : {})
      await Promise.allSettled([...this.releasing.values()])
      await this.closeRetired()
    } catch {
    }
  }

  async closeCurrent(): Promise<void> {
    const old = this.manager
    this.manager = undefined
    this.dropDeferred(old)
    await old?.close().catch(() => undefined)
  }

  close(): Promise<void> {
    const closing = this.manager
    this.manager = undefined
    this.dropDeferred(closing)
    return (async (): Promise<void> => {
      await closing?.close().catch(() => undefined)
      await this.closeRetired()
    })()
  }

  private dropDeferred(manager: McpConnectionManager | undefined): void {
    if (!manager) return
    manager.clearIdleWaiters()
    if (this.deferredOn === manager) this.deferredOn = undefined
  }

  closeRetired(): Promise<void> {
    const run = this.retiredCloseTail.then(() => this.closeRetiredNow(), () => this.closeRetiredNow())
    this.retiredCloseTail = run.then(() => undefined, () => undefined)
    return run
  }

  private load(): McpConfigLoadResult {
    return this.deps.loadServers ? this.deps.loadServers() : loadMcpServers()
  }

  private legacyManagers(): McpConnectionManager[] {
    return [this.manager, ...this.retired].filter(
      (manager): manager is McpConnectionManager => Boolean(manager)
    )
  }

  private async closeRetiredNow(): Promise<void> {
    if (this.retired.length === 0) return
    const remaining: McpConnectionManager[] = []
    for (const manager of this.retired) {
      const outcome = await manager.closeConfirmed().catch(() => ({ confirmed: false, unknown: 1 }))
      if (!outcome.confirmed) remaining.push(manager)
    }
    this.retired = remaining
  }
}
