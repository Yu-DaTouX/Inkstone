import { RESTORED_READONLY_ENV } from './restored-readonly'
import { RESTORE_INCOMPLETE_MARKER } from './restore-incomplete'
import { spawn } from 'node:child_process'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export function restoredDataEnvironment(root: string, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const keep = new Set(['path', 'systemroot', 'windir', 'comspec', 'pathext', 'temp', 'tmp', 'home', 'userprofile', 'appdata', 'localappdata', 'programdata', 'programfiles', 'programfiles(x86)', 'lang', 'lc_all', 'display', 'wayland_display', 'xdg_runtime_dir', 'dbus_session_bus_address'])
  const env = Object.fromEntries(Object.entries(source).filter(([key]) => keep.has(key.toLowerCase())))
  return {
    ...env,
    YAN_PI_DIR: join(root, 'pi-agent'),
    YAN_SESSIONS_DIR: join(root, 'pi-agent', 'sessions'),
    YAN_DATA_DIR: join(root, 'pi-agent', 'yan'),
    YAN_USER_DATA: join(root, 'electron'),
    YAN_DOWNLOADS_DIR: join(root, 'downloads'),
    [RESTORED_READONLY_ENV]: '1'
  }
}

export async function launchRestoredData(root: string, executable: string, appPath?: string): Promise<void> {
  for (const parts of [[], ['pi-agent'], ['pi-agent', 'sessions'], ['pi-agent', 'yan'], ['electron'], ['downloads']]) {
    const info = await lstat(join(root, ...parts))
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Restored data contains an invalid directory')
  }
  const markerPath = join(root, 'restored.json')
  const marker = await lstat(markerPath)
  if (!marker.isFile() || marker.isSymbolicLink()) throw new Error('Restored data is incomplete')
  try {
    const parsed = JSON.parse(await readFile(markerPath, 'utf8')) as { format?: unknown }
    if (parsed?.format !== 'inkstone-restored') throw new Error('invalid')
  } catch {
    throw new Error('Restored data is incomplete')
  }
  // 若恢复失败时在未完成标记里写入了明确 error（例如 restored.json flush 报错），拒绝启动
  const incompleteRaw = await readFile(join(root, RESTORE_INCOMPLETE_MARKER), 'utf8').catch(() => null)
  if (incompleteRaw !== null) {
    try {
      const incomplete = JSON.parse(incompleteRaw) as { format?: unknown; error?: unknown }
      if (incomplete?.format === 'inkstone-restore-incomplete' && typeof incomplete.error === 'string' && incomplete.error.length > 0) {
        throw new Error('Restored data is incomplete')
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'Restored data is incomplete') throw error
    }
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, appPath ? [appPath] : [], { cwd: root, env: restoredDataEnvironment(root), detached: true, stdio: 'ignore', windowsHide: false })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}
