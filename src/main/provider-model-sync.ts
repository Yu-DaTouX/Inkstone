import type { CustomProviderSyncResult, CustomProviderView } from '../shared/custom-provider'

export const AUTO_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000

export type SyncStamps = Record<string, number>

export interface ProviderModelAutoSyncDeps {
  list(): Promise<CustomProviderView[]>
  sync(id: string): Promise<CustomProviderSyncResult>
  readStamps(): Promise<SyncStamps>
  writeStamps(stamps: SyncStamps): Promise<void>
  isLocal(baseUrl: string): boolean
  now?: () => number
}

export interface ProviderModelAutoSyncOutcome {
  checked: string[]
  added: Array<{ provider: string; models: string[] }>
}

// 本地端点开机时多半还没起，且模型由本地启动器管理；没填 Key 的服务拉取必然 401，只会制造噪音。
export function autoSyncCandidates(list: readonly CustomProviderView[], stamps: SyncStamps, now: number, isLocal: (baseUrl: string) => boolean): string[] {
  return list
    .filter((item) => item.hasApiKey && item.baseUrl && !isLocal(item.baseUrl))
    .filter((item) => {
      const last = stamps[item.id]
      return !(typeof last === 'number' && Number.isFinite(last) && last <= now && now - last < AUTO_SYNC_INTERVAL_MS)
    })
    .map((item) => item.id)
}

export async function runProviderModelAutoSync(deps: ProviderModelAutoSyncDeps): Promise<ProviderModelAutoSyncOutcome> {
  const now = deps.now ?? Date.now
  const stamps = { ...(await deps.readStamps().catch(() => ({}))) }
  const list = await deps.list()
  const known = new Set(list.map((item) => item.id))
  for (const id of Object.keys(stamps)) if (!known.has(id)) delete stamps[id]
  const checked = autoSyncCandidates(list, stamps, now(), deps.isLocal)
  const added: ProviderModelAutoSyncOutcome['added'] = []
  for (const id of checked) {
    // 失败也记时间戳，避免端点长期不可用时每次启动都重试。
    stamps[id] = now()
    const result = await deps.sync(id).catch((error: unknown): CustomProviderSyncResult => ({ ok: false, added: [], message: error instanceof Error ? error.message : String(error) }))
    if (result.ok && result.added.length) added.push({ provider: id, models: result.added })
  }
  if (checked.length) await deps.writeStamps(stamps)
  return { checked, added }
}

export async function noteProviderSynced(id: string, deps: Pick<ProviderModelAutoSyncDeps, 'readStamps' | 'writeStamps' | 'now'>): Promise<void> {
  const stamps = { ...(await deps.readStamps().catch(() => ({}))) }
  stamps[id] = (deps.now ?? Date.now)()
  await deps.writeStamps(stamps)
}
