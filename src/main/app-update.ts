import { app, BrowserWindow, dialog, net } from 'electron'
import type { AppUpdater } from 'electron-updater'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { compareAppVersions, friendlyUpdateError, installRestartRecord, installRestartsExhausted, normalizeInstallExe, signatureProblemKind, signatureProblemText, startupInstallDue, updateChangedText, updateKeptReason, updateKeptText, type AppUpdateFailedStage, type AppUpdateInstallStage, type InstallRestartRecord, type AppUpdateStatus, type AppUpdateWhatsNew, type UpdateKeptReason } from '../shared/app-update'
import { displayVersion } from '../shared/app-version'
import type { BackupSummary } from '../shared/data-backup'
import type { IpcRegistrar } from './ipc/registrar'
import { createUpdateAutoBackup } from './data-backup'
import { logMainEvent } from './main-log'
import { appLogNote, errorDetail } from './app-log'
import { SESSIONS_DIR } from './sessions'
import { AUTO_BACKUPS_DIR, IS_PORTABLE, PI_AGENT_DIR, YAN_DIR } from './paths'
import { atomicWriteFile, atomicWriteFileSync } from './atomic-write'
import { trackPendingWrite } from './shutdown'
import { pick } from '../shared/ui-lang'
import { UPDATE_PUBLIC_KEYS } from './update-public-keys'
import { updateFileProblem } from './update-signature'
import { downloadUpdateFile, dropStalePartialDownload, type RangeFetch } from './update-download'

const RELEASES = 'https://github.com/Yu-DaTouX/Inkstone/releases'
const RELEASES_API = 'https://api.github.com/repos/Yu-DaTouX/Inkstone/releases'
// 启动查一次，之后每 3 小时查一次；「自动更新」只管查到后要不要自动下载
const BACKGROUND_CHECK_MS = 3 * 60 * 60 * 1000
const IDLE_POLL_MS = 60 * 1000
// 备份完用户又回来了：隔一阵再试，免得反复备份
const IDLE_RETRY_MS = 30 * 60 * 1000
const NOTES_MAX_CHARS = 20_000
// 每条连接用单独的网络会话：同一会话会把请求并进一条 HTTP/2 连接，慢网络下提不了速
const DOWNLOAD_CONNECTIONS = 4

interface UpdatePreferences {
  automatic?: boolean
  seenVersion?: string
  notes?: { version: string; text: string }
  pending?: string
  pendingExe?: string
  // 从没装更新、一直有待装版本的起点；换成更新的版本时不重新计时
  pendingSince?: number
  // 已经告诉过用户会自动安装；没告诉过就不自动装
  autoInstallShown?: boolean
  installTried?: InstallRestartRecord
  installTriedByExe?: Record<string, InstallRestartRecord>
}

export interface AutomaticInstallPreparation {
  install: boolean
  reason: 'no-update' | 'disabled' | 'backed-up' | 'accepted-without-backup' | 'cancelled' | 'aborted' | 'failed'
  backup?: BackupSummary
}

export interface AutomaticInstallPreparationOptions {
  signal?: AbortSignal
}

export type InstallExitSource = 'manual' | 'startup' | 'idle'

export interface DownloadedUpdate {
  version: string
  file?: string
  name?: string
}

export interface AppUpdateOptions {
  // 测试用：替换下载后的签名校验；返回 null 表示通过，否则是拒绝安装的原因
  verifyDownload?: (update: DownloadedUpdate) => Promise<string | null>
  publicKeys?: readonly string[]
  // 待装状态变了（下载完、失败、装上）：托盘菜单据此显示「重启并更新」
  onChange?: () => void
  // 现在重启不会打扰用户；没提供就不在空闲时安装
  idle?: () => boolean
  idlePollMs?: number
}

interface FeedFile { url?: string; sha512?: string; size?: number; isAdminRightsRequired?: boolean }

// latest.yml 里的安装包地址只是文件名；取最后一段，去掉查询串
export function installerName(info: { files?: { url?: string }[]; path?: string } | undefined): string | undefined {
  const raw = info?.files?.[0]?.url ?? info?.path
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  const last = raw.split(/[?#]/)[0].split('/').pop() ?? ''
  try { return decodeURIComponent(last) } catch { return last }
}

export interface AppUpdateControl {
  prepareInstallOnQuit(options?: AutomaticInstallPreparationOptions): Promise<AutomaticInstallPreparation>
  cancelInstallPreparation(): void
  installAfterShutdown(): boolean
  pendingVersion(): string | undefined
  installFromTray(version: string): Promise<void>
}

const secondsSince = (started: number): string => ((Date.now() - started) / 1000).toFixed(1)

// 只认 github.com 上的发布文件，免得把别的地址当下载链接
function releaseAssetUrl(assets: { name: string; browser_download_url?: string }[] | undefined, suffix: RegExp): string | undefined {
  const url = assets?.find((asset) => suffix.test(asset.name))?.browser_download_url
  return typeof url === 'string' && url.startsWith('https://github.com/') ? url : undefined
}

function focusedWindow(): BrowserWindow | null {
  return BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && typeof win.isFocused === 'function' && win.isFocused() && (typeof win.isVisible !== 'function' || win.isVisible())) ?? null
}

function messageWindow(): BrowserWindow | null {
  const windows = BrowserWindow.getAllWindows()
  return windows.find((win) => !win.isDestroyed() && (typeof win.isVisible !== 'function' || win.isVisible())) ?? null
}

let loadedAutoUpdater: AppUpdater | null = null
let autoUpdaterPromise: Promise<AppUpdater> | null = null

function loadAutoUpdater(): Promise<AppUpdater> {
  if (loadedAutoUpdater) return Promise.resolve(loadedAutoUpdater)
  autoUpdaterPromise ??= import('electron-updater').then((mod) => {
    loadedAutoUpdater = mod.autoUpdater
    return loadedAutoUpdater
  })
  return autoUpdaterPromise
}

function updateFetch(url: string, init?: RequestInit): Promise<Response> {
  // Reuse electron-updater's dedicated session (system proxy / SOCKS5 capable) for hardcoded GitHub release checks
  // so defaultSession's PinnedProxy does not block update checks behind SOCKS5 system proxies.
  try {
    const updaterSession = (loadedAutoUpdater as unknown as { netSession?: { fetch?: typeof net.fetch } } | null)?.netSession
    if (typeof updaterSession?.fetch === 'function') return updaterSession.fetch(url, init)
  } catch {
  }
  return net.fetch(url, init)
}

async function downloadFetchers(): Promise<RangeFetch[]> {
  const { session } = await import('electron')
  return Array.from({ length: DOWNLOAD_CONNECTIONS }, (_, index) => {
    // 第一条沿用 electron-updater 自己的会话；都走系统代理
    const connection = session.fromPartition(index === 0 ? 'electron-updater' : `electron-updater-${index}`, { cache: false })
    return (url, init) => connection.fetch(url, init)
  })
}

// 发布页地址会跳到带时效签名的真实地址。记住它，后面每一段就不用都绕一趟 github.com；
// net.fetch 不给跳转后的地址，只有 request 能接住跳转
async function redirectTarget(url: string, signal: AbortSignal): Promise<string> {
  const { session } = await import('electron')
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const request = net.request({ url, redirect: 'manual', session: session.fromPartition('electron-updater', { cache: false }) })
    const stop = (): void => { request.abort(); reject(signal.reason) }
    signal.addEventListener('abort', stop, { once: true })
    const done = (target: string): void => {
      signal.removeEventListener('abort', stop)
      request.abort()
      resolve(target)
    }
    request.on('redirect', (_status, _method, target) => done(target.startsWith('https://') ? target : url))
    request.on('response', () => done(url))
    request.on('error', (error) => { signal.removeEventListener('abort', stop); reject(error) })
    request.end()
  })
}

