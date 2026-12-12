import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'

const APP_DIR = 'yan-desktop'
const PORTABLE_DIRS = ['inkstone-data', '砚数据']

const MARKERS = {
  'inkstone-root': ['pi-agent', 'yan', 'auto-backups', '.inkstone-migrated.json', 'sessions', 'settings.json'],
  'pi-agent': ['sessions', 'yan', 'settings.json', 'models.json', 'auth.json', 'trust.json', 'bin'],
  'yan-data': ['agent-profiles.json', 'artifacts', 'attachments', 'checkpoints', 'desktop.json', 'logs', 'sessions', 'skills'],
  'user-data': ['Preferences', 'Local State', 'Local Storage', 'Partitions', 'Cache', 'data-root.json'],
  'updater-cache': [],
  'managed-git': ['cmd', 'bin', 'install.json'],
  'portable-data': []
}

const norm = (value) => resolve(value).replace(/[\\/]+$/, '').toLowerCase()

function inside(root, path) {
  const rel = relative(resolve(root), resolve(path))
  return !!rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

function readPointerRoot(appData) {
  try {
    const file = join(appData, APP_DIR, 'data-root.json')
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof parsed?.root === 'string' && parsed.root.trim() && isAbsolute(parsed.root.trim())) {
      return resolve(parsed.root.trim())
    }
  } catch {
  }
  return undefined
}

function migrationBackupsFor(rootPath) {
  const parent = dirname(resolve(rootPath))
  const prefix = `${basename(resolve(rootPath))}.迁移前备份-`.toLowerCase()
  try {
    return readdirSync(parent)
      .filter((name) => name.toLowerCase().startsWith(prefix))
      .map((name) => join(parent, name))
      .filter((full) => {
        try {
          const info = lstatSync(full)
          return info.isDirectory() && !info.isSymbolicLink()
        } catch {
          return false
        }
      })
  } catch {
    return []
  }
}

export function purgeTargets(env = process.env) {
  const home = env.USERPROFILE?.trim() || homedir()
  const portable = env.PORTABLE_EXECUTABLE_DIR?.trim()
  if (portable) {
    const existing = PORTABLE_DIRS.map((name) => join(portable, name)).filter((dir) => existsSync(dir))
    const dirs = existing.length ? existing : [join(portable, PORTABLE_DIRS[0])]
    return dirs.map((path) => ({ kind: 'portable-data', path }))
  }
  const appData = env.APPDATA?.trim() || join(home, 'AppData', 'Roaming')
  const localAppData = env.LOCALAPPDATA?.trim() || join(home, 'AppData', 'Local')
  const programData = env.ProgramData?.trim()
  const explicitPi = env.YAN_PI_DIR?.trim()
  const explicitYan = env.YAN_DATA_DIR?.trim()

  const targets = []
  const seen = new Set()
  const add = (kind, path) => {
    const key = norm(path)
    if (seen.has(key)) return
    seen.add(key)
    targets.push({ kind, path })
  }

  if (explicitPi || explicitYan) {
    if (explicitPi) add('pi-agent', explicitPi)
    if (explicitYan && (!explicitPi || (norm(explicitYan) !== norm(explicitPi) && !inside(explicitPi, explicitYan)))) {
      add('yan-data', explicitYan)
    }
  } else {
    const defaultRoot = join(home, '.inkstone')
    const pointedRoot = readPointerRoot(appData)
    add('inkstone-root', defaultRoot)
    if (pointedRoot && norm(pointedRoot) !== norm(defaultRoot)) {
      add('inkstone-root', pointedRoot)
    }
    for (const rootPath of [defaultRoot, ...(pointedRoot ? [pointedRoot] : [])]) {
      for (const backup of migrationBackupsFor(rootPath)) add('inkstone-root', backup)
    }
  }

  add('user-data', env.YAN_USER_DATA?.trim() || join(appData, APP_DIR))
  add('updater-cache', join(localAppData, `${APP_DIR}-updater`))
  if (programData) {
    const managedGit = join(programData, 'Inkstone', 'tools', 'git')
    if (existsSync(managedGit)) add('managed-git', managedGit)
  }
  return targets
}

export function protectedRoots(env = process.env) {
  const home = env.USERPROFILE?.trim() || homedir()
  const roots = [
    home,
    env.APPDATA,
    env.LOCALAPPDATA,
    env.ProgramData,
    env.ProgramFiles,
    env['ProgramFiles(x86)'],
    env.SystemRoot,
    join(home, 'Desktop'),
    join(home, 'Documents'),
    join(home, 'Downloads')
  ]
  return roots.filter((root) => typeof root === 'string' && root.trim()).map((root) => resolve(root.trim()))
}

