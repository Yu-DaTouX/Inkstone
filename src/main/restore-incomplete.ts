import { readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { atomicWriteFile } from './atomic-write'
import { readPersistedJson, validatePersistedDocument } from './persisted-document'

export const RESTORE_INCOMPLETE_MARKER = 'restore-incomplete.json'
const RESTORE_COMPLETE_MARKER = 'restored.json'

export interface IncompleteRestore {
  path: string
  at: number
  error?: string
}

interface RegistryEntry {
  path: string
  at: number
}

function same(a: string, b: string): boolean {
  const left = resolve(a)
  const right = resolve(b)
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

let tail: Promise<unknown> = Promise.resolve()

function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = tail.then(job, job)
  tail = run.catch(() => undefined)
  return run
}

function parseRegistry(value: unknown): RegistryEntry[] {
  const list = validatePersistedDocument(value, { entries: 'array' }).entries as unknown[]
  if (!list.every((item): item is RegistryEntry => !!item && typeof (item as RegistryEntry).path === 'string' && Number.isFinite((item as RegistryEntry).at))) {
    throw new Error('Invalid incomplete restore entry')
  }
  return list
}

function readRegistry(file: string): Promise<RegistryEntry[]> {
  return readPersistedJson(file, parseRegistry, () => [])
}

function writeRegistry(file: string, entries: RegistryEntry[]): Promise<void> {
  return atomicWriteFile(file, JSON.stringify({ version: 1, entries }, null, 2), { durable: true, strictReplace: true })
}

const restoring = new Set<string>()

function stopRestoring(dir: string): void {
  for (const item of [...restoring]) if (same(item, dir)) restoring.delete(item)
}

function isRestoring(dir: string): boolean {
  return [...restoring].some((item) => same(item, dir))
}

export async function writeIncompleteMarker(dir: string, info: { source: string; startedAt: string; error?: string }): Promise<void> {
  if (info.error) stopRestoring(dir)
  else restoring.add(resolve(dir))
  await atomicWriteFile(join(dir, RESTORE_INCOMPLETE_MARKER), JSON.stringify({ format: 'inkstone-restore-incomplete', version: 1, ...info }, null, 2), { mode: 0o600, durable: true, strictReplace: true })
}

export async function clearIncompleteMarker(dir: string): Promise<void> {
  stopRestoring(dir)
  await rm(join(dir, RESTORE_INCOMPLETE_MARKER), { force: true })
}

type CompletedState = 'complete' | 'missing' | 'unreadable'

async function readCompletedState(dir: string): Promise<CompletedState> {
  let raw: string
  try {
    raw = await readFile(join(dir, RESTORE_COMPLETE_MARKER), 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing'
    return 'unreadable'
  }
  try {
    const marker = JSON.parse(raw) as { format?: unknown }
    return marker?.format === 'inkstone-restored' ? 'complete' : 'missing'
  } catch {
    return 'missing'
  }
}

type MarkerState =
  | { kind: 'incomplete'; error?: string }
  | { kind: 'absent' }
  | { kind: 'uncertain' }

async function readMarker(dir: string): Promise<MarkerState> {
  let raw: string
  try {
    raw = await readFile(join(dir, RESTORE_INCOMPLETE_MARKER), 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'absent' }
    return { kind: 'uncertain' }
  }
  let marker: { format?: unknown; error?: unknown }
  try {
    marker = JSON.parse(raw) as { format?: unknown; error?: unknown }
  } catch {
    return { kind: 'absent' }
  }
  if (marker?.format !== 'inkstone-restore-incomplete') return { kind: 'absent' }
  const hasError = typeof marker.error === 'string' && marker.error.length > 0
  // 未完成标记尚未写入 error（仅开始标记）时检查 restored.json：完整则视为已完成；暂不可读则保留登记、禁止误回收
  if (!hasError) {
    const completed = await readCompletedState(dir)
    if (completed === 'unreadable') return { kind: 'uncertain' }
    if (completed === 'complete') {
      await rm(join(dir, RESTORE_INCOMPLETE_MARKER), { force: true }).catch(() => undefined)
      return { kind: 'absent' }
    }
  }
  return hasError ? { kind: 'incomplete', error: marker.error as string } : { kind: 'incomplete' }
}

export function registerIncompleteRestore(file: string, dir: string): Promise<void> {
  return serial(async () => {
    const entries = await readRegistry(file)
    if (entries.some((item) => same(item.path, dir))) return
    await writeRegistry(file, [...entries, { path: resolve(dir), at: Date.now() }])
  })
}

export function forgetIncompleteRestore(file: string, dir: string): Promise<void> {
  return serial(async () => {
    const entries = await readRegistry(file)
    const next = entries.filter((item) => !same(item.path, dir))
    if (next.length !== entries.length) await writeRegistry(file, next)
  })
}

export function listIncompleteRestores(file: string): Promise<IncompleteRestore[]> {
  return serial(async () => {
    const entries = await readRegistry(file)
    const live: IncompleteRestore[] = []
    const kept: RegistryEntry[] = []
    for (const item of entries) {
      if (isRestoring(item.path)) {
        kept.push(item)
        continue
      }
      const state = await readMarker(item.path)
      if (state.kind === 'incomplete') {
        live.push({ path: item.path, at: item.at, ...(state.error ? { error: state.error } : {}) })
        kept.push(item)
      } else if (state.kind === 'uncertain') {
        kept.push(item)
      }
    }
    if (kept.length !== entries.length) await writeRegistry(file, kept)
    return live
  })
}

export function trashIncompleteRestore(file: string, dir: string, trash: (path: string) => Promise<void>): Promise<boolean> {
  return serial(async () => {
    const entries = await readRegistry(file)
    const entry = entries.find((item) => same(item.path, dir))
    if (!entry || isRestoring(entry.path)) return false
    const state = await readMarker(entry.path)
    if (state.kind !== 'incomplete') return false
    await trash(entry.path)
    await writeRegistry(file, entries.filter((item) => item !== entry))
    return true
  })
}
