import type { BrowserWindow } from 'electron'
import { app, dialog, session, shell } from 'electron'
import { isAbsolute } from 'node:path'
import type { IpcRegistrar } from './registrar'
import type { AgentController } from '../agent'
import { setSessionSpeed } from '../session-speed'
import type { RunnerRegistry } from '../runners'
import type { MainPush } from '../../shared/ipc'
import { isPreferenceChange, projectPreferences, type PreferenceChange } from '../../shared/remote-preferences'
import type { RemoteOperationResult } from '../remote-server'
import { pick } from '../../shared/ui-lang'
import { getSettings, patchSettings, updateSettings, validateRendererSettingsPatch } from '../settings'
import { readPiNativeSettings, readPiRuntimePrefs, writePiNativeSettings } from '../pi-runtime-prefs'
import { pinnedGuardStatus, pinnedRoutingStatus } from '../net/pinned-network'
import { cancelStorageMove, scheduleStorageMove, storageInfo, storageSize, syncFolderService, trashOldStorageCopy } from '../storage-move'
import { computerUseModeTightens, computerUseStopSync, refreshComputerUseEntry } from '../computer-use'
import { loginStartup } from '../login-startup'

type Settings = Awaited<ReturnType<typeof getSettings>>

export interface SettingsIpcDeps {
  win(): BrowserWindow | null
  runners(): RunnerRegistry | null
  ac(): AgentController | null
  starting(): Promise<{ ok: boolean; error?: string }> | null
  push(msg: MainPush): void
  isObject(value: unknown): value is Record<string, unknown>
  validateCwd(cwd: unknown): Promise<{ ok: true; cwd: string } | { ok: false; error: string }>
  normalizeCwdForIdentity(value: string): string
  reportMainError(kind: string, error: unknown): void
  refreshPackageProjectRoots(settings: Settings): void
  syncNativeThemeSource(theme: 'light' | 'dark', darkStyle?: 'gray' | 'oled', followSystem?: boolean): void
  syncWindowMaterial?(glass: Settings['windowGlass'], theme: 'light' | 'dark', darkStyle?: 'gray' | 'oled', followSystem?: boolean): void
  setTrayLanguage(lang: Settings['lang']): void
  refreshTrayMenu(): void
  setResponseDetail(detail: Settings['responseDetail']): void
  syncCompactionLines(): Promise<void>
  syncProviderConfig?(): Promise<void>
  syncKeepAwake(working: boolean): Promise<void>
  setBrowserZoom?(factor: number): void
  requestExit(options: { relaunch?: boolean; source?: string }): Promise<{ action: 'cancelled' | 'save-and-exit' | 'interrupt-exit' | 'already-exiting' }>
}

