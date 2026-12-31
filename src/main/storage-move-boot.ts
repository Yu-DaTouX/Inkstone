import { app, BrowserWindow, dialog, nativeTheme } from 'electron'
import { escapeHtml } from '../shared/escape'
import { resolve } from 'node:path'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { backupCorruptFileSync } from './persisted-document'
import { AUTO_BACKUPS_DIR, DEFAULT_INKSTONE_ROOT, ELECTRON_USER_DATA_DIR, INKSTONE_ROOT, PI_AGENT_DIR, YAN_DIR, clearDataRootPointer, dataRootPointerFile, dataRootPointerInvalid, readDataRootPointer } from './paths'
import { applyPendingCoreRestore } from './core-restore'
import { estimateLegacyPiMigration, legacyMigrationResumeChoice, pendingLegacyPiMigration, runLegacyPiMigration, topUpLegacyPiFiles, type LegacyMigrationChoice, type LegacyMigrationResult } from './legacy-pi-migration'
import type { LegacyMigrationPlan } from './paths'
import { assertStorageStartupSafe, hasPendingStorageMove, runPendingStorageMove, storageMovable, type StorageMoveProgress } from './storage-move'
import { appLog, appLogDir, appLogNote, errorDetail } from './app-log'

type MoveText = typeof ZH

const ZH = {
  title: '正在迁移数据',
  hint: '正在把数据复制到新位置，完成后会自动打开砚。请不要关机或结束进程。',
  scan: '正在统计文件…',
  copy: (files: string, totalFiles: string, bytes: string, totalBytes: string): string => `已复制 ${files} / ${totalFiles} 个文件 · ${bytes} / ${totalBytes}`,
  verify: '正在核对复制结果…',
  cleanup: '正在完成切换（保留旧数据）…',
  failed: '数据迁移没有完成',
  leftover: (path: string): string => `数据完整保存在：${path}`
}

const EN: MoveText = {
  title: 'Moving data',
  hint: 'Copying your data to the new location. Inkstone opens automatically when done. Do not shut down or end the process.',
  scan: 'Counting files…',
  copy: (files, totalFiles, bytes, totalBytes) => `Copied ${files} / ${totalFiles} files · ${bytes} / ${totalBytes}`,
  verify: 'Verifying the copy…',
  cleanup: 'Finishing the switch and keeping the backup…',
  failed: 'Data move did not complete',
  leftover: (path) => `Your data is intact at: ${path}`
}

const ZH_MOVE: MoveText = {
  ...ZH,
  hint: '正在把数据移到新位置，完成后会自动打开砚。请不要关机或结束进程。',
  cleanup: '正在完成切换…'
}

const EN_MOVE: MoveText = {
  ...EN,
  hint: 'Moving your data to the new location. Inkstone opens automatically when done. Do not shut down or end the process.',
  cleanup: 'Finishing the switch…'
}

const isZh = (): boolean => app.getLocale().toLowerCase().startsWith('zh')

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes < 1024 ** 2) return `${Math.ceil(bytes / 1024)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

function progressView(text: MoveText, progress: StorageMoveProgress): { percent: number; detail: string } {
  if (progress.phase === 'scan') return { percent: 0, detail: text.scan }
  if (progress.phase === 'verify') return { percent: 100, detail: text.verify }
  if (progress.phase === 'cleanup') return { percent: 100, detail: text.cleanup }
  const percent = progress.totalBytes > 0 ? Math.min(100, (progress.bytes / progress.totalBytes) * 100) : 0
  return {
    percent,
    detail: text.copy(
      progress.files.toLocaleString(),
      progress.totalFiles.toLocaleString(),
      formatBytes(progress.bytes),
      formatBytes(progress.totalBytes)
    )
  }
}

function progressPage(text: MoveText, dark: boolean): string {
  const bg = dark ? '#0f0f0f' : '#fafafa'
  const fg = dark ? '#e8e6e1' : '#1f1e1c'
  const track = dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.10)'
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(text.title)}</title><style>
body{margin:0;height:100vh;box-sizing:border-box;padding:0 28px;display:flex;flex-direction:column;justify-content:center;background:${bg};color:${fg};font:13px/1.55 "Segoe UI","Microsoft YaHei UI",system-ui,sans-serif;-webkit-app-region:drag;user-select:none;cursor:default}
h1{margin:0 0 4px;font-size:15px;font-weight:600}
p{margin:0;opacity:.7}
.bar{height:4px;margin:16px 0 8px;border-radius:2px;background:${track};overflow:hidden}
.fill{height:100%;width:0;background:${fg};transition:width .2s ease-out}
#detail{font-variant-numeric:tabular-nums;opacity:.85}
</style></head><body><h1>${escapeHtml(text.title)}</h1><p>${escapeHtml(text.hint)}</p><div class="bar"><div class="fill" id="fill"></div></div><p id="detail">${escapeHtml(text.scan)}</p>
<script>window.update=function(v){document.getElementById('fill').style.width=v.percent+'%';document.getElementById('detail').textContent=v.detail}</script></body></html>`
}

