import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import type { PeekOptions, PeekResult } from '../shared/ipc'
import { ArtifactStore, isUsableFile } from './artifacts'
import type { SessionChainStore } from './session-chain-service'
import { historyFiles } from './session-history'
import { syncBaselineOf, type SyncBaseline } from './session-sync-plan'
import { rememberPreparedSyncBaseline, rememberSyncBaseline, takeSyncBaseline } from './sync-baseline'

async function fileVersion(path: string) {
  try {
    const info = await stat(path, { bigint: true })
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function historyPreviewVersion(path: string, chains: SessionChainStore, artifacts: ArtifactStore, timingPath?: string, liveRun?: string): Promise<string | undefined> {
  try {
    const files = await historyFiles(path, chains)
    const [segments, timing] = await Promise.all([
      Promise.all(files.map(async (file) => {
        const version = await fileVersion(file)
        if (!version) return [file, null]
        const items = await artifacts.list(file)
        const available = await Promise.all(items.map((item) => item.artifact.bytes > 0 && isUsableFile(item.artifact.path)))
        return [file, version, items, available]
      })),
      timingPath ? fileVersion(timingPath) : null
    ])
    return createHash('sha256').update(JSON.stringify([path, segments, timing, liveRun])).digest('hex')
  } catch {
    return undefined
  }
}

export function createSessionPreview(
  read: (path: string) => Promise<PeekResult | null>,
  revision: (path: string) => Promise<string | undefined>
) {
  const baselines = new Map<string, SyncBaseline>()
  return async (path: string, opts?: PeekOptions): Promise<PeekResult | { unchanged: true } | null> => {
    const conditional = opts?.ifVersion === null || typeof opts?.ifVersion === 'string'
    const trackSync = opts?.trackSync === true
    const before = conditional ? await revision(path) : undefined
    if (before && before === opts?.ifVersion) {
      const baseline = baselines.get(before)
      if (!trackSync || baseline) {
        if (baseline && trackSync) rememberPreparedSyncBaseline(path, baseline)
        else takeSyncBaseline(path)
        return { unchanged: true }
      }
    }
    const result = await read(path)
    const version = before && before === await revision(path) ? before : undefined
    if (result?.messages.length && trackSync) {
      if (version) {
        const baseline = syncBaselineOf(result.messages)
        baselines.delete(version)
        baselines.set(version, baseline)
        if (baselines.size > 6) baselines.delete(baselines.keys().next().value!)
        rememberPreparedSyncBaseline(path, baseline)
      } else rememberSyncBaseline(path, result.messages)
    } else takeSyncBaseline(path)
    return result && version ? { ...result, version } : result
  }
}