export function registerReadonlyAppUpdate(ipc: IpcRegistrar): void {
  const status = (): AppUpdateStatus => ({
    phase: 'idle',
    current: app.getVersion(),
    automatic: false,
    packaged: app.isPackaged,
    ...(IS_PORTABLE ? { portable: true } : {}),
    releaseUrl: RELEASES
  })
  ipc.handle('yan:update:status', async () => status())
  ipc.handle('yan:update:check', async () => status())
  ipc.handle('yan:update:automatic', async () => status())
  ipc.handle('yan:update:whatsNew', async () => null)
  ipc.handle('yan:update:whatsNewSeen', async () => undefined)
  ipc.handle('yan:update:download', async () => status())
  ipc.handle('yan:update:installLater', async () => status())
  ipc.handle('yan:update:hold', async () => undefined)
  ipc.handle('yan:update:install', async () => ({
    ok: false,
    error: pick('只读恢复窗口不支持安装更新', 'Updates cannot be installed in a read-only restored window')
  }))
}

export function registerAppUpdate(
  ipc: IpcRegistrar,
  busy: () => boolean,
  requestInstallExit: (source: InstallExitSource) => Promise<boolean>,
  backup?: (interactive?: boolean, signal?: AbortSignal) => Promise<BackupSummary>,
  options: AppUpdateOptions = {}
): AppUpdateControl {
  const makeBackup = backup ?? (async (_interactive?: boolean, signal?: AbortSignal) => {
    const input = { userData: app.getPath('userData'), root: AUTO_BACKUPS_DIR, sessions: SESSIONS_DIR, yan: YAN_DIR, piAgent: PI_AGENT_DIR }
    return createUpdateAutoBackup(input, signal ? { signal } : {})
  })
  const currentExe = normalizeInstallExe(process.execPath)
  const state: AppUpdateStatus = { phase: 'idle', current: app.getVersion(), automatic: !IS_PORTABLE, packaged: app.isPackaged, ...(IS_PORTABLE ? { portable: true } : {}), releaseUrl: RELEASES }
  const preferences = join(app.getPath('userData'), 'update-preferences.json')
  const logUpdate = (text: string): void => logMainEvent(pick('更新', 'Update'), text)
  const runBackup: typeof makeBackup = async (...args) => {
    const started = Date.now()
    const summary = await makeBackup(...args)
    logUpdate(`backup-finished seconds=${secondsSince(started)}`)
    return summary
  }
  const notifyChange = (): void => {
    try { options.onChange?.() } catch {}
  }
  let downloadVersion: string | undefined
  let recheckingDownloaded = false
  let verifyRun = 0
  const fail = (stage: AppUpdateFailedStage, raw: string): void => {
    downloadVersion = undefined
    ++verifyRun
    state.phase = 'error'
    state.failedStage = stage
    state.error = friendlyUpdateError(raw, stage)
    state.errorDetail = raw
    state.signature = undefined
    notifyChange()
  }
  let updaterConfigured: Promise<AppUpdater> | null = null
  const getUpdater = (): Promise<AppUpdater> => {
    updaterConfigured ??= loadAutoUpdater().then((updater) => {
      updater.autoDownload = false
      updater.autoInstallOnAppQuit = false
      if (app.isPackaged && !IS_PORTABLE && process.platform === 'win32' && process.execPath) {
        // NSIS /D= requires an unquoted last argument, whereas Node's spawn quotes arguments containing whitespace;
        // pass installDirectory only when the path has no spaces so custom drive installs update in place safely.
        const installDir = dirname(process.execPath)
        if (installDir && !/\s/.test(installDir)) {
          ;(updater as unknown as { installDirectory?: string }).installDirectory = installDir
        }
      }
      updater.setFeedURL({ provider: 'github', owner: 'Yu-DaTouX', repo: 'Inkstone' })
      updater.on('error', (error) => {
        const message = error instanceof Error ? error.message : String(error)
        logUpdate(`updater-error phase=${state.phase} ${errorDetail(error)}`)
        if (recheckingDownloaded && state.phase === 'downloaded') return
        fail(state.phase === 'downloading' ? 'download' : state.phase === 'downloaded' ? 'install' : 'check', message)
      })
      updater.on('download-progress', (progress) => { if (downloadVersion) state.percent = progress.percent })
      updater.on('update-downloaded', (info?: { version?: string; downloadedFile?: string; files?: { url?: string }[]; path?: string }) => {
        onUpdateDownloaded(info)
      })
      return updater
    })
    return updaterConfigured
  }
  let prefs: UpdatePreferences = {}
  let installing = false
  const setInstalling = (stage?: AppUpdateInstallStage): void => {
    installing = stage !== undefined
    state.installing = stage
  }
  let latestNotes: { version: string; text: string } | undefined
  let latestTag: string | undefined
  let verifiedVersion: string | undefined
  let manualQuitVersion: string | undefined
  let askedVersion: string | undefined
  // 这次运行里不再自动装的版本：备份失败，或用户点了安装又取消
  let pausedVersion: string | undefined
  // 界面里有重启会丢的东西（大图草稿、等额度续跑、开着的对话框）
  let heldByWindow = false
  let installStalled = false
  let feedInfo: { version?: string; files?: FeedFile[]; path?: string } | undefined
  // 比较新旧可以忽略构建号，授权和安装则必须逐字对应同一版。
  const isVerified = (version: string | undefined): version is string =>
    !!version && state.phase === 'downloaded' && version === verifiedVersion && version === state.latest &&
    version === feedInfo?.version && version === prefs.pending
  const installApproved = (): boolean => isVerified(verifiedVersion) && !installStalled &&
    (manualQuitVersion === verifiedVersion || (state.automatic && prefs.autoInstallShown === true && pausedVersion !== verifiedVersion))
  const snapshot = (): AppUpdateStatus => ({
    ...state,
    ...(state.automatic && !prefs.autoInstallShown && !installStalled && isVerified(verifiedVersion) ? { introducing: true } : {}),
    ...(installApproved() ? { scheduled: true, scheduledOnQuit: manualQuitVersion === verifiedVersion } : {}),
    ...(installStalled && state.phase === 'downloaded' ? { installStalled: true } : {})
  })
  const versionMismatch = (actual: string | undefined): void => {
    verifiedVersion = undefined
    feedInfo = undefined
    cancelInstallPreparation()
    fail('check', `Update version mismatch: expected ${state.latest}, received ${actual ?? '?'}`)
    state.error = pick('发布页、更新源或下载的版本不一致，请稍后重新检查更新。', 'Release, update feed or download versions differ. Check for updates again later.')
  }
  // 下载安装包前先取 .sig：发布页漏传签名时不白下上百 MB；下载完仍用同一份签名逐字节校验
  let prefetched: { version: string; name: string; signature: string } | undefined
  const releaseTag = (version: string): string => latestTag && latestTag.replace(/^v/i, '') === version ? latestTag : `v${version}`
  const fetchSignature = async (version: string, name: string): Promise<{ signature: string } | { problem: string }> => {
    if (prefetched && prefetched.version === version && prefetched.name === name) return { signature: prefetched.signature }
    const response = await updateFetch(`${RELEASES}/download/${encodeURIComponent(releaseTag(version))}/${encodeURIComponent(name)}.sig`, { signal: AbortSignal.timeout(20_000) })
    if (!response.ok) return { problem: `could not download the signature (HTTP ${response.status})` }
    const signature = (await response.text()).slice(0, 1024)
    prefetched = { version, name, signature }
    return { signature }
  }
  const verifyDownload = options.verifyDownload ?? (async (update: DownloadedUpdate): Promise<string | null> => {
    const publicKeys = options.publicKeys ?? UPDATE_PUBLIC_KEYS
    if (publicKeys.length === 0) return 'this build has no update signing key'
    if (!update.file) return 'the downloaded installer was not found'
    if (!update.name) return 'the release does not name its installer'
    const fetched = await fetchSignature(update.version, update.name)
    if ('problem' in fetched) return fetched.problem
    return updateFileProblem({ file: update.file, version: update.version, name: update.name, signature: fetched.signature, publicKeys })
  })
  type PrefsReadResult =
    | { kind: 'ok'; value: UpdatePreferences }
    | { kind: 'missing' }
    | { kind: 'corrupt' }
    | { kind: 'error'; error: unknown; corrupt?: boolean }
  let prefsReadFailure: unknown
  // 按损坏内容哈希去重备份且不删除原文件：既保证只留一份备份，也避免写回失败后重启退回默认值或误删并发写入的新文件
  const backupCorruptPrefs = async (raw: string): Promise<void> => {
    const hash = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 12)
    try {
      await writeFile(`${preferences}.corrupt-${hash}`, raw, { flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  const readPrefsFromDisk = async (): Promise<PrefsReadResult> => {
    try {
      const raw = await readFile(preferences, 'utf8')
      try {
        const value = JSON.parse(raw) as UpdatePreferences
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
          (value.pending !== undefined && typeof value.pending !== 'string') ||
          (value.automatic !== undefined && typeof value.automatic !== 'boolean') ||
          (value.autoInstallShown !== undefined && typeof value.autoInstallShown !== 'boolean')) throw new Error('Invalid update preferences')
        return { kind: 'ok', value }
      } catch {
        try { await backupCorruptPrefs(raw) } catch (error) { return { kind: 'error', error, corrupt: true } }
        return { kind: 'corrupt' }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' }
      return { kind: 'error', error }
    }
  }
  const clonePrefs = (source: UpdatePreferences): UpdatePreferences => ({
    ...source,
    ...(source.notes ? { notes: { ...source.notes } } : {}),
    ...(source.installTried ? { installTried: { ...source.installTried } } : {}),
    ...(source.installTriedByExe ? { installTriedByExe: { ...source.installTriedByExe } } : {})
  })
  // 粘性改动（如用户关闭自动更新、刚下载完的待装版本、计数回滚）带序号入队，写盘前后按序号重放，确保后发生的改动必胜
  let prefsSeq = 0
  let pendingLocal: Array<{ seq: number; apply: (draft: UpdatePreferences) => void }> = []
  let prefsWrite: Promise<void> = Promise.resolve()
  const commitPrefs = <T = void>(
    mutate?: (draft: UpdatePreferences) => { value?: T; abort?: boolean } | void,
    options: { sticky?: boolean } = {}
  ): Promise<T> => {
    const seq = ++prefsSeq
    if (options.sticky && mutate) {
      const applySticky = (targetPrefs: UpdatePreferences): void => { mutate(targetPrefs) }
      applySticky(prefs)
      pendingLocal.push({ seq, apply: applySticky })
    }
    const next = prefsWrite.catch(() => undefined).then(async () => {
      let recoveredBase: UpdatePreferences | undefined
      // 曾读盘失败时，写入前先重读：已恢复就以磁盘内容为底叠加本进程粘性改动，仍不可读则拒绝覆盖
      if (prefsReadFailure) {
        const reread = await readPrefsFromDisk()
        if (reread.kind === 'error') {
          prefsReadFailure = reread.error
          throw reread.error
        }
        recoveredBase = reread.kind === 'ok' ? reread.value : reread.kind === 'corrupt' ? { automatic: false } : {}
        const merged = clonePrefs(recoveredBase)
        for (const entry of pendingLocal) entry.apply(merged)
        prefs = merged
        prefsReadFailure = undefined
      }
      // 草稿先按顺序套用本操作之前（含自身）尚未落盘的粘性改动，再应用本次非粘性改动
      const draft = clonePrefs(recoveredBase ?? prefs)
      for (const entry of pendingLocal) {
        if (entry.seq <= seq) entry.apply(draft)
      }
      const outcome = !options.sticky && mutate ? mutate(draft) : undefined
      if (outcome && outcome.abort) {
        if (recoveredBase) installStalled = installRestartsExhausted(readTriedFrom(recoveredBase, prefs.pending))
        return outcome.value as T
      }
      // 计数已提交到启动安装器之间，不能留下会越过同步回滚的异步替换。
      if (approval || intent?.counted) atomicWriteFileSync(preferences, JSON.stringify(draft), { durable: true })
      else await atomicWriteFile(preferences, JSON.stringify(draft), { durable: true, strictReplace: true })
      prefs = draft
      pendingLocal = pendingLocal.filter((entry) => entry.seq > seq)
      for (const entry of pendingLocal) entry.apply(prefs)
      if (recoveredBase) installStalled = installRestartsExhausted(readTriedFrom(recoveredBase, prefs.pending))
      return outcome?.value as T
    })
    prefsWrite = trackPendingWrite(next).then(() => undefined, () => undefined)
    return next
  }
  const savePrefs = (mutate?: (draft: UpdatePreferences) => void, options: { sticky?: boolean } = {}): Promise<void> =>
    commitPrefs(mutate, options).catch(() => undefined)
  const revokeQuitApproval = (): void => {
    if (!verifiedVersion) return
    manualQuitVersion = undefined
    askedVersion = undefined
    pausedVersion = verifiedVersion
  }
  const readTriedFrom = (source: UpdatePreferences, target: string | undefined): InstallRestartRecord | undefined => {
    const perExe = currentExe ? source.installTriedByExe?.[currentExe] : undefined
    return installRestartRecord(perExe ?? source.installTried, target, state.current, currentExe)
  }
  const readTried = (target: string | undefined): InstallRestartRecord | undefined => readTriedFrom(prefs, target)
  const applyTried = (targetPrefs: UpdatePreferences, record: InstallRestartRecord | undefined): void => {
    if (record) {
      const stored: InstallRestartRecord = { ...record, ...(currentExe ? { exe: currentExe } : {}) }
      if (currentExe) {
        targetPrefs.installTriedByExe = { ...(targetPrefs.installTriedByExe ?? {}), [currentExe]: stored }
      }
      targetPrefs.installTried = stored
      return
    }
    if (currentExe && targetPrefs.installTriedByExe) {
      delete targetPrefs.installTriedByExe[currentExe]
      if (Object.keys(targetPrefs.installTriedByExe).length === 0) delete targetPrefs.installTriedByExe
    }
    if (targetPrefs.installTried && (!currentExe || !targetPrefs.installTried.exe || normalizeInstallExe(targetPrefs.installTried.exe) === currentExe)) {
      delete targetPrefs.installTried
    }
  }
  let preparing: Promise<AutomaticInstallPreparation> | null = null
  let prepareAbort: AbortController | null = null
  type RestartIntent = { source: InstallExitSource; backup?: BackupSummary; target: string; counted?: boolean; earlier?: InstallRestartRecord }
  let intent: RestartIntent | null = null
  let approval: { restart: boolean; requiresAutomatic: boolean; counted: boolean; countedInPrepare?: boolean; target: string; earlier?: InstallRestartRecord } | null = null
  const rollbackPreparedCount = (prepared: typeof approval): void => {
    if (!prepared?.countedInPrepare) return
    if (prepared.target && prefs.pending === prepared.target) {
      void savePrefs((draft) => applyTried(draft, prepared.earlier), { sticky: true })
    }
  }
  const requestRestart = async (source: InstallExitSource, target: string, backup?: BackupSummary): Promise<boolean> => {
    if (!isVerified(target)) return false
    const next: RestartIntent = { source, backup, target }
    intent = next
    let earlier: InstallRestartRecord | undefined
    try {
      earlier = await commitPrefs((draft) => {
        const prev = readTriedFrom(draft, target)
        const record: InstallRestartRecord = { version: target, from: state.current, count: (prev?.count ?? 0) + 1, ...(source === 'manual' ? { manual: true } : {}) }
        applyTried(draft, record)
        return { value: prev }
      })
      next.earlier = earlier
      next.counted = true
    } catch (error) {
      if (intent === next) intent = null
      state.error = error instanceof Error ? error.message : String(error)
      logUpdate(`install-restart-prefs-failed source=${source} ${errorDetail(error)}`)
      return false
    }
    logUpdate(`install-restart source=${source} from=${state.current} to=${target} attempt=${readTried(target)?.count ?? '?'} exe=${process.execPath}`)
    let accepted = false
    try {
      if (intent !== next || !isVerified(target) || (source !== 'manual' && (!state.automatic || !installApproved() || busy()))) return false
      // 备份花了时间，用户可能已经回来了
      if (source === 'idle' && !idleNow()) return false
      accepted = await requestInstallExit(source)
      return accepted
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error)
      return false
    } finally {
      if (!accepted) {
        if (intent === next) intent = null
        if (target && prefs.pending === target) {
          void savePrefs((draft) => applyTried(draft, earlier), { sticky: true })
        }
        logUpdate(`install-restart-declined source=${source}`)
      }
    }
  }
  const notifyInstallStalled = (record: InstallRestartRecord, kept?: UpdateKeptReason): void => {
    setTimeout(() => {
      const options = kept ? {
        type: 'warning' as const,
        title: pick('新版没装上', 'The update was not installed'),
        message: pick(`没能装上 ${displayVersion(record.version)}，现在打开的还是 ${displayVersion(record.from)}，程序和数据都没有改动。`, `Could not install ${displayVersion(record.version)}. Version ${displayVersion(record.from)} is still installed; the program and your data have not been changed.`),
        detail: `${updateKeptText(kept)}\n\n${installRestartsExhausted(record)
          ? pick('已停止自动安装。处理好后，在设置 → 关于里再点一次安装。', 'Automatic install is paused. Once this is sorted out, click Install again in Settings → About.')
          : pick('处理好后，在设置 → 关于里再点一次安装。', 'Once this is sorted out, click Install again in Settings → About.')}\n\n${appLogNote()}`,
        buttons: [pick('知道了', 'OK')],
        noLink: true
      } : {
        type: 'warning' as const,
        title: pick('更新没有生效', 'The update did not take effect'),
        message: pick(`已经重启安装 ${displayVersion(record.version)} ${record.count} 次，但打开的仍是 ${displayVersion(record.from)}，已停止自动安装。`, `Restarted to install ${displayVersion(record.version)} ${record.count} times, but version ${displayVersion(record.from)} still opens. Automatic install is paused.`),
        detail: pick(
          `常见原因是电脑上装了不止一份砚，安装器更新的不是现在打开的这一份。\n\n当前程序：${process.execPath}\n\n请保留一份、卸载其余的，再从 ${RELEASES} 下载安装包手动安装。也可以在设置 → 关于里再次点安装。`,
          `A common cause is more than one copy of Inkstone on this computer, so the installer updates a different copy than the one that opens.\n\nCurrent program: ${process.execPath}\n\nKeep one copy, uninstall the others, then install manually from ${RELEASES}. You can also click Install again in Settings → About.`
        ) + `\n\n${appLogNote()}`,
        buttons: [pick('知道了', 'OK')],
        noLink: true
      }
      const win = messageWindow()
      void (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)).catch(() => undefined)
    }, 3000).unref?.()
  }
  const askWithoutBackup = async (reason: string): Promise<boolean> => {
    logUpdate(`quit-backup-failed reason=${reason}`)
    const options = {
      type: 'warning' as const,
      title: pick('安装前备份失败', 'Pre-install backup failed'),
      message: pick('退出前没能备份当前数据，还要在这次退出时安装更新吗？', 'The data could not be backed up before quitting. Still install the update when the app exits?'),
      detail: pick(`原因：${reason}\n\n不带备份安装，更新后出问题时无法用本次备份恢复。选「取消安装」只退出，不安装这次更新。`, `Reason: ${reason}\n\nWithout a backup, a problem after updating cannot be recovered from this backup. Choosing "Cancel install" only quits; the update stays downloaded.`) + `\n\n${appLogNote()}`,
      buttons: [pick('继续安装', 'Install anyway'), pick('取消安装', 'Cancel install')],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    }
    const win = messageWindow()
    const answer = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
    return answer.response === 0
  }
  const prepareInstallOnQuit = (input: AutomaticInstallPreparationOptions = {}): Promise<AutomaticInstallPreparation> => {
    if (preparing) {
      const controller = prepareAbort
      if (input.signal?.aborted) controller?.abort()
      else input.signal?.addEventListener('abort', () => controller?.abort(), { once: true })
      return preparing
    }
    const controller = new AbortController()
    prepareAbort = controller
    if (input.signal) {
      if (input.signal.aborted) controller.abort()
      else input.signal.addEventListener('abort', () => controller.abort(), { once: true })
    }
    const aborted = (): boolean => controller.signal.aborted
    const requested = intent
    const target = requested?.target ?? verifiedVersion
    const requiresAutomatic = requested ? requested.source !== 'manual' : manualQuitVersion !== target
    const disabled = (): boolean => !isVerified(target) || (requiresAutomatic && !state.automatic) ||
      (requested?.source !== 'manual' && !installApproved())
    const previousApproval = approval
    approval = null
    rollbackPreparedCount(previousApproval)
    preparing = (async (): Promise<AutomaticInstallPreparation> => {
      if (aborted()) return { install: false, reason: 'aborted' }
      if (state.phase !== 'downloaded') return { install: false, reason: 'no-update' }
      if (!app.isPackaged || disabled()) return { install: false, reason: 'disabled' }
      if (requested) return requested.backup
        ? { install: true, reason: 'backed-up', backup: requested.backup }
        : { install: true, reason: 'accepted-without-backup' }
      try {
        const summary = await runBackup(false, controller.signal)
        if (aborted()) return { install: false, reason: 'aborted' }
        if (disabled()) return { install: false, reason: 'disabled' }
        state.error = undefined
        return { install: true, reason: 'backed-up', backup: summary }
      } catch (error) {
        if (aborted()) return { install: false, reason: 'aborted' }
        if (disabled()) return { install: false, reason: 'disabled' }
        const reason = error instanceof Error ? error.message : String(error)
        if (requiresAutomatic) {
          // 自动安装不在退出时弹窗追问，改由下次的更新提醒交给用户
          logUpdate(`auto-backup-failed source=quit reason=${reason}`)
          revokeQuitApproval()
          return { install: false, reason: 'failed' }
        }
        const proceed = await askWithoutBackup(reason)
        if (aborted()) return { install: false, reason: 'aborted' }
        if (disabled()) return { install: false, reason: 'disabled' }
        if (proceed) return { install: true, reason: 'accepted-without-backup' }
        revokeQuitApproval()
        state.error = pick('安装前自动备份失败，这次退出不安装更新', 'The pre-install backup failed; the update will not be installed on this quit')
        return { install: false, reason: 'cancelled' }
      }
    })()
      .then(async (result): Promise<AutomaticInstallPreparation> => {
        if (aborted() || intent !== requested) return { install: false, reason: 'aborted' }
        if (!result.install) return result
        if (!target || disabled()) return { install: false, reason: 'disabled' }
        if (requested !== null) {
          approval = {
            restart: true,
            requiresAutomatic,
            counted: true,
            target,
            earlier: requested.earlier
          }
          return result
        }
        // 普通退出在预检阶段同步落盘尝试计数（以重读后的磁盘计数为底加一），写盘失败或已达上限时不放行安装且不卡住退出
        const counted = await commitPrefs<{ stalled: boolean; earlier?: InstallRestartRecord }>((draft) => {
          const prev = readTriedFrom(draft, target)
          if (installRestartsExhausted(prev)) {
            installStalled = true
            return { abort: true, value: { stalled: true, earlier: prev } }
          }
          const record: InstallRestartRecord = { version: target, from: state.current, count: (prev?.count ?? 0) + 1 }
          applyTried(draft, record)
          return { value: { stalled: false, earlier: prev } }
        })
        if (counted.stalled) return { install: false, reason: 'disabled' }
        const earlier = counted.earlier
        if (aborted() || intent !== requested || disabled()) {
          if (prefs.pending === target) void savePrefs((draft) => applyTried(draft, earlier), { sticky: true })
          return { install: false, reason: aborted() ? 'aborted' : 'disabled' }
        }
        logUpdate(`install-on-quit from=${state.current} to=${target} attempt=${readTried(target)?.count ?? '?'} exe=${process.execPath}`)
        approval = {
          restart: false,
          requiresAutomatic,
          counted: true,
          countedInPrepare: true,
          target,
          earlier
        }
        return result
      })
      .catch((error) => {
        if (!aborted()) state.error = pick(`退出前准备安装失败：${error instanceof Error ? error.message : String(error)}`, `Preparing the install before quitting failed: ${error instanceof Error ? error.message : String(error)}`)
        return { install: false, reason: aborted() ? 'aborted' as const : 'failed' as const }
      })
      .finally(() => {
        if (prepareAbort === controller) prepareAbort = null
        preparing = null
      })
    return preparing
  }
  const cancelInstallPreparation = (): void => {
    prepareAbort?.abort()
    intent = null
    const prepared = approval
    approval = null
    rollbackPreparedCount(prepared)
  }
  const installAfterShutdown = (): boolean => {
    const prepared = approval
    approval = null
    cancelInstallPreparation()
    if (!prepared || !isVerified(prepared.target) || (prepared.requiresAutomatic && !state.automatic)) {
      rollbackPreparedCount(prepared)
      return false
    }
    if ((!prepared.restart || prepared.requiresAutomatic) && !installApproved()) {
      rollbackPreparedCount(prepared)
      return false
    }
    const target = prepared.target
    const earlier = prepared.earlier
    if (!prepared.counted) return false
    const updater = loadedAutoUpdater
    if (!updater) {
      rollbackPreparedCount(prepared)
      return false
    }
    // 安装器启动同步失败时在 app.quit() 前立即同步回滚计数，不影响正常退出路径
    const rollbackLaunchFailure = (): void => {
      if (!target || prefs.pending !== target) return
      applyTried(prefs, earlier)
      try {
        atomicWriteFileSync(preferences, JSON.stringify(prefs), { durable: true })
      } catch {
        void savePrefs((draft) => applyTried(draft, earlier), { sticky: true })
      }
    }
    logUpdate(`installer-launch to=${target}`)
    let failed = false
    const onError = (): void => { failed = true }
    updater.once('error', onError)
    try {
      updater.quitAndInstall(true, prepared.restart)
      if (failed) rollbackLaunchFailure()
      return !failed
    } catch (error) {
      rollbackLaunchFailure()
      logUpdate(`install-launch-failed message=${error instanceof Error ? error.message : String(error)}`)
      console.warn('[update] could not launch installer', error)
      return false
    } finally {
      updater.removeListener('error', onError)
    }
  }
  // electron-updater 没有公开清缓存的方法；它自己在下载新版本前用同一个 helper 清空 pending 目录
  const clearInstallerCache = async (): Promise<void> => {
    const updater = (await getUpdater()) as unknown as { getOrCreateDownloadHelper?: () => Promise<{ cacheDir?: string; clear?: () => Promise<void> }> }
    if (typeof updater.getOrCreateDownloadHelper !== 'function') return
    try {
      const helper = await updater.getOrCreateDownloadHelper()
      if (typeof helper?.clear !== 'function') return
      await helper.clear()
      if (helper.cacheDir) await dropStalePartialDownload(helper.cacheDir, (version) => compareAppVersions(version, state.current) > 0)
      logUpdate('installer-cache-cleared')
    } catch (error) {
      logUpdate(`installer-cache-clear-failed message=${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const launchedAt = Date.now()
  let launchPending: string | undefined
  const onUpdateDownloaded = (info?: { version?: string; downloadedFile?: string; files?: { url?: string }[]; path?: string }): void => {
    const version = info?.version
    if (!version || version !== downloadVersion || version !== state.latest || version !== feedInfo?.version) {
      versionMismatch(version)
      return
    }
    downloadVersion = undefined
    const run = ++verifyRun
    const verifyStarted = Date.now()
    state.percent = 100
    void (async () => {
      let problem: string | null
      try {
        problem = await verifyDownload({ version, file: info?.downloadedFile, name: installerName(info) })
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error)
      }
      if (run !== verifyRun) return
      if (problem) {
        logUpdate(`signature-rejected version=${version ?? '?'} reason=${problem}`)
        verifiedVersion = undefined
        cancelInstallPreparation()
        const kind = signatureProblemKind(problem)
        // 对不上的安装包不留在缓存里，免得下次被当成已下载
        if (kind === 'mismatch') {
          prefetched = undefined
          await clearInstallerCache()
          if (run !== verifyRun) return
        }
        fail('download', problem)
        state.signature = kind
        state.error = signatureProblemText(kind)
        return
      }
      logUpdate(`signature-ok version=${version} seconds=${secondsSince(verifyStarted)}`)
      verifiedVersion = version
      state.phase = 'downloaded'
      state.percent = 100
      state.error = undefined
      state.errorDetail = undefined
      state.signature = undefined
      state.failedStage = undefined
      cancelInstallPreparation()
      const notes = latestNotes?.version === version ? latestNotes : undefined
      if (prefs.pending !== version) installStalled = false
      const pendingSince = prefs.pendingSince ?? Date.now()
      void savePrefs((draft) => {
        if (notes) draft.notes = notes
        draft.pending = version
        draft.pendingSince ??= pendingSince
        if (currentExe) draft.pendingExe = currentExe
      }, { sticky: true })
      notifyChange()
      const approved = installApproved()
      if (startupInstallDue({ pending: launchPending, downloaded: version, current: state.current, automatic: state.automatic, approved, busy: busy() || heldByWindow || installing, sinceLaunchMs: Date.now() - launchedAt, waitedMs: Date.now() - (prefs.pendingSince ?? pendingSince) })) void autoInstall(version, 'startup')
      else if (!state.automatic && !approved && !installStalled) void askToInstall(version)
    })()
  }
  const askToInstall = async (version: string): Promise<void> => {
    if (askedVersion === version) return
    // 窗口在前台时由界面里的更新提醒来问，不再叠一个系统对话框
    if (focusedWindow()) {
      logUpdate(`install-ask-in-app version=${version}`)
      return
    }
    askedVersion = version
    const dialogOptions = {
      type: 'question' as const,
      title: pick('更新已下载', 'Update downloaded'),
      message: pick(`砚 ${displayVersion(version)} 已下载，签名校验通过。要安装吗？`, `Inkstone ${displayVersion(version)} has been downloaded and its signature checks out. Install it?`),
      detail: pick('安装前会先自动备份数据。选「退出时安装」会在你从托盘选「退出砚」时安装（点窗口 × 只会隐藏到托盘）；也可以随时在托盘菜单或设置 → 关于里安装。', 'Your data is backed up automatically before installing. "Install when I quit" installs it when you choose Quit from the tray (the window × only hides to the tray); you can also install from the tray menu or Settings → About.'),
      buttons: [pick('现在重启安装', 'Restart and install now'), pick('退出时安装', 'Install when I quit'), pick('以后再说', 'Later')],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    }
    const win = messageWindow()
    const answer = await (win ? dialog.showMessageBox(win, dialogOptions) : dialog.showMessageBox(dialogOptions)).catch(() => ({ response: 2 }))
    if (!isVerified(version) || installing || askedVersion !== version || state.automatic) return
    if (answer.response !== 0 && answer.response !== 1) {
      logUpdate(`install-deferred version=${version}`)
      return
    }
    // “现在重启”只授权这一次，不能失败后改成静默安装；手动预约只对本次退出有效。
    if (answer.response === 1 && !(await approveLater(version, false))) return
    logUpdate(`install-approved version=${version} when=${answer.response === 0 ? 'now' : 'quit'}`)
    if (answer.response === 0) {
      const result = await installNow(version)
      if (!result.ok && result.error) state.error = result.error
    }
  }
  const approveLater = async (version: string, automatic: boolean): Promise<boolean> => {
    if (!isVerified(version) || installing || installStalled || automatic !== state.automatic) return false
    if (automatic) {
      if (!prefs.autoInstallShown) {
        await commitPrefs((draft) => { draft.autoInstallShown = true })
      }
      if (!isVerified(version) || installing || installStalled || !state.automatic) return false
      manualQuitVersion = undefined
      pausedVersion = undefined
    } else {
      manualQuitVersion = version
    }
    return isVerified(version) && installApproved()
  }
  // 先用几条连接把安装包拼进 electron-updater 的缓存；不成就什么也不留，由它按原来的流程下载
  const prefetchInstaller = (updater: AppUpdater, version: string, name: string | undefined): Promise<void> | null => {
    const file = feedInfo?.files?.[0]
    if (!name || !file || typeof file.sha512 !== 'string' || typeof file.size !== 'number' || !Number.isSafeInteger(file.size) || file.size <= 0) return null
    const { sha512, size } = file
    const source = updater as unknown as { getOrCreateDownloadHelper?: () => Promise<{ cacheDir?: string }> }
    const helper = source.getOrCreateDownloadHelper?.bind(source)
    if (!helper) return null
    return (async () => {
      const { cacheDir } = await helper()
      if (!cacheDir) return
      const assetUrl = (target: string): string => `${RELEASES}/download/${encodeURIComponent(releaseTag(target))}/${encodeURIComponent(name.replaceAll(version, target))}`
      await downloadUpdateFile({
        url: assetUrl(version),
        ...(name.includes(version) ? { oldBlockMapUrl: `${assetUrl(state.current)}.blockmap` } : {}),
        version, name, size, sha512, admin: file.isAdminRightsRequired === true, cacheDir,
        fetchers: await downloadFetchers(),
        resolveUrl: redirectTarget,
        // 满格留给校验完成那一刻
        onProgress: (percent) => { if (downloadVersion === version) state.percent = Math.min(99, percent) },
        log: logUpdate
      })
    })().catch((error: unknown) => {
      logUpdate(`download-fallback version=${version} message=${error instanceof Error ? error.message : String(error)}`)
    })
  }
  const startDownload = (): void => {
    const version = feedInfo?.version
    if (!version || version !== state.latest) return versionMismatch(version)
    const run = ++verifyRun
    state.phase = 'downloading'
    state.percent = 0
    state.error = undefined
    state.errorDetail = undefined
    state.signature = undefined
    state.failedStage = undefined
    const name = installerName(feedInfo)
    void (async () => {
      if (!options.verifyDownload && version && name && (options.publicKeys ?? UPDATE_PUBLIC_KEYS).length > 0) {
        const fetched = await fetchSignature(version, name).catch((error: unknown) => ({ problem: error instanceof Error ? error.message : String(error) }))
        if (run !== verifyRun) return
        if ('problem' in fetched) {
          logUpdate(`signature-prefetch-failed version=${version} reason=${fetched.problem}`)
          if (/HTTP 404\b/.test(fetched.problem)) {
            fail('download', fetched.problem)
            state.signature = 'missing'
            state.error = signatureProblemText('missing')
          } else fail('download', fetched.problem)
          return
        }
      }
      downloadVersion = version
      const updater = await getUpdater()
      const prefetching = prefetchInstaller(updater, version, name)
      if (prefetching) await prefetching
      if (run !== verifyRun) return
      await updater.downloadUpdate()
    })().catch((error) => {
      if (run !== verifyRun) return
      const message = error instanceof Error ? error.message : String(error)
      logUpdate(`download-failed message=${message}`)
      fail('download', message)
    })
  }
  type LatestRelease = { tag_name: string; html_url: string; assets?: { name: string; browser_download_url?: string }[]; body?: string }
  const latestRelease = async (): Promise<LatestRelease> => {
    const response = await updateFetch(`${RELEASES_API}/latest`, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20_000) })
    if (response.ok) return await response.json() as LatestRelease
    if (response.status !== 403 && response.status !== 429) throw new Error(`GitHub HTTP ${response.status}`)
    // 网页地址不占接口额度。要 JSON 时它直接给出标签；不能靠跳转后的地址取，net.fetch 的 response.url 不可靠
    const page = await updateFetch(`${RELEASES}/latest`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) })
    const tag = page.ok ? (await page.json().catch(() => null) as { tag_name?: unknown } | null)?.tag_name : undefined
    if (typeof tag !== 'string' || !tag) throw new Error(`GitHub HTTP ${response.status}`)
    return { tag_name: tag, html_url: `${RELEASES}/tag/${encodeURIComponent(tag)}` }
  }
  let prefsLoaded: Promise<void> = Promise.resolve()
  let checking: Promise<AppUpdateStatus> | null = null
  const feedReady = (release: LatestRelease): boolean =>
    app.isPackaged && !IS_PORTABLE && !process.env.PORTABLE_EXECUTABLE_FILE && !process.env.PORTABLE_EXECUTABLE_DIR && !(release.assets && !release.assets.some((asset) => asset.name === 'latest.yml'))
  // 已下载、还没装时也去查：发布了更新的版本就改下新的（electron-updater 下载前会清掉旧安装包），没有就保持待装
  const recheckDownloaded = async (): Promise<AppUpdateStatus> => {
    const pending = verifiedVersion
    if (!pending || installing || preparing) return snapshot()
    try {
      const release = await latestRelease()
      const latest = release.tag_name.replace(/^v/i, '')
      if (compareAppVersions(latest, pending) <= 0 || !feedReady(release)) return snapshot()
      const updater = await getUpdater()
      recheckingDownloaded = true
      const result = await updater.checkForUpdates().finally(() => { recheckingDownloaded = false })
      const feedVersion = result?.updateInfo?.version
      if (result?.isUpdateAvailable === false || feedVersion !== latest) {
        logUpdate(`recheck-disagrees release=${latest} feed=${feedVersion ?? '?'}`)
        return snapshot()
      }
      // 等网络的时候可能已经开始安装或换了版本
      if (state.phase !== 'downloaded' || verifiedVersion !== pending || installing || preparing) return snapshot()
      feedInfo = result?.updateInfo
      logUpdate(`newer-than-downloaded downloaded=${pending} latest=${feedVersion}`)
      latestTag = release.tag_name
      state.latest = latest
      state.releaseUrl = release.html_url || RELEASES
      state.downloadUrl = releaseAssetUrl(release.assets, /-setup\.exe$/i)
      latestNotes = release.body?.trim() ? { version: latest, text: release.body.trim().slice(0, NOTES_MAX_CHARS) } : undefined
      cancelInstallPreparation()
      verifiedVersion = undefined
      manualQuitVersion = undefined
      askedVersion = undefined
      state.phase = 'available'
      notifyChange()
      if (state.automatic) startDownload()
    } catch (error) {
      // 查不到就继续用已下载的版本，不把状态改成出错
      logUpdate(`recheck-failed downloaded=${pending} message=${error instanceof Error ? error.message : String(error)}`)
    }
    return snapshot()
  }
  const check = (): Promise<AppUpdateStatus> => {
    if (checking) return checking
    if (state.phase === 'downloading') return Promise.resolve(snapshot())
    checking = (async () => {
      await prefsLoaded
      if (state.phase === 'downloading') return snapshot()
      if (state.phase === 'downloaded') return await recheckDownloaded()
      feedInfo = undefined
      state.phase = 'checking'; state.error = undefined; state.errorDetail = undefined; state.signature = undefined; state.failedStage = undefined
      try {
        const release = await latestRelease()
        latestTag = release.tag_name
        state.latest = release.tag_name.replace(/^v/i, ''); state.releaseUrl = release.html_url || RELEASES
        state.downloadUrl = releaseAssetUrl(release.assets, IS_PORTABLE ? /-portable\.exe$/i : /-setup\.exe$/i)
        latestNotes = release.body?.trim() ? { version: state.latest, text: release.body.trim().slice(0, NOTES_MAX_CHARS) } : undefined
        const newer = compareAppVersions(state.latest, state.current) > 0
        if (!newer) state.phase = 'current'
        else if (!feedReady(release)) state.phase = 'manual'
        else {
          let feedMissing = false
          const updater = await getUpdater()
          const result = await updater.checkForUpdates().catch((error: unknown) => { if (release.assets) throw error; feedMissing = true; return null })
          if (feedMissing) state.phase = 'manual'
          else if (!result?.updateInfo || result.updateInfo.version !== state.latest || result.isUpdateAvailable === false) versionMismatch(result?.updateInfo?.version)
          else {
            feedInfo = result.updateInfo
            state.phase = 'available'
          }
        }
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error)
        fail('check', raw)
        logUpdate(`check-failed message=${raw}`)
      }
      if (state.phase === 'available' && state.automatic) startDownload()
      return snapshot()
    })().finally(() => { checking = null })
    return checking
  }
  ipc.handle('yan:update:status', async () => { await prefsLoaded; return snapshot() })
  ipc.handle('yan:update:check', check)
  let automaticRevision = 0
  const disableAutomatic = (): Promise<void> => {
    if (state.automatic) askedVersion = undefined
    state.automatic = false
    if (approval?.requiresAutomatic) {
      const prepared = approval
      approval = null
      rollbackPreparedCount(prepared)
    }
    return commitPrefs((draft) => { draft.automatic = false }, { sticky: true })
  }
  ipc.handle('yan:update:automatic', async (enabled: boolean) => {
    await prefsLoaded
    if (IS_PORTABLE || enabled !== true) {
      await disableAutomatic()
    } else {
      const enabling = !state.automatic
      await commitPrefs((draft) => {
        draft.automatic = true
        if (enabling) draft.autoInstallShown = true
      })
      // 较晚的关闭已经重放；只有真正落盘且未被关闭的开启才授权。
      if (prefs.automatic) {
        ++automaticRevision
        state.automatic = true
        if (enabling) askedVersion = pausedVersion = undefined
      }
    }
    if (state.phase === 'available' && state.automatic) startDownload()
    return snapshot()
  })
  ipc.handle('yan:update:whatsNew', async (): Promise<AppUpdateWhatsNew | null> => {
    await prefsLoaded
    // 只刷新发布说明，不能用并发读取的旧偏好恢复已取消的授权或覆盖待装版本。
    const revision = automaticRevision
    const disk = await readPrefsFromDisk()
    if (disk.kind === 'error' || disk.kind === 'corrupt') {
      if (revision !== automaticRevision) return null
      if (disk.kind === 'error') {
        if (!disk.corrupt) return null
        prefsReadFailure = disk.error
      }
      await disableAutomatic().catch(() => undefined)
      return null
    }
    const saved = disk.kind === 'ok' ? disk.value : {}
    const seenVersion = saved.seenVersion
    const savedNotes = saved.notes?.version === state.current ? saved.notes : undefined
    const version = state.current
    if (seenVersion === version) return null
    if (!seenVersion) {
      await savePrefs((draft) => { draft.seenVersion = version }, { sticky: true })
      return null
    }
    let notes = savedNotes?.text ?? (prefs.notes?.version === version ? prefs.notes.text : '')
    if (!notes) {
      const response = await updateFetch(`${RELEASES_API}/tags/v${version}`, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15_000) }).catch(() => null)
      if (!response || response.status === 403 || response.status === 429) return null
      const release = response.ok ? await response.json().catch(() => null) as { body?: string } | null : null
      notes = release?.body?.trim().slice(0, NOTES_MAX_CHARS) ?? ''
    }
    if (notes) return { version, notes }
    await savePrefs((draft) => { draft.seenVersion = version }, { sticky: true })
    return null
  })
  ipc.handle('yan:update:whatsNewSeen', async (version: unknown) => {
    await prefsLoaded
    if (version !== state.current) return
    await savePrefs((draft) => {
      draft.seenVersion = state.current
      delete draft.notes
    }, { sticky: true })
  })
  ipc.handle('yan:update:installLater', async (version, automatic) => {
    await prefsLoaded
    if (await approveLater(version, automatic)) logUpdate(`install-approved version=${version} when=later source=app`)
    return snapshot()
  })
  ipc.handle('yan:update:download', async (version) => {
    await prefsLoaded
    const retryableDownload = state.phase === 'error' && state.failedStage === 'download' && !state.signature
    if (!version || version !== state.latest || (state.phase !== 'available' && !retryableDownload)) return snapshot()
    startDownload()
    return snapshot()
  })
  const installNow = async (version: string): Promise<{ ok: boolean; error?: string; backup?: BackupSummary }> => {
    await prefsLoaded
    if (!isVerified(version)) return { ok: false, error: updateChangedText() }
    if (busy()) return { ok: false, error: pick('请等任务结束并保存文件后再重启安装', 'Finish running tasks and save your files, then restart to install') }
    if (installing) return { ok: true }
    setInstalling('backup')
    let scheduled = false
    let backup: BackupSummary | null = null
    try {
      revokeQuitApproval()
      try {
        backup = await runBackup(true)
        state.error = undefined
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        logUpdate(`pre-install-backup-failed ${errorDetail(error)}`)
        const options = {
          type: 'warning' as const,
          title: pick('安装前备份失败', 'Pre-install backup failed'),
          message: pick('这次更新前的自动备份没有完成，还要现在安装吗？', 'The automatic backup before this update did not finish. Install anyway?'),
          detail: pick(`原因：${reason}\n\n没有备份就安装，更新后出问题时无法用本次备份恢复。`, `Reason: ${reason}\n\nWithout a backup, a problem after updating cannot be recovered from this backup.`) + `\n\n${appLogNote()}`,
          buttons: [pick('继续安装', 'Install anyway'), pick('取消', 'Cancel')],
          defaultId: 1,
          cancelId: 1,
          noLink: true
        }
        const win = messageWindow()
        const answer = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
        if (answer.response !== 0) {
          state.error = pick('安装前自动备份失败，已取消安装', 'The pre-install backup failed; installation was canceled')
          return { ok: false, error: state.error }
        }
      }
      if (busy()) {
        state.error = pick('备份期间有新任务开始，已取消这次重启安装', 'A task started during the backup; this restart was canceled')
        return { ok: false, error: state.error }
      }
      if (!isVerified(version)) return { ok: false, error: updateChangedText() }
      scheduled = true
      setInstalling('restart')
      setTimeout(() => {
        if (busy()) {
          setInstalling()
          state.error = pick('备份之后又有任务开始，暂时不重启安装；等任务结束后再点安装', 'A task started after the backup; not restarting to install yet. Try again when the task finishes')
          return
        }
        if (!isVerified(version)) {
          setInstalling()
          return
        }
        state.error = undefined
        void requestRestart('manual', version, backup ?? undefined).then((accepted) => { if (!accepted) setInstalling() })
      }, 300)
      return { ok: true, ...(backup ? { backup } : {}) }
    } finally {
      if (!scheduled) setInstalling()
    }
  }
  ipc.handle('yan:update:install', installNow)

  const autoInstall = async (version: string, source: 'startup' | 'idle'): Promise<void> => {
    launchPending = undefined
    setInstalling('backup')
    state.startupInstall = version
    let scheduled = false
    try {
      const summary = await runBackup().catch((error: unknown) => {
        logUpdate(`auto-backup-failed source=${source} ${errorDetail(error)}`)
        // 没有备份就不自动装；这次运行里改为提醒用户自己决定
        if (verifiedVersion === version) pausedVersion = version
        return null
      })
      if (!summary || !state.automatic || busy() || heldByWindow || !isVerified(version) || !installApproved()) return
      if (source === 'idle' && !idleNow()) return
      setInstalling('restart')
      scheduled = await requestRestart(source, version, summary)
    } finally {
      if (!scheduled) {
        idleRetryAt = Date.now() + IDLE_RETRY_MS
        setInstalling()
        state.startupInstall = undefined
      }
    }
  }

  let idleRetryAt = 0
  const idleNow = (): boolean => !heldByWindow && options.idle?.() === true
  const idleTick = (): void => {
    const version = verifiedVersion
    if (!version || !state.automatic || installing || preparing || intent || checking || Date.now() < idleRetryAt) return
    if (!installApproved() || busy() || !idleNow()) return
    void autoInstall(version, 'idle')
  }
  ipc.handle('yan:update:hold', async (held: unknown) => { heldByWindow = held === true })
  if (options.idle) setInterval(idleTick, options.idlePollMs ?? IDLE_POLL_MS).unref()

  prefsLoaded = readPrefsFromDisk().then(async (loaded) => {
    let dirty = false
    if (loaded.kind === 'error') {
      prefsReadFailure = loaded.error
      prefs = { automatic: false }
    } else if (loaded.kind === 'corrupt') {
      prefsReadFailure = undefined
      prefs = { automatic: false }
      dirty = true
    } else {
      prefsReadFailure = undefined
      prefs = loaded.kind === 'ok' ? loaded.value : {}
    }
    const pendingExe = normalizeInstallExe(prefs.pendingExe)
    const samePendingExe = !pendingExe || !currentExe || pendingExe === currentExe
    if (prefs.pending && compareAppVersions(state.current, prefs.pending) >= 0) {
      if (samePendingExe) {
        delete prefs.pending
        delete prefs.pendingExe
        delete prefs.pendingSince
        applyTried(prefs, undefined)
        dirty = true
      } else if (currentExe && prefs.installTriedByExe?.[currentExe]) {
        applyTried(prefs, undefined)
        dirty = true
      }
    }
    const tried = readTried(prefs.pending)
    if (!tried && ((currentExe && prefs.installTriedByExe?.[currentExe]) || (prefs.installTried && (!currentExe || !prefs.installTried.exe || normalizeInstallExe(prefs.installTried.exe) === currentExe)))) {
      applyTried(prefs, undefined)
      dirty = true
    }
    if (dirty) void savePrefs()
    installStalled = installRestartsExhausted(tried)
    launchPending = installStalled || !samePendingExe ? undefined : prefs.pending
    state.automatic = IS_PORTABLE ? false : prefs.automatic !== false
    if (!app.isPackaged) {
      void getUpdater().catch(() => undefined)
      return
    }
    await getUpdater().catch(() => undefined)
    // 没有待装的版本（已经装上了，或从没下载过）：清掉 electron-updater 缓存里留下的安装包。
    // 要在启动检查之前做完，免得清到这次新下载的文件
    if ((loaded.kind === 'ok' || loaded.kind === 'missing') && !prefs.pending && !IS_PORTABLE) await clearInstallerCache()
    const kept = prefs.pending ? updateKeptReason(process.argv) : undefined
    if (process.argv.includes('--updated')) logUpdate(`relaunched-by-installer current=${state.current}${kept ? ` kept=${kept}` : ''}`)
    if (prefs.pending) logUpdate(`launch current=${state.current} pending=${prefs.pending} restarts=${tried?.count ?? 0} stalled=${installStalled ? 'yes' : 'no'} exe=${process.execPath}`)
    if (tried && !tried.notified && (installStalled || (kept && tried.manual))) {
      void savePrefs((draft) => applyTried(draft, { ...tried, notified: true }), { sticky: true })
      notifyInstallStalled(tried, kept)
    }
    void check()
    setInterval(() => { void check() }, BACKGROUND_CHECK_MS).unref()
  })
  const pendingVersion = (): string | undefined => isVerified(verifiedVersion) && !installing ? verifiedVersion : undefined
  const installFromTray = async (version: string): Promise<void> => {
    const result = await installNow(version)
    if (result.ok || !result.error) return
    const win = messageWindow()
    const box = { type: 'info' as const, title: pick('暂时不能更新', 'Cannot update yet'), message: result.error, buttons: [pick('知道了', 'OK')], noLink: true }
    void (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box)).catch(() => undefined)
  }
  return { prepareInstallOnQuit, cancelInstallPreparation, installAfterShutdown, pendingVersion, installFromTray }
}
