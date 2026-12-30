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

async function hasCompletedMarker(dir: string): Promise<boolean> {
  try {
    const marker = JSON.parse(await readFile(join(dir, RESTORE_COMPLETE_MARKER), 'utf8')) as { format?: unknown }
    return marker?.format === 'inkstone-restored'
  } catch {
    return false
  }
}

async function readMarker(dir: string): Promise<{ error?: string } | null> {
  let marker: { format?: unknown; error?: unknown }
  try {
    marker = JSON.parse(await readFile(join(dir, RESTORE_INCOMPLETE_MARKER), 'utf8')) as { format?: unknown; error?: unknown }
  } catch {
    return null
  }
  if (marker?.format !== 'inkstone-restore-incomplete') return null
  const hasError = typeof marker.error === 'string' && marker.error.length > 0
  // 未完成标记尚未写入 error（仅开始标记）且 restored.json 完整，才是写完后被强杀；已记录明确 error 时必须保留失败态
  if (!hasError && await hasCompletedMarker(dir)) {
    await rm(join(dir, RESTORE_INCOMPLETE_MARKER), { force: true }).catch(() => undefined)
    return null
  }
  return hasError ? { error: marker.error as string } : {}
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
    for (const item of entries) {
      if (isRestoring(item.path)) continue
      const marker = await readMarker(item.path)
      if (marker) live.push({ path: item.path, at: item.at, ...(marker.error ? { error: marker.error } : {}) })
    }
    const kept = entries.filter((item) => isRestoring(item.path) || live.some((entry) => entry.path === item.path))
    if (kept.length !== entries.length) await writeRegistry(file, kept)
    return live
  })
}

export function trashIncompleteRestore(file: string, dir: string, trash: (path: string) => Promise<void>): Promise<boolean> {
  return serial(async () => {
    const entries = await readRegistry(file)
    const entry = entries.find((item) => same(item.path, dir))
    if (!entry || isRestoring(entry.path) || !(await readMarker(entry.path))) return false
    await trash(entry.path)
    await writeRegistry(file, entries.filter((item) => item !== entry))
    return true
  })
}
