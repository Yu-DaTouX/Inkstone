import { quotaResumes } from './quota-resume-link'
import { sessionTimers } from './session-timers-link'
import { selectAutoArchive, type ArchiveCandidate } from '../shared/session-archive'

export const AUTO_ARCHIVE_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000
export const AUTO_ARCHIVE_FIRST_SWEEP_MS = 60 * 1000

export interface AutoArchiveSweepInput<T extends ArchiveCandidate> {
  sessions: readonly T[]
  days: unknown
  busyFiles: readonly (string | undefined)[]
  archive: (ids: string[]) => Promise<unknown>
  now?: number
}

export async function runAutoArchiveSweep<T extends ArchiveCandidate>(input: AutoArchiveSweepInput<T>): Promise<string[]> {
  // 归档会取消额度等待和计时器；等着自动继续的会话不能当闲置收走
  const ids = selectAutoArchive(input.sessions.filter((session) => !quotaResumes?.view(session.id) && !sessionTimers?.waiting(session.id)), {
    days: Number(input.days),
    now: input.now ?? Date.now(),
    busyFiles: input.busyFiles
  })
  if (!ids.length) return []
  try {
    await input.archive(ids)
  } catch {
    return []
  }
  return ids
}
