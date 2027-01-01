import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, type ReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join, posix, win32 } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileUrl } from '../shared/file-url'
import { DEFAULT_PERMISSION_MODE } from '../shared/approval'
import type { BackupProgress, BackupSummary, DamagedSessionRecords } from '../shared/data-backup'
import { hashBackupFile, inside, readDataBackup, type BackupProgressCallback } from './data-backup'
import { CREDENTIAL_BUNDLE_FILE, decryptCredentialBundle, importCredentialBundle } from './backup-credentials'
import { BINDINGS_PATH } from './backup-bindings'
import { rebaseDataRoot } from './data-rebase'
import { atomicWriteFile } from './atomic-write'
import { clearIncompleteMarker, writeIncompleteMarker } from './restore-incomplete'

function pathKey(value: string): string {
  const normalized = value.replace(/\\/g, '/')
  return /^(?:[a-z]:\/|\/\/|file:\/\/\/[a-z]:\/)/i.test(normalized) ? normalized.toLowerCase() : normalized
}

function sourceFile(root: string, parts: string[]): string {
  return (/^(?:[a-z]:[\\/]|\\\\)/i.test(root) ? win32 : posix).join(root, ...parts)
}

const PATH_FIELDS = new Set(['path', 'url', 'session', 'sessionFile', 'conversationFile', 'parentSession', 'chainId'])

function rebase(value: unknown, paths: Map<string, string>, key = ''): unknown {
  if (typeof value === 'string') {
    const next = PATH_FIELDS.has(key) ? paths.get(pathKey(value)) : undefined
    return next ? value.includes('/') && !value.includes('\\') ? next.replace(/\\/g, '/') : next : value
  }
  if (Array.isArray(value)) return value.map((item) => rebase(item, paths, key))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, rebase(item, paths, name)]))
}

async function* sessionLines(input: ReadStream): AsyncGenerator<string> {
  let parts: string[] = []
  let length = 0
  for await (const value of input) {
    const chunk = String(value)
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf('\n', start)
      const part = chunk.slice(start, end < 0 ? undefined : end)
      parts.push(part)
      length += Buffer.byteLength(part, 'utf8')
      if (length > 64 * 1024 * 1024) throw new Error('Session record exceeds 64 MiB restore limit')
      if (end < 0) break
      yield parts.join('')
      parts = []
      length = 0
      start = end + 1
    }
  }
  if (length) yield parts.join('')
}

const DAMAGED_LINES_LISTED = 20

async function rewriteSession(file: string, paths: Map<string, string>): Promise<number[]> {
  const input = createReadStream(file, { encoding: 'utf8' })
  const output = createWriteStream(`${file}.restore.tmp`, { flags: 'wx', mode: 0o600 })
  const damaged: number[] = []
  try {
    await pipeline(Readable.from((async function* () {
      let lineNumber = 0
      for await (const line of sessionLines(input)) {
        lineNumber += 1
        if (!line.trim()) {
          yield '\n'
          continue
        }
        let record: unknown
        try {
          record = JSON.parse(line)
        } catch {
          damaged.push(lineNumber)
          yield `${line}\n`
          continue
        }
        yield JSON.stringify(rebase(record, paths)) + '\n'
      }
    })()), output)
    await rename(`${file}.restore.tmp`, file)
    return damaged
  } finally {
    input.destroy()
    output.destroy()
  }
}

export interface RestoreHooks {
  started?: (path: string) => Promise<void>
  finished?: (path: string) => Promise<void>
  warn?: (message: string) => void
  mode?: 'preview' | 'apply'
  passphrase?: string
  writeVault?: (file: string, content: string) => Promise<void>
  onProgress?: BackupProgressCallback
}

