import { existsSync, lstatSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { atomicWriteFileSync } from './atomic-write'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`
  const hit = process.argv.find((arg) => arg.startsWith(prefix))
  return hit ? hit.slice(prefix.length).trim() || undefined : undefined
}

function envOrArg(envName: string, argName: string): string | undefined {
  const current = process.env[envName]?.trim()
  if (current) return current
  const fallback = argValue(argName)
  if (fallback) process.env[envName] = fallback
  return fallback
}

export const PORTABLE_DATA_DIR_NAME = 'inkstone-data'
export const LEGACY_PORTABLE_DATA_DIR_NAME = '砚数据'
export const DATA_ROOT_POINTER_NAME = 'data-root.json'
export const LEGACY_MIGRATION_MARKER = '.inkstone-migrated.json'
export const LEGACY_MIGRATION_PROGRESS = '.inkstone-migrating.json'

export function resolvePortableDataDir(portableDir: string, exists: (path: string) => boolean = existsSync): string {
  const legacy = join(portableDir, LEGACY_PORTABLE_DATA_DIR_NAME)
  if (exists(legacy)) return legacy
  return join(portableDir, PORTABLE_DATA_DIR_NAME)
}

export function defaultInkstoneRoot(home = homedir()): string {
  return join(home, '.inkstone')
}

export function legacyPiAgentDir(home = homedir()): string {
  return join(home, '.pi', 'agent')
}

export function inkstoneControlDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.APPDATA?.trim() || join(homedir(), 'AppData', 'Roaming')
  return join(base, 'yan-desktop')
}

export function dataRootPointerFile(controlDir = inkstoneControlDir()): string {
  return join(controlDir, DATA_ROOT_POINTER_NAME)
}

export function readDataRootPointer(controlDir = inkstoneControlDir()): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(dataRootPointerFile(controlDir), 'utf8')) as { version?: unknown; root?: unknown }
    if ((parsed?.version === undefined || parsed.version === 1) && typeof parsed?.root === 'string' && !parsed.root.includes('\0') && isAbsolute(parsed.root.trim())) {
      return resolve(parsed.root.trim())
    }
    throw new TypeError(DATA_ROOT_POINTER_NAME)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export function writeDataRootPointer(root: string, controlDir = inkstoneControlDir()): void {
  const target = resolve(root)
  const file = dataRootPointerFile(controlDir)
  atomicWriteFileSync(file, `${JSON.stringify({ version: 1, root: target, updatedAt: Date.now() }, null, 2)}\n`, { durable: true })
}

export function clearDataRootPointer(controlDir = inkstoneControlDir()): void {
  rmSync(dataRootPointerFile(controlDir), { force: true })
}

export interface LegacyMigrationPlan {
  mode: 'default' | 'relocated'
  legacySource: string
  targetRoot: string
}

export function resolveLegacyMigrationTarget(
  legacyAgent = legacyPiAgentDir(),
  defaultRoot = defaultInkstoneRoot()
): LegacyMigrationPlan | null {
  try {
    const info = lstatSync(legacyAgent)
    if (info.isSymbolicLink()) {
      const realTarget = realpathSync.native(legacyAgent)
      const parent = dirname(realTarget)
      const name = basename(realTarget)
      const targetRoot = parent === realTarget ? defaultRoot : join(parent, `${name}-inkstone`)
      // After an interrupted rename, yan/ may exist only in the destination.
      if (!existsSync(join(realTarget, 'yan')) && !existsSync(join(targetRoot, LEGACY_MIGRATION_PROGRESS))) return null
      return { mode: 'relocated', legacySource: realTarget, targetRoot }
    }
    if (!info.isDirectory() || (!existsSync(join(legacyAgent, 'yan')) && !existsSync(join(defaultRoot, LEGACY_MIGRATION_PROGRESS)))) return null
    return { mode: 'default', legacySource: legacyAgent, targetRoot: defaultRoot }
  } catch {
    return null
  }
}

export const PORTABLE_EXECUTABLE_DIR = process.env.PORTABLE_EXECUTABLE_DIR?.trim() || undefined
export const PORTABLE_EXECUTABLE_FILE = process.env.PORTABLE_EXECUTABLE_FILE?.trim() || undefined
export const IS_PORTABLE = !!PORTABLE_EXECUTABLE_DIR || !!PORTABLE_EXECUTABLE_FILE

export const PORTABLE_DATA_DIR = PORTABLE_EXECUTABLE_DIR
  ? resolvePortableDataDir(PORTABLE_EXECUTABLE_DIR)
  : undefined

const PI_AGENT_OVERRIDE = envOrArg('YAN_PI_DIR', 'yan-pi-dir')
const YAN_DATA_OVERRIDE = envOrArg('YAN_DATA_DIR', 'yan-data-dir')
const SESSIONS_OVERRIDE = envOrArg('YAN_SESSIONS_DIR', 'yan-sessions-dir')

export function hasExplicitDataDirOverride(env: NodeJS.ProcessEnv = process.env, argv: readonly string[] = process.argv): boolean {
  return !!(
    env.YAN_PI_DIR?.trim() ||
    env.YAN_DATA_DIR?.trim() ||
    env.YAN_SESSIONS_DIR?.trim() ||
    argv.some((arg) => arg.startsWith('--yan-pi-dir=') || arg.startsWith('--yan-data-dir=') || arg.startsWith('--yan-sessions-dir='))
  )
}

export const DEFAULT_INKSTONE_ROOT = defaultInkstoneRoot()
export const LEGACY_PI_AGENT_DIR = legacyPiAgentDir()

export let dataRootPointerInvalid = false

function resolveInkstoneRoot(): string {
  if (PORTABLE_DATA_DIR) return PORTABLE_DATA_DIR
  if (PI_AGENT_OVERRIDE || YAN_DATA_OVERRIDE || SESSIONS_OVERRIDE) return DEFAULT_INKSTONE_ROOT
  try {
    const pointed = readDataRootPointer()
    if (pointed) return pointed
  } catch {
    // 启动对话框决定退出或重启前，不能把模块级路径绑定到默认目录。
    dataRootPointerInvalid = true
    return dataRootPointerFile()
  }
  // Only the migration marker counts: desktop.json can come from a start that opened an empty folder after a failed move.
  if (!existsSync(join(DEFAULT_INKSTONE_ROOT, LEGACY_MIGRATION_MARKER))) {
    const legacyPlan = resolveLegacyMigrationTarget(LEGACY_PI_AGENT_DIR, DEFAULT_INKSTONE_ROOT)
    if (legacyPlan?.mode === 'relocated') return legacyPlan.targetRoot
  }
  return DEFAULT_INKSTONE_ROOT
}

export const INKSTONE_ROOT = resolveInkstoneRoot()

export const PI_AGENT_DIR =
  PI_AGENT_OVERRIDE || join(INKSTONE_ROOT, 'pi-agent')

export const ELECTRON_USER_DATA_DIR =
  envOrArg('YAN_USER_DATA', 'yan-user-data') ||
  (PORTABLE_DATA_DIR ? join(PORTABLE_DATA_DIR, 'electron') : undefined)

export const ELECTRON_CRASH_DUMPS_DIR = PORTABLE_DATA_DIR
  ? join(PORTABLE_DATA_DIR, 'crash-dumps')
  : undefined

export const DOWNLOADS_DIR = envOrArg('YAN_DOWNLOADS_DIR', 'yan-downloads-dir') || undefined

export const DEFAULT_YAN_DIR = join(INKSTONE_ROOT, 'yan')

export const YAN_DIR =
  YAN_DATA_OVERRIDE ||
  (!PI_AGENT_OVERRIDE ? join(INKSTONE_ROOT, 'yan') : join(PI_AGENT_DIR, 'yan'))

export const AUTO_BACKUPS_DIR = join(
  YAN_DATA_OVERRIDE ? dirname(YAN_DIR) : PI_AGENT_OVERRIDE ? dirname(PI_AGENT_DIR) : INKSTONE_ROOT,
  'auto-backups'
)
