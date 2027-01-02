import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { stripIpcErrorPrefix } from '../shared/ipc-error'
import { FRICTION_CAPTURE_CHANNEL, FRICTION_OPEN_CHANNEL } from '../shared/friction'
import {
  CANVAS_CAPTURE_CHANNEL,
  HTML_EDIT_APPLY_CHANNEL,
  HTML_EDIT_UNDO_CHANNEL,
  SEARCH_OPS_READ_CHANNEL,
  SEARCH_SITE_ICON_CHANNEL,
  VIDEO_EXPORT_CANCEL_CHANNEL,
  VIDEO_EXPORT_PROGRESS_CHANNEL,
  VIDEO_EXPORT_START_CHANNEL
} from '../shared/ipc'
import type {
  OAuthLoginEvent,
  DeepLinkIntent,
  MainPush,
  YanBridge,
  VideoExportProgress
} from '../shared/ipc'
import type { AndroidFrame } from '../shared/android-sdk'
import type { AuxPush, QuickAskSubmit } from '../shared/aux-types'
import type { IpcArgs, IpcChannel, IpcResult } from '../shared/ipc-channels'

const invokeUnmapped = (ch: string, ...args: unknown[]): Promise<unknown> =>
  ipcRenderer.invoke(ch, ...args).catch((error: unknown) => {
    if (error instanceof Error) {
      const message = stripIpcErrorPrefix(error.message)
      if (message !== error.message) throw new Error(message)
    }
    throw error
  })

const invoke = <C extends IpcChannel>(ch: C, ...args: IpcArgs<C>): Promise<IpcResult<C>> =>
  invokeUnmapped(ch, ...args) as Promise<IpcResult<C>>

const call = <C extends IpcChannel>(ch: C) => (...args: IpcArgs<C>): Promise<IpcResult<C>> => invoke(ch, ...args)

type BoundMethods<P extends string, K extends string> = {
  [Name in K]: `${P}:${Name}` extends infer C
    ? C extends IpcChannel
      ? (...args: IpcArgs<C>) => Promise<IpcResult<C>>
      : never
    : never
}

function bind<P extends string, const K extends string>(
  prefix: P,
  methods: readonly (K & (`${P}:${K}` extends IpcChannel ? K : never))[]
): BoundMethods<P, K> {
  const out = {} as Record<string, (...args: unknown[]) => Promise<unknown>>
  for (const name of methods) out[name] = (...args) => invokeUnmapped(`${prefix}:${name}`, ...args)
  return out as unknown as BoundMethods<P, K>
}

