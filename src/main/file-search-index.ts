import { pick } from '../shared/ui-lang'
import type { FileFinder, GrepCursor } from '@ff-labs/fff-node'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'

type FffModule = typeof import('@ff-labs/fff-node')

// Loaded through app.asar, fff-node computes its native library path inside the archive (__dirname stays
// app.asar/...), and ffi-rs hands that path to the OS loader, which cannot read asar. The unpacked copy
// resolves the binary package and ffi-rs under app.asar.unpacked instead.
export function fffModuleSpecifier(resourcesPath: string | undefined, exists: (path: string) => boolean = existsSync): string {
  if (resourcesPath) {
    const unpacked = join(resourcesPath, 'app.asar.unpacked', 'node_modules', '@ff-labs', 'fff-node')
    if (exists(join(unpacked, 'package.json'))) return unpacked
  }
  return '@ff-labs/fff-node'
}

let fffModule: FffModule | null = null

function fff(): FffModule {
  fffModule ??= createRequire(import.meta.url)(fffModuleSpecifier(process.resourcesPath)) as FffModule
  return fffModule
}

const MAX_INDEXES = 3
const OPEN_TIMEOUT_MS = 20_000

export interface NameHit {
  path: string
  directory: boolean
}

export interface NameJob {
  root: string
  query: string
  limit: number
  directoriesOnly: boolean
}

export interface NamePage {
  hits: NameHit[]
  totalMatched: number
  totalFiles: number
  git: boolean
}

export interface GrepLine {
  path: string
  line: number
  text: string
}

export interface GrepJob {
  root: string
  query: string
  mode: 'plain' | 'regex'
  smartCase: boolean
  maxFileSize: number
  pageSize: number
  maxMatchesPerFile: number
  timeBudgetMs: number
  cursor: GrepCursor | null
}

export interface GrepPage {
  lines: GrepLine[]
  filesSearched: number
  totalFiles: number
  filteredFiles: number
  nextCursor: GrepCursor | null
  regexFallback?: string
}

interface IndexEntry {
  finder: FileFinder
  git: boolean
}

interface IndexSlot {
  ready: Promise<IndexEntry>
  users: number
}

// Map order tracks last acquisition. Pin the slot before awaiting even the first open.
const entries = new Map<string, IndexSlot>()

function normalizeRoot(path: string): string {
  const slashed = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed
}

function destroyEntry(entry: IndexEntry): void {
  try {
    entry.finder.destroy()
  } catch {
  }
}

function evictOverflow(): void {
  if (entries.size <= MAX_INDEXES) return
  for (const [root, slot] of entries) {
    if (slot.users) continue
    entries.delete(root)
    void slot.ready.then(destroyEntry)
    if (entries.size <= MAX_INDEXES) break
  }
}

async function open(root: string): Promise<IndexEntry> {
  const atHome = normalizeRoot(root) === normalizeRoot(homedir())
  const created = fff().FileFinder.create({ basePath: root, ...(atHome ? { enableHomeDirScanning: true } : {}) })
  if (!created.ok) throw new Error(created.error)
  const finder = created.value
  let scanned = false
  try {
    const waited = await finder.waitForScan(OPEN_TIMEOUT_MS)
    scanned = waited.ok && waited.value === true
  } catch {
    scanned = false
  }
  if (!scanned) {
    try {
      finder.destroy()
    } catch {
    }
    throw new Error(pick('索引超时', 'Indexing timed out'))
  }
  const health = finder.healthCheck(root)
  return { finder, git: health.ok && health.value.git.repositoryFound }
}

async function withIndex<T>(root: string, run: (entry: IndexEntry) => T | Promise<T>): Promise<T> {
  const slot = entries.get(root) ?? { ready: open(root), users: 0 }
  entries.delete(root)
  entries.set(root, slot)
  slot.users++
  let entry: IndexEntry | undefined
  try {
    entry = await slot.ready
    return await run(entry)
  } finally {
    slot.users--
    if (!entry && entries.get(root) === slot) entries.delete(root)
    if (entry && !slot.users && entries.get(root) !== slot) destroyEntry(entry)
    evictOverflow()
  }
}

function trimParentDirectories(path: string): string {
  return path.replace(/\/+$/, '')
}

export async function runNameJob(job: NameJob): Promise<NamePage> {
  return withIndex(job.root, (entry) => {
    if (job.directoriesOnly) {
      const found = entry.finder.directorySearch(job.query, { pageSize: job.limit })
      if (!found.ok) throw new Error(found.error)
      const hits = found.value.items
        .map((item) => trimParentDirectories(item.relativePath))
        .filter((path) => path.length > 0)
        .map((path) => ({ path, directory: true }))
      return { hits, totalMatched: found.value.totalMatched, totalFiles: found.value.totalDirs, git: entry.git }
    }
    const found = entry.finder.fileSearch(job.query, { pageSize: job.limit })
    if (!found.ok) throw new Error(found.error)
    const hits = found.value.items.map((item) => ({ path: item.relativePath, directory: false }))
    return { hits, totalMatched: found.value.totalMatched, totalFiles: found.value.totalFiles, git: entry.git }
  })
}

export async function runGrepJob(job: GrepJob): Promise<GrepPage> {
  return withIndex(job.root, async (entry) => {
    await entry.finder.waitForIndexReady(OPEN_TIMEOUT_MS)
    const found = entry.finder.grep(job.query, {
      mode: job.mode,
      smartCase: job.smartCase,
      maxFileSize: job.maxFileSize,
      pageSize: job.pageSize,
      maxMatchesPerFile: job.maxMatchesPerFile,
      timeBudgetMs: job.timeBudgetMs,
      enforceTimeBudget: true,
      cursor: job.cursor
    })
    if (!found.ok) throw new Error(found.error)
    const page = found.value
    return {
      lines: page.items.map((item) => ({ path: item.relativePath, line: item.lineNumber, text: item.lineContent })),
      filesSearched: page.totalFilesSearched,
      totalFiles: page.totalFiles,
      filteredFiles: page.filteredFileCount,
      nextCursor: page.nextCursor,
      ...(page.regexFallbackError ? { regexFallback: page.regexFallbackError } : {})
    }
  })
}

export function closeAllIndexes(): void {
  for (const slot of entries.values()) if (!slot.users) void slot.ready.then(destroyEntry)
  entries.clear()
}
