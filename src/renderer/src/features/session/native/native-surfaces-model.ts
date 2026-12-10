import type { Lang } from '../../../i18n'
import { defineLabels } from '../../../i18n/define-labels'
import { describeEntry, nativeModelKey, nativeOneLine, type NativeEntryKind } from '../../../../../shared/native-session'
import type { NativeSessionHostRequest, NativeSessionHostResult } from '../../../../../shared/native-session-host'

export const NATIVE_SURFACE_MODES = ['scoped-models', 'trust', 'entries'] as const
export type NativeSurfaceMode = (typeof NATIVE_SURFACE_MODES)[number]

export function isNativeSurfaceMode(value: unknown): value is NativeSurfaceMode {
  return typeof value === 'string' && (NATIVE_SURFACE_MODES as readonly string[]).includes(value)
}

export interface NativeSurfaceTransport {
  request: (request: NativeSessionHostRequest) => Promise<NativeSessionHostResult>
}

export const NATIVE_ENTRIES_MAX_ROWS = 500
export const NATIVE_ENTRY_PREVIEW_MAX = 200
export const NATIVE_ENTRIES_SCAN_MAX = 20_000

export type NativeSurfaceLoad<T> = ({ ok: true } & T) | { ok: false; error: string }

export type NativeSurfaceActionResult =
  | { ok: true; message?: string; requiresReload?: boolean }
  | { ok: false; error: string; cancelled?: boolean }

export interface RawScopedModel {
  provider: string
  id: string
  name: string
}

export interface ScopedModelOption extends RawScopedModel {
  key: string
  inScope: boolean
  current: boolean
}

export interface ScopedModelsView {
  models: ScopedModelOption[]
  scopeIsAll: boolean
}

export function buildScopedModelsView(
  models: readonly RawScopedModel[] | null | undefined,
  scopedModelIds: readonly string[] | null | undefined,
  current?: { provider: string; id: string } | null
): ScopedModelsView {
  const scopeIsAll = (scopedModelIds?.length ?? 0) === 0
  const selected = new Set(scopedModelIds ?? [])
  const seen = new Set<string>()
  const options: ScopedModelOption[] = []
  for (const model of models ?? []) {
    const provider = typeof model?.provider === 'string' ? model.provider : ''
    const id = typeof model?.id === 'string' ? model.id : ''
    if (!provider || !id) continue
    const key = nativeModelKey({ provider, id })
    if (seen.has(key)) continue
    seen.add(key)
    options.push({
      provider,
      id,
      name: typeof model.name === 'string' && model.name ? model.name : id,
      key,
      inScope: scopeIsAll || selected.has(key),
      current: !!current && current.provider === provider && current.id === id
    })
  }
  return { models: options, scopeIsAll }
}

export function sameKeySet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const key of a) if (!b.has(key)) return false
  return true
}

export function scopeSaveIds(draft: ReadonlySet<string>, models: readonly ScopedModelOption[]): string[] {
  const all = models.map((model) => model.key)
  if (all.length > 0 && all.every((key) => draft.has(key))) return []
  return all.filter((key) => draft.has(key)).sort()
}

export function isScopeDirty(draft: ReadonlySet<string>, baseline: ReadonlySet<string>): boolean {
  return !sameKeySet(draft, baseline)
}

export interface TrustView {
  cwd: string
  trusted: boolean
  entry: string | null
  requiresTrust: boolean
}

export function buildTrustView(result: Pick<NativeSessionHostResult, 'cwd' | 'trusted' | 'trustEntry' | 'requiresTrust'>): TrustView {
  return {
    cwd: typeof result.cwd === 'string' ? result.cwd : '',
    trusted: result.trusted === true,
    entry: typeof result.trustEntry === 'string' && result.trustEntry ? result.trustEntry : null,
    requiresTrust: result.requiresTrust !== false
  }
}

export interface NativeEntryRow {
  id: string
  parentId: string | null
  kind: NativeEntryKind
  entryType: string
  preview: string
  timestamp?: string
}

export interface EntriesView {
  rows: NativeEntryRow[]
  total: number
  shown: number
  truncated: boolean
}