export function registerSettingsIpc(ipc: IpcRegistrar, deps: SettingsIpcDeps): (change?: PreferenceChange) => Promise<RemoteOperationResult> {
  const { handle } = ipc
  const {
    push, isObject, validateCwd, normalizeCwdForIdentity, reportMainError, refreshPackageProjectRoots, syncNativeThemeSource,
    refreshTrayMenu, syncCompactionLines, syncKeepAwake, requestExit
  } = deps

  handle('yan:piRuntimePrefs', async () => readPiRuntimePrefs())
  handle('yan:piNativeSettings', async () => readPiNativeSettings())
  handle('yan:setPiNativeSettings', async (patch: unknown) => writePiNativeSettings(patch))
  handle('yan:pinnedNetworkStatus', () => ({
    guard: pinnedGuardStatus(session.defaultSession),
    routing: pinnedRoutingStatus()
  }))
  handle('yan:loginStartup', (enabled) => loginStartup(app, enabled))
  // 砚没有自己的代理设置，网络跟随系统代理，所以「网络设置」打开系统的代理页
  handle('yan:openNetworkSettings', async () => {
    const page = process.platform === 'win32' ? 'ms-settings:network-proxy' : process.platform === 'darwin' ? 'x-apple.systempreferences:com.apple.Network-Settings.extension' : ''
    if (!page) return { ok: false }
    return shell.openExternal(page).then(() => ({ ok: true }), () => ({ ok: false }))
  })
  handle('yan:getSettings', async () => {
    const s = await getSettings()
    return { ...s, lang: s.lang, theme: s.theme }
  })
  handle('yan:removeGuardAllowRoot', async (path: unknown) => {
    if (typeof path !== 'string' || !path) throw new Error(pick('目录无效', 'Invalid folder'))
    const current = await getSettings()
    const roots = current.guardAllowRoots ?? []
    const next = roots.filter((root) => root !== path)
    if (next.length === roots.length) return current
    return patchSettings({ guardAllowRoots: next })
  })
  const conflict = new Error('settings_changed')
  const applySettings = async (rawPatch: unknown, remote?: PreferenceChange): Promise<Settings> => {
    const patch = validateRendererSettingsPatch(rawPatch)
    if ('sessionSpeeds' in patch) {
      const entries = isObject(patch.sessionSpeeds) ? Object.entries(patch.sessionSpeeds) : []
      const [id, mode] = entries[0] ?? []
      if (Object.keys(patch).length !== 1 || entries.length !== 1 || !id || (typeof mode !== 'boolean' && mode !== 'ultrafast')) {
        throw new Error(pick('会话速度设置无效', 'Invalid session speed setting'))
      }
      const agent = deps.runners()?.agents().find((item) => item.getState()?.sessionId === id)
      return setSessionSpeed(id, mode, agent)
    }
    let before = await getSettings()
    if ('cwd' in patch) {
      const checked = await validateCwd(patch.cwd)
      if (!checked.ok) throw new Error(checked.error)
      patch.cwd = checked.cwd
    }
    if ('projects' in patch) {
      if (!Array.isArray(patch.projects)) throw new Error(pick('项目列表格式无效', 'Invalid project list'))
      const ids = new Set<string>()
      for (const project of patch.projects) {
        if (!isObject(project) || typeof project.id !== 'string' || !project.id || typeof project.cwd !== 'string' || !isAbsolute(project.cwd) || ids.has(project.id)) throw new Error(pick('项目标识或目录格式无效', 'Invalid project id or folder'))
        ids.add(project.id)
        const previous = before.projects.find((item) => item.id === project.id)
        if (previous && normalizeCwdForIdentity(previous.cwd) !== normalizeCwdForIdentity(project.cwd)) throw new Error(pick('不能将已有项目标识重新绑定到其他目录', 'Cannot rebind an existing project id to another folder'))
        if (!previous) {
          const checked = await validateCwd(project.cwd)
          if (!checked.ok) throw new Error(checked.error)
          project.cwd = checked.cwd
        }
      }
    }
    let next: Awaited<ReturnType<typeof patchSettings>>
    try {
      next = await updateSettings((current) => {
        if (remote && projectPreferences(current)[remote.key] !== remote.expected) throw conflict
        before = current
        for (const project of patch.projects ?? []) {
          const previous = current.projects.find((item) => item.id === project.id)
          if (previous && normalizeCwdForIdentity(previous.cwd) !== normalizeCwdForIdentity(project.cwd)) {
            throw new Error(pick('项目文件夹已变化，请刷新后重试', 'Project folder changed; refresh and retry'))
          }
        }
        // Each editor sends only its own slot; never restore stale entries from another window.
        if ('codexBadges' in patch) patch.codexBadges = { ...current.codexBadges, ...patch.codexBadges }
        return patch as never
      })
    } catch (e) {
      if (e !== conflict) reportMainError('设置', e)
      throw e
    }
    if ('codexBadges' in patch) push({ ch: 'codex-badges-changed', payload: null })
    refreshPackageProjectRoots(next)
    if (next.permissionMode !== before.permissionMode) {
      const tightened = computerUseModeTightens(before.permissionMode, next.permissionMode)
      const stopComputer = (): Promise<void> | undefined => deps.runners()?.reloadMcpServers(computerUseStopSync('tightened'))
      if (tightened) void Promise.resolve(stopComputer()).catch((error) => reportMainError(pick('电脑操作', 'Computer use'), error))
      void refreshComputerUseEntry(next.permissionMode)
        .then(
          (changed) => (tightened ? stopComputer() : changed ? deps.runners()?.reloadMcpServers() : undefined),
          (error) => {
            reportMainError(pick('电脑操作', 'Computer use'), error)
            return tightened ? stopComputer() : undefined
          }
        )
        .catch((error) => reportMainError(pick('电脑操作', 'Computer use'), error))
    }
    if ('windowGlass' in patch && next.windowGlass !== before.windowGlass) {
      deps.syncWindowMaterial?.(next.windowGlass, next.theme, next.darkStyle, next.themeFollowSystem)
    } else if ((typeof patch.theme === 'string' && patch.theme !== before.theme) || ('darkStyle' in patch && next.darkStyle !== before.darkStyle) || next.themeFollowSystem !== before.themeFollowSystem) {
      syncNativeThemeSource(next.theme, next.darkStyle, next.themeFollowSystem)
    }
    if (typeof patch.lang === 'string' && patch.lang !== before.lang) {
      deps.setTrayLanguage(next.lang)
      refreshTrayMenu()
      push({
        ch: 'log',
        payload: {
          text: `[语言] 已切换为 ${next.lang}；下一轮开始，推理与回复都跟随新语言（不重建实例、不中断会话）。`
        }
      })
    }
    if (patch.responseDetail !== undefined) deps.setResponseDetail(next.responseDetail)
    if ('autoCompactTokens' in patch) void syncCompactionLines()
    if ('thinkingDisplay' in patch || 'nativeWebSearch' in patch) void deps.syncProviderConfig?.()
    if ('browserZoom' in patch) deps.setBrowserZoom?.(next.browserZoom ?? 1)
    if ('keepAwakeWhileWorking' in patch || 'keepAwakeOnBattery' in patch) void syncKeepAwake((deps.runners()?.statuses() ?? []).some((r) => r.running))
    return next
  }
  handle('yan:patchSettings', (rawPatch: unknown) => applySettings(rawPatch))
  handle('yan:storage:info', async () => {
    const { oldCopy, ...info } = storageInfo()
    return { ...info, bytes: await storageSize(info.realDir), ...(oldCopy ? { oldCopy: { path: oldCopy, bytes: await storageSize(oldCopy) } } : {}) }
  })
  handle('yan:storage:trashOldCopy', (path: string) => trashOldStorageCopy(String(path ?? ''), (target) => shell.trashItem(target)))
  handle('yan:storage:pick', async () => {
    if (!deps.win()) return null
    const r = await dialog.showOpenDialog(deps.win()!, { title: pick('选择新的数据位置（建议非系统盘上的空文件夹）', 'Choose new data location (an empty folder off the system drive)'), properties: ['openDirectory', 'createDirectory'] })
    const picked = r.canceled ? null : r.filePaths[0] ?? null
    const service = picked ? syncFolderService(picked) : null
    if (!picked || !service) return picked
    const answer = await dialog.showMessageBox(deps.win()!, {
      type: 'warning',
      title: pick('这是同步盘文件夹', 'This is a synced folder'),
      message: pick(`选中的文件夹由 ${service} 同步`, `The selected folder is synced by ${service}`),
      detail: pick('数据目录里有模型 API Key 与登录凭证（auth.json），放在同步盘会被上传到云端或其他设备。建议换一个不同步的文件夹。', 'The data folder holds model API keys and login credentials (auth.json); on a synced drive they would be uploaded to the cloud or other devices. Choose a folder that is not synced.'),
      buttons: [pick('重新选择', 'Choose again'), pick('仍然使用', 'Use anyway')],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    return answer.response === 1 ? picked : null
  })
  handle('yan:storage:schedule', async (target: string, relaunch?: boolean) => {
    const r = await scheduleStorageMove(String(target ?? ''))
    if (!r.ok || !relaunch) return r
    const exit = await requestExit({ relaunch: true, source: 'storage-relaunch' })
    if (exit.action === 'cancelled') {
      cancelStorageMove()
      return { ok: false, error: pick('仍有会话在运行，已取消迁移', 'Sessions are still running; move canceled') }
    }
    return r
  })
  handle('yan:storage:cancel', async () => {
    cancelStorageMove()
  })
  handle('yan:setCwd', async (cwd: string) => {
    const cwdResult = await validateCwd(cwd)
    if (!cwdResult.ok) return cwdResult
    await patchSettings({ cwd: cwdResult.cwd })
    if (deps.starting()) await deps.starting()
    return { ok: true, cwd: cwdResult.cwd }
  })

  return async change => {
    if (change === undefined) return { ok: true, data: projectPreferences(await getSettings()) }
    if (!isPreferenceChange(change)) return { ok: false, status: 400, error: pick('无效设置', 'Invalid setting') }
    try {
      const next = await applySettings({ [change.key]: change.value }, change)
      const data = projectPreferences(next)
      push({ ch: 'remote-preferences', payload: data })
      return { ok: true, data }
    } catch (error) {
      if (error === conflict) return { ok: false, status: 409, code: 'settings_changed', error: pick('电脑端设置已变化，请刷新后重试', 'Settings changed. Refresh and retry.') }
      return { ok: false, status: 500, error: pick('电脑端未能保存设置', 'Could not save preferences on the computer') }
    }
  }
}
