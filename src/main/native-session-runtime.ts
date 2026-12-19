import { randomUUID } from 'node:crypto'
import { pick } from '../shared/ui-lang'
import { flattenNativeTree, type NativeTreeFlatNode } from '../shared/native-session'

export const DEFAULT_TIMEOUT_MS = 15_000
export const RELOAD_TIMEOUT_MS = 120_000
const APPEND_TURN_TIMEOUT_MS = 60_000
const NAVIGATE_SUMMARY_TIMEOUT_MS = 5 * 60_000

const NATIVE_CAPABILITIES = [
  'navigate_tree',
  'reload',
  'scoped_models_read',
  'scoped_models_set',
  'trust_read',
  'trust_save',
  'navigate_tree_summary',
  'set_label',
  'append_antigravity_turn',
  'append_antigravity_compaction',
  'package_resources',
  'tree_read'
] as const

export interface NativeRpcResponse {
  success?: boolean
  command?: string
  data?: unknown
  error?: unknown
}

function responseData(response: NativeRpcResponse): Record<string, unknown> {
  return response.data && typeof response.data === 'object' && !Array.isArray(response.data)
    ? (response.data as Record<string, unknown>)
    : {}
}

function errorText(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (value instanceof Error && value.message.trim()) return value.message.trim()
  if (value && typeof value === 'object' && 'message' in value && typeof (value as { message?: unknown }).message === 'string') {
    const msg = (value as { message: string }).message.trim()
    if (msg) return msg
  }
  return fallback
}

function isBusyMessage(message: string): boolean {
  return /\bbusy\b/i.test(message) || message.includes('不空闲')
}

export interface NativeSessionTransport {
  command(
    type: string,
    payload?: Record<string, unknown>,
    opts?: { id?: string; timeoutMs?: number }
  ): Promise<NativeRpcResponse>
}

export class NativeBridgeError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'bridge_unavailable'
      | 'command_not_handled'
      | 'timeout'
      | 'busy'
      | 'rpc_failed'
      | 'extension_error'
  ) {
    super(message)
    this.name = 'NativeBridgeError'
  }
}

export interface ScopedModelEntry {
  key: string
  provider: string
  id: string
  name: string
  thinkingLevel?: string
}

export interface ScopedModelsSnapshot {
  scopedModels: ScopedModelEntry[]
  enabledModels: string[]
  scopeIsAll: boolean
}

export interface ScopedModelsSaveResult {
  ok: boolean
  requiresRestart: boolean
  enabledModels: string[]
  settingsPath: string
  note: string
}

export interface ProjectTrustSnapshot {
  cwd: string
  effectiveTrusted: boolean
  explicitDecision: boolean
  ancestorTrustPath: string | null
  entry: string | null
}

export interface NavigateTreeResult {
  ok: boolean
  cancelled: boolean
  entryId: string
  leafId: string | null
  branchIds: string[]
  sessionFile?: string | null
}

export interface ReloadResult {
  ok: boolean
  requiresRestart?: boolean
}

function toScopedModelEntry(raw: Record<string, unknown>): ScopedModelEntry {
  const provider = String(raw.provider ?? '')
  const id = String(raw.id ?? '')
  return {
    key: `${provider}/${id}`,
    provider,
    id,
    name: String(raw.name ?? id),
    ...(typeof raw.thinkingLevel === 'string' ? { thinkingLevel: raw.thinkingLevel } : {})
  }
}

export class NativeSessionRuntime {
  private readonly pending = new Set<(error: NativeBridgeError) => void>()
  private disposed?: NativeBridgeError

  constructor(
    private readonly transport: NativeSessionTransport,
    private readonly defaultTimeoutMs: number = DEFAULT_TIMEOUT_MS
  ) {}

  get isReady(): boolean {
    return !this.disposed
  }

  get bridgeCapabilities(): readonly string[] {
    return this.disposed ? [] : NATIVE_CAPABILITIES
  }

