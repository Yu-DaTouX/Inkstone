import { randomUUID } from 'node:crypto'
import { copyFile, link, lstat, mkdir, readFile, readdir, rename, rmdir, stat, unlink, utimes } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { atomicWriteFile } from './atomic-write'

export interface MagpieSyncOptions {
  // Skip files whose filename or Pi session ID already exists in sibling
  // directories under dirname(out), preventing double-counting in Magpie.
  dedupeSiblings?: boolean
}

const LINK_FALLBACK_CODES = new Set(['EXDEV', 'EPERM', 'EACCES', 'ENOTSUP', 'EMLINK', 'EINVAL'])
const TMP_PREFIX = '.inkstone-magpie-tmp-'

function norm(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

// Magpie extracts Pi's session ID from the suffix after the first underscore
// and skips .jsonl files without an underscore.
export function magpieSessionFileName(sourceName: string): string {
  return sourceName.includes('_') ? sourceName : `inkstone_${sourceName}`
}

function magpieSessionId(fileName: string): string {
  if (!fileName.endsWith('.jsonl')) return ''
  const stem = fileName.slice(0, -'.jsonl'.length)
  const idx = stem.indexOf('_')
  return idx >= 0 ? stem.slice(idx + 1) : ''
}

async function entries(dir: string) {
  try { return await readdir(dir, { withFileTypes: true }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function safeUnlink(path: string): Promise<void> {
  try { await unlink(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function safeBigStat(path: string) {
  try { return await stat(path, { bigint: true }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function collectSiblingSessions(parent: string, selfDirName: string): Promise<{ names: Set<string>; ids: Set<string> }> {
  const names = new Set<string>()
  const ids = new Set<string>()
  const selfNorm = norm(selfDirName)
  for (const dirEntry of await entries(parent)) {
    if (!dirEntry.isDirectory() || norm(dirEntry.name) === selfNorm) continue
    for (const fileEntry of await entries(join(parent, dirEntry.name))) {
      if (!fileEntry.isFile() || !fileEntry.name.endsWith('.jsonl')) continue
      names.add(norm(fileEntry.name))
      const id = magpieSessionId(fileEntry.name)
      if (id) ids.add(norm(id))
    }
  }
  return { names, ids }
}

async function atomicCopy(src: string, target: string, mtime: Date): Promise<void> {
  const tmp = join(dirname(target), `${TMP_PREFIX}${randomUUID()}`)
  try {
    await copyFile(src, tmp)
    await utimes(tmp, mtime, mtime)
    await rename(tmp, target)
  } catch (error) {
    await safeUnlink(tmp).catch(() => {})
    throw error
  }
}

// Prefer NTFS/POSIX hardlinks (zero extra disk space and live updates when Pi
// appends turns); fall back to atomic incremental copy across volumes or when
// hardlinking is disallowed.
async function mirrorFile(src: string, target: string, mtime: Date): Promise<'linked' | 'copied'> {
  const tmp = join(dirname(target), `${TMP_PREFIX}${randomUUID()}`)
  try {
    await link(src, tmp)
    try {
      await rename(tmp, target)
      return 'linked'
    } catch {
      await safeUnlink(tmp).catch(() => {})
      await safeUnlink(target)
      await link(src, target)
      return 'linked'
    }
  } catch (error) {
    await safeUnlink(tmp).catch(() => {})
    const code = (error as NodeJS.ErrnoException | undefined)?.code ?? ''
    if (!LINK_FALLBACK_CODES.has(code)) throw error
    await atomicCopy(src, target, mtime)
    return 'copied'
  }
}

async function readIndex(out: string): Promise<Record<string, string> | null> {
  try {
    const value: unknown = JSON.parse(await readFile(join(out, 'index.json'), 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, string> : null
  } catch { return null }
}

// Undo a sync: drop only the files the index says we put there. Unlinking a
// hardlink leaves the original session untouched.
export async function removeMagpieUsage(out: string): Promise<void> {
  const listed = await readIndex(out)
  if (!listed || (await lstat(out)).isSymbolicLink()) return
  for (const name of Object.keys(listed)) {
    if (basename(name) === name && name.endsWith('.jsonl')) await safeUnlink(join(out, name))
  }
  await safeUnlink(join(out, 'index.json'))
  await rmdir(out).catch(() => {})
}

export async function syncMagpieUsage(roots: string[], out: string, options: MagpieSyncOptions = {}): Promise<void> {
  await mkdir(out, { recursive: true })
  if ((await lstat(out)).isSymbolicLink()) throw new Error('Unexpected Magpie cache link')

  const resolvedOut = norm(resolve(out))
  const parent = dirname(resolve(out))
  const resolvedParent = norm(parent)
  const siblings = options.dedupeSiblings ? await collectSiblingSessions(parent, basename(resolve(out))) : null

  const index = join(out, 'index.json')
  const previous = await readIndex(out)
  const next: Record<string, string> = {}
  const existingEntries = await entries(out)
  // Users may keep their own Pi sessions in this folder; only files we indexed are ours to delete.
  const stale = new Set<string>()
  for (const e of existingEntries) {
    if (!e.isFile()) continue
    if (e.name.startsWith(TMP_PREFIX)) {
      await safeUnlink(join(out, e.name)).catch(() => {})
    } else if (e.name.endsWith('.jsonl') && previous && Object.hasOwn(previous, e.name)) {
      stale.add(e.name)
    }
  }

  const seenNames = new Set<string>()
  const seenIds = new Set<string>()

  async function scan(dir: string, depth: number): Promise<void> {
    const resolvedDir = norm(resolve(dir))
    if (resolvedDir === resolvedOut) return
    if (siblings && resolvedDir === resolvedParent) return
    for (const e of await entries(dir)) {
      const path = join(dir, e.name)
      if (e.isDirectory() && depth > 0) {
        await scan(path, depth - 1)
        continue
      }
      if (!e.isFile() || !e.name.endsWith('.jsonl')) continue
      const targetName = magpieSessionFileName(e.name)
      const targetNorm = norm(targetName)
      const id = magpieSessionId(targetName)
      const idNorm = id ? norm(id) : ''
      if (seenNames.has(targetNorm) || (idNorm && seenIds.has(idNorm))) continue
      if (siblings && (siblings.names.has(norm(e.name)) || siblings.names.has(targetNorm) || (idNorm && siblings.ids.has(idNorm)))) continue

      const srcStat = await safeBigStat(path)
      if (!srcStat || !srcStat.isFile()) continue
      seenNames.add(targetNorm)
      if (idNorm) seenIds.add(idNorm)
      stale.delete(targetName)

      const target = join(out, targetName)
      const version = `${srcStat.size}/${srcStat.mtimeMs}`
      const dstStat = await safeBigStat(target)
      if (dstStat && dstStat.isFile()) {
        if (srcStat.ino !== 0n && dstStat.dev === srcStat.dev && dstStat.ino === srcStat.ino) {
          next[targetName] = 'link'
          continue
        }
        if (previous?.[targetName] === `copy:${version}` && dstStat.size === srcStat.size) {
          next[targetName] = `copy:${version}`
          continue
        }
      }

      try {
        const mode = await mirrorFile(path, target, new Date(Number(srcStat.mtimeMs)))
        next[targetName] = mode === 'linked' ? 'link' : `copy:${version}`
      } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') throw error
        if (previous && Object.hasOwn(previous, targetName)) stale.add(targetName)
      }
    }
  }

  try {
    for (const root of roots) await scan(root, 1)
  } catch (error) {
    // Keep already mirrored files on record so they can still be cleaned up later.
    await atomicWriteFile(index, JSON.stringify({ ...previous, ...next }), { mode: 0o600, strictReplace: true }).catch(() => {})
    throw error
  }
  for (const name of stale) await safeUnlink(join(out, name))
  const encoded = JSON.stringify(next)
  if (encoded !== JSON.stringify(previous)) await atomicWriteFile(index, encoded, { mode: 0o600, strictReplace: true })
}
