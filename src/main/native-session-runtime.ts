import { pick } from '../shared/ui-lang'
import type { NativeTreeFlatNode } from '../shared/native-session'
import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { YAN_DIR } from './paths'

export const NATIVE_COMMAND = '__inkstone_native'
export const RECEIPT_PREFIX = '__inkstone_native_receipt__:'
export const ENVELOPE_VERSION = 1

export const DEFAULT_TIMEOUT_MS = 15_000
export const RELOAD_TIMEOUT_MS = 120_000
const APPEND_TURN_TIMEOUT_MS = 60_000
const MAX_ENVELOPE_CHARS = 256 * 1024
const INLINE_TURN_MAX_BYTES = 64 * 1024

export interface NativeReceipt {
  v: number
  id: string
  op: string
  ok: boolean
  phase?: string
  result?: Record<string, unknown>
  error?: { code?: string; message?: string }
}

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

interface PendingRequest {
  op: string
  receive: (receipt: NativeReceipt) => void
  reject: (error: Error) => void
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

const NAVIGATE_SUMMARY_TIMEOUT_MS = 5 * 60_000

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

export function encodeEnvelope(id: string, op: string, args: Record<string, unknown>): string {
  const json = JSON.stringify({ v: ENVELOPE_VERSION, host: 'inkstone', id, op, args })
  return Buffer.from(json, 'utf8').toString('base64url')
}

export function parseReceipt(message: unknown): NativeReceipt | null {
  const text = String(message ?? '')
  if (!text.startsWith(RECEIPT_PREFIX)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(RECEIPT_PREFIX.length))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const receipt = parsed as Partial<NativeReceipt>
  if (receipt.v !== ENVELOPE_VERSION) return null
  if (typeof receipt.id !== 'string' || typeof receipt.op !== 'string') return null
  if (typeof receipt.ok !== 'boolean') return null
  return receipt as NativeReceipt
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
  private readonly pending = new Map<string, PendingRequest>()
  private ready = false
  private disposed?: NativeBridgeError
  private capabilities: readonly string[] = []
  private readonly readyWaiters = new Set<{
    resolve: () => void
    reject: (error: NativeBridgeError) => void
  }>()

  constructor(
    private readonly transport: NativeSessionTransport,
    private readonly defaultTimeoutMs: number = DEFAULT_TIMEOUT_MS,
    private readonly onSignal?: (receipt: NativeReceipt) => void
  ) {}

  get isReady(): boolean {
    return this.ready
  }

  get bridgeCapabilities(): readonly string[] {
    return this.capabilities
  }

  handleNotify(message: unknown): boolean {
    const receipt = parseReceipt(message)
    if (!receipt) return false
    if (this.disposed) return true
    const pending = this.pending.get(receipt.id)
    if (pending) {
      if (receipt.op === pending.op) pending.receive(receipt)
      return true
    }

    if (receipt.op === 'hello') {
      if (!receipt.ok) return true
      this.ready = true
      const list = receipt.result?.capabilities
      this.capabilities = Array.isArray(list)
        ? list.filter((item): item is string => typeof item === 'string')
        : []
      for (const waiter of this.readyWaiters) waiter.resolve()
      this.readyWaiters.clear()
      return true
    }

    this.onSignal?.(receipt)
    return true
  }

  handleUi(req: Record<string, unknown>): boolean {
    if (String(req?.method ?? '') !== 'notify') return false
    return this.handleNotify(req?.message)
  }

  whenReady(timeoutMs: number = this.defaultTimeoutMs): Promise<void> {
    if (this.disposed) return Promise.reject(this.disposed)
    if (this.ready) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: () => {
          clearTimeout(timer)
          resolve()
        },
        reject: (error: NativeBridgeError) => {
          clearTimeout(timer)
          reject(error)
        }
      }
      const timer = setTimeout(() => {
        this.readyWaiters.delete(waiter)
        reject(
          new NativeBridgeError(
            pick('原生会话桥未就绪（未收到扩展报到），请确认已把 native-session-bridge.js 作为 --extension 注入', 'Native session bridge not ready (extension did not check in). Make sure native-session-bridge.js is injected as --extension'),
            'bridge_unavailable'
          )
        )
      }, timeoutMs)
      this.readyWaiters.add(waiter)
    })
  }

  dispose(reason = pick('pi 进程已退出', 'pi process exited')): void {
    const error = this.disposed ??= new NativeBridgeError(reason, 'rpc_failed')
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
    this.ready = false
    this.capabilities = []
    for (const waiter of this.readyWaiters) waiter.reject(error)
    this.readyWaiters.clear()
  }

  private async invoke(op: string, args: Record<string, unknown>, timeoutMs: number): Promise<NativeReceipt> {
    if (this.disposed) throw this.disposed
    if (!this.ready) {
      throw new NativeBridgeError(
        pick('原生会话桥未就绪：尚未收到扩展报到，命令不会发出（避免被当成提问交给模型）', 'Native session bridge not ready: extension has not checked in. The command was not sent (to avoid it being treated as a prompt)'),
        'bridge_unavailable'
      )
    }
    const id = `inkstone-native-${randomUUID()}`
    const encoded = encodeEnvelope(id, op, args)
    if (encoded.length > MAX_ENVELOPE_CHARS) {
      throw new NativeBridgeError(pick(`原生操作 ${op} 参数过大（${encoded.length} 字节）`, `Native operation ${op} payload too large (${encoded.length} bytes)`), 'extension_error')
    }
    const message = `/${NATIVE_COMMAND} ${encoded}`

    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<NativeReceipt>((resolve, reject) => {
        let confirmed = false
        let receipt: NativeReceipt | undefined
        const finish = () => {
          if (!confirmed || !receipt) return
          if (receipt.ok) resolve(receipt)
          else {
            const code = receipt.error?.code === 'busy' ? 'busy' : 'extension_error'
            reject(new NativeBridgeError(receipt.error?.message ?? pick(`原生操作失败：${op}`, `Native operation failed: ${op}`), code))
          }
        }
        timer = setTimeout(() => {
          reject(new NativeBridgeError(pick(`原生操作 ${op} 超时（${timeoutMs}ms）`, `Native operation ${op} timed out (${timeoutMs}ms)`), 'timeout'))
        }, timeoutMs)
        this.pending.set(id, {
          op,
          reject,
          receive: (incoming) => {
            if (receipt) return
            receipt = incoming
            finish()
          }
        })
        void this.confirmPrompt(op, message, timeoutMs).then(() => {
          confirmed = true
          finish()
        }, reject)
      })
    } finally {
      if (timer) clearTimeout(timer)
      this.pending.delete(id)
    }
  }

  private async confirmPrompt(op: string, message: string, timeoutMs: number): Promise<void> {
    let response: NativeRpcResponse
    try {
      response = await this.transport.command('prompt', { message }, { id: `inkstone-native-rpc-${randomUUID()}`, timeoutMs })
    } catch (error) {
      throw new NativeBridgeError(pick(`${op} 的 RPC 发送失败：${error instanceof Error ? error.message : String(error)}`, `RPC send failed for ${op}: ${error instanceof Error ? error.message : String(error)}`), 'rpc_failed')
    }
    if (response.success !== true) {
      throw new NativeBridgeError(pick(`${op} 被 pi 拒绝：${JSON.stringify(response.error ?? response)}`, `${op} was rejected by pi: ${JSON.stringify(response.error ?? response)}`), 'rpc_failed')
    }
    const disposition = responseData(response).disposition
    if (disposition !== 'handled') {
      const actual = String(disposition ?? 'unknown')
      throw new NativeBridgeError(
        pick(`${op} 未被扩展命令识别（disposition=${actual}），命令可能已进入模型，已中止`, `${op} was not recognized by the extension command (disposition=${actual}). The command may have reached the model. Aborted`),
        'command_not_handled'
      )
    }
  }

  private async invokeWithPayloadFile(op: string, args: Record<string, unknown>, timeoutMs: number): Promise<NativeReceipt> {
    const serialized = JSON.stringify(args)
    let payloadFile: string | undefined
    let invokeArgs = args
    if (Buffer.byteLength(serialized, 'utf8') > INLINE_TURN_MAX_BYTES) {
      const dir = join(YAN_DIR, 'tmp', 'native-bridge')
      await mkdir(dir, { recursive: true })
      payloadFile = join(dir, `${randomUUID()}.json`)
      await writeFile(payloadFile, serialized, 'utf8')
      invokeArgs = { payloadFile }
    }
    try {
      return await this.invoke(op, invokeArgs, timeoutMs)
    } finally {
      if (payloadFile) void rm(payloadFile, { force: true }).catch(() => undefined)
    }
  }

  async appendAntigravityTurn(args: Record<string, unknown>): Promise<{ userId?: string; assistantId: string; assistantIds?: string[] }> {
    if (!this.capabilities.includes('append_antigravity_turn')) {
      throw new NativeBridgeError(pick('当前 Pi 会话不能保存 Antigravity 回合。', 'This Pi session cannot save Antigravity turns.'), 'bridge_unavailable')
    }
    const receipt = await this.invokeWithPayloadFile('append_antigravity_turn', args, Math.max(this.defaultTimeoutMs, APPEND_TURN_TIMEOUT_MS))
    const { userId, assistantId, assistantIds } = receipt.result ?? {}
    const continuation = args.continuation === true && args.user === undefined
    if ((!continuation && typeof userId !== 'string') || typeof assistantId !== 'string') throw new Error('Invalid Antigravity turn receipt')
    const ids = Array.isArray(assistantIds) && assistantIds.every((id): id is string => typeof id === 'string') ? assistantIds : undefined
    return { ...(typeof userId === 'string' ? { userId } : {}), assistantId, ...(ids ? { assistantIds: ids } : {}) }
  }

  async appendAntigravityCompaction(args: Record<string, unknown>): Promise<{ entryId: string }> {
    if (!this.capabilities.includes('append_antigravity_compaction')) {
      throw new NativeBridgeError(pick('当前 Pi 会话不能保存 Antigravity 压缩记录。', 'This Pi session cannot save Antigravity compaction records.'), 'bridge_unavailable')
    }
    const receipt = await this.invokeWithPayloadFile('append_antigravity_compaction', args, Math.max(this.defaultTimeoutMs, APPEND_TURN_TIMEOUT_MS))
    const { entryId } = receipt.result ?? {}
    if (typeof entryId !== 'string' || !entryId) throw new Error('Invalid Antigravity compaction receipt')
    return { entryId }
  }

  async readTree(sessionId: string): Promise<{ tree: NativeTreeFlatNode[]; leafId: string | null } | null> {
    if (!this.capabilities.includes('tree_read')) return null
    const { result } = await this.invoke('tree_read', { sessionId }, this.defaultTimeoutMs)
    if (!Array.isArray(result?.tree)) throw new Error('Invalid native session tree receipt')
    return { tree: result.tree as NativeTreeFlatNode[], leafId: typeof result.leafId === 'string' ? result.leafId : null }
  }

  async navigateTree(entryId: string, options?: { summarize?: boolean }): Promise<NavigateTreeResult> {
    const summarize = options?.summarize === true
    if (summarize && !this.capabilities.includes('navigate_tree_summary')) {
      throw new NativeBridgeError(pick('当前 pi 原生桥不支持切换时生成分支摘要', 'The current pi native bridge does not support branch summaries on switch'), 'bridge_unavailable')
    }
    const receipt = await this.invoke(
      'navigate_tree',
      summarize ? { targetId: entryId, summarize } : { targetId: entryId },
      summarize ? NAVIGATE_SUMMARY_TIMEOUT_MS : this.defaultTimeoutMs
    )
    const result = (receipt.result ?? {}) as Record<string, unknown>
    return {
      ok: true,
      cancelled: result.cancelled === true,
      entryId,
      leafId: typeof result.leafId === 'string' ? result.leafId : null,
      branchIds: Array.isArray(result.branchIds)
        ? result.branchIds.filter((item): item is string => typeof item === 'string')
        : [],
      ...(result.sessionFile === undefined ? {} : { sessionFile: (result.sessionFile as string | null) ?? null })
    }
  }

  async reload(): Promise<ReloadResult> {
    await this.invoke('reload', {}, RELOAD_TIMEOUT_MS)
    return { ok: true }
  }

  async packageResourcePaths(): Promise<string[] | null> {
    if (!this.capabilities.includes('package_resources')) return null
    const { result } = await this.invoke('package_resources', {}, this.defaultTimeoutMs)
    return Array.isArray(result?.paths) ? result.paths.filter((path): path is string => typeof path === 'string' && !!path) : null
  }

  async getScopedModels(): Promise<ScopedModelsSnapshot> {
    const receipt = await this.invoke('scoped_models_read', {}, this.defaultTimeoutMs)
    const result = (receipt.result ?? {}) as Record<string, unknown>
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
    if (!this.capabilities.includes('set_label')) throw new NativeBridgeError(pick('当前 pi 原生桥不支持书签', 'The current pi native bridge does not support bookmarks'), 'bridge_unavailable')
    const receipt = await this.invoke('set_label', { targetId: entryId, label }, this.defaultTimeoutMs)
    const result = (receipt.result ?? {}) as Record<string, unknown>
    return { ok: true, label: typeof result.label === 'string' ? result.label : null }
  }

  async saveScopedModels(modelIds: string[]): Promise<ScopedModelsSaveResult> {
    const receipt = await this.invoke('scoped_models_set', { patterns: modelIds }, this.defaultTimeoutMs)
    const result = (receipt.result ?? {}) as Record<string, unknown>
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
    const receipt = await this.invoke('trust_read', {}, this.defaultTimeoutMs)
    const result = (receipt.result ?? {}) as Record<string, unknown>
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