export async function restoreDataBackup(backup: string, parent: string, protectedRoots: string[] = [], hooks: RestoreHooks = {}): Promise<BackupSummary> {
  const mode = hooks.mode ?? 'preview'
  const { summary, manifest } = await readDataBackup(backup, hooks.onProgress)
  const sources = manifest.version >= 2 ? manifest.sources : undefined
  const target = await realpath(parent)
  for (const root of [summary.path, ...protectedRoots]) {
    const actual = await realpath(root).catch(() => root)
    if (inside(actual, target)) throw new Error('Choose a restore folder outside the backup and active data')
  }

  // Pre-decrypt credential bundle before touching disk so wrong passphrase fails cleanly and fast
  const credEntry = manifest.files.find((entry) => entry.path === CREDENTIAL_BUNDLE_FILE)
  const decryptedCredentials = credEntry && hooks.passphrase
    ? await decryptCredentialBundle(await readFile(join(summary.path, CREDENTIAL_BUNDLE_FILE), 'utf8'), hooks.passphrase)
    : null

  const prefix = mode === 'apply' ? 'Inkstone-applied' : 'Inkstone-restored'
  const path = join(target, `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`)
  await mkdir(path, { mode: 0o700 })
  const startedAt = new Date().toISOString()
  const runHook = async (name: 'started' | 'finished'): Promise<void> => {
    try {
      await hooks[name]?.(path)
    } catch (error) {
      hooks.warn?.(`restore ${name} hook failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // Preview mode keeps legacy pi-agent/yan layout for existing preview launcher; apply mode produces canonical pi-agent/ + yan/ root layout
  const pi = join(path, 'pi-agent')
  const yan = mode === 'apply' ? join(path, 'yan') : join(pi, 'yan')
  const sessionsRoot = join(pi, 'sessions')

  const destForEntry = (entryPath: string): string => {
    const [top, ...parts] = entryPath.split('/')
    if (top === 'sessions') return join(sessionsRoot, ...parts)
    if (top === 'yan') return join(yan, ...parts)
    if (top === 'pi-agent') return join(pi, ...parts)
    return join(path, entryPath)
  }

  const paths = new Map<string, string>()
  const legacyDirs = new Map<string, string>()
  const damagedRecords: DamagedSessionRecords[] = []
  if (sources) {
    for (const entry of manifest.files.filter((item) => item.path.startsWith('sessions/'))) {
      const parts = entry.path.split('/').slice(1)
      const source = sourceFile(sources.sessions, parts)
      const dest = join(sessionsRoot, ...parts)
      legacyDirs.set(createHash('sha256').update(source).digest('hex').slice(0, 32), createHash('sha256').update(dest).digest('hex').slice(0, 32))
    }
    for (const entry of manifest.files) {
      if (entry.path === CREDENTIAL_BUNDLE_FILE) continue
      const [root, ...parts] = entry.path.split('/')
      const base = root === 'sessions' ? sources.sessions : root === 'yan' ? sources.yan : sources.piAgent
      if (!base) continue
      const source = sourceFile(base, parts)
      const rebasedParts = [...parts]
      if (root === 'yan' && rebasedParts[0] === 'artifacts') rebasedParts[1] = legacyDirs.get(rebasedParts[1]) ?? rebasedParts[1]
      const dest = root === 'sessions' ? join(sessionsRoot, ...rebasedParts) : root === 'yan' ? join(yan, ...rebasedParts) : join(pi, ...rebasedParts)
      paths.set(pathKey(source), dest)
      paths.set(pathKey(fileUrl(source)), fileUrl(dest))
    }
  }

  try {
    await writeIncompleteMarker(path, { source: summary.path, startedAt })
    await runHook('started')
    const copyEntries = manifest.files.filter((entry) => entry.path !== CREDENTIAL_BUNDLE_FILE)
    const totalBytes = copyEntries.reduce((sum, entry) => sum + entry.size, 0)
    let copiedBytes = 0
    let lastReport = 0
    const emitRestore = (phase: BackupProgress['phase'], done: number, total: number, bytesDone?: number, bytesTotal?: number, force = false): void => {
      if (!hooks.onProgress) return
      const now = Date.now()
      if (!force && now - lastReport < 120) return
      lastReport = now
      hooks.onProgress({ phase, done, total, ...(bytesDone !== undefined ? { bytesDone } : {}), ...(bytesTotal !== undefined ? { bytesTotal } : {}) })
    }
    emitRestore('copy', 0, copyEntries.length, 0, totalBytes, true)
    for (let i = 0; i < copyEntries.length; i++) {
      const entry = copyEntries[i]
      const source = join(summary.path, ...entry.path.split('/'))
      let current = summary.path
      for (const part of entry.path.split('/')) {
        current = join(current, part)
        if ((await lstat(current)).isSymbolicLink()) throw new Error('Backup contains a link')
      }
      const dest = destForEntry(entry.path)
      await mkdir(dirname(dest), { recursive: true, mode: 0o700 })
      await copyFile(source, dest, 1)
      if ((await stat(dest)).size !== entry.size || await hashBackupFile(dest) !== entry.sha256) throw new Error(`Backup changed during restore: ${entry.path}`)
      if (entry.path === BINDINGS_PATH) await writeFile(dest + '.initialized', '1\n', { flag: 'wx', mode: 0o600 })
      copiedBytes += entry.size
      emitRestore('copy', i + 1, copyEntries.length, copiedBytes, totalBytes, i + 1 === copyEntries.length)
    }
    emitRestore('rebase', 0, copyEntries.length, undefined, undefined, true)
    for (let i = 0; i < copyEntries.length; i++) {
      const entry = copyEntries[i]
      emitRestore('rebase', i + 1, copyEntries.length, undefined, undefined, i + 1 === copyEntries.length)
      const dest = destForEntry(entry.path)
      if (entry.path.startsWith('sessions/')) {
        const damaged = sources ? await rewriteSession(dest, paths) : []
        if (damaged.length) damagedRecords.push({ path: entry.path, lines: damaged.slice(0, DAMAGED_LINES_LISTED), total: damaged.length })
      } else if (entry.path === 'yan/desktop.json' || /^yan\/(session-(?:chains|layout)\.json|interaction-state\/[a-f0-9]{64}\.json)$/.test(entry.path)) {
        const raw = JSON.parse(await readFile(dest, 'utf8')) as unknown
        const next = rebase(raw, paths) as Record<string, unknown>
        if (!next || typeof next !== 'object' || Array.isArray(next)) throw new Error(`Invalid restored metadata: ${entry.path}`)
        if (entry.path === 'yan/desktop.json') {
          next.cwd = mode === 'apply' ? yan : join(path, 'workspace')
          next.permissionMode = DEFAULT_PERMISSION_MODE
          next.guardOutsideWrites = true
          next.guardAllowRoots = []
          next.remoteAccess = { enabled: false }
          if (mode === 'apply') {
            next.projects = []
            next.recentCwds = []
            next.projectNames = {}
            delete next.cloneDir
            delete next.piBin
          }
        }
        await writeFile(dest, JSON.stringify(next, null, 2), { mode: 0o600 })
        if (entry.path.startsWith('yan/interaction-state/') && typeof next.session === 'string') {
          const name = createHash('sha256').update(next.session).digest('hex') + '.json'
          const rebound = join(dirname(dest), name)
          if (rebound !== dest) {
            try { await lstat(rebound); throw new Error('Restored interaction state paths conflict') }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
            await rename(dest, rebound)
          }
        }
      }
    }
    for (const [legacy, rebound] of legacyDirs) {
      const old = join(yan, 'artifacts', legacy)
      const next = join(yan, 'artifacts', rebound)
      const exists = await lstat(old).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })
      if (exists && old !== next) {
        try { await lstat(next); throw new Error('Restored artifact paths conflict') }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
        await rename(old, next)
      }
    }

    await mkdir(sessionsRoot, { recursive: true })
    await mkdir(yan, { recursive: true })

    if (mode === 'apply' && sources) {
      await rebaseDataRoot({
        oldRoots: {
          sessions: [sources.sessions],
          yan: [sources.yan],
          ...(sources.piAgent ? { piAgent: [sources.piAgent] } : {})
        },
        newRoots: {
          sessions: sessionsRoot,
          yan,
          piAgent: pi
        },
        cleanMachinePaths: true
      })
    }

    if (decryptedCredentials) {
      await importCredentialBundle(decryptedCredentials, pi, yan, hooks.writeVault)
    }

    if (mode === 'preview') {
      for (const dir of ['electron', 'downloads', 'workspace']) await mkdir(join(path, dir), { recursive: true })
    }
    // 先在同目录临时文件写满刷盘再原子改名发布完成标记，之后才清未完成标记；若中途刷盘失败绝不在最终路径留下 restored.json
    await atomicWriteFile(
      join(path, 'restored.json'),
      JSON.stringify(
        {
          format: 'inkstone-restored',
          version: 1,
          mode,
          source: summary.path,
          restoredAt: new Date().toISOString(),
          legacyBackup: manifest.version === 1,
          ...(decryptedCredentials ? { credentialsRestored: true } : {}),
          ...(manifest.skipped?.length ? { skippedParts: manifest.skipped } : {}),
          ...(damagedRecords.length ? { damagedRecords } : {})
        },
        null,
        2
      ),
      { mode: 0o600, durable: true, strictReplace: true }
    )
    try {
      await clearIncompleteMarker(path)
    } catch (error) {
      hooks.warn?.(`restore clear incomplete marker failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    await runHook('finished')
    return { ...summary, path, ...(mode === 'apply' ? { applied: true } : {}), ...(damagedRecords.length ? { damagedRecords } : {}) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await writeIncompleteMarker(path, { source: summary.path, startedAt, error: message }).catch(() => undefined)
    throw new Error(`${message}\nIncomplete restore retained: ${path}`)
  }
}
