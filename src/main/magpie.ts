import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { IS_PORTABLE, LEGACY_PI_AGENT_DIR, YAN_DIR, hasExplicitDataDirOverride } from './paths'
import { SESSIONS_DIR } from './sessions'
import { subagentSessionsRoot } from './usage-sources'
import { exportMagpieUsage } from './usage-stats-host'
import { removeMagpieUsage } from './magpie-usage'
import { getSettings, patchSettings } from './settings'
import type { MagpieResult } from '../shared/ipc'

const AUTO_SYNC_FIRST_MS = 5_000
const AUTO_SYNC_INTERVAL_MS = 60_000

let changing: Promise<unknown> = Promise.resolve()
let syncing: Promise<void> | undefined
let timers: NodeJS.Timeout[] = []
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

function magpieOutDir(): string {
  // Portable or explicit YAN_* override builds must never touch the user's real ~/.pi/agent.
  return useSharedPiSessionsDir() ? join(LEGACY_PI_AGENT_DIR, 'sessions', 'inkstone') : join(YAN_DIR, 'magpie-usage')
}

function syncMagpieSessions(): Promise<void> {
  return syncing ??= exportMagpieUsage([SESSIONS_DIR, subagentSessionsRoot()], magpieOutDir(), { dedupeSiblings: useSharedPiSessionsDir() })
    .finally(() => { syncing = undefined })
}

function stopAutoSync(): void {
  for (const timer of timers) clearTimeout(timer)
  timers = []
}

function startAutoSync(firstMs?: number): void {
  stopAutoSync()
  const run = () => {
    void syncMagpieSessions().catch(() => console.warn('Magpie session sync failed'))
  }
  if (firstMs !== undefined) timers.push(setTimeout(run, firstMs))
  timers.push(setInterval(run, AUTO_SYNC_INTERVAL_MS))
  for (const timer of timers) timer.unref?.()
}

// Changes run one at a time so a quick off/on cannot leave files behind.
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = changing.then(task, task)
  changing = run.catch(() => undefined)
  return run
}

export function resumeMagpieSync(): Promise<void> {
  return serialize(async () => {
    if ((await getSettings()).magpieSync === true && magpiePresent()) startAutoSync(AUTO_SYNC_FIRST_MS)
  })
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

async function turnOff(): Promise<void> {
  stopAutoSync()
  await patchSettings({ magpieSync: undefined })
  await syncing?.catch(() => undefined)
  await removeMagpieUsage(magpieOutDir())
}

async function turnOn(): Promise<MagpieResult> {
  const exe = magpieExePath()
  if (!exe || !existsSync(exe)) return 'missing'
  const shared = useSharedPiSessionsDir()
  // A Magpie we did not start cannot see the private folder used by portable builds.
  if (!shared && !portableActive && await running()) return 'running'

  // Saved before copying anything: if the app dies midway, the switch still shows on.
  await patchSettings({ magpieSync: true })
  await syncMagpieSessions()
  startAutoSync()
  if (portableActive) return 'active'
  if (await running()) return shared ? 'active' : 'running'
  const child = spawn(exe, [], {
    cwd: dirname(exe),
    env: buildMagpieEnv(shared ? {} : { PI_CODING_AGENT_SESSION_DIR: magpieOutDir() }),
    stdio: 'ignore',
    detached: true
  })
  if (!shared) child.once('exit', () => { portableActive = false })
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', resolve)
  })
  child.unref()
  if (!shared) portableActive = child.exitCode === null
  return 'started'
}

export function setMagpieSync(on: boolean): Promise<MagpieResult> {
  return serialize(async () => {
    if (!on) {
      await turnOff()
      return 'off'
    }
    const result = await turnOn().catch((): MagpieResult => 'failed')
    if (result !== 'started' && result !== 'active') await turnOff()
    return result
  })
}
