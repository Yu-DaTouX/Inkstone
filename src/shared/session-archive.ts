import { normalizeLayoutPath } from './session-path'

export interface ArchiveCandidate {
  id: string
  path: string
  updatedAt: number
  lastActivityAt?: number
  archivedAt?: number
  pinned?: boolean
  snoozedUntil?: number
}

const DAY = 86_400_000
export const MAX_AUTO_ARCHIVE_DAYS = 365
export const DEFAULT_AUTO_ARCHIVE_DAYS = 7

export function normalizeAutoArchiveDays(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 0
  return n <= 0 ? 0 : Math.min(n, MAX_AUTO_ARCHIVE_DAYS)
}

export function effectiveAutoArchiveDays(settings: { autoArchiveDays?: number } | null | undefined): number {
  return typeof settings?.autoArchiveDays === 'number' ? normalizeAutoArchiveDays(settings.autoArchiveDays) : DEFAULT_AUTO_ARCHIVE_DAYS
}

export function selectAutoArchive(
  items: readonly ArchiveCandidate[],
  options: { days: number; now: number; busyFiles: readonly (string | undefined)[] }
): string[] {
  const days = normalizeAutoArchiveDays(options.days)
  if (!days) return []
  const cutoff = options.now - days * DAY
  const busy = new Set(options.busyFiles.filter((f): f is string => !!f).map(normalizeLayoutPath))
  // 「稍后」到点才算重新露面，从那时起计闲置；否则还没醒来就被收走，提醒再也看不到
  const idleSince = (s: ArchiveCandidate): number => Math.max(s.lastActivityAt ?? s.updatedAt, s.snoozedUntil ?? 0)
  return items
    .filter((s) => !s.archivedAt && !s.pinned && idleSince(s) < cutoff && !busy.has(normalizeLayoutPath(s.path)))
    .map((s) => s.id)
}
