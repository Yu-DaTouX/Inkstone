import type { App } from 'electron'
import { win32 } from 'node:path'
import { pick } from '../shared/ui-lang'
import { isRestoredReadonly } from './restored-readonly'

const ENTRY_NAME = 'com.yudatoux.yan'

type LoginStartupApp = Pick<App, 'isPackaged' | 'getLoginItemSettings' | 'setLoginItemSettings'>

export function loginStartup(app: LoginStartupApp, open?: unknown, runtime: Pick<NodeJS.Process, 'platform' | 'execPath' | 'env'> = process): boolean | null {
  if (open !== undefined && typeof open !== 'boolean') throw new Error('Invalid login startup setting')
  if (runtime.platform !== 'win32' || !app.isPackaged || isRestoredReadonly(runtime.env)) return null
  if (runtime.env.PORTABLE_EXECUTABLE_DIR?.trim() || runtime.env.PORTABLE_EXECUTABLE_FILE?.trim()) return null

  const path = runtime.execPath
  if (!win32.isAbsolute(path)) return null

  const read = () => app.getLoginItemSettings({ path }).launchItems.find((entry) => entry.name === ENTRY_NAME && entry.scope === 'user')
  const current = read()
  if (open === undefined || (open ? current?.enabled : !current)) return current?.enabled === true

  app.setLoginItemSettings({ name: ENTRY_NAME, path, openAtLogin: open })
  const updated = read()
  if (open ? updated?.enabled !== true : updated) {
    throw new Error(pick('Windows 未能保存开机自启设置。', 'Windows did not save the startup setting.'))
  }
  return open
}