  whenReady(): Promise<void> {
    if (this.disposed) return Promise.reject(this.disposed)
    return Promise.resolve()
  }

  dispose(reason = pick('pi 进程已退出', 'pi process exited')): void {
    const error = (this.disposed ??= new NativeBridgeError(reason, 'rpc_failed'))
    for (const reject of this.pending) reject(error)
    this.pending.clear()
  }

  private async call(
    command: string,
    payload: Record<string, unknown>,
    timeoutMs: number
  ): Promise<Record<string, unknown>> {
    if (this.disposed) throw this.disposed
    let cancelPending: ((error: NativeBridgeError) => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const response = await new Promise<NativeRpcResponse>((resolve, reject) => {
        const fail = (err: Error) => {
          reject(err)
        }
        cancelPending = (err) => fail(err)
        this.pending.add(cancelPending)
        timer = setTimeout(() => {
          fail(
            new NativeBridgeError(
              pick(`原生操作 ${command} 超时（${timeoutMs}ms）`, `Native operation ${command} timed out (${timeoutMs}ms)`),
              'timeout'
            )
          )
        }, timeoutMs)
        void this.transport
          .command(command, payload, { id: `inkstone-rpc-${randomUUID()}`, timeoutMs })
          .then(resolve, (error) => {
            if (error instanceof NativeBridgeError) {
              fail(error)
              return
            }
            fail(
              new NativeBridgeError(
                pick(
                  `${command} 的 RPC 发送失败：${error instanceof Error ? error.message : String(error)}`,
                  `RPC send failed for ${command}: ${error instanceof Error ? error.message : String(error)}`
                ),
                'rpc_failed'
              )
            )
          })
      })
      if (this.disposed) throw this.disposed
      if (response.success !== true) {
        const message = errorText(response.error, pick(`原生操作失败：${command}`, `Native operation failed: ${command}`))
        throw new NativeBridgeError(message, isBusyMessage(message) ? 'busy' : 'rpc_failed')
      }
      return responseData(response)
    } finally {
      if (timer) clearTimeout(timer)
      if (cancelPending) this.pending.delete(cancelPending)
    }
  }

  async appendAntigravityTurn(args: Record<string, unknown>): Promise<{ userId?: string; assistantId: string; assistantIds?: string[] }> {
    const result = await this.call('append_external_turn', args, Math.max(this.defaultTimeoutMs, APPEND_TURN_TIMEOUT_MS))
    const { userId, assistantId, assistantIds } = result
    const continuation = args.continuation === true && args.user === undefined
    if ((!continuation && typeof userId !== 'string') || typeof assistantId !== 'string') throw new Error('Invalid Antigravity turn receipt')
    const ids = Array.isArray(assistantIds) && assistantIds.every((id): id is string => typeof id === 'string') ? assistantIds : undefined
    return { ...(typeof userId === 'string' ? { userId } : {}), assistantId, ...(ids ? { assistantIds: ids } : {}) }
  }

  async appendAntigravityCompaction(args: Record<string, unknown>): Promise<{ entryId: string }> {
    const result = await this.call('append_external_compaction', args, Math.max(this.defaultTimeoutMs, APPEND_TURN_TIMEOUT_MS))
    const { entryId } = result
    if (typeof entryId !== 'string' || !entryId) throw new Error('Invalid Antigravity compaction receipt')
    return { entryId }
  }

  async readTree(sessionId: string): Promise<{ tree: NativeTreeFlatNode[]; leafId: string | null } | null> {
    const result = await this.call('get_tree', { expectedSessionId: sessionId, slim: true, flat: true }, this.defaultTimeoutMs)
    if (!Array.isArray(result.tree)) throw new Error('Invalid native session tree response')
    return {
      tree: flattenNativeTree(result.tree),
      leafId: typeof result.leafId === 'string' ? result.leafId : null
    }
  }