export function buildEntriesView(
  entries: unknown,
  options: { maxRows?: number; previewMax?: number; scanMax?: number } = {}
): EntriesView {
  const maxRows = options.maxRows ?? NATIVE_ENTRIES_MAX_ROWS
  const previewMax = options.previewMax ?? NATIVE_ENTRY_PREVIEW_MAX
  const scanMax = options.scanMax ?? NATIVE_ENTRIES_SCAN_MAX
  const list = Array.isArray(entries) ? entries : []
  const rows: NativeEntryRow[] = []
  let total = 0
  let scanned = 0
  for (const raw of list) {
    if (scanned >= scanMax) break
    scanned += 1
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const record = raw as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id : ''
    if (!id) continue
    total += 1
    if (rows.length >= maxRows) continue
    const description = describeEntry(record)
    const parentId = typeof record.parentId === 'string' && record.parentId ? record.parentId : null
    rows.push({
      id,
      parentId,
      kind: description.kind,
      entryType: description.entryType,
      preview: nativeOneLine(description.text, previewMax),
      ...(typeof record.timestamp === 'string' ? { timestamp: record.timestamp } : {})
    })
  }
  return {
    rows,
    total,
    shown: rows.length,
    truncated: scanned < list.length || total > rows.length
  }
}

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error) return error
  return fallback
}

export async function loadScopedModels(
  transport: NativeSurfaceTransport,
  expectedSessionId: string,
  fallbackError: string,
  current?: { provider: string; id: string } | null
): Promise<NativeSurfaceLoad<{ view: ScopedModelsView }>> {
  try {
    const result = await transport.request({ action: 'scoped-models', expectedSessionId })
    if (!result.ok) return { ok: false, error: result.error || fallbackError }
    return { ok: true, view: buildScopedModelsView(result.models, result.scopedModelIds, current) }
  } catch (error) {
    return { ok: false, error: messageOf(error, fallbackError) }
  }
}

export async function saveScopedModels(
  transport: NativeSurfaceTransport,
  expectedSessionId: string,
  modelIds: readonly string[],
  fallbackError: string
): Promise<NativeSurfaceActionResult> {
  try {
    const result = await transport.request({ action: 'set-scoped-models', expectedSessionId, modelIds: [...modelIds] })
    if (!result.ok) {
      if (result.cancelled) return { ok: false, error: result.error || fallbackError, cancelled: true }
      return { ok: false, error: result.error || fallbackError }
    }
    return { ok: true, requiresReload: result.requiresReload === true }
  } catch (error) {
    return { ok: false, error: messageOf(error, fallbackError) }
  }
}

export async function loadTrust(
  transport: NativeSurfaceTransport,
  expectedSessionId: string,
  fallbackError: string
): Promise<NativeSurfaceLoad<{ view: TrustView }>> {
  try {
    const result = await transport.request({ action: 'trust', expectedSessionId })
    if (!result.ok) return { ok: false, error: result.error || fallbackError }
    return { ok: true, view: buildTrustView(result) }
  } catch (error) {
    return { ok: false, error: messageOf(error, fallbackError) }
  }
}

export async function saveTrust(
  transport: NativeSurfaceTransport,
  expectedSessionId: string,
  trusted: boolean,
  fallbackError: string
): Promise<NativeSurfaceActionResult> {
  try {
    const result = await transport.request({ action: 'set-trust', expectedSessionId, trusted })
    if (!result.ok) {
      if (result.cancelled) return { ok: false, error: result.error || fallbackError, cancelled: true }
      return { ok: false, error: result.error || fallbackError }
    }
    return { ok: true, requiresReload: result.requiresReload === true }
  } catch (error) {
    return { ok: false, error: messageOf(error, fallbackError) }
  }
}

export async function loadEntries(
  transport: NativeSurfaceTransport,
  expectedSessionId: string,
  fallbackError: string,
  since?: string
): Promise<NativeSurfaceLoad<{ view: EntriesView }>> {
  try {
    const request: NativeSessionHostRequest = { action: 'entries', expectedSessionId }
    if (typeof since === 'string' && since) request.since = since
    const result = await transport.request(request)
    if (!result.ok) return { ok: false, error: result.error || fallbackError }
    return { ok: true, view: buildEntriesView(result.entries) }
  } catch (error) {
    return { ok: false, error: messageOf(error, fallbackError) }
  }
}

export interface NativeSurfaceText {
  title: Record<NativeSurfaceMode, string>
  loading: string
  loadFailed: string
  retry: string
  close: string
  actionFailed: string
  cancelled: string
  requiresReload: string
  viewEntries: string
  back: string
  unknownTitle: string
  unknownMode: (mode: string) => string
  scope: {
    lead: string
    label: string
    count: (n: number) => string
    all: string
    current: string
    empty: string
    selectAll: string
    clear: string
    save: string
    saving: string
    saved: string
  }
  trust: {
    lead: string
    cwd: string
    state: string
    trusted: string
    untrusted: string
    entry: string
    notRequired: string
    risk: string
    save: string
    revoke: string
    saved: string
    revoked: string
  }
  entries: {
    lead: string
    count: (shown: number, total: number) => string
    empty: string
    limit: (shown: number, total: number) => string
    refresh: string
    noParent: string
  }
  kind: Record<NativeEntryKind, string>
}