function closeWhenAppWindowShows(window: BrowserWindow): void {
  const close = (): void => {
    clearTimeout(timer)
    app.off('browser-window-created', watch)
    if (!window.isDestroyed()) window.destroy()
  }
  const watch = (_event: Electron.Event, next: BrowserWindow): void => {
    if (next !== window) next.once('show', close)
  }
  const timer = setTimeout(close, 20_000)
  app.on('browser-window-created', watch)
}

type BootTaskResult = { ok: boolean; error?: string; leftover?: string; to?: string }

async function runBootTaskWithProgressWindow<T extends BootTaskResult>(
  task: (onProgress: (progress: StorageMoveProgress) => void) => Promise<T | undefined>,
  moving = false,
  reportFailure = true
): Promise<T | undefined> {
  const text = isZh() ? (moving ? ZH_MOVE : ZH) : moving ? EN_MOVE : EN
  const dark = nativeTheme.shouldUseDarkColors
  let finished = false
  const window = new BrowserWindow({
    width: 440,
    height: 168,
    resizable: false,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    roundedCorners: true,
    show: false,
    title: text.title,
    backgroundColor: dark ? '#0f0f0f' : '#fafafa',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
  })
  window.on('close', (event) => {
    if (!finished) event.preventDefault()
  })
  window.once('ready-to-show', () => window.show())
  const focus = (): void => {
    if (window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
  app.on('second-instance', focus)
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(progressPage(text, dark))}`).catch(() => {})

  let lastSent = 0
  let lastPhase = ''
  const onProgress = (progress: StorageMoveProgress): void => {
    const now = Date.now()
    if (progress.phase === lastPhase && now - lastSent < 150) return
    lastSent = now
    lastPhase = progress.phase
    if (window.isDestroyed() || window.webContents.isLoading()) return
    void window.webContents.executeJavaScript(`window.update&&window.update(${JSON.stringify(progressView(text, progress))})`).catch(() => {})
  }

  let result: T | undefined
  try {
    result = await task(onProgress)
  } catch (error) {
    appLog('error', 'migration', `boot task threw\n${errorDetail(error)}`)
    throw error
  } finally {
    finished = true
    app.off('second-instance', focus)
  }
  if (result?.ok && result.to && resolve(result.to).toLowerCase() !== resolve(INKSTONE_ROOT).toLowerCase()) {
    if (typeof app.relaunch === 'function' && typeof app.exit === 'function') {
      app.relaunch()
      app.exit(0)
      return result
    }
  }
  if (result && !result.ok && !reportFailure) {
    if (!window.isDestroyed()) window.destroy()
    return result
  }
  if (result && !result.ok && !window.isDestroyed()) {
    // A relaunched process may not own the foreground, so the failure box would open behind other apps while startup waits on it.
    window.setAlwaysOnTop(true)
    window.show()
    window.focus()
    window.flashFrame(true)
    await dialog.showMessageBox(window, {
      type: 'warning',
      title: text.failed,
      message: text.failed,
      detail: [result.error, result.leftover ? text.leftover(result.leftover) : '', appLogNote()].filter(Boolean).join('\n\n'),
      noLink: true
    }).catch(() => {})
    if (!window.isDestroyed()) {
      window.flashFrame(false)
      window.setAlwaysOnTop(false)
    }
  }
  closeWhenAppWindowShows(window)
  return result
}

async function askLegacyMigrationChoice(plan: LegacyMigrationPlan): Promise<LegacyMigrationChoice> {
  const estimate = await estimateLegacyPiMigration(plan).catch(() => null)
  const size = formatBytes(estimate ? estimate.piBytes + estimate.yanBytes : 0)
  const extra = formatBytes(estimate?.copyExtraBytes ?? 0)
  const zh = isZh()
  const response = await askOnTop({
    type: 'question',
    title: zh ? '迁移旧数据' : 'Move legacy data',
    message: zh ? '砚现在使用独立的数据目录，需要把旧数据搬过去' : 'Inkstone now uses its own data folder. Your existing data needs to move there.',
    detail: zh
      ? [
        `旧位置：${plan.legacySource}`,
        `新位置：${plan.targetRoot}`,
        estimate ? `数据大小：约 ${size}` : '',
        '',
        '迁移：不保留第二份数据。需要复制的目录会临时占用空间。如果不单独使用 pi 命令行，选这个即可。',
        `复制一份：旧位置的配置和会话原样保留，供 pi 命令行继续使用，但会多占约 ${extra}。之后两边各自独立，不再同步。`
      ].filter((line, i) => line || i === 3).join('\n')
      : [
        `From: ${plan.legacySource}`,
        `To: ${plan.targetRoot}`,
        estimate ? `Size: about ${size}` : '',
        '',
        'Move: relocate the data without keeping a second copy. Folders that must be copied use space temporarily. Choose this if you do not use the pi CLI on its own.',
        `Copy: keep the original config and sessions for the pi CLI, using about ${extra} more space. The two copies stay independent afterwards.`
      ].filter((line, i) => line || i === 3).join('\n'),
    buttons: zh ? ['迁移（推荐）', '复制一份'] : ['Move (recommended)', 'Copy'],
    defaultId: 0,
    // 直接关掉对话框时走不删原数据的复制
    cancelId: 1
  })
  appLog('info', 'migration', `legacy choice=${response === 0 ? 'move' : 'copy'} estimate=${estimate ? JSON.stringify(estimate) : 'unavailable'}`)
  return response === 0 ? 'move' : 'copy'
}

async function askOnTop(options: Electron.MessageBoxOptions): Promise<number> {
  // A process launched by the installer or updater often lacks the foreground, so a parentless box opens behind other apps; anchor it to a topmost window.
  const anchor = new BrowserWindow({
    width: 1,
    height: 1,
    frame: false,
    transparent: true,
    resizable: false,
    show: false,
    title: app.getName(),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  anchor.setAlwaysOnTop(true)
  anchor.show()
  anchor.focus()
  anchor.flashFrame(true)
  const { response } = await dialog.showMessageBox(anchor, { noLink: true, ...options }).catch(() => ({ response: options.cancelId ?? -1 }))
  if (!anchor.isDestroyed()) anchor.destroy()
  return response
}

const NEVER = new Promise<never>(() => {})

function quitBeforeStartup(reason: string): Promise<never> {
  appLog('info', 'migration', `quit before startup: ${reason}`)
  if (typeof app.exit === 'function') app.exit(0)
  return NEVER
}

function relaunchFromLegacy(result: LegacyMigrationResult): Promise<never> {
  const legacyYan = join(result.from, 'yan')
  // Explicit data dirs switch off migration for this run only; the next normal start retries it. Logs stay in the control dir.
  const args = [...process.argv.slice(1).filter((arg) => !/^--yan-(pi|data|log)-dir=/.test(arg)), `--yan-pi-dir=${result.from}`, `--yan-data-dir=${legacyYan}`, `--yan-log-dir=${appLogDir()}`]
  appLog('warn', 'migration', `relaunch from legacy location ${result.from}`)
  if (typeof app.relaunch === 'function') app.relaunch({ args })
  return quitBeforeStartup('relaunch from legacy location')
}

async function migrateLegacyOrStop(plan: LegacyMigrationPlan): Promise<void> {
  const choice = legacyMigrationResumeChoice(plan) ?? await askLegacyMigrationChoice(plan)
  const zh = isZh()
  for (let attempt = 1; ; attempt++) {
    const result = await runBootTaskWithProgressWindow((onProgress) => runLegacyPiMigration(plan, onProgress, choice), choice === 'move', false)
    if (!result || result.ok) return
    const intact = result.legacyIntact === true
    const buttons = intact
      ? (zh ? ['重试', '暂时从旧位置打开', '退出'] : ['Retry', 'Open from old location for now', 'Quit'])
      : (zh ? ['重试', '退出'] : ['Retry', 'Quit'])
    const lines = zh
      ? [
        result.error ?? '',
        intact
          ? `旧数据没有丢失，仍在：${result.from}\n「暂时从旧位置打开」会直接使用旧数据，下次启动再自动重试迁移。`
          : `部分数据已在新位置，旧位置不完整。请不要删除、合并任何一边，重试会接着完成。\n旧位置：${result.from}\n新位置：${result.to}`,
        result.asideDir ? `新位置原有的数据已移到：${result.asideDir}` : '',
        appLogNote()
      ]
      : [
        result.error ?? '',
        intact
          ? `Your old data is intact at: ${result.from}\n"Open from old location for now" uses it directly; the move is retried on the next start.`
          : `Part of the data is already in the new location and the old location is incomplete. Do not delete or merge either side; Retry finishes the move.\nOld location: ${result.from}\nNew location: ${result.to}`,
        result.asideDir ? `Data that was already in the new location was moved to: ${result.asideDir}` : '',
        appLogNote()
      ]
    const response = await askOnTop({
      type: 'warning',
      title: zh ? '数据迁移没有完成' : 'Data move did not complete',
      message: zh ? '数据迁移没有完成，程序不会用空目录启动' : 'The data move did not complete. Inkstone will not start with an empty folder',
      detail: lines.filter(Boolean).join('\n\n'),
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1
    })
    appLog('info', 'migration', `failure choice attempt=${attempt} response=${buttons[response] ?? response}`)
    if (response === 0) continue
    if (intact && response === 1) return relaunchFromLegacy(result)
    return quitBeforeStartup('migration failed')
  }
}

function dataRootUsable(root: string): boolean {
  try {
    return statSync(root).isDirectory() && (existsSync(join(root, 'yan')) || existsSync(join(root, 'pi-agent')))
  } catch {
    return false
  }
}

// A pointer to a missing folder (unplugged drive, renamed folder) would otherwise start a fresh empty data root there.
async function requireReachableDataRoot(): Promise<void> {
  if (!dataRootPointerInvalid && !storageMovable()) return
  const zh = isZh()
  let invalid = dataRootPointerInvalid
  for (;;) {
    let pointer = dataRootPointerFile()
    if (!invalid) {
      try {
        const root = readDataRootPointer()
        if (!root || dataRootUsable(root)) {
          if (!dataRootPointerInvalid) return
          app.relaunch()
          return quitBeforeStartup('data root pointer recovered')
        }
        pointer = root
      } catch {
        invalid = true
      }
    }
    appLog('error', 'storage-move', `data root unavailable ${pointer}`)
    const response = await askOnTop({
      type: 'warning',
      title: zh ? '找不到数据目录' : 'Data folder not found',
      message: zh ? `数据目录不可用：${pointer}` : `The data folder is not available: ${pointer}`,
      detail: zh
        ? `可能是移动硬盘或网络盘没有连接，或目录被移动、改名。连接后点「重试」。\n\n「改用默认位置」会在 ${DEFAULT_INKSTONE_ROOT} 打开，里面没有该目录的数据；之后可在设置里重新选择数据目录。\n\n${appLogNote()}`
        : `The drive may be disconnected, or the folder was moved or renamed. Reconnect it, then click Retry.\n\n"Use default location" opens ${DEFAULT_INKSTONE_ROOT} without this folder's data; you can pick the data folder again in Settings.\n\n${appLogNote()}`,
      buttons: zh ? ['重试', '改用默认位置', '退出'] : ['Retry', 'Use default location', 'Quit'],
      defaultId: 0,
      cancelId: 2
    })
    if (response === 0) {
      invalid = false
      continue
    }
    if (response === 1) {
      if (invalid) {
        try {
          backupCorruptFileSync(dataRootPointerFile())
        } catch {
          continue
        }
      }
      clearDataRootPointer()
      appLog('warn', 'storage-move', `pointer cleared by user; relaunching with default root`)
      if (typeof app.relaunch === 'function') app.relaunch()
      return quitBeforeStartup('data root pointer cleared')
    }
    return quitBeforeStartup('data root unavailable')
  }
}

