import { app, BrowserWindow, dialog, nativeTheme } from 'electron'
import { escapeHtml } from '../shared/escape'
import { resolve } from 'node:path'
import { ELECTRON_USER_DATA_DIR, INKSTONE_ROOT } from './paths'
import { estimateLegacyPiMigration, pendingLegacyPiMigration, runLegacyPiMigration, type LegacyMigrationChoice } from './legacy-pi-migration'
import type { LegacyMigrationPlan } from './paths'
import { assertStorageStartupSafe, hasPendingStorageMove, runPendingStorageMove, type StorageMoveProgress } from './storage-move'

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

async function runBootTaskWithProgressWindow(
  task: (onProgress: (progress: StorageMoveProgress) => void) => Promise<{ ok: boolean; error?: string; leftover?: string } | undefined>,
  moving = false
): Promise<void> {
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

  let result: { ok: boolean; error?: string; leftover?: string; to?: string } | undefined
  try {
    result = await task(onProgress)
  } finally {
    finished = true
    app.off('second-instance', focus)
  }
  if (result?.ok && result.to && resolve(result.to).toLowerCase() !== resolve(INKSTONE_ROOT).toLowerCase()) {
    if (typeof app.relaunch === 'function' && typeof app.exit === 'function') {
      app.relaunch()
      app.exit(0)
      return
    }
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
      detail: [result.error, result.leftover ? text.leftover(result.leftover) : ''].filter(Boolean).join('\n\n'),
      noLink: true
    }).catch(() => {})
    if (!window.isDestroyed()) {
      window.flashFrame(false)
      window.setAlwaysOnTop(false)
    }
  }
  closeWhenAppWindowShows(window)
}

async function askLegacyMigrationChoice(plan: LegacyMigrationPlan): Promise<LegacyMigrationChoice> {
  const estimate = await estimateLegacyPiMigration(plan).catch(() => null)
  const size = formatBytes(estimate ? estimate.piBytes + estimate.yanBytes : 0)
  const extra = formatBytes(estimate?.copyExtraBytes ?? 0)
  const zh = isZh()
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
  const { response } = await dialog.showMessageBox(anchor, {
    type: 'question',
    title: zh ? '迁移旧数据' : 'Move legacy data',
    message: zh ? '砚现在使用独立的数据目录，需要把旧数据搬过去' : 'Inkstone now uses its own data folder. Your existing data needs to move there.',
    detail: zh
      ? [
        `旧位置：${plan.legacySource}`,
        `新位置：${plan.targetRoot}`,
        estimate ? `数据大小：约 ${size}` : '',
        '',
        '迁移：把数据移到新位置，不额外占用空间。如果你不单独使用 pi 命令行，选这个即可。',
        `复制一份：旧位置的配置和会话原样保留，供 pi 命令行继续使用，但会多占约 ${extra}。之后两边各自独立，不再同步。`
      ].filter((line, i) => line || i === 3).join('\n')
      : [
        `From: ${plan.legacySource}`,
        `To: ${plan.targetRoot}`,
        estimate ? `Size: about ${size}` : '',
        '',
        'Move: relocate the data without using extra space. Choose this if you do not use the pi CLI on its own.',
        `Copy: keep the original config and sessions for the pi CLI, using about ${extra} more space. The two copies stay independent afterwards.`
      ].filter((line, i) => line || i === 3).join('\n'),
    buttons: zh ? ['迁移（推荐）', '复制一份'] : ['Move (recommended)', 'Copy'],
    defaultId: 0,
    // 直接关掉对话框时走不删原数据的复制
    cancelId: 1,
    noLink: true
  }).catch(() => ({ response: 1 }))
  if (!anchor.isDestroyed()) anchor.destroy()
  return response === 0 ? 'move' : 'copy'
}

if (ELECTRON_USER_DATA_DIR) app.setPath('userData', ELECTRON_USER_DATA_DIR)

export const storageMoveReady: Promise<void> =
  app.requestSingleInstanceLock()
    ? app.whenReady().then(async () => {
      if (hasPendingStorageMove()) {
        await runBootTaskWithProgressWindow((onProgress) => runPendingStorageMove(onProgress))
      } else {
        const legacyPlan = pendingLegacyPiMigration()
        if (legacyPlan) {
          const choice = await askLegacyMigrationChoice(legacyPlan)
          await runBootTaskWithProgressWindow((onProgress) => runLegacyPiMigration(legacyPlan, onProgress, choice), choice === 'move')
        }
      }
      assertStorageStartupSafe()
    })
    : Promise.resolve()
