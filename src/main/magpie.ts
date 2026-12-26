import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { IS_PORTABLE, LEGACY_PI_AGENT_DIR, YAN_DIR, hasExplicitDataDirOverride } from './paths'
import { SESSIONS_DIR } from './sessions'
import { subagentSessionsRoot } from './usage-sources'
import { exportMagpieUsage } from './usage-stats-host'
import type { MagpieResult } from '../shared/ipc'

const AUTO_SYNC_FIRST_MS = 5_000
const AUTO_SYNC_INTERVAL_MS = 60_000

let starting: Promise<MagpieResult> | undefined
let syncing: Promise<void> | undefined
let autoSyncStarted = false
let portableActive = false

function magpieExePath(): string | null {
  const local = process.env.LOCALAPPDATA
  if (process.platform !== 'win32' || !local) return null
  return join(local, 'Programs', 'magpie', 'magpie.exe')
}

function magpiePresent(): boolean {
  const exe = magpieExePath()
  if (exe && existsSync(exe)) return true
  return existsSync(join(homedir(), '.config', 'magpie'))
}

function useSharedPiSessionsDir(): boolean {
  return !IS_PORTABLE && !hasExplicitDataDirOverride()
}

export function magpieSessionsDir(): string {
  return join(LEGACY_PI_AGENT_DIR, 'sessions', 'inkstone')
}

export function syncMagpieSessions(): Promise<void> {
  const roots = [SESSIONS_DIR, subagentSessionsRoot()]
  const run = useSharedPiSessionsDir()
    ? () => exportMagpieUsage(roots, magpieSessionsDir(), { dedupeSiblings: true })
    : () => exportMagpieUsage(roots, join(YAN_DIR, 'magpie-usage'))
  return syncing ??= run().finally(() => { syncing = undefined })
}

export function startMagpieAutoSync(): void {
  if (autoSyncStarted || !useSharedPiSessionsDir() || !magpiePresent()) return
  autoSyncStarted = true
  const run = () => {
    void syncMagpieSessions().catch(() => console.warn('Magpie session sync failed'))
  }
  const first = setTimeout(run, AUTO_SYNC_FIRST_MS)
  first.unref?.()
  const timer = setInterval(run, AUTO_SYNC_INTERVAL_MS)
  timer.unref?.()
}

async function running(): Promise<boolean> {
  const { stdout } = await promisify(execFile)(join(process.env.SystemRoot!, 'System32', 'tasklist.exe'),
    ['/FI', 'IMAGENAME eq magpie.exe', '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000 })
  return /^"magpie\.exe",/im.test(stdout)
}

function buildMagpieEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...extra }
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|USERNAME|HOME|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMDATA|PI_CODING_AGENT_DIR|DO_NOT_TRACK)$/i.test(key)) env[key] = value
  }
  return env
}

async function launch(): Promise<MagpieResult> {
  const exe = magpieExePath()
  if (!exe || !existsSync(exe)) return 'missing'

  if (useSharedPiSessionsDir()) {
    await syncMagpieSessions()
    startMagpieAutoSync()
    if (await running()) return 'active'
    const child = spawn(exe, [], { cwd: dirname(exe), env: buildMagpieEnv(), stdio: 'ignore', detached: true })
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('spawn', resolve)
    })
    child.unref()
    return 'started'
  }

  // Portable or explicit YAN_* override builds must never touch the user's real ~/.pi/agent.
  if (portableActive) return 'active'
  if (await running()) return 'running'
  const out = join(YAN_DIR, 'magpie-usage')
  await syncMagpieSessions()
  if (await running()) return 'running'
  const child = spawn(exe, [], { cwd: dirname(exe), env: buildMagpieEnv({ PI_CODING_AGENT_SESSION_DIR: out }), stdio: 'ignore', detached: true })
  let timer: NodeJS.Timeout
  const schedule = () => {
    if (portableActive && child.exitCode === null) timer = setTimeout(() => {
      void syncMagpieSessions().catch(() => console.warn('Magpie session sync failed')).finally(schedule)
    }, 30_000)
  }
  child.once('exit', () => { portableActive = false; clearTimeout(timer) })
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', resolve)
  })
  child.unref()
  portableActive = true
  schedule()
  return 'started'
}

export function launchMagpie(): Promise<MagpieResult> {
  return starting ??= launch().catch((): MagpieResult => 'failed').finally(() => { starting = undefined })
}