async function restorePendingCoreFiles(): Promise<void> {
  try {
    const result = await applyPendingCoreRestore(app.getPath('userData'), { yan: YAN_DIR, piAgent: PI_AGENT_DIR }, AUTO_BACKUPS_DIR)
    if (result) appLog('info', 'core-restore', `restored=${result.restored} aside=${result.aside ?? '-'}`)
  } catch (error) {
    appLog('error', 'core-restore', errorDetail(error))
    const zh = isZh()
    await askOnTop({
      type: 'warning',
      title: zh ? '恢复设置没有完成' : 'Restoring settings did not finish',
      message: zh ? '没能从自动备份恢复设置，砚将照常启动。' : 'Settings could not be restored from the automatic backup. Inkstone will start as usual.',
      detail: `${error instanceof Error ? error.message : String(error)}\n\n${appLogNote()}`,
      buttons: [zh ? '知道了' : 'OK'],
      defaultId: 0,
      cancelId: 0
    })
  }
}

if (ELECTRON_USER_DATA_DIR) app.setPath('userData', ELECTRON_USER_DATA_DIR)

// 每次抢锁失败，Electron 都会给已开着的实例发一次 second-instance；整个主进程只能在这里请求一次，否则控制命令和深链会执行多遍。
export const hasSingleInstanceLock = app.requestSingleInstanceLock()

export const storageMoveReady: Promise<void> =
  hasSingleInstanceLock
    ? app.whenReady().then(async () => {
      await requireReachableDataRoot()
      if (hasPendingStorageMove()) {
        await runBootTaskWithProgressWindow((onProgress) => runPendingStorageMove(onProgress))
      } else {
        const legacyPlan = pendingLegacyPiMigration()
        if (legacyPlan) await migrateLegacyOrStop(legacyPlan)
        else await topUpLegacyPiFiles()
      }
      assertStorageStartupSafe()
      await restorePendingCoreFiles()
    })
    : Promise.resolve()
