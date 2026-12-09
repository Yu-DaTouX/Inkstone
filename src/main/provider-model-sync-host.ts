import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pick } from '../shared/ui-lang'
import { isLocalBaseUrl } from '../shared/model-capabilities'
import type { CustomProviderSyncResult } from '../shared/custom-provider'
import type { MainPush } from '../shared/ipc'
import { YAN_DIR } from './paths'
import { atomicWriteFile } from './atomic-write'
import { listCustomProviders, syncCustomProviderModels } from './custom-providers'
import { isRestoredReadonly } from './restored-readonly'
import { noteProviderSynced, runProviderModelAutoSync, type SyncStamps } from './provider-model-sync'

const STAMPS_FILE = join(YAN_DIR, 'provider-model-sync.json')
const STARTUP_DELAY_MS = 30_000

async function readStamps(): Promise<SyncStamps> {
  try {
    const parsed = JSON.parse(await readFile(STAMPS_FILE, 'utf8')) as { providers?: unknown }
    const out: SyncStamps = {}
    if (parsed?.providers && typeof parsed.providers === 'object') {
      for (const [id, at] of Object.entries(parsed.providers as Record<string, unknown>)) if (typeof at === 'number') out[id] = at
    }
    return out
  } catch {
    return {}
  }
}

async function writeStamps(stamps: SyncStamps): Promise<void> {
  await mkdir(YAN_DIR, { recursive: true })
  await atomicWriteFile(STAMPS_FILE, `${JSON.stringify({ providers: stamps }, null, 2)}\n`)
}

export async function syncCustomProviderModelsNow(id: string): Promise<CustomProviderSyncResult> {
  const result = await syncCustomProviderModels(id)
  if (result.ok) await noteProviderSynced(id, { readStamps, writeStamps }).catch(() => undefined)
  return result
}

export function scheduleProviderModelAutoSync(deps: { restartAgent(reason: string): Promise<void>; push(msg: MainPush): void }): () => void {
  const timer = setTimeout(() => {
    if (isRestoredReadonly()) return
    void runProviderModelAutoSync({ list: listCustomProviders, sync: syncCustomProviderModels, readStamps, writeStamps, isLocal: isLocalBaseUrl })
      .then((outcome) => {
        if (!outcome.added.length) return
        void deps.restartAgent('provider models synced').catch((error) => console.error('[provider-model-sync] refresh failed', error))
        const total = outcome.added.reduce((sum, item) => sum + item.models.length, 0)
        const names = outcome.added.map((item) => item.provider).join(pick('、', ', '))
        deps.push({
          ch: 'notify',
          payload: {
            id: `provider-model-sync-${Date.now()}`,
            method: 'notify',
            notifyType: 'info',
            message: pick(`${names} 新增 ${total} 个模型，已加入模型列表`, `${names}: ${total} new models added to the model list`)
          }
        })
      })
      .catch((error) => console.error('[provider-model-sync]', error))
  }, STARTUP_DELAY_MS)
  timer.unref?.()
  return () => clearTimeout(timer)
}