function listen<T>(channel: string, cb: (payload: T) => void, requireTruthy = false): () => void {
  const listener = (_e: Electron.IpcRendererEvent, payload: T): void => {
    if (!requireTruthy || payload) cb(payload)
  }
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

let rendererReadySent = false

const api: YanBridge = {
  ...bind('yan', [
    'start', 'send', 'steerQueued', 'removeQueued', 'queueEdit', 'abort',
    'newSession', 'selectSession', 'moveSession', 'setSessionArchived', 'translateText',
    'archivedCompression', 'setSessionPinned', 'setSessionSnoozed', 'setSessionMarkedUnread',
    'setVisibleRunnerSessions', 'nativeSession', 'runnerStatuses',
    'compact', 'compactionInfo', 'renameSession', 'fork', 'clone', 'exportHtml', 'deleteSession', 'restoreSession',
    'listArtifactLibrary', 'saveInlineArtifact', 'runBash', 'abortBash',
    'listModels', 'setModel', 'setThinking', 'listThinkingLevels', 'listCommands',
    'setAutoCompaction', 'setAutoRetry', 'piRuntimePrefs', 'piNativeSettings', 'setPiNativeSettings',
    'pendingUiRequests', 'resyncView', 'setSteeringMode', 'setFollowUpMode', 'abortRetry',
    'cycleModel', 'cycleModelBack', 'cycleThinking', 'lastAssistantText', 'piInfo', 'redetectPi',
    'getState', 'agentStatus', 'getMessages', 'getStats', 'cachedTitles', 'manualTitles',
    'setManualTitle', 'regenerateTitle', 'refreshTodos', 'listSessions', 'listAllSessionRefs',
    'searchSessions', 'resolveSessionLink', 'sessionExclusiveMemories', 'usageStats', 'setMagpieSync', 'yearRecap', 'yearMaterial', 'writeYearLetter', 'cancelYearLetter',
    'usageRates', 'peekSession', 'authProviders', 'codexLogin', 'codexLoginCancel',
    'oauthAccounts', 'oauthAccountSwitch', 'oauthAccountRemove', 'oauthAccountRename',
    'oauthLogin', 'oauthLoginAnswer', 'oauthLoginCancel', 'clearAuth',
    'apiKeys', 'addApiKey', 'checkApiKey', 'switchApiKey', 'renameApiKey', 'removeApiKey',
    'authFileInfo', 'credentialBackups', 'removeCredentialBackups', 'portablePasswordState', 'setPortablePassword',
    'accountQuota', 'accountResetCredit', 'codexAccounts', 'codexAccountSwitch', 'codexAccountRemove',
    'toolchainStatus', 'gitRuntimeStatus', 'gitRuntimeInstall', 'gitRuntimeCancel', 'gitRuntimeRemove',
    'customProviders', 'saveCustomProvider', 'discoverCustomModels', 'syncCustomProviderModels',
    'detectLocalModels', 'localLaunchers', 'saveLocalLauncher', 'renameLocalModel', 'addLocalModel',
    'removeLocalModel', 'pickLocalLauncher', 'detectLocalLauncher', 'removeCustomProvider', 'testCustomProvider',
    'completePath', 'pickImages', 'describeFiles', 'savePastedText', 'quoteSession',
    'readFileText', 'readPreview', 'readPreviewBytes', 'prepareHtmlArtifact', 'releaseHtmlArtifact',
    'prepareHtmlWidget', 'statPreview', 'projectMemory', 'getSettings', 'patchSettings', 'loginStartup',
    'openNetworkSettings', 'removeGuardAllowRoot', 'pickCwd', 'setCwd', 'respondUi', 'extendUi', 'startUiTimer',
    'notifyAttention', 'openPath', 'logsDir', 'backup', 'revealPath', 'exportHtmlImage',
    'getZoom', 'setUiScale', 'searchFileContents', 'readEditableFile', 'writeEditableFile', 'providerQuota', 'quotaResume', 'sessionTimer'
  ]),
  probeMode: process.argv.includes('--yan-isolated-probe'),
  windowMaterial: (process.argv.find((a) => a.startsWith('--yan-window-material=')) ?? '').slice('--yan-window-material='.length),
  isProbe: !!process.env.YAN_PROBE,
  pathForFile: (file) => webUtils.getPathForFile(file),

  answerApproval: call('yan:approvalAnswer'),
  holdApproval: call('yan:approvalHold'),
  pendingApprovals: call('yan:approvalPending'),
  sessionGrants: call('yan:sessionGrants'),
  revokeSessionGrants: call('yan:revokeSessionGrants'),
  pickFilePaths: call('yan:pickFiles'),
  changeProjectDirectory: call('yan:project:changeDirectory'),
  stashImages: call('yan:image:stash'),
  copyImage: call('yan:image:copy'),
  saveImage: call('yan:image:save'),
  listDir: (rel, showHidden, context) => invoke('yan:listDir', rel, showHidden === true, context),
  watchDirs: call('yan:files:watch'),
  reportUnsavedFiles: call('yan:files:unsaved'),
  searchFileNames: call('yan:files:searchNames'),

  pinnedNetwork: { status: call('yan:pinnedNetworkStatus') },
  antigravity: bind('yan:antigravity', ['discover', 'quota', 'setMode']),
  appUpdate: bind('yan:update', ['status', 'check', 'automatic', 'download', 'install', 'installLater', 'hold', 'whatsNew', 'whatsNewSeen']),
  runs: bind('yan:runs', ['snapshot', 'markSeen']),
  sessionTransfer: {
    exportSession: call('yan:sessionTransfer:export'),
    importSession: call('yan:sessionTransfer:import'),
    sessionMarkdown: call('yan:sessionTransfer:markdown')
  },
  checkpoints: bind('yan:checkpoints', ['list', 'preview', 'restore', 'undo', 'assess', 'sessionChanges', 'fileDiff', 'revertFile']),
  plugins: bind('yan:plugins', ['action', 'invoke']),
  canvas: { capture: call(CANVAS_CAPTURE_CHANNEL) },
  friction: { capture: call(FRICTION_CAPTURE_CHANNEL), openFolder: call(FRICTION_OPEN_CHANNEL) },
  telemetry: bind('yan:telemetry', ['status', 'reportError', 'feedback', 'feedbackLog']),
  htmlEdit: { apply: call(HTML_EDIT_APPLY_CHANNEL), undo: call(HTML_EDIT_UNDO_CHANNEL) },
  videoExport: {
    start: call(VIDEO_EXPORT_START_CHANNEL),
    cancel: call(VIDEO_EXPORT_CANCEL_CHANNEL),
    onProgress: (cb) => listen<VideoExportProgress>(VIDEO_EXPORT_PROGRESS_CHANNEL, cb, true)
  },
  subagents: {
    ...bind('yan:subagents', ['snapshot', 'list', 'get', 'start', 'askSideQuestion', 'stop', 'send', 'dismiss', 'merge', 'discard', 'watch', 'storage', 'clearedUsage']),
    clearFinished: call('yan:subagents:clear')
  },
  workflows: {
    ...bind('yan:workflows', ['list', 'pause', 'resume', 'stop', 'modelCalls', 'modelIo']),
    modelCall: call('yan:workflows:model-call')
  },
  sources: bind('yan:sources', ['list', 'addImage', 'verifyFiles', 'link']),
  searchOps: { read: call(SEARCH_OPS_READ_CHANNEL), siteIcon: call(SEARCH_SITE_ICON_CHANNEL) },
  packages: {
    ...bind('yan:packages', ['search', 'exportPlugin', 'addMcp', 'minecraft', 'codegraphStatus', 'codegraphIndex', 'list', 'action']),
    catalog: (refresh) => invoke('yan:packages:catalog', refresh === true)
  },
  market: bind('yan:market', ['overview', 'search', 'inspectPi', 'adaptPi', 'installMcp', 'installArchive', 'removeArchive', 'saveSources']),
  piCustom: bind('yan:piCustom', [
    'stack', 'readInstruction', 'saveInstruction', 'packageComponents', 'savePackageComponents',
    'toggleLocalExtension', 'createLocalExtension', 'createLocalSkill', 'openPath', 'reloadSession',
    'readProjectSettings', 'saveProjectSettings', 'saveProjectSettingsRaw',
    'readModelsJson', 'saveCustomProvider', 'removeCustomProvider',
    'listProfiles', 'saveProfile', 'deleteProfile', 'applyProfile', 'cancelProfile'
  ]),
  image: bind('yan:image', ['config', 'update', 'setKey', 'clearKey']),
  search: bind('yan:search', ['apiConfig', 'setApiKey', 'clearApiKey', 'setApiHintDismissed']),
  computerUse: bind('yan:computerUse', ['status', 'resolveInteraction', 'set']),
  capabilities: {
    ...bind('yan:capabilities', [
      'readGlobalInstructions', 'saveGlobalInstructions', 'promptDirectories', 'openPromptDirectory',
      'createPromptTemplate', 'discover', 'revealSkill', 'verify', 'verification',
      'mcpServices', 'changeMcpService', 'applyMcpServices'
    ]),
    snapshot: call('yan:capabilities:settings'),
    sessionSkill: (action, name, expectedSessionId) => invoke('yan:capabilities:sessionSkill', { action, name, expectedSessionId }),
    manageSkill: (action, scope, dir) => invoke('yan:capabilities:manageSkill', { action, scope, dir })
  },
  git: {
    ...bind('yan:git', ['state', 'refs', 'action', 'remotes', 'untracked', 'changes', 'screenPaths', 'diff', 'worktrees']),
    identity: (cwd, refresh) => invoke('yan:git:identity', cwd, refresh === true)
  },
  github: bind('yan:github', [
    'status', 'createDefaults', 'list', 'action', 'candidates', 'detail', 'diff', 'openUrl',
    'account', 'repos', 'searchRepos', 'clone', 'cancelClone', 'createProject', 'branches', 'defaultCloneDir'
  ]),
  autoBackups: { list: call('yan:backup:autoList'), trash: call('yan:backup:autoTrash'), restoreCore: call('yan:backup:autoRestoreCore') },
  storage: bind('yan:storage', ['info', 'pick', 'schedule', 'cancel', 'trashOldCopy']),
  incompleteRestores: { list: call('yan:backup:incomplete'), trash: call('yan:backup:incompleteTrash') },
  attachments: bind('yan:attachments', ['usage', 'read', 'copyMessage', 'prune']),
  browser: bind('yan:browser', [
    'activateSession', 'getState', 'open', 'observe', 'network', 'newTab', 'switchTab', 'closeTab', 'close',
    'navigate', 'siteAccess', 'remoteImage', 'allowedSites', 'addAllowedSite', 'removeAllowedSite', 'clearAllowedSites',
    'siteAskAnswer', 'back', 'forward', 'reload', 'stop', 'openExternal', 'releaseUserControl', 'openExternalChrome',
    'closeExternalChrome', 'clearData', 'loginImportSources',
    'importFirefoxLogin', 'startLoginImport', 'showLoginImportExtension', 'loginImportStatus', 'cancelLoginImport',
    'userBrowserStatus', 'showUserBrowserExtension', 'setPermission', 'setBounds', 'setVisible', 'snapshot',
    'setViewport', 'localServers', 'stopLocalServer'
  ]),
  office: bind('yan:office', ['preview']),
  voice: bind('yan:voice', ['available', 'prepare', 'status', 'plan', 'download', 'cancel', 'pick', 'transcribe']),
  android: {
    ...bind('yan:android', ['status', 'install', 'cancel', 'openSdkDir', 'devices', 'boot', 'watch', 'control']),
    onFrame: (cb) => listen<AndroidFrame>('yan:android-frame', cb)
  },
  remote: bind('yan:remote', [
    'status', 'configure', 'cancelPairing', 'revoke', 'forget', 'setSsh', 'setDesktop', 'sshRetry',
    'allowFirewall', 'openOptionalFeatures', 'relayPair', 'relayCancel', 'relayRevoke', 'relayForget',
    'resetIdentity', 'computers', 'pairComputer', 'saveComputer', 'refreshComputer', 'removeComputer',
    'openComputerSsh', 'installSshClient', 'showControl', 'controlBounds', 'sshTargets'
  ]),
  sessionShare: bind('yan:share', ['start', 'get', 'stop', 'removeViewer']),
  watch: bind('yan:watch', ['join', 'list', 'refresh', 'leave']),
  terminal: {
    ...bind('yan:terminal', ['available', 'list', 'start', 'write', 'resize', 'kill', 'attach', 'clear', 'processes', 'jobs']),
    stopJob: call('yan:terminal:jobStop'),
    clearJobs: call('yan:terminal:jobsClear')
  },
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    maximize: () => ipcRenderer.send('win:maximize'),
    close: () => ipcRenderer.send('win:close'),
    ...bind('win', ['setAlwaysOnTop', 'requestExit', 'lifecycle'])
  },

  onOAuthEvent: (cb) => listen<OAuthLoginEvent>('yan:oauth', cb),
  onPush: (cb) => {
    const off = listen<MainPush>('yan:push', cb)
    if (!rendererReadySent) {
      rendererReadySent = true
      ipcRenderer.send('yan:renderer-ready')
      const networkChanged = (): void => ipcRenderer.send('yan:remote-network-change')
      const page = globalThis as typeof globalThis & Partial<EventTarget>
      page.addEventListener?.('online', networkChanged)
      const connection = (page.navigator as (Navigator & { connection?: EventTarget }) | undefined)?.connection
      connection?.addEventListener('change', networkChanged)
    }
    return off
  },
  onFilesChanged: (cb) => listen<{ watchId: string; dir: string }>('yan:files-changed', cb, true),
  onHotkey: (cb) => listen<{ action: 'cycleModel' | 'cycleModelBack' | 'cycleThinking' }>('yan:hotkey', (p) => cb(p.action)),
  onDeepLink: (cb) => listen<DeepLinkIntent>('yan:deeplink', cb),
  setHotkeyGuard: (paused) => ipcRenderer.send('yan:hotkey-guard', Boolean(paused)),
  setMotionPreference: (reduced) => ipcRenderer.send('yan:motion-preference', Boolean(reduced))
}

const auxApi = {
  quickAsk: {
    state: (): Promise<unknown> => invokeUnmapped('yan:aux:quick-ask:state'),
    submit: (payload: QuickAskSubmit): Promise<unknown> => invokeUnmapped('yan:aux:quick-ask:submit', payload),
    close: (): void => ipcRenderer.send('yan:aux:quick-ask:close')
  },
  onPush: (cb: (msg: AuxPush) => void): (() => void) => listen<AuxPush>('yan:aux:push', cb)
}

contextBridge.exposeInMainWorld('auxBridge', auxApi)
contextBridge.exposeInMainWorld('yan', api)