  async navigateTree(entryId: string, options?: { summarize?: boolean }): Promise<NavigateTreeResult> {
    const summarize = options?.summarize === true
    const result = await this.call(
      'navigate_tree',
      summarize ? { targetId: entryId, summarize } : { targetId: entryId },
      summarize ? NAVIGATE_SUMMARY_TIMEOUT_MS : this.defaultTimeoutMs
    )
    // A root rewind is an explicit null. A missing leaf or truncated branch is not evidence of success.
    const { leafId, branchIds, cancelled } = result
    if (result.requestedTargetId !== entryId || typeof cancelled !== 'boolean' ||
        !(leafId === null || (typeof leafId === 'string' && leafId)) ||
        !Array.isArray(branchIds) || !branchIds.every(id => typeof id === 'string' && id) ||
        (branchIds.at(-1) ?? null) !== leafId) {
      throw new Error('Invalid native session navigation receipt')
    }
    return {
      ok: true,
      cancelled,
      entryId,
      leafId,
      branchIds,
      ...(result.sessionFile === undefined ? {} : { sessionFile: (result.sessionFile as string | null) ?? null })
    }
  }

  async reload(): Promise<ReloadResult> {
    await this.call('reload', {}, RELOAD_TIMEOUT_MS)
    return { ok: true }
  }

  async packageResourcePaths(): Promise<string[] | null> {
    const result = await this.call('get_package_resources', {}, this.defaultTimeoutMs)
    return Array.isArray(result.paths) ? result.paths.filter((path): path is string => typeof path === 'string' && !!path) : null
  }

  async getScopedModels(): Promise<ScopedModelsSnapshot> {
    const result = await this.call('get_scoped_models', {}, this.defaultTimeoutMs)
    const scopedModels = Array.isArray(result.scoped)
      ? result.scoped
          .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
          .map(toScopedModelEntry)
      : []
    const enabledModels = Array.isArray(result.enabledModels)
      ? result.enabledModels.filter((item): item is string => typeof item === 'string')
      : []
    return { scopedModels, enabledModels, scopeIsAll: enabledModels.length === 0 }
  }

  async setLabel(entryId: string, label: string): Promise<{ ok: true; label: string | null }> {
    const result = await this.call('set_label', { targetId: entryId, label }, this.defaultTimeoutMs)
    return { ok: true, label: typeof result.label === 'string' ? result.label : null }
  }

  async saveScopedModels(modelIds: string[]): Promise<ScopedModelsSaveResult> {
    const result = await this.call('set_scoped_models', { patterns: modelIds }, this.defaultTimeoutMs)
    const enabledModels = Array.isArray(result.patterns)
      ? result.patterns.filter((item): item is string => typeof item === 'string')
      : []
    return {
      ok: true,
      requiresRestart: true,
      enabledModels,
      settingsPath: String(result.settingsFile ?? ''),
      note:
        enabledModels.length === 0
          ? pick('已保存为「全部模型可用」；需要重建运行实例后生效。', 'Saved as "all models available". Rebuild the runtime to apply.')
          : pick('已保存模型范围；需要重建运行实例后生效。', 'Model scope saved. Rebuild the runtime to apply.')
    }
  }

  async getProjectTrust(): Promise<ProjectTrustSnapshot> {
    const result = await this.call('get_project_trust', {}, this.defaultTimeoutMs)
    const cwd = String(result.cwd ?? '')
    const entry = typeof result.entry === 'string' ? result.entry : null
    const effectiveTrusted = typeof result.effectiveTrusted === 'boolean' ? result.effectiveTrusted : result.decision === true
    const explicitDecision = effectiveTrusted && entry === cwd
    return {
      cwd,
      effectiveTrusted,
      explicitDecision,
      ancestorTrustPath: effectiveTrusted && entry !== cwd ? entry : null,
      entry
    }
  }
}
