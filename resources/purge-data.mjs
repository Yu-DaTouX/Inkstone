import { existsSync, lstatSync, readdirSync, realpathSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'

const APP_DIR = 'yan-desktop'
const PORTABLE_DIR = '砚数据'

const MARKERS = {
  'pi-agent': ['sessions', 'yan', 'settings.json', 'models.json', 'auth.json', 'trust.json', 'bin'],
  'yan-data': ['agent-profiles.json', 'artifacts', 'attachments', 'checkpoints', 'logs', 'sessions', 'skills'],
  'user-data': ['Preferences', 'Local State', 'Local Storage', 'Partitions', 'Cache'],
  'updater-cache': [],
  'portable-data': []
}

const norm = (value) => resolve(value).replace(/[\\/]+$/, '').toLowerCase()

function inside(root, path) {
  const rel = relative(resolve(root), resolve(path))
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
}

export function purgeTargets(env = process.env) {
  const home = env.USERPROFILE?.trim() || homedir()
  const portable = env.PORTABLE_EXECUTABLE_DIR?.trim()
  if (portable) return [{ kind: 'portable-data', path: join(portable, PORTABLE_DIR) }]
  const appData = env.APPDATA?.trim() || join(home, 'AppData', 'Roaming')
  const localAppData = env.LOCALAPPDATA?.trim() || join(home, 'AppData', 'Local')
  const piDir = env.YAN_PI_DIR?.trim() || join(home, '.pi', 'agent')
  const yanDir = env.YAN_DATA_DIR?.trim() || join(piDir, 'yan')
  const targets = [
    { kind: 'pi-agent', path: piDir },
    { kind: 'user-data', path: env.YAN_USER_DATA?.trim() || join(appData, APP_DIR) },
    { kind: 'updater-cache', path: join(localAppData, `${APP_DIR}-updater`) }
  ]
  if (norm(yanDir) !== norm(piDir) && !inside(piDir, yanDir)) targets.push({ kind: 'yan-data', path: yanDir })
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

export function unsafeReason(path, env = process.env) {
  const target = resolve(path)
  if (dirname(target) === target) return 'drive-root'
  for (const root of protectedRoots(env)) {
    if (norm(root) === norm(target)) return 'protected-path'
    if (inside(target, root)) return 'contains-protected-path'
  }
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
  if (!existsSync(path)) return { kind: target.kind, path, state: 'skipped', reason: 'missing' }
  try {
    const link = lstatSync(path).isSymbolicLink()
    const real = link ? realpathSync.native(path) : path
    const reason = unsafeReason(real, env)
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
  const home = env.USERPROFILE?.trim() || homedir()
  const pi = targets.find((target) => target.kind === 'pi-agent')
  if (!dryRun && pi && removed.some((item) => item.kind === 'pi-agent') && norm(pi.path) === norm(join(home, '.pi', 'agent'))) {
    try {
      rmdirSync(join(home, '.pi'))
    } catch {
    }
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
