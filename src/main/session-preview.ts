import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import type { PeekOptions, PeekResult } from '../shared/ipc'
import { ArtifactStore, isUsableFile } from './artifacts'
import type { SessionChainStore } from './session-chain-service'
import { historyFiles } from './session-history'
import { syncBaselineOf, type SyncBaseline } from './session-sync-plan'
import { rememberPreparedSyncBaseline, rememberSyncBaseline, takeSyncBaseline } from './sync-baseline'

// Dictionary lifetime is one IPC response. Never share text between sessions
// or change the messages used for sync signatures, persistence or model input.
function shareTextBlocks(result: PeekResult): PeekResult {
  if (result.bytes < 512 * 1024) return result
  const blocks: string[] = []
  const fields: NonNullable<PeekResult['sharedText']>['fields'] = []
  const ids = new Map<string, number>()
  let saved = 0
  let scanned = 0
  const add = (index: number, field: 'text' | 'thinking' | number, text?: string): void => {
    if (typeof text !== 'string' || text.length < 4096 || scanned + text.length > 32 * 1024 * 1024) return
    scanned += text.length
    const refs: number[] = []
    for (let offset = 0; offset < text.length;) {
      let block = text.slice(offset, offset + 4096)
      // 工具日志的行首常因前缀长度错位。只在块内找换行，超长单行仍按固定长度切。
      if (typeof field === 'number' && block.length === 4096) {
        const end = block.lastIndexOf('\n') + 1
        if (end >= 2048) block = block.slice(0, end)
      }
      offset += block.length
      let id = ids.get(block)
      if (id === undefined) {
        id = blocks.length
        ids.set(block, id)
        blocks.push(block)
      } else saved += block.length
      refs.push(id)
    }
    fields.push([index, field, refs])
  }
  for (let i = 0; i < result.messages.length; i++) {
    const message = result.messages[i]
    add(i, 'text', message.text)
    add(i, 'thinking', message.thinking)
    message.toolCalls?.forEach((call, n) => add(i, n, call.output))
    if (scanned >= 1024 * 1024 && saved < scanned / 32) return result
  }
  if (saved < Math.max(128 * 1024, scanned / 4)) return result
  const messages = result.messages.slice()
  for (const [i, field] of fields) {
    if (messages[i] === result.messages[i]) messages[i] = { ...messages[i] }
    const message = messages[i]
    if (typeof field === 'number') {
      if (message.toolCalls === result.messages[i].toolCalls) message.toolCalls = message.toolCalls!.slice()
      message.toolCalls![field] = { ...message.toolCalls![field], output: '' }
    } else message[field] = ''
  }
  return { ...result, messages, sharedText: { blocks, fields } }
}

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
  revision: (path: string) => Promise<string | undefined>,
  readTail?: (path: string) => Promise<PeekResult | null>,
  running?: (path: string) => boolean
) {
  const baselines = new Map<string, SyncBaseline>()
  const visible = (path: string, result: PeekResult | null, changing = false) =>
    result?.damaged === 'tail' && (changing || running?.(path)) ? { ...result, damaged: undefined } : result
  return async (path: string, opts?: PeekOptions): Promise<PeekResult | { unchanged: true } | null> => {
    // A passive pane must not prepare or consume the foreground runner's
    // delta baseline. A partial preview is never a reusable full snapshot.
    if (opts?.readOnlyPane && !opts.trackSync && opts.ifVersion === undefined) {
      if (opts.readOnlyPane === 'tail' && readTail) {
        const tail = await readTail(path).catch(() => null)
        if (tail?.messages.length) return { ...tail, partialTail: true }
      }
      const complete = visible(path, await read(path))
      return complete && opts.shareTextBlocks ? shareTextBlocks(complete) : complete
    }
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
    const raw = await read(path)
    const changing = !!before && before !== await revision(path)
    const result = visible(path, raw, changing)
    // 运行状态可能先于文件版本变化，半行预览不能复用上次的提示。
    const version = changing || raw?.damaged === 'tail' ? undefined : before
    if (result?.messages.length && trackSync) {
      if (version) {
        const baseline = syncBaselineOf(result.messages)
        baselines.delete(version)
        baselines.set(version, baseline)
        if (baselines.size > 6) baselines.delete(baselines.keys().next().value!)
        rememberPreparedSyncBaseline(path, baseline)
      } else rememberSyncBaseline(path, result.messages)
    } else takeSyncBaseline(path)
    const preview = result && version ? { ...result, version } : result
    return preview && opts?.shareTextBlocks === true ? shareTextBlocks(preview) : preview
  }
}
