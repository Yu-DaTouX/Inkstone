import { existsSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunnerStatus } from '../shared/ipc'
import { pick } from '../shared/ui-lang'
import { YAN_DIR } from './paths'
import { atomicWriteFile } from './atomic-write'
import { effectiveTerminalReason, readTurnTimings, timingKey } from './turn-timing-store'
import { readSessionTail, tailTurnInterrupted } from './session-tail'
import { SESSIONS_DIR, isSessionFileInSessionsDir } from './sessions'
import { readSessionId } from './artifacts'
import { getSessionLayout } from './session-layout'

export const EXIT_SNAPSHOT_FILE = join(YAN_DIR, 'exit-snapshot.json')

export type ExitSnapshotMode = 'save' | 'interrupt'

export interface ExitSnapshot {
  version: 1
  at: number
  mode: ExitSnapshotMode
  focusedFile?: string
  runners: Array<Pick<RunnerStatus,
    | 'id'
    | 'runId'
    | 'sessionFile'
    | 'sessionId'
    | 'projectId'
    | 'generation'
    | 'cwd'
    | 'running'
    | 'waiting'
    | 'failed'
    | 'conn'
    | 'createdAt'
    | 'lastActiveAt'>>
}

export async function writeExitSnapshot(mode: ExitSnapshotMode, statuses: RunnerStatus[], focusedFile?: string): Promise<ExitSnapshot> {
  const snapshot: ExitSnapshot = {
    version: 1,
    at: Date.now(),
    mode,
    ...(focusedFile ? { focusedFile } : {}),
    runners: statuses.map((status) => ({
      id: status.id,
      runId: status.runId,
      ...(status.sessionFile ? { sessionFile: status.sessionFile } : {}),
      ...(status.sessionId ? { sessionId: status.sessionId } : {}),
      ...(status.projectId ? { projectId: status.projectId } : {}),
      generation: status.generation,
      cwd: status.cwd,
      running: status.running,
      waiting: status.waiting,
      failed: status.failed,
      conn: status.conn,
      createdAt: status.createdAt,
      lastActiveAt: status.lastActiveAt
    }))
  }

  await atomicWriteFile(EXIT_SNAPSHOT_FILE, `${JSON.stringify(snapshot, null, 2)}\n`)
  return snapshot
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function count(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function flag(value: unknown): boolean {
  return value === true
}

function restoreRunner(value: unknown): ExitSnapshot['runners'][number] | null {
  if (!value || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const id = text(source.id)
  const cwd = text(source.cwd)
  if (!id || !cwd) return null
  const sessionFile = text(source.sessionFile)
  const sessionId = text(source.sessionId)
  const projectId = text(source.projectId)
  return {
    id,
    runId: text(source.runId) ?? id,
    ...(sessionFile ? { sessionFile } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(projectId ? { projectId } : {}),
    generation: count(source.generation, 1),
    cwd,
    running: flag(source.running),
    waiting: flag(source.waiting),
    failed: flag(source.failed),
    conn: source.conn === 'ready' || source.conn === 'starting' || source.conn === 'error' ? source.conn : 'exited',
    createdAt: count(source.createdAt, 0),
    lastActiveAt: count(source.lastActiveAt, 0)
  }
}

export async function readExitSnapshot(): Promise<ExitSnapshot | null> {
  let raw: string
  try {
    raw = await readFile(EXIT_SNAPSHOT_FILE, 'utf8')
  } catch {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const source = parsed as { version?: unknown; at?: unknown; mode?: unknown; focusedFile?: unknown; runners?: unknown } | null
  if (!source || typeof source !== 'object' || source.version !== 1) return null
  if (source.mode !== 'save' && source.mode !== 'interrupt') return null
  if (!Array.isArray(source.runners)) return null
  const runners = source.runners.map(restoreRunner).filter((runner): runner is ExitSnapshot['runners'][number] => !!runner)
  const focusedFile = text(source.focusedFile)
  return { version: 1, at: count(source.at, 0), mode: source.mode, ...(focusedFile ? { focusedFile } : {}), runners }
}

export async function clearExitSnapshot(): Promise<void> {
  await rm(EXIT_SNAPSHOT_FILE, { force: true })
}

function restoreCandidates(snapshot: ExitSnapshot): ExitSnapshot['runners'] {
  return snapshot.runners.filter((runner) => runner.sessionFile)
    .sort((a, b) => Number(b.running) - Number(a.running) || b.lastActiveAt - a.lastActiveAt)
}

export function pickRestoreRunner(snapshot: ExitSnapshot): ExitSnapshot['runners'][number] | undefined {
  return restoreCandidates(snapshot)[0]
}

export interface SessionRestore {
  sessionFile: string
  interrupted: boolean
}

let restoreNotice: string | undefined

async function turnsWereInterrupted(sessionFile: string): Promise<boolean> {
  const bucket = timingKey(sessionFile)
  const records = bucket ? await readTurnTimings(YAN_DIR, bucket).catch(() => []) : []
  const last = [...records].sort((a, b) => a.endedAt - b.endedAt).at(-1)
  if (last && effectiveTerminalReason(last) === 'interrupted') return true
  const tail = await readSessionTail(sessionFile).catch(() => ({}))
  return tailTurnInterrupted(tail, last?.endedAt)
}

async function locateRelocatedSessionFile(sessionFile: string | undefined, sessionId: string | undefined): Promise<string | undefined> {
  if (sessionFile) {
    const parts = sessionFile.trim().replace(/\\/g, '/').split('/').filter(Boolean)
    if (parts.length >= 2) {
      const candidate = join(SESSIONS_DIR, parts[parts.length - 2], parts[parts.length - 1])
      if (existsSync(candidate) && (await isSessionFileInSessionsDir(candidate).catch(() => false))) return candidate
    }
  }
  if (!sessionId?.trim()) return undefined
  const targetId = sessionId.trim()
  let buckets
  try {
    buckets = await readdir(SESSIONS_DIR, { withFileTypes: true })
  } catch {
    return undefined
  }
  for (const bucket of buckets) {
    if (!bucket.isDirectory()) continue
    const dir = join(SESSIONS_DIR, bucket.name)
    let files
    try {
      files = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.jsonl')) continue
      const candidate = join(dir, file.name)
      const id = await readSessionId(candidate).catch(() => null)
      if (id === targetId && (await isSessionFileInSessionsDir(candidate).catch(() => false))) return candidate
    }
  }
  return undefined
}

async function usableSessionFile(sessionFile: string | undefined, sessionId?: string): Promise<string | undefined> {
  if (sessionFile && existsSync(sessionFile)) {
    return (await isSessionFileInSessionsDir(sessionFile).catch(() => false)) ? sessionFile : undefined
  }
  return locateRelocatedSessionFile(sessionFile, sessionId)
}

async function restoreFromExitSnapshot(): Promise<SessionRestore | undefined> {
  const snapshot = await readExitSnapshot().catch(() => null)
  if (!snapshot) return undefined
  const runners = restoreCandidates(snapshot)
  const layout = await getSessionLayout().catch(() => null)
  const archived = new Set(layout?.entries.filter((entry) => entry.archivedAt).map((entry) => entry.sessionFile))
  // 只查看的会话可能没有 runner；文件已移动时让原有 runner / 布局逻辑重新定位。
  const focused = snapshot.focusedFile
  const candidates = [
    ...runners.filter((runner) => runner.running),
    ...(focused && existsSync(focused) ? [{ sessionFile: focused, sessionId: undefined, running: false }] : []),
    ...runners.filter((runner) => !runner.running)
  ]
  for (const candidate of candidates) {
    const sessionFile = await usableSessionFile(candidate.sessionFile, candidate.sessionId)
    if (!sessionFile || (!candidate.running && archived.has(sessionFile))) continue
    await clearExitSnapshot().catch(() => undefined)
    return { sessionFile, interrupted: candidate.running || (await turnsWereInterrupted(sessionFile)) }
  }
  await clearExitSnapshot().catch(() => undefined)
  return undefined
}

async function restoreLastSession(): Promise<SessionRestore | undefined> {
  const layout = await getSessionLayout().catch(() => null)
  const candidates = (layout?.entries ?? []).filter((entry) => !!entry.sessionFile && !entry.archivedAt)
  candidates.sort((a, b) => (b.lastOpenedAt ?? b.updatedAt) - (a.lastOpenedAt ?? a.updatedAt))
  for (const entry of candidates) {
    const sessionFile = await usableSessionFile(entry.sessionFile, entry.sessionId)
    if (sessionFile) return { sessionFile, interrupted: await turnsWereInterrupted(sessionFile) }
  }
  return undefined
}

export async function restorePreviousSession(): Promise<SessionRestore | undefined> {
  const restored = (await restoreFromExitSnapshot().catch(() => undefined)) ?? (await restoreLastSession().catch(() => undefined))
  if (restored?.interrupted) restoreNotice = pick('上次退出时这一回合没有结束，已恢复该会话；已生成的内容保留在会话里。', 'The last turn did not finish before exit. The session was restored and generated content is kept.')
  return restored
}

export function takeRestoreNotice(): string | undefined {
  const message = restoreNotice
  restoreNotice = undefined
  return message
}
