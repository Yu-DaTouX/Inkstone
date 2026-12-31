import { readFileSync } from 'node:fs'
import { atomicWriteFileSync } from './atomic-write'
import { backupCorruptFileSync } from './persisted-document'
import type { SubagentRun } from '../shared/ipc'

export type UndeliveredNotices = Record<string, SubagentRun[]>

export interface SubagentNoticeStore {
  load(): UndeliveredNotices
  save(state: UndeliveredNotices): void
}

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export function slimNoticeRun(run: SubagentRun): SubagentRun {
  return { ...run, transcript: [] }
}

export function createSubagentNoticeStore(file: string, now: () => number = Date.now): SubagentNoticeStore {
  let needsBackup = false
  return {
    load() {
      needsBackup = false
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown; state?: unknown }
        if (parsed?.version !== 1 || !parsed.state || typeof parsed.state !== 'object' || Array.isArray(parsed.state)) {
          needsBackup = true
          return {}
        }
        const out: UndeliveredNotices = {}
        for (const [key, runs] of Object.entries(parsed.state as Record<string, unknown>)) {
          if (!Array.isArray(runs)) {
            needsBackup = true
            continue
          }
          const fresh = runs.filter((run): run is SubagentRun =>
            !!run && typeof run === 'object' && typeof (run as SubagentRun).id === 'string' &&
            now() - (Number((run as SubagentRun).endedAt) || Number((run as SubagentRun).startedAt) || 0) < MAX_AGE_MS)
          if (fresh.length) out[key] = fresh.map((run) => ({ ...run, transcript: [] }))
        }
        return out
      } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        needsBackup = error instanceof SyntaxError
        return {}
      }
    },
    save(state) {
      try {
        if (needsBackup) {
          backupCorruptFileSync(file)
          needsBackup = false
        }
        atomicWriteFileSync(file, JSON.stringify({ version: 1, state }), { durable: true })
      } catch (error) {
        console.warn('[subagent-notify] 未投递通知没能写盘', error)
      }
    }
  }
}
