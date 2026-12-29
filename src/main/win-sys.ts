import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface WinSysProcessRow {
  pid: number
  ppid: number
  created: number
  name?: string
  commandLine?: string
}

export interface WinSysTcpListener {
  host: string
  port: number
  pid: number
}

export interface WinSysWalkFile {
  key: string
  size: number
  mtimeMs: number
  hash?: string
  content?: string
}

export interface WinSysWalkResult {
  truncated: boolean
  unreadable: boolean
  unreadableDirs: number
  files: WinSysWalkFile[]
}

export interface WinSysAddon {
  listProcesses(includeCommandLine: boolean, maxCommandLineChars?: number): WinSysProcessRow[]
  listTcpListeners(): WinSysTcpListener[]
  walkSnapshot?(root: string, includeContent?: boolean): WinSysWalkResult
  walkSnapshotAsync?(root: string, includeContent?: boolean): Promise<WinSysWalkResult>
}

function resolveModuleDir(): string {
  try {
    if (typeof import.meta?.url === 'string' && import.meta.url) {
      return dirname(fileURLToPath(import.meta.url))
    }
  } catch {
  }
  if (typeof __dirname === 'string' && __dirname) return __dirname
  return process.cwd()
}

function resolveRequire(): NodeRequire {
  if (typeof import.meta?.url === 'string' && import.meta.url) {
    return createRequire(import.meta.url)
  }
  if (typeof require === 'function') return require
  return createRequire(join(process.cwd(), 'package.json'))
}

let loaded: WinSysAddon | null | undefined

export function winSysAddonCandidates(
  resourcesPath: string | undefined = process.resourcesPath,
  moduleDir = resolveModuleDir(),
  cwd = process.cwd()
): string[] {
  return [
    resourcesPath ? join(resourcesPath, 'win-sys', 'win-sys.node') : '',
    join(moduleDir, '..', '..', 'resources', 'win-sys', 'win-sys.node'),
    join(cwd, 'resources', 'win-sys', 'win-sys.node')
  ].filter(Boolean)
}

export function loadWinSysAddon(): WinSysAddon | null {
  if (process.platform !== 'win32' || process.env.YAN_DISABLE_WIN_SYS === '1') return null
  if (loaded !== undefined) return loaded
  const req = resolveRequire()
  for (const candidate of winSysAddonCandidates()) {
    if (!existsSync(candidate)) continue
    try {
      const mod = req(candidate) as Partial<WinSysAddon>
      if (typeof mod.listProcesses === 'function' && typeof mod.listTcpListeners === 'function') {
        loaded = mod as WinSysAddon
        return loaded
      }
    } catch {
    }
  }
  loaded = null
  return null
}
