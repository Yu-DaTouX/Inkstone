import { readdir, readlink, realpath, stat } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join, resolve, basename, sep } from 'node:path'
import { homedir } from 'node:os'
import { isWithin, lexicalJoin, pathKey, statusForError } from './file-path-gate'
import type {
  DirEntry,
  DirEntryLink,
  DirListing,
  FileRequestContext
} from '../shared/ipc'

const OPAQUE = new Set(['node_modules', '.git', '.svn', '.hg'])

function isDotName(name: string): boolean {
  return name.startsWith('.') && name !== '.' && name !== '..'
}

const MAX_ENTRIES = 500

export { isWithin, pathKey, statusForError }

function nameSort(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' })
}

export function safeJoin(cwd: string, rel: string): string | null {
  return lexicalJoin(cwd, rel)
}

export function classifyLink(rootReal: string, containingReal: string, targetReal: string | null): DirEntryLink['state'] {
  if (!targetReal) return 'dangling'
  if (!isWithin(rootReal, targetReal)) return 'external'
  if (isWithin(targetReal, containingReal)) return 'cycle'
  return 'ok'
}

async function describeLink(rootReal: string, dirReal: string, name: string): Promise<{ link: DirEntryLink; dir: boolean }> {
  const abs = join(dirReal, name)
  const rawTarget = await readlink(abs).catch(() => '')
  const targetReal = await realpath(abs).catch(() => null)
  const state = classifyLink(rootReal, dirReal, targetReal)
  const targetIsDir = targetReal ? await stat(targetReal).then((s) => s.isDirectory(), () => false) : false
  const link: DirEntryLink = { state, ...(rawTarget ? { target: rawTarget } : {}), ...(targetReal ? { targetKind: targetIsDir ? 'dir' : 'file' } : {}) }
  return { link, dir: state === 'ok' && targetIsDir }
}

const HOME = homedir()
const HOME_LOWER = HOME.toLowerCase()

function displayPath(abs: string): string {
  if (process.platform === 'win32') {
    const lower = abs.toLowerCase()
    if (lower === HOME_LOWER) return '~'
    if (lower.startsWith(HOME_LOWER + sep)) return '~' + abs.slice(HOME.length).replace(/\\/g, '/')
    return abs.replace(/\\/g, '/')
  }
  if (abs === HOME) return '~'
  if (abs.startsWith(HOME + sep)) return '~' + abs.slice(HOME.length).replace(/\\/g, '/')
  return abs.replace(/\\/g, '/')
}

export async function listDir(
  cwd: string,
  rel = '',
  showHidden = false,
  request?: FileRequestContext
): Promise<DirListing> {
  const root = await realpath(cwd).catch(() => resolve(cwd))
  const abs = safeJoin(root, rel)
  const empty: DirListing = {
    path: rel ?? '',
    abs: '',
    entries: [],
    skipped: [],
    truncated: false,
    status: 'invalid',
    ...(request ? { request } : {})
  }
  if (!abs || !isWithin(root, abs)) return empty

  let realDir: string
  try {
    realDir = await realpath(abs)
  } catch (error) {
    const status = statusForError(error)
    return {
      ...empty,
      abs: displayPath(abs),
      status,
      error: status === 'permission' ? 'permission' : status === 'missing' ? 'missing' : 'error'
    }
  }
  if (!isWithin(root, realDir)) {
    return { ...empty, status: 'invalid', error: 'invalid' }
  }

  let dirents: Dirent[]
  try {
    dirents = await readdir(realDir, { withFileTypes: true })
  } catch (error) {
    const status = statusForError(error)
    return {
      ...empty,
      abs: displayPath(realDir),
      status,
      error: status === 'permission' ? 'permission' : status === 'missing' ? 'missing' : 'error'
    }
  }

  const skipped: string[] = []
  const dirs: { name: string; dir: true; link?: DirEntryLink }[] = []
  const files: { name: string; dir: false; link?: DirEntryLink }[] = []
  const linkNames = dirents.filter((d) => d.isSymbolicLink() && (showHidden || !isDotName(d.name))).map((d) => d.name)
  const links = new Map<string, { link: DirEntryLink; dir: boolean }>()
  for (let i = 0; i < linkNames.length; i += 32) {
    await Promise.all(linkNames.slice(i, i + 32).map(async (name) => links.set(name, await describeLink(root, realDir, name))))
  }
  for (const d of dirents) {
    if (d.isSymbolicLink()) {
      const described = links.get(d.name)
      if (!described || (!showHidden && described.dir && OPAQUE.has(d.name))) {
        skipped.push(d.name)
        continue
      }
      if (described.dir) dirs.push({ name: d.name, dir: true, link: described.link })
      else files.push({ name: d.name, dir: false, link: described.link })
      continue
    }
    const isDir = d.isDirectory()
    const opaque = isDir && OPAQUE.has(d.name)
    const dotted = isDotName(d.name)
    if (!showHidden && (opaque || dotted)) {
      skipped.push(d.name)
      continue
    }
    if (isDir) dirs.push({ name: d.name, dir: true })
    else files.push({ name: d.name, dir: false })
  }

  dirs.sort(nameSort)
  files.sort(nameSort)

  const all = [...dirs, ...files]
  const truncated = all.length > MAX_ENTRIES
  const kept = truncated ? all.slice(0, MAX_ENTRIES) : all

  const sizes = new Map<string, number>()
  const CHUNK = 64
  for (let i = 0; i < kept.length; i += CHUNK) {
    const slice = kept.slice(i, i + CHUNK).filter((e) => !e.dir && (!e.link || e.link.state === 'ok'))
    await Promise.all(
      slice.map(async (e) => {
        try {
          const st = await stat(join(realDir, e.name))
          sizes.set(e.name, st.size)
        } catch {
        }
      })
    )
  }

  const entries: DirEntry[] = kept.map((e) => {
    const size = e.dir ? undefined : sizes.get(e.name)
    return { name: e.name, dir: e.dir, ...(size !== undefined ? { size } : {}), ...(e.link ? { link: e.link } : {}) }
  })

  return {
    path: rel ?? '',
    abs: displayPath(realDir),
    entries,
    skipped: skipped.sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' })),
    truncated,
    status: entries.length ? 'ok' : 'empty',
    totalEntries: all.length,
    ...(request ? { request } : {}),
    ...(rel ? {} : { rootName: basename(realDir) || realDir })
  }
}