const [ZH, EN] = defineLabels<NativeSurfaceText>({
  title: {
    'scoped-models': ['模型循环范围', 'Model rotation scope'],
    trust: ['项目信任', 'Project trust'],
    entries: ['会话条目', 'Session entries'],
  },
  loading: ['正在读取…', 'Loading…'],
  loadFailed: ['读取失败。', 'Could not load.'],
  retry: ['重试', 'Retry'],
  close: ['关闭', 'Close'],
  actionFailed: ['操作失败。', 'The action failed.'],
  cancelled: ['已取消。', 'Cancelled.'],
  requiresReload: ['已保存；当前会话没能立即重建运行实例，重新打开会话后生效。', 'Saved; the current session could not rebuild its runtime right away, so the change applies after you reopen the session.'],
  viewEntries: ['查看原始条目（只读）', 'View raw entries (read-only)'],
  back: ['返回', 'Back'],
  unknownTitle: ['无法打开的原生面板', 'Unrecognized native panel'],
  unknownMode: [(mode) => `收到未知的面板请求「${mode}」；请更新版本后重试，或查看日志。`, (mode) => `Received an unknown panel request "${mode}"; update the app and try again, or check the logs.`],
  scope: {
    lead: ['选择 Ctrl+P 交互式切换时轮换的模型；没有勾选任何模型表示全部可用。', 'Pick the models cycled by Ctrl+P; selecting none means all available models.'],
    label: ['可用模型', 'Available models'],
    count: [(n) => `已选 ${n} 个`, (n) => `${n} selected`],
    all: ['当前没有限制范围：全部可用模型都会进入循环。', 'No scope limit: every available model is in the rotation.'],
    current: ['当前', 'Current'],
    empty: ['当前会话没有可用的模型列表。', 'This session has no available model list.'],
    selectAll: ['全选', 'Select all'],
    clear: ['清空', 'Clear'],
    save: ['保存范围', 'Save scope'],
    saving: ['保存中…', 'Saving…'],
    saved: ['模型范围已保存。', 'Model scope saved.'],
  },
  trust: {
    lead: ['信任决定按项目目录保存；授予后 pi 才会加载该项目里的扩展、技能与设置。', 'The trust decision is stored per project directory; pi only loads that project’s extensions, skills and settings after you trust it.'],
    cwd: ['目录', 'Directory'],
    state: ['当前状态', 'Current state'],
    trusted: ['已信任', 'Trusted'],
    untrusted: ['未信任', 'Not trusted'],
    entry: ['命中的信任条目', 'Matching trust entry'],
    notRequired: ['该目录不含 pi 的受保护资源；信任与否不改变当前行为。', 'This directory has no protected pi resources; trust does not change current behavior.'],
    risk: ['项目级扩展可能执行代码。只信任你了解的项目。', 'Project-level extensions can execute code. Only trust projects you understand.'],
    save: ['信任此项目', 'Trust this project'],
    revoke: ['取消信任', 'Revoke trust'],
    saved: ['已信任该项目。', 'Trusted this project.'],
    revoked: ['已取消信任。', 'Revoked trust.'],
  },
  entries: {
    lead: ['当前会话的持久条目（只读投影，不改写会话文件）。', 'Persisted entries of this session (read-only projection; the session file is never rewritten).'],
    count: [(shown, total) => `显示 ${shown} / ${total} 条`, (shown, total) => `${shown} / ${total} shown`],
    empty: ['这条会话还没有持久条目。', 'This session has no persisted entries yet.'],
    limit: [(shown, total) => `为控制体积，只显示前 ${shown} 条（共 ${total} 条）。`, (shown, total) => `Only the first ${shown} of ${total} entries are shown to keep the view bounded.`],
    refresh: ['重新读取', 'Reload'],
    noParent: ['根', 'root'],
  },
  kind: {
    user: ['用户', 'User'],
    assistant: ['助手', 'Assistant'],
    tool: ['工具', 'Tool'],
    system: ['系统', 'System'],
    summary: ['压缩摘要', 'Compaction'],
    branch: ['分支摘要', 'Branch summary'],
    label: ['书签', 'Bookmark'],
    meta: ['元信息', 'Meta'],
    custom: ['自定义', 'Custom'],
    usage: ['用量', 'Usage'],
    unknown: ['其它', 'Other'],
  }
})

export function nativeSurfaceText(lang: Lang): NativeSurfaceText {
  return lang === 'en-US' ? EN : ZH
}