// A pi data marker proves the format, not ownership. Check both the configured and
// physical paths: either path may have a junction in an intermediate component.
function overlapsStandalonePi(target, env) {
  const home = env.USERPROFILE?.trim() || homedir()
  const roots = [join(home, '.pi', 'agent')]
  const custom = env.PI_CODING_AGENT_DIR?.trim()
  if (custom) roots.push(custom.startsWith('~/') || custom.startsWith('~\\') ? join(home, custom.slice(2)) : resolve(custom))
  const overlaps = (root) => norm(root) === norm(target) || inside(root, target) || inside(target, root)
  return roots.some((root) => {
    if (overlaps(root)) return true
    try {
      return overlaps(realpathSync.native(root))
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      throw error
    }
  })
}

export function unsafeReason(path, env = process.env) {
  const target = resolve(path)
  if (dirname(target) === target) return 'drive-root'
  for (const root of protectedRoots(env)) {
    if (norm(root) === norm(target)) return 'protected-path'
    if (inside(target, root)) return 'contains-protected-path'
  }
  if (overlapsStandalonePi(target, env)) return 'standalone-pi'
  return undefined
}

function looksLike(kind, path) {
  const markers = MARKERS[kind] ?? []
  if (!markers.length) return true
  try {
    return readdirSync(path).some((name) => markers.includes(name))
  } catch {
    return false
  }
}

function removeLink(path) {
  try {
    rmdirSync(path)
    return
  } catch {
  }
  try {
    unlinkSync(path)
  } catch {
  }
}

function removeOne(target, env, dryRun) {
  const path = resolve(target.path)
  let info
  try {
    info = lstatSync(path)
  } catch (error) {
    if (error && error.code === 'ENOENT') return { kind: target.kind, path, state: 'skipped', reason: 'missing' }
    return { kind: target.kind, path, state: 'failed', error: error instanceof Error ? error.message : String(error) }
  }
  try {
    const lexicalReason = unsafeReason(path, env)
    if (lexicalReason) return { kind: target.kind, path, state: 'skipped', reason: lexicalReason }
    const link = info.isSymbolicLink()
    if (link && !existsSync(path)) {
      if (!dryRun) removeLink(path)
      return { kind: target.kind, path, state: 'removed', reason: 'dangling-link' }
    }
    const real = realpathSync.native(path)
    const reason = real === path ? undefined : unsafeReason(real, env)
    if (reason) return { kind: target.kind, path, real, state: 'skipped', reason }
    if (!looksLike(target.kind, real)) return { kind: target.kind, path, real, state: 'skipped', reason: 'unexpected-content' }
    if (!dryRun) {
      rmSync(real, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 })
      if (link) removeLink(path)
    }
    return { kind: target.kind, path, real, state: 'removed' }
  } catch (error) {
    return { kind: target.kind, path, state: 'failed', error: error instanceof Error ? error.message : String(error) }
  }
}

export function purge(env = process.env, options = {}) {
  const dryRun = options.dryRun === true
  const removed = []
  const skipped = []
  const failed = []
  const targets = purgeTargets(env)
  for (const target of targets) {
    const result = removeOne(target, env, dryRun)
    if (result.state === 'removed') removed.push(result)
    else if (result.state === 'failed') failed.push(result)
    else skipped.push(result)
  }
  return { removed, skipped, failed }
}

function logPath(argv) {
  const arg = argv.find((item) => item.startsWith('--log='))
  return arg ? arg.slice('--log='.length) : ''
}

function isEntry() {
  const script = process.argv[1]
  if (!script) return false
  try {
    return pathToFileURL(resolve(script)).href.toLowerCase() === import.meta.url.toLowerCase()
  } catch {
    return false
  }
}

if (isEntry()) {
  let result
  try {
    result = purge(process.env, { dryRun: process.argv.slice(2).includes('--dry-run') })
  } catch (error) {
    result = { removed: [], skipped: [], failed: [{ kind: 'all', path: '', state: 'failed', error: error instanceof Error ? error.message : String(error) }] }
  }
  const lines = [
    ...result.removed.map((item) => `removed\t${item.kind}\t${item.path}`),
    ...result.skipped.map((item) => `skipped\t${item.kind}\t${item.path}\t${item.reason ?? ''}`),
    ...result.failed.map((item) => `failed\t${item.kind}\t${item.path}\t${item.error ?? ''}`)
  ]
  const file = logPath(process.argv.slice(2))
  if (file) {
    try {
      writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
    } catch {
    }
  }
  if (result.failed.length) process.exitCode = 1
}
