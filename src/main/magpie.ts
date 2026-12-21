import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { YAN_DIR } from './paths'
import { SESSIONS_DIR } from './sessions'
import { subagentSessionsRoot } from './usage-sources'
import { exportMagpieUsage } from './usage-stats-host'
import type { MagpieResult } from '../shared/ipc'

let starting: Promise<MagpieResult> | undefined
let active = false

async function running(): Promise<boolean> {
  const { stdout } = await promisify(execFile)(join(process.env.SystemRoot!, 'System32', 'tasklist.exe'),
    ['/FI', 'IMAGENAME eq magpie.exe', '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000 })
  return /^"magpie\.exe",/im.test(stdout)
}

async function launch(): Promise<MagpieResult> {
  if (active) return 'active'
  const local = process.env.LOCALAPPDATA
  if (process.platform !== 'win32' || !local) return 'missing'
  const exe = join(local, 'Programs', 'magpie', 'magpie.exe')
  if (!existsSync(exe)) return 'missing'
  if (await running()) return 'running'
  const out = join(YAN_DIR, 'magpie-usage')
  const sync = () => exportMagpieUsage([SESSIONS_DIR, subagentSessionsRoot()], out)
  await sync()
  if (await running()) return 'running'
  const env: NodeJS.ProcessEnv = { PI_CODING_AGENT_SESSION_DIR: out }
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|USERNAME|HOME|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMDATA|PI_CODING_AGENT_DIR|DO_NOT_TRACK)$/i.test(key)) env[key] = value
  }
  const child = spawn(exe, [], { cwd: dirname(exe), env, stdio: 'ignore', detached: true })
  let timer: NodeJS.Timeout
  const schedule = () => {
    if (active && child.exitCode === null) timer = setTimeout(() => {
      void sync().catch(() => console.warn('Magpie usage refresh failed')).finally(schedule)
    }, 30_000)
  }
  child.once('exit', () => { active = false; clearTimeout(timer) })
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', resolve)
  })
  child.unref()
  active = true
  schedule()
  return 'started'
}

export function launchMagpie(): Promise<MagpieResult> {
  return starting ??= launch().catch((): MagpieResult => 'failed').finally(() => { starting = undefined })
}
