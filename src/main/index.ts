import './exe-search-guard'
import { setUserHandoffRelease } from './browser/user-handoff'
import { isAgentContextExtension, nativePiToolsSupported } from '../shared/agent-context'
import { hasSingleInstanceLock, storageMoveReady } from './storage-move-boot'
import { pick } from '../shared/ui-lang'
import { popupOn } from '../shared/attention-policy'
import { idleInstallReady } from '../shared/app-update'
import { app, shell, BrowserWindow, crashReporter, dialog, screen, Menu, Notification, Tray, nativeImage, nativeTheme, powerMonitor, session } from 'electron'
import { unsavedFiles } from './unsaved-files'
import { disposeFileNameSearch } from './file-name-search'
import { disposeUsageStatsWorker, readUsageStatsOffThread } from './usage-stats-host'
import { disposeSessionSearch } from './session-search'
import { accountQuotaReport } from './account-quota'
import { noteClaudeRuns } from './claude-usage'
import { providerQuotaWithFallback } from './quota'
import { createQuotaCache, readTextHead, remoteJobsFor, remoteQuotaOf, remoteStopJob, remoteSubagentPatch, remoteUsageOf, remoteWorkflowControl, remoteWorkflowsFor } from './remote-activity'
import { stopTerminalJob } from './terminal-job-stop'
import { disposeGitReadHost } from './git-read-host'
import { disposeContentSearch } from './file-content-search'
import { join, dirname, isAbsolute, resolve } from 'node:path'
import { release as osRelease } from 'node:os'
import { identifyAppRequests } from './net-identity'
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { logMainEvent, mainLogDir as crashLogDir } from './main-log'
import { createMainStallMonitor } from './event-loop-stall'
import { warmSystemOemCodePage } from './mcp/stderr-decode'
import { appLog, appLogDir, appLogNote, captureConsoleToAppLog, consoleOnly, errorDetail, logAppStartup } from './app-log'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { loadModelPricing } from './model-pricing'
import { AgentController, type CapabilityAuthorizationChoice, type CapabilityAuthorizationPrompt, type ExternalApiConfirmationRequest, type ToolConsentPrompt } from './agent'
import { applyRememberedModel, restoreUnsavedSelection } from './model-default'
import { applyDefaultSessionSpeed } from './session-speed'
import { applyTurnTimings, readTurnTimings, timingKey, turnTimingFile } from './turn-timing-store'
import { RunnerRegistry } from './runners'
import { createRunsHost, type RunsHost } from './runs-host'
import { createAttentionService, createTaskbarThrottle, createTrayResources, type AttentionMenuNode, type AttentionService, type AttentionWindowPort, type TraySelectTarget } from './attention'
import { createAuxWindows, quickAskSessionTarget, registerAuxIpc, submitQuickAsk, type AuxWindows } from './windows'
import { createRendererRecovery } from './windows/renderer-recovery'
import { registerDeepLinkProtocol, windowDeepLinkRouter, type DeepLink } from './deeplink'
import { approvalNoticeTitle, createAttentionNotices, noticeLang, terminalNoticeText } from './attention-notice'
import { RunnerVisibility } from './runner-reclaim'
import { outsideScope } from './guard-roots'
import { getSettings, patchSettings } from './settings'
import { clearOwnedNativeCompactionLines } from './native-compaction-line'
import { AUTO_COMPACT_WINDOW_RATIO, DEFAULT_AUTO_COMPACT_TOKENS } from '../shared/context-limits'
import { registerWorkspaceDataIpc } from './ipc/workspace-data-ipc'
import { getSessionLayout, moveSessionLayout, rememberSession } from './session-layout'
import { disposeKeepAwake, updateKeepAwake, watchPowerSource } from './keep-awake'
import { rewriteSessionCwd, movedSessionContinuationPrompt, beginSessionMove, restoreSessionHeaderCwd, type SessionMoveAnswer, type SessionMovePrompt, type SessionMoveLease } from './session-move'
import { resolveSessionOpenTarget } from './session-open-target'
import { historyFiles, readChainMessages } from './session-history'
import { normalizeChainKey } from '../shared/session-chain'
import { clearSessionReaderCaches, readIndexedSessionPage, sessionSnapshotReusable } from './session-reader'
import { historyPreviewVersion } from './session-preview'
import { localizeImage } from './image-store'
import { ArtifactStore, sessionArtifactDir } from './artifacts'
import { registerHtmlArtifactProtocol, guardHtmlArtifactFrames, htmlArtifactPreviews } from './html-artifact-preview'
import { attachPinnedNetworkGuard, shutdownPinnedNetworkGuard, systemRoute } from './net/pinned-network'
import { configurePiSystemProxy } from './net/pi-system-proxy'
import { pinnedGuardNotice, type PinnedGuardNotice } from './pinned-guard-notice'
import { readRepoState } from './git-service'
import { configureWriteContext } from './git-actions'
import { configurePackageContext, installManagedPiPackage, listPackages } from './packages'
import { acquisitionServiceFor } from './capabilities/acquisition-service'
import { PackageAuthorizationService } from './capabilities/package-authorization-service'
import { createPiPackageActivationHostPorts } from './capabilities/pi-package-activation-host'
import { PiPackageActivationScheduler, createPiPackageActivationTicker } from './capabilities/pi-package-scheduler'
import { smokeStagedPiPackage } from './capabilities/pi-package-smoke'
import { allowTrust, trustStatus } from './project-trust'
import { askPackageConsent } from './capabilities/package-consent'
import { resolvePi } from './protocol'
import { applyZoom, clampScale, peekUiScale, stepScale, zoomState } from './zoom'
import { BrowserController, DOWNLOAD_CONFIRM_BYTES, type LargeDownload } from './browser'
import { userBrowser } from './user-browser/service'
import { shouldRegisterBridge } from './user-browser/native-host'
import { openableExternalUrl } from './external-url'
import { disposeTerminals, hasBlockedTerminal, hasOpenTerminal, hasWorkingTerminal, onTerminalRemoved, readTerminal, setTerminalSink, terminalProcessId } from './terminal'
import { agentTerminalIds } from './terminal-agent'
import { installLocalServerControl } from './browser/local-server-owner'
import { installSessionPermissionBoundary, trustedFrameTrust } from './browser/permission-boundary'
import { choiceFromResponse, needsQuitConfirm, parseProbeChoice, quitPrompt, quitReasons, type ExitChoice, type QuitActivity } from './quit-guard'
import { runShutdownSteps } from './shutdown'
import { piTreeRegistry } from './process-tree'
import { createIpcRegistrar } from './ipc/registrar'
import { discoverAntigravityModels, knownAntigravityModels, registerAntigravityIpc } from './ipc/antigravity-ipc'
import { ANTIGRAVITY_PROVIDER } from '../shared/antigravity'
import { registerBrowserIpc } from './ipc/browser-ipc'
import { registerAgentIpc, type PinnedSendTarget } from './ipc/agent-ipc'
import { registerSettingsIpc } from './ipc/settings-ipc'
import { registerShellIpc } from './ipc/shell-ipc'
import { registerSessionBrowserCleanup } from './session-browser-cleanup'
import { createPreviewSiteGate } from './preview-site-gate'
import { registerTerminalIpc } from './ipc/terminal-ipc'
import { listTerminalJobs, onTerminalJobs } from './terminal-jobs'
import { registerRemoteIpc } from './ipc/remote-ipc'
import { createRemoteComputers, type RemoteComputers } from './remote-computers'
import { createRemoteControlPanel, type RemoteControlPanel } from './remote-control-panel'
import { setRemoteController } from './remote-targets'
import { RemoteDesktopHost } from './remote-desktop-host'
import { resetRemoteSshTunnels, setRemoteControlSshDir } from './remote-control-ssh-targets'
import { registerWatchIpc } from './ipc/watch-ipc'
import { WatchClient } from './watch-client'
import { registerOfficeIpc } from './ipc/office-ipc'
import { registerGitIpc } from './ipc/git-ipc'
import { registerGithubIpc } from './ipc/github-ipc'
import { registerSourcesIpc } from './ipc/sources-ipc'
import { preserveSearchOp, registerSearchOpsIpc } from './ipc/search-ops-ipc'
import { registerCapabilitiesIpc } from './ipc/capabilities-ipc'
import { refreshMinecraftPluginOnStartup, registerPackagesIpc } from './ipc/packages-ipc'
import { registerMarketIpc } from './ipc/market-ipc'
import { registerPiCustomIpc } from './ipc/pi-custom-ipc'
import { BundledPlugins } from './bundled-plugins'
import { COMMANDCODE_PROXY_PLUGIN, ensureCommandCodeProxyProvider } from './commandcode-proxy-provider'
import { installServicesFor } from './install-services'
import { loadPluginCatalog } from './plugin-catalog'
import { sendSubscriptionPing, subscriptionAccountLabel, subscriptionSignedIn, subscriptionWindows } from './subscription-accounts'
import { dailyRequests } from './subscription-schedule'
import { appModelRuntime, completePluginText, setModelCallProviderExtensions } from './plugin-completion'
import { callModel } from './model-call'
import { ProjectMemory } from './memory/project-memory'
import { cwdKey } from './memory/memory-history'
import { runModelAsk } from './model-ask'
import { decideQuotaResume } from '../shared/quota-resume'
import { configurePluginCommands } from './plugin-commands'
import { registerSubagentsIpc, type SubagentParentContext } from './ipc/subagents-ipc'
import { onSessionPurged, SESSIONS_DIR, setSessionSystemTrash, startSessionPurgeSweep } from './sessions'
import { encodeSessionDirName } from './native-session-io'
import { registerSessionIpc } from './ipc/session-ipc'
import { registerNativeSessionIpc } from './ipc/native-session-ipc'
import { registerRunsIpc } from './ipc/runs-ipc'
import { registerSessionTransferIpc } from './ipc/session-transfer-ipc'
import { registerCheckpointIpc } from './ipc/checkpoint-ipc'
import { registerCanvasCaptureIpc } from './ipc/canvas-capture-ipc'
import { registerFrictionIpc } from './ipc/friction-ipc'
import { registerTelemetryIpc } from './ipc/telemetry-ipc'
import { noteIpcCall, startTelemetry, telemetryAvailable } from './telemetry'
import { registerHtmlEditIpc } from './ipc/html-edit-ipc'
import { registerVideoExportIpc } from './ipc/video-export-ipc'
import { startDataMaintenance } from './data-maintenance'
import type { SessionHost } from './session-host'
import { registerAuthIpc } from './ipc/auth-ipc'
import { registerWorkspaceIpc } from './ipc/workspace-ipc'
import { registerFilesIpc } from './ipc/files-ipc'
import { isAuthorizedFileCwd, isRunnerProjectCwd } from './file-context'
import { lockDataRoot } from '../core/data-root-lock'
import { executionBusy } from '../core/run-state'
import { setLocalModelBusyChecker, startLocalModelIdleUnload, type LocalModelEndpoint } from './local-model-launch'
import { RuntimeRef } from '../shared/runs'
import { normalizeExpectedRuntime, type ExpectedRuntimeInput } from './runs/expected-runtime'
import { validateCwd } from './cwd-validation'
import { createLaunchResources, MODEL_CALL_PROVIDER_FILES, YAN_THIN_EXTENSION_FILES } from './launch-resources'
import { isWithin } from './file-path-gate'
import { SubagentService } from './subagent-service'
import { LookupCommands } from './lookup-commands'
import { resolveSubagentModelPick } from './subagents/model-label'
import { createSubagentNotifier, findNoticeTarget } from './subagent-notify'
import { WorkflowService } from './workflows/service'
import { registerWorkflowsIpc } from './ipc/workflows-ipc'
import { createSubagentNoticeStore } from './subagent-notice-store'
import { createSessionMessages, type SessionMessages } from './session-messages'
import { createMailboxStore } from './session-mailbox-store'
import { saveSessionQuote } from './session-quote'
import { readAntigravityPreference } from './antigravity-preferences'
import { buildSubagentOvertimeNotice } from '../shared/subagent-notice'
import { createSubagentPushBatch } from './subagent-push-batch'
import { createSubagentQuotaWatch } from './subagent-quota-watch'
import { activeAccountKey, switchToSpareAccount, type SpareAccountOptions } from './account-autoswitch'
import { botIconDirs, botIconFile, notificationBotMood, type NotificationBotKind } from './bot-icon'
import type { ModelRef } from '../shared/model-brand'
import { APPROVAL_DETAIL_MAX, DANGER_CONFIRM_TIMEOUT_MS, withDenyFeedback, type ApprovalDecision, type ApprovalRequest } from '../shared/approval'
import { configureRemoteHost, remoteSnapshot, remoteHistory, remoteModels, remoteSubagents, remoteInsight, remoteSessionDiff, remoteUnreadSessions, remoteStopSubagent, remoteReviewSubagent, remoteSendSubagent, remoteQueueEdit, remoteSessionKeys, remoteSetSessionFlag, remoteDeleteSession, remoteCompact, remoteBranches, remoteSwitchBranch, remoteSearch, executeRemoteCommand, remoteQuestions, remoteAnswer, remoteHumanApproval, remoteProtectedAnswer, remoteArtifact, remoteMessageImage, remoteSessions, remoteSessionList, remoteApprovals, resolveChainSession, withRemoteSession, filterChainRepresentatives, projectDisplayName } from './remote-host'
import { registerVoiceIpc, voiceTranscriber } from './ipc/voice-ipc'
import { registerAndroidIpc } from './ipc/android-ipc'
import { registerAppUpdate, registerReadonlyAppUpdate } from './app-update'
import { createQuitAfterShutdown, prepareUpdateAfterWriters } from './shutdown-update'
import { clearUpdateResume, createWindowAwayClock, idleUpdateHeld, resumedViewOf, showResumedWindow, takeUpdateResume, trackTray, writeUpdateResume } from './update-idle'
import type { ConsentAnswer } from '../shared/tool-consent'
import { RemoteAccess } from './remote-access'
import { askApproveViewer } from './viewer-approval-prompt'
import { SessionChainStore } from './session-chain-service'
import { sharedCwdNotice } from './cwd-sharing'
import { createIsolationView } from './isolation-view'
import { restorePreviousSession, takeRestoreNotice, writeExitSnapshot } from './exit-snapshot'
import { QUEUE_RECOVERY_DIR, pruneReclaimedQueues } from './queue-persistence'
import { installStdioGuard } from './stdio-guard'
import { controlCommandsEnabled, createControlExecutor, decodeControlCommand, writeControlResponse, type ControlCommand } from './control-protocol'
import { smoothTextEnabledSync } from './early-switches'
import { DEFAULT_YAN_DIR, DOWNLOADS_DIR, ELECTRON_CRASH_DUMPS_DIR, INKSTONE_ROOT, IS_PORTABLE, LEGACY_PI_AGENT_DIR, PI_AGENT_DIR, YAN_DIR } from './paths'
import { placeWindow, readWindowState, trackWindowState, WINDOW_MIN_HEIGHT, WINDOW_MIN_WIDTH } from './window-bounds'
import { refreshComputerUseEntry } from './computer-use'
import { migrateLegacyMcpServers } from './mcp/legacy-migration'
import { mcpServersFile } from './mcp/config'
import { armProbeRun, armProbeShots } from './probe-hooks'
import { migrateLegacyPlaybooks, userSkillPaths } from './user-skills'
import { extensionDiagnostics } from './extensions-inventory'
import { projectIdForCwd as deriveProjectId } from './project-id'
import { ApprovalBroker } from './approval-broker'
import { approvalLog, type ModelReviewReceiptInput } from './approval-log'
import { refreshManagedGit } from './git-runtime'
import { applyBundledSearchTools } from './search-tools'
import { registerGitRuntimeIpc } from './ipc/git-runtime-ipc'
import { cachedTitlesSync, primeCachedTitles } from './title'
import { plaintextCredentialsRequested, portableCredentialLock, setAsideLockedCredentials, startDailyCredentialSweep, sweepCredentialFiles } from './credential-vault'
import { unlockPortableCredentials } from './portable-unlock-window'
import { sweepStaleTemps } from './stale-temp-sweep'
import { moveLegacyState } from './legacy-state'
import { purgeSessionSideData } from './session-side-data'
import { questionLog } from './question-log'
import { setPersistedNoticeSink } from './persisted-notice'
import { isRestoredReadonly } from './restored-readonly'
import { MODELS_FILE } from './custom-providers'
import { watchModelsFile, type ModelsWatcher } from './models-watch'
import { watchAuthFile, type AuthWatcher } from './auth-watch'
import { authFilePath, onAuthWritten } from './credentials'
import { scheduleProviderModelAutoSync } from './provider-model-sync-host'
import { planSessionSyncAgainst } from './session-sync-plan'
import { takeSyncBaseline } from './sync-baseline'
import { createViewResync } from './view-resync'
import { messageSyncSignature } from '../shared/session-sync'
import { redactSecretText } from '../shared/redact-diagnostic'
import type { FileRequestContext, MainPush, QueueSnapshot, RunnerStatus, RuntimeEnvelope, SessionState, TerminalProgramStatus } from '../shared/ipc'

const __dirname_ = fileURLToPath(new URL('.', import.meta.url))

const flatLaunchResources = createLaunchResources({
  appDir: __dirname_,
  resourcesPath: process.resourcesPath,
  cwd: () => process.cwd(),
  pluginExtensionPaths: () => bundledPlugins.extensionPaths(),
  pluginSkillPaths: (extensionPaths) => bundledPlugins.skillPaths(extensionPaths),
  isAgentContextExtension
})
const { yanThinResourcePath, yanThinExtensions, launchResources, providerExtensionPaths, yanThinExtensionPaths } = flatLaunchResources

let exitReason: string | undefined
let exitSource: string | undefined

installStdioGuard(
  { stdout: process.stdout, stderr: process.stderr },
  { onError: (stream, error) => reportMainError(`stdio/${stream}`, error) }
)

function reportMainError(kind: string, error: unknown): void {
  const detail = errorDetail(error)
  const source = `主进程/${kind}`
  const text = `[${source}] ${detail}`
  try {
    push({ ch: 'log', payload: { text, level: 'error' } })
  } catch {
    appLog('error', source, detail)
  }
  try {
    consoleOnly('error', text)
  } catch {
  }
}

function pendingUiReplay(): MainPush[] {
  const registry = runners
  if (!registry) return []
  return registry.statuses().flatMap((status) => {
    const agent = registry.agentOf(status.id)
    const runtime = registry.runtimeOf(status.id)
    if (!agent || !runtime) return []
    return agent.pendingUiRequests().map((payload): MainPush => ({ ch: 'ui-request', payload, runtime, sessionKey: status.id, replay: true }))
  })
}

const resyncActiveView = createViewResync({
  registry: () => runners && {
    activeRunnerId: runners.activeRunnerId,
    runtimeOf: (id) => runners?.runtimeOf(id),
    hasAgent: (id) => !!runners?.agentOf(id) && !runners.isSwitching(id)
  },
  pushSnapshot: (id) => pushRunnerSnapshot(id, { resync: true }),
  log: (text) => logMainEvent('视图重同步', text)
})

let ownsDataRoot = false

process.on('exit', (code) => {
  if (!ownsDataRoot) return
  try {
    const record = JSON.stringify({
      at: Date.now(),
      code,
      reason: exitReason ?? 'unspecified',
      source: exitSource ?? null,
      shuttingDown,
      quitting: isQuitting,
      windows: BrowserWindow.getAllWindows().length,
      uptime: Math.round(process.uptime()),
      version: app.getVersion(),
      exe: process.execPath
    })
    appLog(code === 0 ? 'info' : 'error', 'exit', record)
    writeFileSync(join(crashLogDir(), 'last-exit.json'), record, 'utf8')
    appendFileSync(join(crashLogDir(), 'exit-history.jsonl'), `${record}\n`, 'utf8')
  } catch {
  }
})

const CRASH_CLEANUP_MS = 5000

process.on('uncaughtException', (error) => {
  reportMainError('uncaughtException', error)
  if (exitReason === 'uncaughtException') return
  exitReason = 'uncaughtException'
  const exit = (): void => app.exit(1)
  setTimeout(exit, CRASH_CLEANUP_MS)
  setImmediate(() => { void shutdown().finally(exit) })
})
process.on('unhandledRejection', (reason) => reportMainError('unhandledRejection', reason))

captureConsoleToAppLog()
logAppStartup({
  version: app.getVersion(),
  packaged: app.isPackaged,
  portable: IS_PORTABLE,
  exe: process.execPath,
  args: process.argv.slice(1).join(' '),
  os: `${process.platform} ${osRelease()} ${process.arch}`,
  electron: process.versions.electron,
  tzOffsetMin: -new Date().getTimezoneOffset(),
  root: INKSTONE_ROOT,
  piAgent: PI_AGENT_DIR,
  yan: YAN_DIR,
  legacyPiAgent: existsSync(LEGACY_PI_AGENT_DIR) ? LEGACY_PI_AGENT_DIR : undefined,
  logs: appLogDir()
})

if (ELECTRON_CRASH_DUMPS_DIR) {
  app.setPath('crashDumps', ELECTRON_CRASH_DUMPS_DIR)
}
startTelemetry({ dataDir: YAN_DIR, isEnabled: async () => (await getSettings()).telemetry !== false })
// 遥测启动时由 Sentry 接管 crashReporter 并上传转储；未启动（开发版或 YAN_TELEMETRY=0）时仍只在本机保留。
if (!telemetryAvailable()) {
  try {
    crashReporter.start({ uploadToServer: false, compress: true })
  } catch (error) {
    reportMainError('crash-reporter', error)
  }
}
if (DOWNLOADS_DIR) {
  app.setPath('downloads', DOWNLOADS_DIR)
}

if (app.isPackaged) delete process.env.YAN_DANGER_GUARD

const HEADLESS_ARG_PREFIX = '--yan-run='
const headlessArgHit = process.argv.find((arg) => arg.startsWith(HEADLESS_ARG_PREFIX))
const headlessArgVal = headlessArgHit?.slice(HEADLESS_ARG_PREFIX.length).trim()
const HEADLESS_SPEC_FILE = headlessArgVal ? resolve(headlessArgVal) : undefined

if (!hasSingleInstanceLock) {
  if (HEADLESS_SPEC_FILE) console.error('[headless] another Inkstone instance holds this data directory; set YAN_USER_DATA and the YAN_*_DIR overrides to a fresh location')
  app.exit(HEADLESS_SPEC_FILE ? 2 : 0)
} else {
  app.on('second-instance', (_event, commandLine) => {
    const command = decodeControlCommand(commandLine)
    if (command) {
      if (controlCommandsEnabled(app.isPackaged)) void dispatchControlCommand(command)
      return
    }
    if (deepLinkRouter.handleArgv(commandLine)) return
    showMainWindow()
  })
}

function probeArg(name: string): string | undefined {
  const prefix = `--${name}=`
  const hit = process.argv.find((arg) => arg.startsWith(prefix))
  return hit ? hit.slice(prefix.length) : undefined
}

if (!process.env.YAN_PROBE) {
  const probe = probeArg('yan-probe')
  if (probe) process.env.YAN_PROBE = probe
}
if (!process.env.YAN_PROBE_DELAY) {
  const delay = probeArg('yan-probe-delay')
  if (delay) process.env.YAN_PROBE_DELAY = delay
}
if (!process.env.YAN_PROBE_OUT) {
  const output = probeArg('yan-probe-out')
  if (output) process.env.YAN_PROBE_OUT = output
}

if (process.env.YAN_PROBE) {
  app.commandLine.appendSwitch('disable-background-timer-throttling')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
  if (/^\d{4,5}$/.test(process.env.YAN_PROBE_DEBUG_PORT ?? '')) app.commandLine.appendSwitch('remote-debugging-port', process.env.YAN_PROBE_DEBUG_PORT as string)
}

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
if (smoothTextEnabledSync()) app.commandLine.appendSwitch('disable-lcd-text')

const APP_ID = app.isPackaged ? 'com.yudatoux.yan' : 'com.yudatoux.yan.dev'


try {
  app.setAppUserModelId(APP_ID)
} catch {
}

let win: BrowserWindow | null = null
const rendererMayReload = createRendererRecovery()
let pendingPinnedGuardNotice: PinnedGuardNotice | null = null
let primaryRestoring = false
let primaryRestoreFile: string | null = null
let trayLanguage: string | undefined
let trayMotionAllowed = false
let attention: AttentionService | null = null
let auxWindows: AuxWindows | null = null
let isQuitting = false
let exitRequestInFlight: Promise<{
  action: 'cancelled' | 'save-and-exit' | 'interrupt-exit' | 'already-exiting'
}> | null = null
let exitRequestRelaunch = false
let runners: RunnerRegistry | null = null
let disposeAntigravityProbes: (() => Promise<void>) | null = null

function pinSendTarget(id: string): PinnedSendTarget | null {
  const agent = runners?.agentOf(id)
  const runtime = runners?.runtimeOf(id)
  if (!agent || !runtime) return null
  return { runId: runtime.runId, generation: runtime.generation, sessionId: runtime.sessionId, agent }
}

function pinnedTargetMatches(pin: PinnedSendTarget): boolean {
  if (runners?.agentOf(pin.runId) !== pin.agent) return false
  return RuntimeRef.matches(runners?.runtimeOf(pin.runId), pin, 'envelope')
}

let runsHost: RunsHost | null = null
let updateControl: ReturnType<typeof registerAppUpdate> | null = null
const windowAway = createWindowAwayClock()
const runnerVisibility = new RunnerVisibility()
const piPackageActivation = createPiPackageActivationTicker({
  log: (text) => push({ ch: 'log', payload: { text } }),
  onError: (error) => reportMainError('pi-package-activation', error)
})
let browser: BrowserController | null = null
const notifySubagentFinished = createSubagentNotifier({
  store: createSubagentNoticeStore(join(YAN_DIR, 'subagent-notices.json')),
  enabled: async () => (await getSettings()).subagentNotify !== false,
  find: (run) => (runners ? findNoticeTarget(subagentService.current()?.get(run.id) ?? run, runners) : null),
  latest: async (run) => (await subagentService.get()).get(run.id),
  runningSiblings: (run) => (subagentService.current()?.list() ?? []).filter((other) => (other.status === 'running' || other.status === 'starting') && !workflowService.owns(other) &&
    ((!!run.parentSessionId && other.parentSessionId === run.parentSessionId) || (!!run.parentRunId && other.parentRunId === run.parentRunId))).length
})
// 首次用到才创建：它一加载就会结算上次退出留下的信，抢不到单实例锁的进程不能碰那个文件
let sessionMessagesInstance: SessionMessages | null = null
const sessionMessages = (): SessionMessages => sessionMessagesInstance ??= createSessionMessages({
  live: () => shuttingDown ? null : runners,
  sessions: async () => filterChainRepresentatives(await remoteSessions(500)),
  resolve: (id) => resolveChainSession(id, { allowUnsaved: true }),
  open: async (id) => {
    if (shuttingDown) return { ok: false, error: pick('应用正在退出', 'The app is quitting') }
    const opened = await withRemoteSession(id, async (_agent, _runId, summary) => ({ ok: true, data: summary.id }))
    return opened.ok ? { ok: true, sessionId: String(opened.data) } : { ok: false, error: opened.error ?? pick('未知原因', 'unknown reason') }
  },
  snapshot: (path, title) => saveSessionQuote(path, title),
  ask: (input) => approvals.ask(input),
  permissionMode: async () => (await getSettings()).permissionMode,
  antigravityMode: (id) => runners?.agentForSession(id)?.getState()?.antigravity?.mode ?? readAntigravityPreference(id)?.modes?.current,
  grants: (id) => approvals.sessionGrants(id),
  runningSubagents: (id) => (subagentService.current()?.runningSiblings({ parentSessionId: id }) ?? 0) > 0,
  projectName: async (id) => {
    const settings = await getSettings()
    const project = settings.projects.find((item) => item.id === id)
    return project && projectDisplayName(project, settings.projectNames)
  },
  cwdKey: normalizeCwdForIdentity,
  store: createMailboxStore(join(YAN_DIR, 'session-messages.json'))
})

function noteUserStop(agent: AgentController | null): void {
  const state = agent?.getState()
  if (state?.isAgentRunning || state?.isStreaming) sessionMessages().mailbox.markStopped(state.sessionId)
}

async function switchSpareAccount(provider: string, options?: SpareAccountOptions) {
  const account = await switchToSpareAccount(provider, options)
  if (account && !shuttingDown) void subagentService.current()?.quotaAccountChanged(provider, account).catch((error) => reportMainError('subagent-quota', error))
  return account
}

const subagentQuotaWatch = createSubagentQuotaWatch({
  activeAccount: activeAccountKey,
  switchAccount: switchSpareAccount,
  notifyParent: (run, text) => {
    void (async () => {
      if ((await getSettings()).subagentNotify === false || !runners || workflowService.owns(run)) return
      const latest = subagentService.current()?.get(run.id)
      if (!latest?.quotaWait || latest.quotaWait.since !== run.quotaWait?.since) return
      const target = findNoticeTarget(latest, runners)
      if (!target || target.holdsNotices()) return
      await target.send(text, undefined, 'followUp')
    })().catch(() => undefined)
  }
})
const subagentPushBatch = createSubagentPushBatch({
  push: (msg) => push(msg),
  publishRemote: (msg) => remoteAccess?.publish(msg)
})
const subagentSearch = new Map<string, LookupCommands>()
const subagentService: SubagentService = new SubagentService({
  preambleExtension: () => yanThinResourcePath(YAN_THIN_EXTENSION_FILES.preambleExtension),
  codemodeExtension: () => yanThinResourcePath(YAN_THIN_EXTENSION_FILES.codemodeExtension),
  providerExtensions: providerExtensionPaths,
  guardExtension: () => yanThinResourcePath(YAN_THIN_EXTENSION_FILES.dangerGuardExtension),
  shellExtension: () => yanThinResourcePath(YAN_THIN_EXTENSION_FILES.shellFallbackExtension),
  guideExtension: () => yanThinResourcePath('subagent-guide.js'),
  readOnlyExtension: () => yanThinResourcePath('readonly-tools.js'),
  sideQuestionExtension: () => yanThinResourcePath('side-question.js'),
  runReadOnlyCommand: (command, params, cwd, signal, ownerId) => {
    const key = ownerId ?? cwd
    let lookup = subagentSearch.get(key)
    if (!lookup) {
      lookup = new LookupCommands({ capabilityOpts: () => undefined, cwd: () => cwd })
      subagentSearch.set(key, lookup)
      if (subagentSearch.size > 32) subagentSearch.delete(subagentSearch.keys().next().value!)
    }
    return lookup.runSearchCommand(command.slice('search.'.length), params, signal)
  },
  previewHtml: async (htmlPath, root, options) => {
    const { captureHtmlPreviewShots } = await import('./artifact-preview-shots')
    return captureHtmlPreviewShots({ previews: htmlArtifactPreviews, htmlPath, root, outDir: join(YAN_DIR, 'artifact-previews'), ...(options?.at ? { at: options.at } : {}) })
  },
  exportVideo: async (htmlPath, root, request) => {
    const { exportVideo } = await import('./video-export')
    return exportVideo({ htmlPath, root, ...request })
  },
  exportImage: async (htmlPath, root, request) => {
    const { exportHtmlImage } = await import('./artifact-image-export')
    return exportHtmlImage({ previews: htmlArtifactPreviews, htmlPath, root, ...request })
  },
  resolveModelApi: async (label, origin) => {
    if (label.startsWith(`${ANTIGRAVITY_PROVIDER}/`)) return 'antigravity-acp'
    const parent = (origin.runId ? runners?.agentOf(origin.runId) : null) ??
      (origin.sessionId ? runners?.agentForSession(origin.sessionId) : null) ?? null
    if (!parent) throw new Error('来源会话已关闭，无法核对指定模型')
    const selected = (await parent.listModels()).find(model => `${model.provider}/${model.id}` === label)
    if (!selected) throw new Error(`来源会话中指定模型 ${label} 已不可用`)
    return selected.api
  },
  resolveModelLabel: async (requested, context) => {
    const parent = (context.parentRunId ? runners?.agentOf(context.parentRunId) : null) ??
      (context.parentSessionId ? runners?.agentForSession(context.parentSessionId) : null) ?? null
    const models = parent ? await parent.listModels().catch(() => []) : []
    const external = [requested].flatMap(label => label.startsWith(`${ANTIGRAVITY_PROVIDER}/`) ? [{ provider: ANTIGRAVITY_PROVIDER, id: label.slice(ANTIGRAVITY_PROVIDER.length + 1) }] : [])
    if (context.fromAntigravity && !models.length) return { ok: false, error: pick('Pi 没有可用模型，未派发子代理。', 'Pi has no available model; no subagent was started.') }
    if (context.fromAntigravity) return resolveSubagentModelPick(requested, models.filter(model => model.provider !== ANTIGRAVITY_PROVIDER), context.model)
    const withAntigravity = (agy: Array<{ id: string; name: string }>) => [...models, ...external, ...agy.filter(({ id }) => ![...models, ...external].some((item) => item.provider === ANTIGRAVITY_PROVIDER && item.id === id)).map(({ id, name }) => ({ provider: ANTIGRAVITY_PROVIDER, id, name }))]
    const first = resolveSubagentModelPick(requested, withAntigravity(knownAntigravityModels()), context.model)
    if (first.ok || knownAntigravityModels().length || !requested.trim()) return first
    const discovered = await discoverAntigravityModels(context.cwd)
    return discovered.length ? resolveSubagentModelPick(requested, withAntigravity(discovered), context.model) : first
  },
  listModels: async (context) => {
    const parent = (context.parentRunId ? runners?.agentOf(context.parentRunId) : null) ??
      (context.parentSessionId ? runners?.agentForSession(context.parentSessionId) : null) ?? null
    const models = parent ? await parent.listModels().catch(() => []) : []
    const pi = models.map((model) => ({ label: `${model.provider}/${model.id}`, name: model.name, reasoning: model.reasoning, contextWindow: model.contextWindow }))
    if (context.fromAntigravity) return pi.filter((model) => !model.label.startsWith(`${ANTIGRAVITY_PROVIDER}/`))
    const agy = knownAntigravityModels().map(({ id, name }) => ({ label: `${ANTIGRAVITY_PROVIDER}/${id}`, name }))
    return [...pi, ...agy.filter((model) => !pi.some((item) => item.label === model.label))]
  },
  approveAntigravity: async (request, cwd, origin, signal) => {
    const answer = await approvals.askTimed({ ...origin, kind: 'consent', tool: 'Antigravity', title: `Antigravity · ${request.title}`, detail: request.detail, cwd, reasons: [], canRemember: false, onTimeout: 'deny' }, DANGER_CONFIRM_TIMEOUT_MS, signal)
    return answer !== 'timeout' && answer?.choice === 'once'
  },
  confirmDanger: async (params, cwd, origin) => {
    if (await unrestrictedMode()) return true
    const detail = String(params.detail ?? '')
    if (detail.length > APPROVAL_DETAIL_MAX) return false
    const allReasons = Array.isArray(params.reasons) ? params.reasons.filter((item): item is string => typeof item === 'string') : []
    const scope = outsideScope(Array.isArray(params.outsideDirs) ? params.outsideDirs : [], params.outsideTruncated === true || allReasons.length > 6)
    const answer = await approvals.askTimed({
      ...(origin?.sessionId ? { sessionId: origin.sessionId } : {}),
      ...(origin?.runId ? { runId: origin.runId } : {}),
      ...(origin?.subagentId ? { subagentId: origin.subagentId } : {}),
      ...(typeof params.toolCallId === 'string' && params.toolCallId ? { toolCallId: params.toolCallId.slice(0, 200) } : {}),
      ...(scope.dirs.length && scope.complete ? { kind: 'outside' as const, rememberDirs: scope.narrow } : { kind: 'danger' as const }), tool: String(params.tool ?? 'tool').slice(0, 40),
      onTimeout: params.critical === true ? 'deny' : 'review',
      title: '子 Agent 想执行一个难以撤销的操作',
      detail,
      reasons: allReasons.slice(0, 6).map(item => item.slice(0, 200)),
      cwd, canRemember: false
    }, DANGER_CONFIRM_TIMEOUT_MS)
    if (answer === 'timeout') return { decision: 'timeout' as const }
    if (answer?.choice === 'once') return { decision: 'allow' as const }
    if (answer?.choice === 'deny') return { decision: 'deny' as const, ...(answer.feedback ? { feedback: answer.feedback } : {}) }
    return { decision: 'no-answer' as const }
  },
  recordDangerReview: (review, origin) => recordDangerReview(origin?.sessionId, review),
  forkSource: (context) => {
    const parent = (context.parentRunId ? runners?.agentOf(context.parentRunId) : null) ??
      (context.parentSessionId ? runners?.agentForSession(context.parentSessionId) : null) ?? null
    return parent ? parent.forkSource() : '来源会话已关闭，不能派 fork 子代理'
  },
  extensionSkip: (context) => {
    const parent = (context.parentRunId ? runners?.agentOf(context.parentRunId) : null) ??
      (context.parentSessionId ? runners?.agentForSession(context.parentSessionId) : null) ?? null
    return parent?.extensionSkipSource() ?? null
  },
  quotaWatch: subagentQuotaWatch,
  onChange: (run, patch) => {
    if (run.status !== 'starting' && run.status !== 'running') {
      approvals.cancel((pending) => pending.subagentId === run.id)
      approvals.forgetSubagent(run.id)
      if (run.endReason === 'interrupted') runsHost?.refreshSubagent(run)
    }
    subagentPushBatch.change(run, patch)
    refreshTaskbar()
    workflowService.onSubagentChange()
  },
  onPatch: (patch) => subagentPushBatch.patch(patch),
  onRemove: (id) => {
    subagentPushBatch.remove(id)
    refreshTaskbar()
  },
  onEvent: (_runId, evt, run) => {
    runsHost?.observeSubagentEvent(run, evt)
  },
  onOvertime: (run, minutes) => {
    void (async () => {
      if ((await getSettings()).subagentNotify === false || !runners || workflowService.owns(run)) return
      const target = findNoticeTarget(subagentService.current()?.get(run.id) ?? run, runners)
      if (!target || target.holdsNotices()) return
      const taskId = target.getState()?.taskId
      if (taskId && run.parentTaskId && taskId !== run.parentTaskId) return
      await target.send(buildSubagentOvertimeNotice(run, minutes), undefined, 'followUp', undefined, run.parentGeneration, taskId)
    })().catch(() => undefined)
  },
  onFinished: (run, activation) => {
    runsHost?.settleSubagent({ ...run, activation }, run.status === 'done' ? 'done' : run.status === 'cancelled' ? (run.endReason === 'interrupted' ? 'interrupted' : 'stopped') : 'failed', run.error)
    if (workflowService.owns(run)) {
      workflowService.onSubagentFinished(run)
      if (!run.worktreeNeedsReview || (run.status !== 'cancelled' && !run.launchFailed)) return
    }
    if (!run.sideQuestion && (!run.launchFailed || run.worktreeNeedsReview)) notifySubagentFinished(run)
  },
  onRecovered: (run) => {
    if (!run.sideQuestion) notifySubagentFinished(run)
  }
})
const workflowService: WorkflowService = new WorkflowService({
  root: join(YAN_DIR, 'workflows', 'runs'),
  workerPath: join(__dirname_, 'workflow-worker.js'),
  subagentCommand: (command, params, context) => subagentService.capabilityHost.run(command, params, context),
  getSubagent: async (id) => (await subagentService.get()).getFull(id),
  runningSubagents: () => subagentService.current()?.runningCount ?? 0,
  memoryRoom: () => subagentService.current()?.memoryRoom().room ?? 0,
  modelHost: {
    call: async (req) => callModel(req, await appModelRuntime()),
    quota: async (model) => {
      const info = await subagentQuotaWatch.check(model).catch(() => null)
      return info?.windows.length ? decideQuotaResume(info.windows, Date.now()) : null
    }
  },
  findTarget: (run) => (runners ? findNoticeTarget({ parentSessionId: run.sessionId, parentRunId: run.parentRunId, parentGeneration: run.parentGeneration }, runners) : null),
  push: (view) => push({ ch: 'workflow', payload: view })
})
let remoteAccess: RemoteAccess | null = null
let remotePreferences: ReturnType<typeof registerSettingsIpc>
let remoteComputers: RemoteComputers | null = null
let remoteControl: RemoteControlPanel | null = null
let watchClient: WatchClient | null = null
const watches = (): WatchClient => (watchClient ??= new WatchClient({ push: (update) => push({ ch: 'watch', payload: update }) }))

async function applyToAllAgents(
  apply: (agent: AgentController) => Promise<{ ok: boolean; error?: string }>
): Promise<{ ok: boolean; error?: string }> {
  const active = ac()
  if (!active) return { ok: false, error: piDown() }
  const result = await apply(active)
  if (!result.ok) return result
  for (const agent of (runners?.agents() ?? []).filter((candidate) => candidate !== active)) {
    await apply(agent).catch(() => undefined)
  }
  return result
}

function ac(): AgentController | null {
  return runners?.active() ?? null
}

const stopRunner = async (agent: AgentController | null): Promise<QueueSnapshot> =>
  (await agent?.abort()) ?? { steering: [], followUp: [] }

const bundledPlugins = new BundledPlugins({
  sources: [
    process.resourcesPath ? join(process.resourcesPath, 'integrations') : '',
    join(__dirname_, '..', '..', 'integrations')
  ].filter(Boolean),
  dataDir: YAN_DIR,
  runtime: process.execPath,
  complete: completePluginText,
  showWindow: showMainWindow,
  confirm: async (plugin, title, detail, signal) => {
    if (signal.aborted) return false
    if (await unrestrictedMode()) return !signal.aborted
    if (!win || win.isDestroyed()) return false
    const result = await dialog.showMessageBox(win, {
      type: 'warning', title: pick(`插件 ${plugin}：${title}`, `Plugin ${plugin}: ${title}`), message: title, detail,
      buttons: [pick('拒绝', 'Deny'), pick('允许本次', 'Allow once')], defaultId: 0, cancelId: 0, noLink: true
    })
    return !signal.aborted && result.response === 1
  },
  proxyEnvironment: async () => {
    const rule = await session.defaultSession.resolveProxy('https://huggingface.co')
    const proxy = /(?:^|;)\s*PROXY\s+([^\s;]+)/i.exec(rule)?.[1]
    return proxy ? { HTTP_PROXY: `http://${proxy}`, HTTPS_PROXY: `http://${proxy}`, NO_PROXY: 'localhost,127.0.0.1,::1', NODE_USE_ENV_PROXY: '1' } : {}
  }
})
configurePluginCommands((command, params, context, signal) => bundledPlugins.command(command, params, context, signal))

async function runBundledPluginAction(id: string, action: string): Promise<Awaited<ReturnType<BundledPlugins['action']>>> {
  flatLaunchResources.invalidate()
  try {
    const result = await bundledPlugins.action(id, action)
    const url = (result.status as { url?: unknown } | undefined)?.url
    if (action === 'install' && id === COMMANDCODE_PROXY_PLUGIN && result.ok && typeof url === 'string') {
      const provider = await ensureCommandCodeProxyProvider(url).catch((error) => ({ created: false, error: String(error) }))
      if (provider.error) console.warn('[plugins] commandcode-proxy provider not created:', provider.error)
      if (provider.created) void restartAgent(pick('自定义服务已更新', 'Custom service updated')).catch((error) => console.error('[plugins] restart failed', error))
    }
    return result
  } finally {
    flatLaunchResources.invalidate()
  }
}

setModelCallProviderExtensions(() => MODEL_CALL_PROVIDER_FILES.map(yanThinResourcePath).filter((p): p is string => !!p))

const headlessPushListeners = new Set<(msg: MainPush) => void>()

function push(msg: MainPush): void {
  // Info-level log pushes carry notification bodies and similar chat text, so only errors are persisted.
  if (msg.ch === 'log' && msg.payload.level === 'error') {
    const tagged = /^\[([^\]\n]{1,60})\] ([\s\S]*)$/.exec(msg.payload.text)
    appLog('error', tagged?.[1] ?? 'ui-log', tagged?.[2] ?? msg.payload.text)
  }
  remoteAccess?.publish(msg)
  for (const listener of headlessPushListeners) listener(msg)
  if (msg.ch === 'runs') bundledPlugins.publishRuns(msg.payload)
  if (msg.ch === 'runs') refreshTaskbar()
  if (!win || win.isDestroyed()) return
  win.webContents.send('yan:push', msg)
}

const browserSiteAsks = new Map<string, (allowed: boolean) => void>()

function askBrowserSiteApproval(origin: string, url: string): Promise<boolean> {
  if (!win || win.isDestroyed()) return Promise.resolve(false)
  const id = randomUUID()
  return new Promise<boolean>((resolve) => {
    const settle = (allowed: boolean): void => {
      if (!browserSiteAsks.delete(id)) return
      clearTimeout(timer)
      resolve(allowed)
    }
    const timer = setTimeout(() => {
      settle(false)
      push({ ch: 'browser-site-ask', payload: { id, expired: true } })
    }, 120_000)
    browserSiteAsks.set(id, settle)
    push({ ch: 'browser-site-ask', payload: { id, origin, url } })
  })
}

function answerBrowserSiteApproval(id: string, allowed: boolean): void {
  browserSiteAsks.get(id)?.(allowed)
}

function botNotificationIcon(model: ModelRef, kind: NotificationBotKind): string | undefined {
  const dir = botIconDirs(process.resourcesPath, __dirname_, process.cwd()).find((candidate) => existsSync(candidate))
  if (!dir) return undefined
  return botIconFile(model, notificationBotMood(kind), nativeTheme.shouldUseDarkColorsForSystemIntegratedUI, { dir }) ?? undefined
}

function approvalModel(request: ApprovalRequest): ModelRef {
  if (request.subagentId) return subagentService.current()?.get(request.subagentId)?.model
  const agent = (request.runId ? runners?.agentOf(request.runId) : null) ??
    (request.sessionId ? runners?.agentForSession(request.sessionId) : null)
  return agent?.getState()?.model
}

const attentionNotices = createAttentionNotices(
  (options) => new Notification(options),
  (link) => {
    if (link && deepLinkRouter.open(link)) return
    showMainWindow()
  }
)

function sessionNoticeLink(sessionId?: string): DeepLink | undefined {
  return sessionId ? { action: 'session', sessionId } : undefined
}

const APPROVAL_REMIND_MS = 120_000

const unrestrictedMode = async (): Promise<boolean> => (await getSettings()).permissionMode === 'open'

const approvals = new ApprovalBroker({
  canAsk: () => !!win && !win.isDestroyed(),
  unrestricted: unrestrictedMode,
  grantsFile: join(YAN_DIR, 'session-approval-grants.json'),
  open: (request) => {
    runsHost?.observeApproval(request)
    push({ ch: 'approval', payload: request })
    const notifyApproval = (): void => {
      if (!win || win.isDestroyed() || win.isFocused()) return
      attention?.flash()
      void getSettings().then((settings) => {
        if (!popupOn(settings.sound, 'question') || !Notification.isSupported()) return
        const lang = noticeLang(settings.lang)
        const subject = request.sessionId ? cachedTitlesSync()[request.sessionId] : undefined
        attentionNotices.show({
          key: request.sessionId ? `session:${request.sessionId}` : `approval:${request.id}`,
          title: approvalNoticeTitle(lang, subject),
          body: request.title,
          icon: botNotificationIcon(approvalModel(request), 'question'),
          link: sessionNoticeLink(request.sessionId)
        })
        push({ ch: 'attention-sound', payload: { event: 'question' } })
      }).catch(() => undefined)
    }
    notifyApproval()
    setTimeout(() => {
      if (approvals.list().some((item) => item.id === request.id)) notifyApproval()
    }, APPROVAL_REMIND_MS)
    refreshTaskbar()
  },
  close: (id, sessionId) => {
    runsHost?.resolveApproval(id)
    push({ ch: 'approval-close', payload: { id, ...(sessionId ? { sessionId } : {}) } })
    refreshTaskbar()
  },
  update: (request) => push({ ch: 'approval', payload: request }),
  review: (request) => {
    runsHost?.resolveApproval(request.id)
    push({ ch: 'approval-review', payload: request })
  },
  reviewDone: (id) => push({ ch: 'approval-review-done', payload: { id } }),
  publish: (snapshot) => push({ ch: 'approval-snapshot', payload: snapshot }),
  record: (request, answer) => {
    const update = approvalLog.record(request, answer)
    if (update) push({ ch: 'approval-log', payload: update })
  }
})

function recordDangerReview(sessionId: string | undefined, review: ModelReviewReceiptInput): void {
  try {
    const update = approvalLog.recordReview(sessionId, review)
    if (update) push({ ch: 'approval-log', payload: update })
  } catch (error) {
    reportMainError('danger-review-record', error)
  }
  approvals.reviewed(review.toolCallId, review.subagentId)
}

async function askLargeDownloadApproval(download: LargeDownload): Promise<boolean> {
  const settings = await getSettings()
  const megabytes = Math.ceil(download.bytes / 1024 / 1024)
  const answer = await approvals.ask({
    kind: 'permission',
    tool: 'browser-download',
    title: `网页要下载一个 ${megabytes} MB 的文件，继续吗？`,
    detail: `文件：${download.filename}\n来源：${download.source}\n保存到：下载文件夹`,
    reasons: [`单个下载超过 ${DOWNLOAD_CONFIRM_BYTES / 1024 / 1024} MB`],
    cwd: settings.cwd,
    canRemember: false
  })
  return answer?.choice === 'once' || answer?.choice === 'remember'
}

async function askProfileSyncApproval(): Promise<boolean> {
  const settings = await getSettings()
  const answer = await approvals.ask({
    kind: 'permission',
    tool: 'chrome-profile-sync',
    title: '把本机 Chrome 的资料复制到砚的浏览器目录？',
    detail: '连接本机 Chrome 需要一份独立的浏览器资料，同意后会从本机 Chrome 复制一份；断开连接或退出砚时自动删除。',
    reasons: ['复制会把本机 Chrome 的登录状态带进砚的浏览器资料目录'],
    cwd: settings.cwd,
    canRemember: false
  })
  return answer?.choice === 'once' || answer?.choice === 'remember'
}

const trayResources = createTrayResources({
  appPath: () => app.getAppPath(),
  moduleDir: __dirname_,
  darkSystem: () => nativeTheme.shouldUseDarkColorsForSystemIntegratedUI,
  createImage: (path) => nativeImage.createFromPath(path),
  emptyImage: () => nativeImage.createEmpty(),
  onWarn: (message) => push({ ch: 'log', payload: { text: `[托盘] ${message}` } })
})

attention = createAttentionService({
  platform: process.platform,
  snapshot: () => runsHost?.snapshot() ?? { revision: 0, runs: [] },
  hostBusy: () =>
    runners?.hasBusy() === true || (subagentService.current()?.runningCount ?? 0) > 0 || hasWorkingTerminal(),
  hostWaiting: () => approvals.list().length > 0 || hasBlockedTerminal(),
  window: () => (win && !win.isDestroyed() ? (win as unknown as AttentionWindowPort) : undefined),
  trayImage: () => trayResources.image(),
  trayAnimationAssets: (state, theme) => trayResources.assets(state, theme),
  trayTheme: () => trayResources.theme(),
  motionAllowed: () => trayMotionAllowed,
  createTray: (image) => {
    const created = new Tray(image as Electron.NativeImage)
    return {
      setImage: (next) => created.setImage(next as Electron.NativeImage),
      setToolTip: (text) => created.setToolTip(text),
      setContextMenu: (nodes) => created.setContextMenu(Menu.buildFromTemplate(toElectronMenu(nodes))),
      on: (event, listener) => {
        if (event === 'click') created.on('click', () => listener())
        else created.on('double-click', () => listener())
      },
      setTitle: (title) => created.setTitle(title),
      destroy: () => created.destroy()
    }
  },
  language: () => trayLanguage,
  statuses: () => {
    const titles = cachedTitlesSync()
    return (runners?.statuses() ?? []).map((status) =>
      status.sessionId && titles[status.sessionId] ? { ...status, title: titles[status.sessionId] } : status
    )
  },
  showMainWindow,
  newSession: () => push({ ch: 'tray-new-session', payload: null }),
  selectSession: (target: TraySelectTarget) => {
    showMainWindow()
    push({ ch: 'tray-select-session', payload: target })
  },
  quit: () => void requestExit({ source: 'tray' }),
  pendingUpdate: () => updateControl?.pendingVersion(),
  installUpdate: (version) => void updateControl?.installFromTray(version),
  onThemeChange: (listener) => {
    nativeTheme.on('updated', listener)
    return () => nativeTheme.removeListener('updated', listener)
  }
})

function toElectronMenu(nodes: AttentionMenuNode[]): Electron.MenuItemConstructorOptions[] {
  return nodes.map((node) => {
    if (node.type === 'separator') return { type: 'separator' as const }
    if (node.type === 'submenu') return { label: node.label, submenu: toElectronMenu(node.items) }
    return {
      label: node.label,
      ...(node.enabled === false ? { enabled: false } : {}),
      ...(node.click ? { click: node.click } : {})
    }
  })
}

const throttledTaskbar = createTaskbarThrottle((force) => attention?.refreshTaskbar(force))

function refreshTaskbar(force = false): void {
  throttledTaskbar(force)
}

function refreshTrayMenu(): void {
  attention?.refreshMenu()
}

const blockedTerminalNotices = new Map<string, { kind: TerminalProgramStatus['kind']; ticket: symbol }>()

function notifyBlockedTerminal(id: string, status?: TerminalProgramStatus): void {
  if (!status || status.state !== 'blocked') {
    blockedTerminalNotices.delete(id)
    return
  }
  if (blockedTerminalNotices.has(id) && blockedTerminalNotices.get(id)?.kind === status.kind) return
  const ticket = Symbol('terminal-blocked')
  blockedTerminalNotices.set(id, { kind: status.kind, ticket })
  if (!win || win.isDestroyed() || win.isFocused()) return
  void getSettings().then((settings) => {
    if (blockedTerminalNotices.get(id)?.ticket !== ticket || !win || win.isDestroyed() || win.isFocused()) return
    if (!popupOn(settings.sound, 'question') || !Notification.isSupported()) return
    const text = terminalNoticeText(noticeLang(settings.lang), status.kind, status.title)
    attentionNotices.show({ key: `terminal:${id}`, title: text.title, body: text.body, icon: trayResources.iconPath() })
    push({ ch: 'attention-sound', payload: { event: 'question' } })
  }).catch(() => undefined)
}

const sessionChains = new SessionChainStore()

const artifactStore = new ArtifactStore(join(YAN_DIR, 'artifacts'))

setSessionSystemTrash((path) => shell.trashItem(path))

onSessionPurged(async (sessionId, fileName) => {
  await projectMemory.removeSource(sessionId)
  const dir = sessionArtifactDir(join(YAN_DIR, 'artifacts'), sessionId)
  if (dir && existsSync(dir)) await shell.trashItem(dir)
  const side = await purgeSessionSideData({
    yanDir: YAN_DIR,
    trash: (path) => shell.trashItem(path),
    approvalLog,
    questionLog,
    approvalGrants: approvals,
    forgetSessionCode: (id) => runsHost?.forgetSessionCode(id) ?? Promise.resolve(false)
  }, { sessionId, fileName })
  if (side.errors.length) logMainEvent(pick('会话清理', 'Session cleanup'), pick(`会话 ${sessionId} 的旁路数据没能全部清理：${side.errors.join('；')}`, `Side data of session ${sessionId} was not fully cleaned: ${side.errors.join('; ')}`))
})

const localizeHistoryImage = (mimeType: string, data: string): string =>
  localizeImage(join(YAN_DIR, 'attachments'), mimeType, data)

function liveTimingRunIdOf(sessionFile: string): string | undefined {
  const key = timingKey(sessionFile)
  if (!key) return undefined
  for (const status of runners?.statuses() ?? []) {
    if (!status.sessionFile || timingKey(status.sessionFile) !== key) continue
    const live = runners?.agentOf(status.id)?.liveTimingRunId()
    if (live) return live
  }
  return undefined
}

function readHistoryWithArtifacts(sessionFile: string, liveRunId?: string, leafId?: string | null) {
  const liveRun = liveRunId ?? liveTimingRunIdOf(sessionFile)
  return readChainMessages(sessionFile, sessionChains, {
    readOnly: (file, messages) => artifactStore.hydrateMessages(file, messages)
  }, localizeHistoryImage, undefined, leafId
  ).then(async (result) => {
    if (!result) return result
    const bucket = timingKey(sessionFile)
    if (!bucket) return result
    const records = await readTurnTimings(YAN_DIR, bucket, liveRun).catch(() => [])
    if (!records.length) return result
    return { ...result, messages: applyTurnTimings(result.messages, records) }
  })
}

const isolation = createIsolationView({
  registry: () => runners,
  window: () => win,
  isVisible: (state) => runnerVisibility.includes(state),
  sessionsDir: SESSIONS_DIR,
  publishStatus: (text) => push({ ch: 'status', payload: { key: 'isolation', text } }),
  onChange: () => pushRunners()
})

const projectMemory = new ProjectMemory({
  root: join(YAN_DIR, 'memory'),
  sessions: SESSIONS_DIR,
  readonly: isRestoredReadonly(),
  resolveProject: async (cwd) => {
    const projects = (await getSettings()).projects
    const exact = projects.find(p => cwdKey(p.cwd) === cwdKey(cwd))
    if (exact) return exact.archived ? undefined : exact.id
    const record = await isolation.recordFor(cwd)
    return record ? projects.find(p => !p.archived && cwdKey(p.cwd) === cwdKey(record.mainCwd))?.id : undefined
  }
})

function piDown(): string {
  return pick('pi 未运行', 'pi is not running')
}

const sharedCwdWarned = new Set<string>()

function warnSharedCwdOnce(runnerId: string, cwd: string, registry: RunnerRegistry): void {
  if (sharedCwdWarned.has(runnerId) || !registry.hasBusyCwd(cwd, runnerId)) return
  sharedCwdWarned.add(runnerId)
  push({
    ch: 'notify',
    payload: { id: `shared-cwd-${runnerId}`, method: 'notify', notifyType: 'warning', message: sharedCwdNotice(cwd) }
  })
}

function pushFrom(runnerId: string, msg: MainPush, expectedRuntime?: RuntimeEnvelope | null): void {
  if (primaryRestoring && msg.ch === 'state' && primaryRestoreFile) {
    const file = (msg.payload as SessionState | undefined)?.sessionFile
    if (file && resolve(file) !== resolve(primaryRestoreFile)) return
  }
  const runtime = runners?.runtimeOf(runnerId)
  if (!runtime) {
    if (msg.ch === 'ui-request') console.warn(`[ui-request] 实例 ${runnerId} 已摘登记，问题推送被丢弃：${msg.payload.id}`)
    return
  }
  if (expectedRuntime && !RuntimeRef.matches(runtime, expectedRuntime, 'envelope')) return
  runners?.noteActivity(runnerId)
  if (msg.ch === 'state') runners?.noteStateChange(runnerId)
  push({
    ...msg,
    ...(runtime ? { runtime } : {}),
    sessionKey: runnerId
  })
  if (msg.ch === 'state' || msg.ch === 'proc') refreshTrayMenu()
  if (msg.ch === 'state' || msg.ch === 'proc') piPackageActivation.request()
  if (msg.ch === 'state' && (msg.payload as SessionState)?.isAgentRunning === false) isolation.scheduleRefresh()
  if (msg.ch === 'state') pushRunners()
  if (msg.ch === 'proc' && (msg.payload.state === 'starting' || msg.payload.state === 'ready')) pushRunners()
  if (msg.ch === 'ui-request' || msg.ch === 'ui-resolved') pushRunners()
}

function adoptSubagentParentSessions(statuses: RunnerStatus[]): void {
  const ctrl = subagentService.current()
  if (!ctrl) return
  for (const status of statuses) {
    const sessionId = status.sessionId
    if (!sessionId || sessionId.startsWith('pending:')) continue
    ctrl.adoptParentSession({
      parentRunId: status.runId,
      parentGeneration: status.generation,
      fromSessionId: `pending:${status.runId}`,
      toSessionId: sessionId
    })
  }
}

function pushRunners(): void {
  const statuses = runners?.statuses() ?? []
  push({ ch: 'runners', payload: statuses })
  refreshTrayMenu()
  refreshTaskbar()
  void syncKeepAwake(statuses.some((r) => r.running))
  adoptSubagentParentSessions(statuses)
  notifySubagentFinished.retry()
  workflowService.adoptSessions(statuses)
  workflowService.retryNotices()
  sessionMessages().mailbox.tick()
}

const publishedRunnerGenerations = new Map<string, number>()
let epochSnapshotScheduled = false
function scheduleEpochSnapshots(): void {
  if (epochSnapshotScheduled) return
  epochSnapshotScheduled = true
  queueMicrotask(() => {
    epochSnapshotScheduled = false
    const statuses = runners?.statuses() ?? []
    const live = new Set(statuses.map((s) => s.id))
    for (const st of statuses) {
      const known = publishedRunnerGenerations.get(st.id)
      if (known === undefined) {
        publishedRunnerGenerations.set(st.id, st.generation)
        continue
      }
      if (st.generation <= known) continue
      publishedRunnerGenerations.set(st.id, st.generation)
      // 切换中的实例由控制器在目标会话加载后自行推送；回滚则由 onSwitchRolledBack 补发。
      if (runners?.isSwitching(st.id)) continue
      void pushRunnerSnapshot(st.id)
    }
    for (const key of [...publishedRunnerGenerations.keys()]) if (!live.has(key)) publishedRunnerGenerations.delete(key)
  })
}

function targetMatchesExpected(id: string, expected: ExpectedRuntimeInput | null): boolean {
  if (!expected) return true
  return RuntimeRef.matches(runners?.runtimeOf(id), expected, 'expected')
}

function runnerForExpected(expected: ExpectedRuntimeInput): AgentController | null {
  const id = resolveExpectedTarget(expected)
  return id ? runners?.agentOf(id) ?? null : null
}

function resolveExpectedTarget(expected: ExpectedRuntimeInput | null): string | null {
  if (!expected) return null
  const id = runners?.resolveExpectedRunner(expected) ?? null
  if (!id || !targetMatchesExpected(id, expected)) return null
  return id
}

function parentContextFromOwner(owner: unknown, settings: Awaited<ReturnType<typeof getSettings>>): SubagentParentContext | null {
  const expected = normalizeExpectedRuntime(owner)
  if (!expected || expected === 'invalid') return null
  const id = resolveExpectedTarget(expected)
  if (!id) return null
  const state = runners?.agentOf(id)?.getState()
  const runtime = runners?.runtimeOf(id)
  if (!state || !runtime) return null
  return {
    cwd: state.cwd ?? settings.cwd,
    parentSessionId: state.sessionId || runtime.sessionId,
    parentRunId: id,
    parentGeneration: runtime.generation,
    parentTaskId: runtime.taskId,
    projectId: state.cwd ? projectIdForCwd(settings, state.cwd) : undefined
  }
}

interface CapturedParent {
  taskId?: string
  runId: string
  generation: number
  sessionId?: string
  cwd?: string
  agent: AgentController
}

function captureDefaultParent(): CapturedParent | null {
  const active = runners?.activeRunner()
  const id = active?.id
  if (!id) return null
  const agent = runners?.agentOf(id)
  const runtime = runners?.runtimeOf(id)
  if (!agent || !runtime) return null
  const state = agent.getState()
  return {
    runId: runtime.runId,
    generation: runtime.generation,
    taskId: runtime.taskId,
    sessionId: runtime.sessionId,
    cwd: state?.cwd ?? active?.cwd,
    agent
  }
}

function parentContextFromCapture(captured: CapturedParent | null, settings: Awaited<ReturnType<typeof getSettings>>): SubagentParentContext {
  if (!captured) return { cwd: settings.cwd }
  if (runners?.agentOf(captured.runId) !== captured.agent) throw new Error('子代理父会话已不可用，未派发')
  const runtime = runners?.runtimeOf(captured.runId)
  if (!runtime || runtime.taskId !== captured.taskId || !RuntimeRef.matches(runtime, captured, 'envelope')) throw new Error('子代理父会话已不可用，未派发')
  const state = captured.agent.getState()
  return {
    cwd: captured.cwd ?? state?.cwd ?? settings.cwd,
    parentSessionId: state?.sessionId || runtime.sessionId,
    parentRunId: captured.runId,
    parentGeneration: captured.generation,
    parentTaskId: captured.taskId,
    projectId: state?.cwd ? projectIdForCwd(settings, state.cwd) : undefined
  }
}

function resolveSubagentParentContext(
  owner: unknown,
  captured: CapturedParent | null,
  settings: Awaited<ReturnType<typeof getSettings>>
): SubagentParentContext {
  if (owner !== undefined) {
    const context = parentContextFromOwner(owner, settings)
    if (!context) throw new Error('子代理父会话已不可用，未派发')
    return context
  }
  return parentContextFromCapture(captured, settings)
}

async function syncKeepAwake(working: boolean): Promise<void> {
  const s = await getSettings().catch(() => null)
  updateKeepAwake({ working, whileWorking: s?.keepAwakeWhileWorking, onBatteryAllowed: s?.keepAwakeOnBattery })
}

async function pushRunnerSnapshot(id: string, opts: { chainHistory?: boolean; resync?: boolean } = {}): Promise<void> {
  if (runners?.isSwitching(id)) return
  const ag = runners?.agentOf(id)
  if (!ag) return
  const expected = runners?.runtimeOf(id)
  if (!expected) return
  const st = ag.getState()
  if (st) pushFrom(id, { ch: 'state', payload: st }, expected)
  try {
    if (opts.resync) ag.flushLiveOutput()
    let payload = await ag.getMessages({ includeStreaming: true })
    if (runners?.agentOf(id) !== ag || !RuntimeRef.matches(runners?.runtimeOf(id), expected, 'envelope')) return
    if (opts.chainHistory && st?.sessionFile) {
      const chain = await readHistoryWithArtifacts(st.sessionFile, ag.liveTimingRunId()).catch(() => null)
      if (runners?.agentOf(id) !== ag || !RuntimeRef.matches(runners?.runtimeOf(id), expected, 'envelope')) return
      if (chain?.messages?.length && chain.messages.length >= payload.length) payload = chain.messages
    }
    const baseline = takeSyncBaseline(st?.sessionFile)
    const plan = opts.resync ? { kind: 'full' as const } : planSessionSyncAgainst(baseline, payload)
    if (plan.kind === 'delta') {
      pushFrom(id, { ch: 'sync-delta', payload: { anchorId: plan.anchorId, anchorIndex: plan.anchorIndex, anchorSignature: plan.anchorSignature, messages: plan.messages } }, expected)
    } else if (plan.kind === 'none') {
      const anchor = payload[payload.length - 1]
      pushFrom(id, { ch: 'sync-delta', payload: { anchorId: anchor.id, anchorIndex: payload.length - 1, anchorSignature: messageSyncSignature(anchor), messages: [] } }, expected)
    } else {
      pushFrom(id, { ch: 'sync', payload, ...(opts.resync ? { resync: true } : {}) }, expected)
    }
  } catch {
  }
  void ag.refreshStats({ expectGeneration: expected.generation }).catch(() => {})
  void ag.refreshTodos().catch(() => {})
  if (runners?.agentOf(id) === ag) ag.pushSessionLogs()
  pushRunners()
}

let modelsWatcher: ModelsWatcher | null = null
let authWatcher: AuthWatcher | null = null
let shuttingDown = false
const stopMaintenance: Array<() => void> = []
let releaseDesktopDataRoot: (() => Promise<void>) | undefined
let shutdownTask: Promise<void> | null = null
let installPrepared = false
let relaunching = false
let osSessionEnding = false
function shutdown(): Promise<void> {
  shutdownTask ??= runShutdown().catch((error) => {
    updateControl?.cancelInstallPreparation()
    console.error('[shutdown] 退出清理失败', error)
  })
  return shutdownTask
}
const quitAfterShutdown = createQuitAfterShutdown(
  shutdown,
  () => !relaunching && installPrepared && updateControl?.installAfterShutdown() === true,
  () => app.quit()
)

async function runShutdown(): Promise<void> {
  shuttingDown = true
  for (const stop of stopMaintenance.splice(0)) stop()
  disposeKeepAwake()
  modelsWatcher?.close()
  modelsWatcher = null
  onAuthWritten(null)
  authWatcher?.close()
  authWatcher = null
  const pluginsClosing = bundledPlugins.close()
  attention?.dispose()
  auxWindows?.dispose()
  remoteControl?.close()
  remoteComputers?.close()
  const outcomes = await runShutdownSteps(
    [
      { name: 'remote-access', run: async () => { try { await remoteAccess?.stop() } finally { remoteAccess = null } } },
      { name: 'watch-client', run: () => { watchClient?.stopAll(); watchClient = null } },
      { name: 'terminals', run: () => disposeTerminals() },
      { name: 'runners', run: () => runners?.stopAll({ parallel: true }) },
      { name: 'antigravity-probes', run: () => disposeAntigravityProbes?.() },
      { name: 'plugins', run: () => pluginsClosing },
      { name: 'subagents', run: () => subagentService.current()?.stopAll() },
      { name: 'pi-process-trees', run: () => piTreeRegistry.sweepAll(), timeoutMs: 10_000 },
      { name: 'runs-host', run: async () => { try { await runsHost?.dispose() } finally { runsHost = null } } },
      { name: 'browser', run: () => browser?.dispose() },
      { name: 'user-browser', run: () => userBrowser.stop() },
      { name: 'pinned-network', run: () => shutdownPinnedNetworkGuard() },
      { name: 'file-name-search', run: () => disposeFileNameSearch() },
      { name: 'usage-stats-worker', run: () => disposeUsageStatsWorker() },
      { name: 'session-search', run: () => disposeSessionSearch() },
      { name: 'git-read-host', run: () => disposeGitReadHost() },
      { name: 'content-search', run: () => disposeContentSearch() }
    ],
    (outcome) => reportMainError(`shutdown-${outcome.name}`, outcome.timedOut ? new Error('退出步骤超时') : outcome.error)
  )
  let prepared = false
  try {
    const control = updateControl
    const skipUpdateInstall = relaunching || osSessionEnding || exitReason === 'uncaughtException'
    if (control && !skipUpdateInstall) {
      const result = await prepareUpdateAfterWriters(outcomes, {
        prepare: (options) => control.prepareInstallOnQuit(options),
        cancel: () => control.cancelInstallPreparation()
      })
      prepared = result.install
    } else if (control && skipUpdateInstall) {
      control.cancelInstallPreparation()
    }
  } finally {
    try {
      await releaseDesktopDataRoot?.()
    } catch (error) {
      prepared = false
      updateControl?.cancelInstallPreparation()
      reportMainError('data-root-unlock', error)
    }
  }
  installPrepared = prepared
}

type ExitResult = { action: 'cancelled' | 'save-and-exit' | 'interrupt-exit' | 'already-exiting' }

function probeExitChoice(): ExitChoice | undefined {
  if (!process.env.YAN_PROBE) return undefined
  return parseProbeChoice(process.env.YAN_EXIT_CHOICE)
}

function quitActivity(): QuitActivity {
  return {
    sessionsBusy: runners?.hasBusy() === true,
    runningSubagents: subagentService.current()?.runningCount ?? 0,
    terminalWorking: hasWorkingTerminal(),
    unsavedFiles: unsavedFiles.count()
  }
}

function idleUpdateBlocked(): boolean {
  return quitReasons(quitActivity()).length > 0 ||
    runners?.hasPendingWorkExcept() === true ||
    approvals.list().length > 0 ||
    // 终端重启后不会恢复，开着就不动
    hasOpenTerminal() ||
    bundledPlugins.hasBusy() ||
    remoteAccess?.inUse() === true ||
    watchClient?.list().some((watch) => watch.status !== 'ended' && watch.status !== 'failed') === true ||
    idleUpdateHeld()
}

function showMainWindow(): void {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

const deepLinkRouter = windowDeepLinkRouter(() => win ?? undefined, showMainWindow)

app.on('open-url', (event, url) => {
  event.preventDefault()
  deepLinkRouter.handleOpenUrl(url)
})

const executeControlCommand = createControlExecutor({
  window: () => win,
  showWindow: showMainWindow,
  agentRunning: () => ac()?.running === true,
  inputBlocked: () => approvals.list().length > 0 || pendingUiReplay().length > 0,
  sendToActive: async (text) => {
    const active = runners?.activeRunner()
    if (active) {
      const guard = runners!.guardExecute(active.id)
      if (!guard.ok) return { ok: false, error: guard.error }
    }
    const result = (active?.id ? await runners?.agentOf(active.id)?.send(text) : undefined) ?? { ok: false, error: piDown() }
    return result.ok ? { ok: true } : { ok: false, error: result.error ?? piDown() }
  }
})

const transcribeVoice = voiceTranscriber({ plugins: bundledPlugins, settings: async () => (await getSettings()).voiceInput })

const remoteQuota = createQuotaCache(async () => remoteQuotaOf(await accountQuotaReport()))

async function startRemoteServer(): Promise<void> {
  if (!remoteAccess) {
    const desktop = new RemoteDesktopHost()
    remoteAccess = new RemoteAccess(
      YAN_DIR,
      {
        desktop: (id, request) => desktop.call(id, request, async () =>
          !!(await remoteAccess?.devices.list())?.some(device => device.id === id && device.revokedAt === null && device.ssh && device.desktop)),
        stopDesktop: id => desktop.stop(id),
        snapshot: async () => ({
          ...(await remoteSnapshot()),
          unreadSessions: remoteUnreadSessions(runsHost?.snapshot().runs ?? [])
        }),
        history: remoteHistory,
        unreadRuns: sessionId => (runsHost?.snapshot().runs ?? [])
          .filter(run => run.sessionId === sessionId && (run.phase.kind === 'done' || run.phase.kind === 'failed') && !run.phase.seen)
          .map(run => run.runId),
        markRunSeen: id => { runsHost?.markSeen(id) },
        models: remoteModels,
        subagents: async (sessionId) => remoteSubagents(sessionId, (await subagentService.get()).list()),
        insight: remoteInsight,
        diff: remoteSessionDiff,
        sessionFlags: remoteSetSessionFlag,
        deleteSession: remoteDeleteSession,
        compact: remoteCompact,
        branches: remoteBranches,
        switchBranch: remoteSwitchBranch,
        search: remoteSearch,
        sessions: remoteSessionList,
        approvals: remoteApprovals,
        stopSubagent: async (sessionId, runId) => {
          const subagents = await subagentService.get()
          return remoteStopSubagent(sessionId, runId, subagents.list(), (id) => subagents.stop(id))
        },
        reviewSubagent: async (sessionId, runId, action) => {
          const subagents = await subagentService.get()
          return remoteReviewSubagent(sessionId, runId, action, subagents.list(), (id) => action === 'merge' ? subagents.merge(id) : subagents.discard(id))
        },
        sendSubagent: async (sessionId, runId, text) => {
          const subagents = await subagentService.get()
          return remoteSendSubagent(sessionId, runId, text, subagents.list(), (id, message) => subagents.send(id, message, 'steer', { from: 'user' }))
        },
        queue: remoteQueueEdit,
        jobs: async (sessionId) => {
          const session = await remoteSessionKeys(sessionId)
          if (!session.ok) return session
          return { ok: true, data: { jobs: remoteJobsFor(session.keys, listTerminalJobs(), (id) => readTerminal(id)?.buffer ?? null) } }
        },
        stopJob: async (sessionId, jobId) => {
          const session = await remoteSessionKeys(sessionId)
          if (!session.ok) return session
          return remoteStopJob(session.keys, jobId, listTerminalJobs(), stopTerminalJob)
        },
        subagentPatch: async (sessionId, runId) => remoteSubagentPatch(sessionId, runId, (await subagentService.get()).list(), (path) => readTextHead(path)),
        workflows: async (sessionId) => {
          const session = await remoteSessionKeys(sessionId)
          if (!session.ok) return session
          return { ok: true, data: { runs: remoteWorkflowsFor(session.id, await workflowService.list()) } }
        },
        workflowControl: async (sessionId, workflowId, action) => {
          const session = await remoteSessionKeys(sessionId)
          if (!session.ok) return session
          return remoteWorkflowControl(session.id, workflowId, action, await workflowService.list(), (id, next) => workflowService.control(id, next))
        },
        quota: async () => ({ ok: true, data: await remoteQuota() }),
        usage: async (range) => ({ ok: true, data: remoteUsageOf(await readUsageStatsOffThread(range)) }),
        image: remoteMessageImage,
        command: executeRemoteCommand,
        questions: remoteQuestions,
        answer: remoteAnswer,
        humanApproval: remoteHumanApproval,
        protectedAnswer: remoteProtectedAnswer,
        preferences: remotePreferences,
        artifact: remoteArtifact,
        transcribe: async (wav) => {
          const result = await transcribeVoice(wav)
          return result.ok ? { ok: true, data: { text: result.text } } : { ok: false, status: 409, error: result.error }
        }
      },
      (text, level) => {
        if (level === 'error') console.error(`[remote] ${text}`)
        else console.log(`[remote] ${text}`)
      }
    )
    remoteAccess.onSharesChanged = (sessionId) => push({ ch: 'session-share', payload: { sessionId, share: remoteAccess?.shareView(sessionId) ?? null } })
    remoteAccess.approveViewer = ({ title, deviceName }) => askApproveViewer(win, { title, deviceName })
  }
  try {
    await remoteAccess.apply((await getSettings()).remoteAccess)
  } catch (error) {
    reportMainError('remote-server', error)
  }
}

// Unattended run for benchmarks: drives one session through the same guarded paths the remote client uses, then exits.
async function runHeadlessMode(specFile: string): Promise<void> {
  let code = 2
  try {
    const { fileOutput, HEADLESS_EXIT_CODES, loadHeadlessSpec, runHeadless } = await import('./headless-run')
    code = HEADLESS_EXIT_CODES.error
    const spec = await loadHeadlessSpec(specFile)
    const output = await fileOutput(spec.outDir)
    const runnerFor = (sessionId: string): RunnerStatus | null => runners?.statuses().find((item) => item.sessionId === sessionId) ?? null
    const commandResult = (result: { ok: boolean; error?: string }): { ok: boolean; error?: string } => (result.ok ? { ok: true } : { ok: false, error: result.error })
    const result = await runHeadless(spec, {
      subscribe: (listener) => {
        headlessPushListeners.add(listener)
        return () => { headlessPushListeners.delete(listener) }
      },
      prepare: async (next) => {
        await patchSettings({ cwd: next.cwd, ...(next.permissionMode ? { permissionMode: next.permissionMode } : {}) })
      },
      newSession: async () => {
        const created = await executeRemoteCommand({ action: 'new' })
        if (!created.ok) return { ok: false, error: created.error ?? 'new session failed' }
        const data = created.data as { id?: string; sessionId?: string } | undefined
        const sessionId = data?.sessionId ?? runners?.statuses().find((item) => item.id === data?.id)?.sessionId
        return sessionId ? { ok: true, sessionId } : { ok: false, error: 'new session has no id' }
      },
      setModel: async (sessionId, provider, modelId) => commandResult(await executeRemoteCommand({ action: 'model', sessionId, provider, modelId })),
      setThinking: async (sessionId, level) => commandResult(await executeRemoteCommand({ action: 'thinking', sessionId, level })),
      send: async (sessionId, text) => commandResult(await executeRemoteCommand({ action: 'send', sessionId, text })),
      status: runnerFor,
      activeSubagents: (sessionId) => (subagentService.current()?.list() ?? [])
        .filter((run) => run.parentSessionId === sessionId && (run.status === 'starting' || run.status === 'running')).length +
        (subagentService.current()?.hasActiveParentRun(sessionId, '') || notifySubagentFinished.hasPending(sessionId) ? 1 : 0),
      expireQuestion: (id) => (runners?.agents() ?? []).some((agent) => agent.expireHostUiNow(id)),
      abort: async (sessionId) => {
        const status = runnerFor(sessionId)
        if (status) await runners?.agentOf(status.id)?.abort()
      },
      readText: (path) => readFile(path, 'utf8'),
      now: () => Date.now(),
      log: (line) => console.error(line)
    }, output)
    console.log(JSON.stringify({ headless: result.status, outDir: spec.outDir, sessionId: result.sessionId }))
    code = HEADLESS_EXIT_CODES[result.status]
  } catch (error) {
    console.error(`[headless] ${error instanceof Error ? error.message : String(error)}`)
  }
  exitReason = 'headless'
  await Promise.race([shutdown(), new Promise((resolveWait) => setTimeout(resolveWait, 30_000))])
  app.exit(code)
}

async function dispatchControlCommand(command: ControlCommand): Promise<void> {
  const response = await executeControlCommand(command)
  try {
    await writeControlResponse(command.requestId, response)
  } catch (error) {
    reportMainError('control-response', error)
  }
}

function requestExit(options: { relaunch?: boolean; source?: string; installUpdate?: boolean } = {}): Promise<ExitResult> {
  if (isQuitting) return Promise.resolve({ action: 'already-exiting' })
  if (exitRequestInFlight) {
    if (options.relaunch && !exitRequestRelaunch) return Promise.resolve({ action: 'cancelled' })
    return exitRequestInFlight
  }
  exitSource = options.source ?? 'unknown'
  exitRequestRelaunch = options.relaunch === true

  const task: Promise<ExitResult> = (async (): Promise<ExitResult> => {
    const activity = quitActivity()
    const unsavedAtPrompt = new Set(unsavedFiles.paths())
    const reasons = quitReasons(activity)
    if (options.installUpdate && reasons.length > 0) return { action: 'cancelled' }
    let choice = probeExitChoice()
    if (!choice && reasons.length > 0 && win && !win.isDestroyed()) {
      const prompt = quitPrompt(activity, reasons)
      try {
        const response = await dialog.showMessageBox(win, {
          type: 'warning',
          title: pick('退出砚', 'Quit Inkstone'),
          message: prompt.message,
          detail: prompt.detail,
          buttons: prompt.buttons,
          defaultId: prompt.defaultId,
          cancelId: 0,
          noLink: true
        })
        choice = choiceFromResponse(response.response)
      } catch (error) {
        reportMainError('quit-dialog', error)
      }
    }
    if (!choice) choice = unsavedAtPrompt.size ? 'cancel' : 'save'
    if (choice === 'cancel') return { action: 'cancelled' }
    try {
      await runners?.flushQueuesBeforeExit()
    } catch (error) {
      reportMainError('queue-save-before-exit', error)
      dialog.showErrorBox(pick('排队消息未保存', 'Message queue not saved'), pick('本次退出已取消。请检查磁盘或收回排队消息后再退出。', 'Quit was canceled. Check the disk or reclaim your queued messages before quitting.'))
      return { action: 'cancelled' }
    }

    if (options.installUpdate && quitReasons(quitActivity()).length > 0) return { action: 'cancelled' }
    if (unsavedFiles.paths().some((path) => !unsavedAtPrompt.has(path))) return { action: 'cancelled' }
    isQuitting = true
    exitReason = choice === 'save' ? 'user-save-and-exit' : 'user-interrupt-exit'
    const mode = choice === 'save' ? 'save' : 'interrupt'
    await writeExitSnapshot(mode, runners?.statuses() ?? []).catch((error) => {
      console.error('[exit-snapshot] 写入失败：', error)
    })
    const action: 'save-and-exit' | 'interrupt-exit' = choice === 'save' ? 'save-and-exit' : 'interrupt-exit'
    if (options.relaunch) {
      relaunching = true
      app.relaunch()
    }
    void quitAfterShutdown.request()
    return { action }
  })()

  exitRequestInFlight = task
  void task.then(
    () => {
      if (exitRequestInFlight === task) {
        exitRequestInFlight = null
        exitRequestRelaunch = false
      }
    },
    () => {
      if (exitRequestInFlight === task) {
        exitRequestInFlight = null
        exitRequestRelaunch = false
      }
    }
  )
  return task
}

function projectIdForCwd(settings: Awaited<ReturnType<typeof getSettings>>, cwd: string): string | undefined {
  const normalize = (value: string): string => value.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
  return settings.projects.find((project) => normalize(project.cwd) === normalize(cwd))?.id
}

function capabilityProjectId(settings: Awaited<ReturnType<typeof getSettings>>, cwd: string): string {
  const registered = projectIdForCwd(settings, cwd)
  if (registered) return registered
  return deriveProjectId(cwd, (id) => settings.projects.some((project) => project.id === id))
}

async function relocateMissingCwd(missing: string): Promise<string | null> {
  if (!win) return null
  const choice = await dialog.showMessageBox(win, {
    type: 'warning',
    title: pick('项目文件夹找不到了', 'Project folder not found'),
    message: pick('这个会话原来的项目文件夹不在了', 'This session’s project folder is gone'),
    detail: `${missing}\n\n${pick('可能被改名、移动或删除。重新指定后，这个会话会在新文件夹里继续。', 'It may have been renamed, moved, or deleted. After choosing a new folder, the session continues there.')}`,
    buttons: [pick('重新指定文件夹', 'Choose folder'), pick('取消', 'Cancel')],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  })
  if (choice.response !== 0) return null
  let near = dirname(resolve(missing))
  while (!existsSync(near) && dirname(near) !== near) near = dirname(near)
  const picked = await dialog.showOpenDialog(win, { title: pick('选择这个会话的项目文件夹', 'Choose the project folder for this session'), defaultPath: near, properties: ['openDirectory'] })
  return picked.canceled ? null : picked.filePaths[0] ?? null
}

interface SessionMoveJob {
  sessionId: string
  sessionFile: string
  target: string
  registry: RunnerRegistry
  origin: PinnedSendTarget
  continuation: (afterHostStop?: boolean) => boolean
  claimed?: boolean
}

const pendingSessionMoves = new Map<string, SessionMoveJob>()

async function requestSessionMove(request: SessionMovePrompt): Promise<SessionMoveAnswer> {
  const key = normalizeCwdForIdentity(request.sessionFile)
  const registry = runners
  const hit = registry?.statuses().find(status => !!status.sessionFile && normalizeCwdForIdentity(status.sessionFile) === key)
  const origin = hit ? pinSendTarget(hit.id) : null
  if (!registry || !origin || origin.sessionId !== request.sessionId) return { decision: 'invalid', message: '来源会话已变化，没有移动。' }
  if (pendingSessionMoves.has(key)) return { decision: 'invalid', message: '这条会话已有待完成的移动，请勿重复请求。' }
  const job: SessionMoveJob = { sessionId: request.sessionId, sessionFile: request.sessionFile, target: request.dir, registry, origin, continuation: origin.agent.captureSessionMoveContinuation() }
  pendingSessionMoves.set(key, job)
  let scheduled = false
  try {
    const checked = await validateCwd(isAbsolute(request.dir) ? request.dir : resolve(request.cwd || process.cwd(), request.dir))
    if (!checked.ok) return { decision: 'invalid', message: `${checked.error}。会话留在当前文件夹。` }
    const target = job.target = checked.cwd
    if (normalizeCwdForIdentity(target) === normalizeCwdForIdentity(request.cwd)) {
      return { decision: 'same', target, message: '会话已经在这个文件夹里，不需要移动。' }
    }
    const choice = await approvals.ask({
      kind: 'move', tool: 'session', title: '允许把这次会话移到另一个文件夹？', detail: target,
      reasons: [
        ...(request.reason ? [request.reason] : []),
        '本轮正常结束后切换并继续尚未完成的原任务：对话保留，后续命令在新目录运行；人工停止或失败时不自动继续。'
      ],
      cwd: request.cwd, canRemember: false
    })
    if (choice?.choice !== 'once' && choice?.choice !== 'remember') {
      return { decision: choice?.choice === 'deny' ? 'denied' : 'no-answer', target,
        ...(choice?.feedback ? { feedback: choice.feedback } : {}),
        message: choice?.choice === 'deny' ? withDenyFeedback('用户拒绝移动，继续在当前文件夹工作。', choice.feedback) : '没有得到答复，会话留在当前文件夹。' }
    }
    if (runners !== registry || !pinnedTargetMatches(origin)) return { decision: 'invalid', target, message: '批准期间来源会话已变化，没有移动。' }
    scheduled = true
    void moveSessionWhenIdle(job).catch(error => reportMainError('session-move', error)).finally(() => {
      if (pendingSessionMoves.get(key) === job) pendingSessionMoves.delete(key)
    })
    return { decision: 'approved', target,
      message: `已批准：本轮结束后，会话的工作目录切换到 ${target}。请用一两句话说明下一步并结束本轮；正常收尾后宿主会在新目录自动续接一次，不要在当前目录继续操作。人工停止或失败时不会自动续接。` }
  } finally {
    if (!scheduled && pendingSessionMoves.get(key) === job) pendingSessionMoves.delete(key)
  }
}

async function continueMovedSession(job: SessionMoveJob, projectId?: string): Promise<{ continued: boolean; continuationError?: string }> {
  try {
    if (shuttingDown || runners !== job.registry || !job.continuation(true)) throw new Error('原回合已停止、失败或失效，未自动继续')
    const scope = projectId ? 'project' : 'global'
    const selected = await job.registry.select({ sessionFile: job.sessionFile, sessionId: job.sessionId, cwd: job.target, projectId, scope, activate: false })
    if (!selected.ok || !selected.id) throw new Error(selected.error ?? '无法在新目录恢复会话')
    const pin = pinSendTarget(selected.id)
    const fresh = pin?.agent.captureSessionMoveContinuation()
    const selectedRuntime = { runId: selected.runId ?? selected.id, generation: selected.generation, sessionId: selected.sessionId }
    const current = () => !shuttingDown && runners === job.registry && !!pin && pinnedTargetMatches(pin) &&
      RuntimeRef.matches(pin, selectedRuntime, 'envelope') && pin.sessionId === job.sessionId &&
      normalizeCwdForIdentity(pin.agent.getState()?.cwd ?? '') === normalizeCwdForIdentity(job.target) &&
      job.continuation(true) && fresh?.() === true
    if (!pin || !current()) throw new Error('恢复目标已变化，未自动继续')
    await sessionHost.rememberRunnerSession(selected, { cwd: job.target, projectId, scope })
    if (!current()) throw new Error('恢复期间会话已停止或变化，未自动继续')
    const guard = job.registry.guardExecute(selected.id)
    if (!guard.ok) throw new Error(guard.error)
    const sent = await pin.agent.send(movedSessionContinuationPrompt(job.target))
    if (!sent.ok) throw new Error(sent.error ?? '续接指令没有发出')
    void sessionHost.pushRunnerSnapshot(selected.id)
    return { continued: true }
  } catch (error) {
    return { continued: false, continuationError: error instanceof Error ? error.message : String(error) }
  }
}

async function moveSessionWhenIdle(job: SessionMoveJob): Promise<void> {
  const key = normalizeCwdForIdentity(job.sessionFile)
  if (pendingSessionMoves.get(key) !== job || job.claimed) return
  job.claimed = true
  let lease: SessionMoveLease | null = null
  let stopped = false
  let headerCwd: string | undefined
  let failure: string | undefined
  try {
    const deadline = Date.now() + 30 * 60_000
    for (;;) {
      if (shuttingDown || runners !== job.registry || !pinnedTargetMatches(job.origin)) throw new Error('来源会话已关闭或变化，没有移动')
      const state = job.origin.agent.getState()
      if (!state?.isAgentRunning && !state?.isStreaming && !state?.isCompacting && job.origin.agent.getPendingUiCount() === 0) break
      if (Date.now() > deadline) throw new Error('等这一轮结束超时，会话没有移动')
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    const resume = job.continuation()
    lease = beginSessionMove(job.sessionFile)
    if (!lease) throw new Error(pick('这条会话已有正在进行的移动，没有移动', 'This session is already being moved; nothing was moved'))
    await job.registry.stopOne(job.origin.runId)
    stopped = !job.origin.agent.running
    if (shuttingDown || job.origin.agent.running) throw new Error('原会话进程未安全关闭，没有改写会话文件')
    const { previousCwd } = await rewriteSessionCwd(job.sessionFile, job.target, lease)
    headerCwd = previousCwd
    let settings = await getSettings()
    const before = settings
    const projectOf = (current: typeof settings) => current.projects.find(p => !p.archived && normalizeCwdForIdentity(p.cwd) === normalizeCwdForIdentity(job.target))
    const previousProjectId = before.projects.find(p => normalizeCwdForIdentity(p.cwd) === normalizeCwdForIdentity(headerCwd ?? ''))?.id ?? null
    try {
      if (!projectOf(settings)) settings = await patchSettings({ recentCwds: [job.target, ...(settings.recentCwds ?? [])] })
      await moveSessionLayout({ sessionId: job.sessionId, sessionFile: job.sessionFile, cwd: job.target }, projectOf(settings)?.id ?? null)
    } catch (error) {
      const rollbackCwd = headerCwd ?? job.origin.agent.getState()?.cwd ?? ''
      const restored = await restoreSessionHeaderCwd(job.sessionFile, rollbackCwd, lease)
      if (settings !== before) await patchSettings({ recentCwds: before.recentCwds }).catch(() => undefined)
      await moveSessionLayout({ sessionId: job.sessionId, sessionFile: job.sessionFile, cwd: rollbackCwd }, previousProjectId).catch(() => undefined)
      headerCwd = rollbackCwd
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(restored
        ? pick(`保存会话位置失败，已回滚会话文件：${reason}`, `Could not save the session location; the session file was rolled back: ${reason}`)
        : pick(`保存会话位置失败，会话文件回滚失败：${reason}`, `Could not save the session location, and rolling the session file back failed: ${reason}`))
    }
    const continuation = resume ? await continueMovedSession(job, projectOf(settings)?.id) :
      { continued: false, continuationError: '原回合已停止、失败或有新的输入，未自动继续' }
    push({ ch: 'session-moved', payload: { sessionId: job.sessionId, sessionFile: job.sessionFile, cwd: job.target, ok: true, ...continuation } })
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
    if (stopped && !shuttingDown && runners === job.registry) {
      const reopened = await job.registry.select({ sessionFile: job.sessionFile, cwd: headerCwd ?? job.origin.agent.getState()?.cwd ?? '' })
      if (!reopened.ok && reopened.error) failure = pick(`${failure}；重新打开原会话失败：${reopened.error}`, `${failure}; reopening the original session failed: ${reopened.error}`)
    }
    push({ ch: 'session-moved', payload: { sessionId: job.sessionId, sessionFile: job.sessionFile, cwd: job.target, ok: false, error: failure } })
  } finally {
    lease?.release()
    pushRunners()
  }
}

type FileContextResult =
  | { ok: true; context: FileRequestContext }
  | { ok: false; context: FileRequestContext; error: string }

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function normalizeCwdForIdentity(value: string): string {
  return value.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
}

async function resolveFileContext(
  settings: Awaited<ReturnType<typeof getSettings>>,
  fallbackCwd: string,
  rawContext: unknown
): Promise<FileContextResult> {
  const raw = isObject(rawContext) ? rawContext : {}
  const requestedCwd = typeof raw.cwd === 'string' && raw.cwd.trim() ? raw.cwd : fallbackCwd
  const generation = typeof raw.generation === 'number' && Number.isFinite(raw.generation)
    ? Math.max(0, Math.floor(raw.generation))
    : 0
  const projectId = typeof raw.projectId === 'string' && raw.projectId.trim()
    ? raw.projectId.trim().slice(0, 160)
    : undefined
  const provisional: FileRequestContext = {
    cwd: requestedCwd,
    generation,
    ...(projectId ? { projectId } : {})
  }
  const allowedCwds = [
    settings.cwd,
    ...settings.projects.filter((project) => !project.archived).map((project) => project.cwd),
    ...(runners?.statuses().map((runner) => runner.cwd) ?? [])
  ]
  if (!await isAuthorizedFileCwd(requestedCwd, allowedCwds)) {
    return { ok: false, context: provisional, error: pick('工作目录不属于已授权的项目或会话', 'Working folder is not in an authorized project or session') }
  }
  const checked = await validateCwd(requestedCwd)
  if (!checked.ok) return { ok: false, context: provisional, error: checked.error }

  if (projectId) {
    const project = settings.projects.find((item) => item.id === projectId)
    if (!project) return { ok: false, context: { ...provisional, cwd: checked.cwd }, error: pick('项目不存在或已被移除', 'Project not found or removed') }
    if (normalizeCwdForIdentity(project.cwd) !== normalizeCwdForIdentity(checked.cwd)) {
      if (await isRunnerProjectCwd(checked.cwd, projectId, runners?.statuses() ?? [])) {
        return { ok: true, context: { ...provisional, cwd: checked.cwd } }
      }
      const byCwd = settings.projects.find(
        (item) => normalizeCwdForIdentity(item.cwd) === normalizeCwdForIdentity(checked.cwd)
      )
      if (!byCwd) {
        return { ok: false, context: { ...provisional, cwd: checked.cwd }, error: pick('项目与工作目录不匹配', 'Project and working folder do not match') }
      }
      return { ok: true, context: { ...provisional, cwd: checked.cwd, projectId: byCwd.id } }
    }
  }

  return { ok: true, context: { ...provisional, cwd: checked.cwd } }
}

async function authorizeReadCwd(cwd: string): Promise<{ ok: true; cwd: string } | { ok: false; error: string }> {
  const settings = await getSettings()
  const resolved = await resolveFileContext(settings, settings.cwd, { cwd })
  return resolved.ok ? { ok: true, cwd: resolved.context.cwd } : { ok: false, error: resolved.error }
}

async function isolatedSessionOwner(cwd: string, sessionId: string): Promise<{ projectId?: string; scope: 'global' | 'project' | 'pending' } | undefined> {
  const record = await isolation.recordFor(cwd).catch(() => null)
  if (!record) return undefined
  const previous = (await getSessionLayout()).entries.find((entry) => entry.sessionId === sessionId)
  if (previous) return { ...(previous.projectId ? { projectId: previous.projectId } : {}), scope: previous.scope }
  const projectId = projectIdForCwd(await getSettings(), record.mainCwd)
  return projectId ? { projectId, scope: 'project' } : undefined
}

async function rememberRunnerSession(
  result: { ok: boolean; id?: string; sessionId?: string },
  target: { sessionFile?: string; projectId?: string; scope?: 'global' | 'project' | 'pending'; cwd: string }
): Promise<void> {
  if (!result.ok || !result.sessionId) return
  const state = result.id ? runners?.agentOf(result.id)?.getState() : undefined
  if (result.sessionId) {
    void isolation.bindSession(state?.cwd ?? target.cwd, result.sessionId).catch(() => undefined)
  }
  const cwd = state?.cwd ?? target.cwd
  const owner = target.projectId ? undefined : await isolatedSessionOwner(cwd, result.sessionId)
  const projectId = owner ? owner.projectId : target.projectId
  const scope = owner ? owner.scope : target.scope
  await rememberSession({
    sessionId: result.sessionId,
    sessionFile: state?.sessionFile ?? target.sessionFile,
    cwd,
    ...(projectId ? { projectId } : {}),
    ...(scope ? { scope } : {})
  }).catch((error) => {
    console.error('[session-layout] 记录会话归属失败：', error)
  })
}

let starting: Promise<{ ok: boolean; error?: string }> | null = null
let startupError: string | null = null
let agentResponseDetail: 'brief' | 'standard' | 'detailed' = 'standard'
let launchSettings: Awaited<ReturnType<typeof getSettings>> | null = null

let legacyMcpMigration: Promise<void> | null = null

function migrateLegacyMcpOnce(projects: readonly { id: string; cwd: string }[]): Promise<void> {
  legacyMcpMigration ??= migrateLegacyMcpServers({ hostFile: mcpServersFile(), agentDir: PI_AGENT_DIR, projects, isProjectTrusted: async (cwd) => (await trustStatus(cwd)).trusted }).then((result) => {
    const lines = [
      ...result.moved.map((item) => pick(`[MCP] 已把 ${item.name} 搬到 pi 原生配置：${item.path}`, `[MCP] Moved ${item.name} to pi native config: ${item.path}`)),
      ...result.kept.map((item) => pick(`[MCP] ${item.name} 未搬到 pi 原生（${item.reason}），仍留在砚的旧配置里`, `[MCP] ${item.name} was not moved to pi native (${item.reason}); it stays in Inkstone's legacy config`))
    ]
    for (const text of lines) {
      console.log(text)
      push({ ch: 'log', payload: { text } })
    }
  }).catch((error) => reportMainError('mcp-legacy-migration', error))
  return legacyMcpMigration
}

async function refreshLaunchContext(): Promise<Awaited<ReturnType<typeof getSettings>>> {
  const settings = await getSettings()
  if (!isRestoredReadonly()) await migrateLegacyMcpOnce(settings.projects)
  await refreshManagedGit().catch(() => undefined)
  applyBundledSearchTools()
  agentResponseDetail = settings.responseDetail
  launchSettings = settings
  return settings
}

async function whenAgentStarted(): Promise<void> {
  if (starting) await starting.catch(() => undefined)
}

function flushRestoreNotice(): void {
  const message = takeRestoreNotice()
  if (!message) return
  push({ ch: 'notify', payload: { id: 'session-restore', method: 'notify', notifyType: 'info', message } })
}

async function reclaimQueuedMessages(): Promise<void> {
  void pruneReclaimedQueues().catch(() => undefined)
  const pending = await readdir(QUEUE_RECOVERY_DIR).catch(() => [] as string[])
  if (!pending.some((name) => name.endsWith('.json'))) return
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (starting) await starting.catch(() => undefined)
    const agent = ac()
    if (agent?.getState()?.sessionId) {
      await agent.reclaimSavedQueue().catch(() => undefined)
      return
    }
    await new Promise((done) => setTimeout(done, 250))
  }
}

let extensionSourcesReported = false

async function reportExtensionSources(): Promise<void> {
  if (extensionSourcesReported) return
  extensionSourcesReported = true
  const thin = yanThinExtensionPaths()
  const settings = await getSettings()
  const probe = resolvePi({ override: settings.piBin })
  const version = probe.home ? await readFile(join(probe.home, 'package.json'), 'utf8').then(text => JSON.parse(text).version as string).catch(() => undefined) : undefined
  for (const text of extensionDiagnostics({ piDir: PI_AGENT_DIR, yanThinPaths: thin, nativeDiscovery: nativePiToolsSupported(version) })) {
    push({ ch: 'log', payload: { text } })
  }
}

function startAgent(restore?: { sessionFile?: string }): Promise<{ ok: boolean; error?: string }> {
  if (starting) return starting
  starting = doStartAgent(restore).then((result) => {
    startupError = result.ok ? null : redactSecretText(result.error || pick('pi 启动失败', 'pi failed to start')).slice(0, 1200)
    return result
  }).finally(() => {
    starting = null
  })
  return starting
}

let stopLocalModelIdleUnload: (() => void) | undefined

function localModelBusy(endpoint: LocalModelEndpoint): boolean {
  const agentBusy = (runners?.agents() ?? []).some((agent) => {
    const model = agent.getState()?.model
    return !!model && agent.hasLocalModelActivity() && endpoint.matchesModel(model.provider, model.id)
  })
  return agentBusy || (subagentService.current()?.list() ?? []).some((run) => {
    if (run.status !== 'running' && run.status !== 'starting') return false
    const separator = run.model?.indexOf('/') ?? -1
    return !run.model || separator < 0 || endpoint.matchesModel(run.model.slice(0, separator), run.model.slice(separator + 1))
  })
}

async function doStartAgent(restore?: { sessionFile?: string }): Promise<{ ok: boolean; error?: string }> {
  if (runners?.active()?.running) return { ok: true }
  const prewarm = restore?.sessionFile
  if (prewarm) void sessionSnapshotReusable(prewarm).then((reusable) => reusable ? readHistoryWithArtifacts(prewarm) : undefined).catch(() => undefined)
  const crashedId = runners?.activeRunnerId
  const crashedFile = crashedId ? runners?.agentOf(crashedId)?.getState()?.sessionFile : undefined
  const othersWorking = !!crashedId && (
    (runners?.hasPendingWorkExcept(crashedId) ?? false) ||
    (subagentService.current()?.list() ?? []).some((run) => run.status === 'running' || run.status === 'starting')
  )
  if (runners && crashedId && othersWorking && (!restore?.sessionFile || restore.sessionFile === crashedFile)) {
    const restarted = await runners.restartOne(crashedId)
    if (restarted.ok) return { ok: true }
    return { ok: false, error: pick(`重启这个会话失败：${restarted.error ?? '未知原因'}。其他会话或子 Agent还在运行，没有把它们一起重启；等它们停下后再试。`, `Failed to restart this session: ${restarted.error ?? 'unknown reason'}. Other sessions or subagents are still running and were not restarted; try again after they stop.`) }
  }
  await runners?.stopAll()

  const settings = await refreshLaunchContext()

  runners = new RunnerRegistry({
    isSessionVisible: (state) => runnerVisibility.includes(state),
    isParentProtected: (sessionId, runId) => (subagentService.current()?.hasActiveParentRun(sessionId, runId) ?? false) || sessionMessages().mailbox.protects(sessionId),
    hasRunningSubagents: (sessionId) => (subagentService.current()?.runningSiblings({ parentSessionId: sessionId }) ?? 0) > 0,
    onReclaimed: ({ id, sessionId, idleMs, remaining }) => {
      const text = `[运行实例回收] ${id} (${sessionId ?? 'unknown'}) 空闲 ${Math.floor(idleMs / 1000)} 秒，释放1个 pi 实例，剩余 ${remaining} 个`
      console.log(text)
      push({ ch: 'log', payload: { text } })
      void isolation.discardUnused()
    },
    prepareNewSession: async agent => {
      const remembered = await applyRememberedModel(agent, (await getSettings()).lastMainModel)
      if (!remembered.ok) return remembered
      await applyDefaultSessionSpeed(agent, push).catch(() => undefined)
      return remembered
    },
    // 刷新时的 switch_session 在会话作用域里，状态推送被压住；补推一次，界面才拿到新实例的状态（空会话这时已换了 id）
    afterReload: async (agent, before) => {
      await restoreUnsavedSelection(agent, before, ANTIGRAVITY_PROVIDER)
      await agent.refreshState()
    },
    isolationOf: (cwd) => isolation.of(cwd),
    launchSignature: () => launchResources().signature,
    createAgent: (id, cwd, generation) => {
      const agent: AgentController = new AgentController({
        push: (m) => {
          if (runners?.agentOf(id) === agent) pushFrom(id, m)
        },
        observeRun: runsHost?.observerFor({ runnerId: id, generation }) ?? undefined,
        cwd,
        piBin: (launchSettings ?? settings).piBin,
        ...yanThinExtensions(),
        projectMemory,
        antigravityMcpScript: yanThinResourcePath('antigravity-pi-mcp.mjs'),
        getResponseDetail: () => agentResponseDetail,
        browserHost: () => browser,
        subagentHost: { run: (command, params, context, signal) => command.startsWith('workflow.') ? workflowService.run(command, params, context) : command.startsWith('model.') ? runModelAsk(params, context, { call: async (req) => callModel(req, await appModelRuntime()) }, signal) : subagentService.capabilityHost.run(command, params, context, signal) },
        installServices: () => installServicesFor({
          registry: () => runners,
          settings: () => getSettings(),
          isProjectTrusted: async (projectCwd) => (await trustStatus(projectCwd)).trusted,
          isKnownProject: isKnownPackageProject,
          catalog: () => loadPluginCatalog(false),
          bundledAction: (pluginId, action) => runBundledPluginAction(pluginId, action),
          refresh: () => void restartAgent('install')
        }, agent),
        switchSpareAccount,
        activeAccountKey,
        providerExtensions: launchResources().providers,
        bundledSkills: launchResources().skills,
        userSkills: () => userSkillPaths(),
        readHistory: (sessionFile, liveRunId, fullText, leafId) => fullText
          ? readChainMessages(sessionFile, sessionChains, undefined, localizeHistoryImage, true, leafId)
          : readHistoryWithArtifacts(sessionFile, liveRunId, leafId),
        capability: {
          sessionId: id ?? 'primary',
          runnerGeneration: generation ?? 1,
          projectId: capabilityProjectId(launchSettings ?? settings, cwd),
          opsDir: join(YAN_DIR, 'ops'),
          preserveResult: (command: string, operationId: string, data: unknown) => preserveSearchOp(join(YAN_DIR, 'ops'), command, operationId, data),
          binDir: join(YAN_DIR, 'bin'),
          artifactDir: join(YAN_DIR, 'artifacts'),
          devResourcesDir: join(app.getAppPath(), 'resources'),
          ...(id
            ? {
                execution: runners?.executionPort(id) ?? {
                  claim: () => ({ ok: false as const, error: pick('运行实例注册表尚未就绪', 'Runtime registry is not ready') }),
                  confirm: () => false,
                  release: () => {}
                }
              }
            : {}),
          onBashSettled: () => piPackageActivation.request(),
          trashItem: (path: string) => shell.trashItem(path),
          previewHtml: async (htmlPath: string, root: string, options?: { at?: number[] }) => {
            const { captureHtmlPreviewShots } = await import('./artifact-preview-shots')
            return captureHtmlPreviewShots({ previews: htmlArtifactPreviews, htmlPath, root, outDir: join(YAN_DIR, 'artifact-previews'), ...(options?.at ? { at: options.at } : {}) })
          },
          exportVideo: async (htmlPath: string, root: string, request: { fps?: number; scale?: number; outPath?: string; signal?: AbortSignal }) => {
            const { exportVideo } = await import('./video-export')
            return exportVideo({ htmlPath, root, ...request })
          },
          exportImage: async (htmlPath: string, root: string, request: { width?: number; height?: number; scale?: number; selector?: string; outPath?: string }) => {
            const { exportHtmlImage } = await import('./artifact-image-export')
            return exportHtmlImage({ previews: htmlArtifactPreviews, htmlPath, root, ...request })
          },
          quota: { accounts: accountQuotaReport, provider: (id: string) => providerQuotaWithFallback(id) }
        },
        confirmCapabilityAuthorization: async (
          request: CapabilityAuthorizationPrompt
        ): Promise<CapabilityAuthorizationChoice> => {
          const isRemote = request.kind === 'remote-mcp'
          const trust = isRemote ? null : await trustStatus(request.cwd)
          if (await unrestrictedMode()) {
            if (!trust || trust.trusted) return 'allow'
            const saved = await allowTrust(request.cwd)
            if (saved.ok) void runners?.reloadMcpServers().catch(() => undefined)
            return saved.ok ? 'allow' : 'deny'
          }
          if (!win || win.isDestroyed()) return 'deny'
          if (!isRemote && trust && request.ask) {
            return askPackageConsent({ ...request, ask: request.ask, trusted: trust.trusted, allowTrust: async (cwd) => {
              const saved = await allowTrust(cwd)
              if (saved.ok) void runners?.reloadMcpServers().catch(() => undefined)
              else if (win && !win.isDestroyed()) void dialog.showMessageBox(win, { type: 'error', title: pick('无法信任项目', 'Cannot trust project'), message: pick('项目包授权未保存', 'Package authorization was not saved'), detail: saved.error ?? pick('写入 Pi trust.json 失败。没有保存候选授权。', 'Failed to write Pi trust.json. The authorization was not saved.'), buttons: [pick('确定', 'OK')], noLink: true })
              return saved
            } })
          }
          const buttons = isRemote
            ? [pick('拒绝', 'Deny'), pick('允许此项目连接该 host', 'Allow this project to connect to the host')]
            : trust?.trusted
              ? [pick('拒绝', 'Deny'), pick('允许（禁用 lifecycle scripts）', 'Allow (lifecycle scripts disabled)'), pick('允许（包含 lifecycle scripts）', 'Allow (with lifecycle scripts)')]
              : [
                  pick('拒绝', 'Deny'),
                  pick('允许并信任此项目（禁用 lifecycle scripts）', 'Allow and trust this project (lifecycle scripts disabled)'),
                  pick('允许并信任此项目（包含 lifecycle scripts）', 'Allow and trust this project (with lifecycle scripts)')
                ]
          const response = await dialog.showMessageBox(win, {
            type: 'warning',
            title: isRemote ? pick('授权远程 MCP 服务', 'Authorize remote MCP service') : pick('授权本地能力包', 'Authorize local capability package'),
            message: isRemote
              ? pick(`是否允许当前项目连接「${request.title}」？`, `Allow this project to connect to "${request.title}"?`)
              : pick(`是否允许当前项目接入「${request.title}」并运行其本机代码？`, `Allow this project to use "${request.title}" and run its local code?`),
            detail: [
              pick(`候选：${request.source}`, `Candidate: ${request.source}`),
              pick(`项目：${request.projectId}`, `Project: ${request.projectId}`),
              pick(`内容指纹：${request.digest}`, `Digest: ${request.digest}`),
              ...(request.endpoint ? [pick(`远程端点：${request.endpoint}`, `Remote endpoint: ${request.endpoint}`), pick('该服务会收到本任务发送给它的请求内容。', 'The service receives the request content sent to it by this task.')] : []),
              ...(!isRemote
                ? [
                    pick(
                      '安装前的临时环境加载验证（smoke）会实际加载候选扩展并执行代码，pi 重载时也会运行扩展。代码以当前桌面用户权限执行，可读写该用户的文件并联网；临时目录和清空继承环境不是操作系统沙箱。',
                      'The pre-install smoke check loads the candidate extension and runs its code in a temporary environment, and pi runs extensions on reload. Code runs with the current desktop user’s permissions and can read and write that user’s files and use the network; a temp directory and cleared environment are not an OS sandbox.'
                    ),
                    pick(
                      '禁用 npm lifecycle scripts 只关闭安装生命周期脚本，不会阻止扩展代码运行，也不会隔离其运行时权限。',
                      'Disabling npm lifecycle scripts only turns off install-time scripts; it does not stop extension code from running or isolate its runtime permissions.'
                    ),
                    ...(trust?.trusted
                      ? [trust.entry
                          ? pick('此项目已经在 trust.json 中显式信任；本次不会改写信任设置。', 'This project is already trusted in trust.json; trust settings will not be changed.')
                          : pick('此项目按「项目默认信任：总是信任」视为已信任；本次不会改写信任设置。', 'This project is trusted by the default project trust setting (always); trust settings will not be changed.')]
                      : [
                          pick(
                            '此项目尚未信任。允许后会把当前目录写入 Pi 的 trust.json；该项目现有及未来的 .pi 设置、扩展、技能等资源都将允许加载，不只限于本候选。请仅对你信任的项目允许。',
                            'This project is not trusted yet. Allowing writes the current folder to Pi’s trust.json; its existing and future .pi settings, extensions, and skills will all be allowed to load, not just this candidate. Allow only projects you trust.'
                          )
                        ])
                  ]
                : []),
              pick('授权仅绑定此候选 / host 与当前项目；拒绝时不会登记或执行。', 'Authorization applies only to this candidate / host and this project; if denied, nothing is registered or run.')
            ].join('\n'),
            buttons,
            defaultId: 0,
            cancelId: 0,
            noLink: true
          })
          if (isRemote) return response.response === 1 ? 'allow' : 'deny'
          const choice = response.response === 2
            ? 'allow-with-lifecycle-scripts'
            : response.response === 1
              ? 'allow'
              : 'deny'
          if (choice !== 'deny' && trust && !trust.trusted) {
            const saved = await allowTrust(request.cwd)
            if (!saved.ok) {
              await dialog.showMessageBox(win, {
                type: 'error',
                title: pick('无法信任项目', 'Cannot trust project'),
                message: pick('项目包授权未保存', 'Package authorization was not saved'),
                detail: saved.error ?? pick('写入 Pi trust.json 失败。没有保存候选授权。', 'Failed to write Pi trust.json. The authorization was not saved.'),
                buttons: [pick('确定', 'OK')],
                noLink: true
              })
              return 'deny'
            }
            void runners?.reloadMcpServers().catch(() => undefined)
          }
          return choice
        },
        confirmExternalApi: async (request: ExternalApiConfirmationRequest): Promise<boolean> => {
          if (await unrestrictedMode()) return true
          if (!win || win.isDestroyed()) return false
          const endpoint = request.endpoint || pick('未配置的 OpenAI-compatible endpoint', 'Unconfigured OpenAI-compatible endpoint')
          const response = await dialog.showMessageBox(win, {
            type: 'warning',
            title: pick('确认外部图像 API 请求', 'Confirm external image API request'),
            message: pick(
              `即将通过 ${({ compatible: 'OpenAI-compatible API', openai: 'OpenAI API', google: 'Google Gemini API', doubao: '火山方舟（豆包）API', local: '远程 SD WebUI' } as const)[request.provider]} 生成图片`,
              `About to generate an image via ${({ compatible: 'OpenAI-compatible API', openai: 'OpenAI API', google: 'Google Gemini API', doubao: 'Volcano Ark (Doubao) API', local: 'remote SD WebUI' } as const)[request.provider]}`
            ),
            detail: [
              pick(`端点：${endpoint}`, `Endpoint: ${endpoint}`),
              pick(`模型：${request.model}`, `Model: ${request.model}`),
              pick(`项目：${request.cwd}`, `Project: ${request.cwd}`),
              pick(`提示词：${request.prompt.slice(0, 800)}${request.prompt.length > 800 ? '…' : ''}`, `Prompt: ${request.prompt.slice(0, 800)}${request.prompt.length > 800 ? '…' : ''}`),
              '',
              pick('这会把提示词（以及将来接入的参考图片）发送到外部服务，并可能产生 API 费用。拒绝后不会发送请求，也不会自动切换到其他供应商。', 'This sends the prompt (and any future reference images) to an external service and may incur API costs. If denied, no request is sent and no other provider is tried.')
            ].join('\n'),
            buttons: [pick('取消', 'Cancel'), pick('继续发送', 'Send')],
            defaultId: 0,
            cancelId: 0,
            noLink: true
          })
          return response.response === 1
        },
        getPermissionMode: async () => (await getSettings()).permissionMode ?? 'danger',
        confirmDanger: async (request): Promise<ApprovalDecision | null> => {
          const { dirs: outsideDirs, narrow: rememberDirs, complete } = outsideScope(request.outsideDirs, request.outsideTruncated)
          const isPermission = request.kind === 'permission'
          const isDelete = request.kind === 'delete'
          const isShell = request.tool === 'bash' || request.tool === 'powershell'
          let approvalId: string | undefined
          const onOpened = (openedId: string): void => { approvalId = openedId }
          const ask = (input: Parameters<typeof approvals.ask>[0]) => request.timeoutMs ? approvals.askTimed(input, request.timeoutMs, request.signal, onOpened) : approvals.ask(input, request.signal, onOpened)
          const choice = await ask({
            runId: id, sessionId: runners?.agentOf(id)?.getState()?.sessionId,
            ...(request.owner ? { owner: request.owner } : {}),
            ...(request.taskId ? { taskId: request.taskId } : {}),
            ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}),
            kind: isDelete ? 'delete' : isPermission ? 'permission' : outsideDirs.length ? 'outside' : 'danger',
            tool: request.tool,
            title: request.kind === 'foreground'
              ? pick('Agent 请求前台操作', 'Agent requests foreground control')
              : isDelete
              ? 'Agent 想删除文件'
              : isPermission
              ? isShell ? 'Agent 想运行一条命令' : 'Agent 想修改文件'
              : outsideDirs.length ? 'Agent 想写入项目之外的位置' : 'Agent 想执行一个难以撤销的操作',
            detail: request.detail,
            reasons: request.reasons,
            cwd: request.cwd,
            ...(rememberDirs.length ? { rememberDirs } : {}),
            canRemember: rememberDirs.length > 0,
            ...(request.sessionGrant === false || (outsideDirs.length > 0 && !complete) ? { sessionGrant: false as const } : {}),
            ...(request.timeoutMs && request.onTimeout ? { onTimeout: request.onTimeout } : {})
          })
          if (choice === 'timeout') return approvalId ? { decision: 'timeout', approvalId } : { decision: 'timeout' }
          if (choice?.choice === 'remember') {
            if (rememberDirs.length) {
              const current = await getSettings()
              await patchSettings({ guardAllowRoots: [...(current.guardAllowRoots ?? []), ...rememberDirs] })
            }
          }
          if (!choice) return null
          const allowed = choice.choice === 'once' || choice.choice === 'remember'
          return {
            decision: allowed ? 'allow' : 'deny',
            ...(choice.feedback ? { feedback: choice.feedback } : {}),
            ...(approvalId ? { approvalId } : {})
          }
        },
        recordDangerReview: (sessionId, review) => recordDangerReview(sessionId, review),
        cancelApprovals: (owner) => {
          approvals.cancelRun(id, owner)
        },
        activateApprovals: (owner) => {
          approvals.activate(id, owner)
        },
        retireApprovals: (owner) => {
          approvals.retire(id, owner)
        },
        requestSessionMove,
        sessionMessenger: sessionMessages(),
        userSpoke: (sessionId) => sessionMessages().mailbox.userSpoke(sessionId),
        confirmToolConsent: async (request: ToolConsentPrompt): Promise<ConsentAnswer | null> => {
          const { parts, verdict } = request
          const choice = await approvals.ask({
            runId: id, sessionId: runners?.agentOf(id)?.getState()?.sessionId,
            ...(request.owner ? { owner: request.owner } : {}),
            ...(request.taskId ? { taskId: request.taskId } : {}),
            kind: 'consent',
            tool: parts.capability,
            title: `Agent 想使用「${parts.capability}」执行「${parts.action}」`,
            detail: parts.resource,
            reasons: [
              ...(request.purpose ? [`用途：${request.purpose}`] : []),
              verdict.reason
            ],
            cwd: request.cwd,
            canRemember: false,
            ...(request.sessionGrant === false ? { sessionGrant: false as const } : {}),
            ...(verdict.danger ? { danger: verdict.danger } : {})
          })
          if (choice?.choice === 'once' || choice?.choice === 'remember') return { decision: 'allow' }
          if (choice?.choice !== 'deny') return null
          return choice.feedback ? { decision: 'deny', feedback: choice.feedback } : { decision: 'deny' }
        }
      })
      return agent
    },
    onChanged: () => {
      pushRunners()
      scheduleEpochSnapshots()
      piPackageActivation.request()
    },
    onSwitchRolledBack: (id) => {
      void pushRunnerSnapshot(id)
    },
    onRefreshed: (id) => {
      push({ ch: 'log', payload: { text: `[运行实例刷新] ${id} 已空闲，按最新配置重启` } })
    },
    onRefreshFailed: (id, error) => reportMainError('刷新运行实例', new Error(`${id}：${error}`))
  })

  runners.startIdleReclaim()
  setLocalModelBusyChecker(localModelBusy)
  stopLocalModelIdleUnload ??= startLocalModelIdleUnload({
    busy: localModelBusy,
    onUnloaded: (name) => push({ ch: 'notify', payload: { id: `local-model-unload-${Date.now()}`, method: 'notify', notifyType: 'info',
      message: pick(`本地模型「${name}」已闲置 10 分钟，已自动卸载；下次发消息时会自动启动`, `Local model "${name}" was idle for 10 minutes and has been unloaded; it will start again when you send a message`) } })
  })

  void isolation.initialize()

  const piProbe = resolvePi(settings.piBin ? { override: settings.piBin } : {})
  const piBin = piProbe.args.at(-1)
  configurePackageContext({
    bin: () => piBin ?? null,
    agentDir: () => PI_AGENT_DIR,
    hasRunningTask: (projectCwd) => runners?.hasBusyCwd(projectCwd) === true,
    isProjectTrusted: async (projectCwd) => (await trustStatus(projectCwd)).trusted
  })
  const acquisitions = acquisitionServiceFor(YAN_DIR)
  const packageAuthorizations = new PackageAuthorizationService(YAN_DIR)
  piPackageActivation.attach(new PiPackageActivationScheduler(
    acquisitions,
    createPiPackageActivationHostPorts({
      root: YAN_DIR,
      agentDir: PI_AGENT_DIR,
      service: acquisitions,
      authorizations: packageAuthorizations,
      runners: {
        activationSnapshot: (target) => runners?.activationSnapshot(target) ?? null,
        agentOf: (id) => runners?.agentOf(id) ?? null,
        restartOne: async (id) => {
          return (await runners?.restartOne(id)) ?? { ok: false, error: pick('运行实例注册表尚未就绪', 'Runtime registry is not ready') }
        },
        hasBusyCwd: (cwd) => runners?.hasBusyCwd(cwd) ?? false
      },
      isTrusted: async (cwd) => (await trustStatus(cwd)).trusted,
      sourceHead: async (cwd) => (await readRepoState(cwd, { withRefs: false }))?.head ?? null,
      listPackages,
      install: installManagedPiPackage,
      smoke: (tx) => smokeStagedPiPackage({
        root: YAN_DIR,
        operationId: tx.operationId,
        ...(piBin ? { piBin } : {})
      })
    })
  ))

  const openTarget = await resolveSessionOpenTarget({
    ...(restore?.sessionFile ? { sessionFile: restore.sessionFile } : {}),
    fallbackCwd: settings.cwd,
    usable: (cwd) => validateCwd(cwd),
    projectIdForCwd: (cwd) => projectIdForCwd(settings, cwd)
  })
  const restoreFile = openTarget.missingCwd ? undefined : restore?.sessionFile
  const startTarget = openTarget.missingCwd
    ? { cwd: settings.cwd, ...((id) => id ? { projectId: id, scope: 'project' as const } : { scope: 'global' as const })(projectIdForCwd(settings, settings.cwd)) }
    : openTarget
  if (openTarget.missingCwd) {
    push({ ch: 'notify', payload: { id: `missing-cwd-${Date.now()}`, method: 'notify', notifyType: 'warning', message: pick(`上次会话的项目文件夹不在了：${openTarget.missingCwd}。这次没有恢复它；从侧栏打开该会话时可以重新指定文件夹。`, `The last session’s project folder is gone: ${openTarget.missingCwd}. It was not restored; choose a new folder when opening it from the sidebar.`) } })
  }
  const res = await runners.startPrimary(startTarget.cwd, restoreFile, startTarget.projectId)
  await rememberRunnerSession(res, {
    cwd: startTarget.cwd,
    projectId: startTarget.projectId,
    scope: startTarget.scope,
    ...(restoreFile ? { sessionFile: restoreFile } : {})
  })
  pushRunners()
  if (res.ok && res.id) await pushRunnerSnapshot(res.id)
  piPackageActivation.request()
  return res.ok ? { ok: true } : { ok: false, error: res.error }
}

let agentRestarting = false
let agentRestartQueued: string | null = null

let hotkeyGuardPaused = false
async function restartAgent(reason: string): Promise<void> {
  if (shuttingDown) return
  if (agentRestarting) {
    agentRestartQueued = reason
    return
  }
  if (starting) await starting
  if (shuttingDown || !runners) return
  if (agentRestarting) {
    agentRestartQueued = reason
    return
  }
  agentRestarting = true
  const file = ac()?.getState()?.sessionFile
  try {
    await refreshLaunchContext()
    const registry = runners
    if (shuttingDown || !registry) return
    if (registry.size === 0) {
      await registry.stopAll()
      const res = await startAgent(file ? { sessionFile: file } : undefined)
      if (!res.ok) reportMainError('refresh-runners', new Error(res.error ?? 'pi did not start'))
      return
    }
    const outcome = await registry.refreshInstances()
    for (const failure of outcome.failed) reportMainError('refresh-runners', new Error(`${failure.id}：${failure.error}`))
    if (outcome.deferred.length > 0) {
      const count = outcome.deferred.length
      push({
        ch: 'notify',
        payload: {
          id: 'runners-refresh-deferred',
          method: 'notify',
          notifyType: 'info',
          message: pick(`配置已保存，${count} 个运行中的会话将在空闲后刷新`, `Settings saved. ${count} running session${count === 1 ? '' : 's'} will refresh once idle`)
        }
      })
    }
  } catch (error) {
    reportMainError(reason, error)
  } finally {
    agentRestarting = false
    const queued = agentRestartQueued
    agentRestartQueued = null
    if (queued) void restartAgent(queued).catch((error) => reportMainError('刷新运行实例', error))
  }
}

function registerIpc(): ReturnType<typeof registerAgentIpc> {
  configureWriteContext({
    hasRunningTask: (cwd) => {
      const root = resolve(cwd)
      const runnerBusy = (runners?.statuses() ?? []).some((st) => {
        if (!isWithin(root, resolve(st.cwd))) return false
        const agent = runners?.agentOf(st.id)
        return runners?.hasExecutionAdmission(st.cwd) === true || (!!agent && executionBusy(
          agent.getState(),
          () => agent.hasRunningBash(),
          () => agent.getPendingUiCount()
        ))
      })
      return runnerBusy || (subagentService.current()?.list() ?? []).some((run) =>
        (run.status === 'running' || run.status === 'starting') && isWithin(root, resolve(run.cwd))
      )
    }
  })


  const isTrustedIpc = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean => !!win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame
  const ipc = createIpcRegistrar(isTrustedIpc, noteIpcCall)
  disposeAntigravityProbes = registerAntigravityIpc(ipc, async (cwd) => {
    const settings = await getSettings()
    const resolved = await resolveFileContext(settings, settings.cwd, { cwd })
    if (!resolved.ok) throw new Error(resolved.error)
    return resolved.context.cwd
  })

  let ownedCompactionLinesCleared = false
  const syncCompactionLines = async (): Promise<void> => {
    const cap = (await getSettings()).autoCompactTokens ?? DEFAULT_AUTO_COMPACT_TOKENS
    if (!ownedCompactionLinesCleared) {
      ownedCompactionLinesCleared = true
      await clearOwnedNativeCompactionLines().catch((e) => reportMainError('压缩线', e))
    }
    await applyToAllAgents((agent) => agent.setCompactionConfig({
      maxTokens: cap,
      windowRatio: AUTO_COMPACT_WINDOW_RATIO,
      strategy: 'fast'
    })).catch((e) => reportMainError('压缩线', e))
  }
  const syncProviderConfig = async (): Promise<void> => {
    const current = await getSettings()
    await applyToAllAgents((agent) => agent.setProviderConfig({
      diagnostics: true,
      parallelToolCalls: true,
      cacheRetentionPolicy: 'auto',
      thinkingDisplay: current.thinkingDisplay === 'updates' ? 'updates' : 'summarized',
      nativeWebSearch: current.nativeWebSearch === true
    })).catch((e) => reportMainError('模型协议配置', e))
  }
  const send = registerAgentIpc(ipc, {
    runners: () => runners,
    ac,
    agentStatus: () => ac()?.getConn() ?? (!starting && startupError !== null
      ? { state: 'error', detail: startupError }
      : { state: 'starting', detail: '' }),
    startAgent,
    whenAgentStarted,
    flushRestoreNotice,
    piDown,
    push,
    isObject,
    normalizeExpectedRuntime,
    resolveExpectedTarget,
    targetMatchesExpected,
    runnerForExpected,
    pinSendTarget,
    pinnedTargetMatches,
    warnSharedCwdOnce,
    stopRunner,
    noteUserStop,
    applyToAllAgents,
    syncCompactionLines,
    runnerVisibility,
    approvals,
    pendingUiReplay,
    resyncActiveView
  })
  registerSessionIpc(ipc, sessionHost)
  registerNativeSessionIpc(ipc, sessionHost, {
    confirm: (agent, prompt) => agent.confirmNativeOperation(prompt),
    win: () => win,
    runtime: async (agent, request) => {
      if (request.action === 'navigate') return agent.nativeNavigate(request.entryId!, { summarize: request.summarize === true })
      if (request.action === 'set-label') return agent.nativeSetLabel(request.entryId!, request.label ?? '')
      if (request.action === 'reload') {
        await agent.nativeReload()
        await agent.listCommands()
        return { ok: true }
      }
      if (request.action === 'scoped-models') {
        const [snapshot, models] = await Promise.all([agent.nativeScopedModels(), agent.listModels()])
        return {
          ok: true, models,
          scopedModelIds: snapshot.scopedModels.map(item => item.key)
        }
      }
      if (request.action === 'trust') {
        const snapshot = await agent.nativeProjectTrust()
        return { ok: true, cwd: snapshot.cwd, trusted: snapshot.effectiveTrusted, trustEntry: snapshot.entry }
      }
      if (request.action === 'set-scoped-models' || request.action === 'set-trust') {
        if (request.action === 'set-scoped-models') {
          const models = await agent.listModels()
          const available = new Set(models.map(model => `${model.provider}/${model.id}`))
          if (request.modelIds!.some(id => !available.has(id))) return { ok: false, error: pick('所选模型已不可用，请刷新面板', 'Selected model is no longer available; refresh the panel') }
          await agent.nativeSetScopedModels(request.modelIds!)
        } else {
          await agent.nativeSetProjectTrust(request.trusted!)
        }
        const runnerId = runners?.idOf(agent)
        const sessionFile = agent.getState()?.sessionFile
        if (!runnerId || !sessionFile || !existsSync(sessionFile)) return { ok: true, requiresReload: true }
        const restarted = await runners!.restartOne(runnerId)
        if (!restarted.ok) return { ok: false, error: pick(`原生设置已保存，但应用失败：${restarted.error ?? '请重新打开会话'}`, `Native settings saved, but applying them failed: ${restarted.error ?? 'reopen the session'}`) }
        const current = runners!.agentOf(runnerId)
        await pushRunnerSnapshot(runnerId)
        if (request.action === 'set-scoped-models' && current) {
          const applied = await current.nativeScopedModels()
          const keys = new Set(applied.scopedModels.map(item => item.key))
          const wanted = new Set(request.modelIds!)
          if (keys.size !== wanted.size || [...wanted].some(key => !keys.has(key))) return { ok: false, error: pick('用户级模型范围已保存，但当前项目的 pi 设置或启动范围覆盖了它；请检查项目 enabledModels', 'User-level model scope saved, but the project’s pi settings or launch scope override it; check the project enabledModels') }
        }
        return { ok: true }
      }
      return { ok: false, error: pick('不支持的原生操作', 'Unsupported native action') }
    }
  })
  registerCheckpointIpc(
    ipc,
    sessionHost,
    (cwd) => subagentService.current()?.hasActiveWriter(cwd) === true,
    {
      activeWriterRoots: () =>
        subagentService.current()?.list()
          .filter((run) => run.isolation === 'shared-cwd' && (run.status === 'starting' || run.status === 'running'))
          .map((run) => run.cwd) ?? [],
      busyRoots: () => {
        const registry = runners
        if (!registry) return []
        const provider: { busyRoots?: () => readonly string[] } = registry
        return provider.busyRoots ? provider.busyRoots() : registry.statuses().filter((status) => status.running || status.waiting).map((status) => status.cwd)
      }
    }
  )
  if (!isRestoredReadonly()) stopMaintenance.push(startDataMaintenance({
    isBusy: () => shuttingDown || !runners || runners.statuses().some((runner) => runner.running || runner.waiting) || (subagentService.current()?.list().some((run) => run.status === 'running' || run.status === 'starting') ?? false),
    trash: (file) => shell.trashItem(file)
  }))

  registerRunsIpc(ipc, {
    snapshot: () => runsHost?.snapshot() ?? { revision: 0, runs: [] },
    markSeen: (runId) => runsHost?.markSeen(runId) ?? { ok: false }
  })

  registerSessionTransferIpc(ipc, {
    sessionsDir: SESSIONS_DIR,
    sessionsDirFor: (cwd) => join(SESSIONS_DIR, encodeSessionDirName(cwd)),
    pickImportFolder: async () => {
      if (!win) return null
      const r = await dialog.showOpenDialog(win, {
        title: pick('选择会话的工作目录', 'Choose a working folder for the session'),
        properties: ['openDirectory', 'createDirectory']
      })
      return r.canceled ? null : r.filePaths[0] ?? null
    },
    readMessages: async (sessionPath) => {
      const history = await readHistoryWithArtifacts(sessionPath)
      return history ? { messages: history.messages, ...(history.sourceCwd ? { cwd: history.sourceCwd } : {}) } : null
    },
    reveal: (path) => shell.showItemInFolder(path),
    pickExportPath: async (suggested, format) => {
      if (!win) return null
      const r = await dialog.showSaveDialog(win, {
        title: pick('导出会话', 'Export session'),
        defaultPath: join(app.getPath('documents'), suggested),
        filters: format === 'markdown' ? [{ name: 'Markdown', extensions: ['md'] }] : format === 'html' ? [{ name: 'HTML', extensions: ['html'] }] : [{ name: pick('砚会话包', 'Inkstone session bundle'), extensions: ['json'] }]
      })
      return r.canceled ? null : r.filePath ?? null
    },
    pickImportFile: async () => {
      if (!win) return null
      const r = await dialog.showOpenDialog(win, {
        title: pick('选择会话包', 'Choose session bundle'),
        properties: ['openFile'],
        filters: [{ name: pick('砚会话包', 'Inkstone session bundle'), extensions: ['json'] }]
      })
      return r.canceled ? null : r.filePaths[0] ?? null
    },
    currentSessionPath: () => ac()?.getState()?.sessionFile
  })

  registerAuthIpc(ipc, {
    restartAgent: (reason: string) => {
      if (!shuttingDown && (reason === 'ChatGPT 账号已切换' || reason === '订阅账号已切换')) {
        const provider = reason === 'ChatGPT 账号已切换' ? 'openai-codex' : undefined
        void subagentService.current()?.quotaAccountChanged(provider).catch((error) => reportMainError('subagent-quota', error))
      }
      return restartAgent(reason)
    },
    providerEndpoint: async (provider) => (await ac()?.providerEndpoint(provider)) ?? null,
    sendOAuthEvent: (event) => {
      if (win && !win.isDestroyed()) win.webContents.send('yan:oauth', event)
    }
  })

  registerGitRuntimeIpc(ipc, {
    restartAgent: (reason: string) => restartAgent(reason),
    push: (msg) => push(msg),
    preferMirror: async () => (await getSettings()).lang === 'zh-CN'
  })

  registerFilesIpc(ipc, { resolveFileContext, trash: (path) => shell.trashItem(path), isSessionBusy: () => !runners || runners.statuses().some((runner) => runner.running || runner.waiting) })

  ipc.handle('yan:projectMemory', (change) => projectMemory.manage(change))

  remotePreferences = registerSettingsIpc(ipc, {
    win: () => win,
    runners: () => runners,
    ac,
    starting: () => starting,
    push,
    isObject,
    validateCwd,
    normalizeCwdForIdentity,
    reportMainError,
    refreshPackageProjectRoots,
    syncNativeThemeSource,
    syncWindowMaterial,
    setTrayLanguage: (lang) => { trayLanguage = lang },
    refreshTrayMenu,
    setResponseDetail: (detail) => { agentResponseDetail = detail },
    syncCompactionLines,
    syncProviderConfig,
    syncKeepAwake,
    setBrowserZoom: (factor) => browser?.setDefaultZoom(factor),
    requestExit
  })

  registerShellIpc(ipc, {
    isTrustedIpc,
    win: () => win,
    runners: () => runners,
    ac,
    browser: () => browser,
    attention: () => attention,
    isQuitting: () => isQuitting,
    setHotkeyGuardPaused: (paused) => { hotkeyGuardPaused = paused },
    setTrayMotionAllowed: (allowed) => { trayMotionAllowed = allowed },
    refreshTaskbar,
    push,
    attentionNotices,
    botNotificationIcon,
    sessionNoticeLink,
    pushRunnerSnapshot,
    pushRunners,
    reclaimQueuedMessages,
    requestExit,
    pushWinState,
    setUiScale
  })

  registerWorkspaceDataIpc(ipc, () => win, () => requestExit({ relaunch: true, source: 'backup-apply-relaunch' }), (progress) => {
    push({ ch: 'backup-progress', payload: progress })
  })

  registerWorkspaceIpc(ipc)



  registerWorkflowsIpc(ipc, workflowService)

  registerSubagentsIpc(ipc, {
    service: subagentService,
    latestMessageId: (parentRunId) => runners?.agentOf(parentRunId)?.latestAssistantMessageId(),
    parentContext: async (owner) => {
      const captured = captureDefaultParent()
      const settings = await getSettings()
      return resolveSubagentParentContext(owner, captured, settings)
    }
  })

  registerGitIpc(ipc, {
    diffIgnoreWhitespace: async () => (await getSettings()).diffIgnoreWhitespace === true,
    authorizeReadCwd
  })

  registerGithubIpc(ipc, {
    pushCloneProgress: (payload) => push({ ch: 'github-clone', payload }),
    authorizeReadCwd
  })

  registerPackagesIpc(ipc, { hasBusyCwd: (cwd: string) => runners?.hasBusyCwd(cwd) === true, hasAnyBusy: () => runners?.hasBusyAnywhere() === true, isKnownProject: isKnownPackageProject })
  refreshMinecraftPluginOnStartup()
  ipc.handle('yan:plugins:action', async (id: unknown, action: unknown) => {
    if (typeof id !== 'string' || !['status', 'install', 'remove'].includes(String(action))) return { ok: false, error: pick('无效插件操作', 'Invalid plugin action') }
    return runBundledPluginAction(id, String(action))
  })
  ipc.handle('yan:plugins:invoke', async (id: unknown, action: unknown, params: unknown) => {
    if (typeof id !== 'string' || typeof action !== 'string') throw new Error(pick('无效插件请求', 'Invalid plugin request'))
    return bundledPlugins.invoke(id, action, params)
  })
  registerCanvasCaptureIpc(ipc)
  registerFrictionIpc(ipc)
  registerTelemetryIpc(ipc)
  registerHtmlEditIpc(ipc, { resolveFileContext })
  registerVideoExportIpc(ipc, { resolveFileContext })
  registerSourcesIpc(ipc)
  registerSearchOpsIpc(ipc, { opsDir: join(YAN_DIR, 'ops') })

  registerCapabilitiesIpc(ipc, {
    currentAgent: () => ac() ?? undefined,
    registry: () => runners,
    settings: () => getSettings(),
    isProjectTrusted: async (cwd) => (await trustStatus(cwd)).trusted
  })
  registerMarketIpc(ipc, {
    currentAgent: () => ac() ?? undefined,
    registry: () => runners,
    settings: () => getSettings(),
    isProjectTrusted: async (cwd) => (await trustStatus(cwd)).trusted,
    bundledStatus: (id) => bundledPlugins.action(id, 'status')
  })
  registerPiCustomIpc(ipc, {
    currentAgent: () => ac() ?? undefined,
    registry: () => runners,
    settings: () => getSettings(),
    isProjectTrusted: async (cwd) => (await trustStatus(cwd)).trusted
  })




  const previewSites = createPreviewSiteGate({
    confirm: (origin, url) => askBrowserSiteApproval(origin, url),
    store: {
      load: async () => (await getSettings()).browserAllowedSites ?? [],
      save: (list) => void patchSettings({ browserAllowedSites: list }).catch(() => undefined)
    }
  })
  void previewSites.ready()
  const localServerControl = installLocalServerControl(() => [
    ...(runners?.agents() ?? []).map((agent) => agent.processId()),
    ...agentTerminalIds().map(terminalProcessId)
  ].filter((pid): pid is number => typeof pid === 'number'))
  registerBrowserIpc(ipc, () => browser, previewSites, answerBrowserSiteApproval, localServerControl)

  registerOfficeIpc(ipc, async (requestedCwd) => {
    const settings = await getSettings()
    const resolved = await resolveFileContext(settings, settings.cwd, { cwd: requestedCwd ?? settings.cwd })
    if (!resolved.ok) throw new Error(resolved.error)
    return resolved.context.cwd
  })

  if (isRestoredReadonly() || HEADLESS_SPEC_FILE) {
    registerReadonlyAppUpdate(ipc)
    updateControl = null
  } else {
    updateControl = registerAppUpdate(ipc, () => quitReasons(quitActivity()).length > 0, async (source) => {
      if (isQuitting || shuttingDown || exitRequestInFlight) return false
      if (source === 'idle') await writeUpdateResume(resumedViewOf(win))
      const exit = await requestExit({ source: `update-${source}`, installUpdate: true })
      const accepted = exit.action === 'save-and-exit' || exit.action === 'interrupt-exit'
      if (source === 'idle' && !accepted) clearUpdateResume()
      return accepted
    }, undefined, {
      onChange: refreshTrayMenu,
      idle: () => idleInstallReady({ hiddenMs: windowAway.ms(), awaySeconds: powerMonitor.getSystemIdleTime(), working: idleUpdateBlocked() })
    })
  }
  registerVoiceIpc(ipc, {
    plugins: bundledPlugins,
    window: () => win,
    settings: async () => (await getSettings()).voiceInput,
    saveSettings: async (voiceInput) => {
      await patchSettings({ voiceInput })
    }
  })
  registerAndroidIpc(ipc, () => win)

  const remoteControlDir = join(app.getPath('userData'), 'remote-control')
  const remoteSshDir = join(remoteControlDir, 'ssh')
  setRemoteControlSshDir(remoteSshDir)
  const remoteLog = (text: string, level?: 'info' | 'error'): void => appLog(level ?? 'info', 'remote-control', text)
  // 只发给本机主窗口：这是控制端自己的事，不该经 push 转给连着这台电脑的手机
  const pushComputers = (payload: { open?: string }): void => {
    if (win && !win.isDestroyed()) win.webContents.send('yan:push', { ch: 'remote-computers', payload } satisfies MainPush)
  }
  remoteComputers ??= createRemoteComputers({
    file: join(remoteControlDir, 'computers.json'),
    sshDir: remoteSshDir,
    log: remoteLog,
    onChange: () => pushComputers({})
  })
  setRemoteController(remoteComputers)
  remoteControl ??= createRemoteControlPanel({
    preloadPath: () => join(__dirname_, '../preload/remote-control.cjs'),
    mainWindow: () => win,
    computers: remoteComputers,
    reveal: (id) => pushComputers({ open: id }),
    log: remoteLog
  })
  const computers = remoteComputers
  const panel = remoteControl
  // 上次运行开过的中继隧道入口已经不在了，配置里的端口先换掉；再由主进程把入口重新开好、后台连上配对过的电脑
  void resetRemoteSshTunnels(remoteSshDir).catch(() => undefined).then(async () => {
    const flag = join(remoteControlDir, 'legacy-imported')
    if (!existsSync(flag)) {
      // 搬失败就留到下次启动再试，旧配对还在网页本地存储里
      const moved = await panel.migrateLegacy((raw) => computers.importLegacy(raw)).then(() => true, (error: unknown) => {
        remoteLog(`legacy migrate failed: ${error instanceof Error ? error.message : String(error)}`, 'error')
        return false
      })
      if (moved) await mkdir(remoteControlDir, { recursive: true }).then(() => writeFile(flag, '')).catch(() => undefined)
    }
    await computers.start()
  }).catch((error: unknown) => remoteLog(`remote computers start failed: ${error instanceof Error ? error.message : String(error)}`, 'error'))
  registerRemoteIpc(ipc, {
    access: () => remoteAccess,
    ensureStarted: startRemoteServer,
    saveSettings: (remote) => patchSettings({ remoteAccess: remote }),
    computers: () => computers,
    panel: () => panel
  })
  registerWatchIpc(ipc, watches)

  registerTerminalIpc(ipc, () => ac()?.getState()?.cwd)
  return send
}

function pushWinState(): void {
  if (!win) return
  push({
    ch: 'win-state',
    payload: { maximized: win.isMaximized(), alwaysOnTop: win.isAlwaysOnTop() }
  })
}

async function setUiScale(v: unknown): Promise<ReturnType<typeof zoomState>> {
  const next = clampScale(v)
  const st = applyZoom(win, next)
  push({ ch: 'ui-scale', payload: st })
  await patchSettings({ uiScale: next })
  return st
}

const WIN11_MATERIAL_MIN_BUILD = 22621

let windowMaterialActive = false

function windowsBuildNumber(): number {
  const build = Number(osRelease().split('.')[2])
  return Number.isFinite(build) ? build : 0
}

function resolveWindowMaterial(): 'acrylic' | 'mica' | 'none' {
  if (process.platform !== 'win32') return 'none'
  const forced = process.env.YAN_WINDOW_MATERIAL
  if (forced === 'acrylic' || forced === 'mica' || forced === 'none') return forced
  return windowsBuildNumber() >= WIN11_MATERIAL_MIN_BUILD ? 'acrylic' : 'none'
}

function glassUsesNativeMaterial(glass: string | undefined): boolean {
  return glass === 'side' || glass === 'full'
}

const WINDOW_BACKGROUND = { dark: '#0f0f0f', oled: '#000000', light: '#fafafa' } as const

function syncNativeThemeSource(theme: 'light' | 'dark', darkStyle?: 'gray' | 'oled', followSystem?: boolean): void {
  // Following the system needs themeSource 'system', otherwise prefers-color-scheme in the renderer echoes our own choice.
  if (windowMaterialActive) nativeTheme.themeSource = followSystem ? 'system' : theme
  else if (win && !win.isDestroyed()) win.setBackgroundColor(WINDOW_BACKGROUND[theme === 'dark' && darkStyle === 'oled' ? 'oled' : theme])
}

function syncWindowMaterial(glass: string | undefined, theme: 'light' | 'dark', darkStyle?: 'gray' | 'oled', followSystem?: boolean): void {
  const supported = resolveWindowMaterial()
  const want = supported !== 'none' && glassUsesNativeMaterial(glass)
  if (win && !win.isDestroyed() && want !== windowMaterialActive) {
    windowMaterialActive = want
    try {
      win.setBackgroundMaterial(want ? supported : 'none')
    } catch {
      windowMaterialActive = false
    }
  }
  syncNativeThemeSource(theme, darkStyle, followSystem)
}

function createWindow(initialSettings?: Awaited<ReturnType<typeof getSettings>>): void {
  const [winW, winH] = (process.env.YAN_WIN ?? '')
    .split("x")
    .map((x) => Number(x))
  const sized = Number.isFinite(winW) && winW > 0 && Number.isFinite(winH) && winH > 0
  // Debug probes keep the old fixed size so their screenshots stay comparable.
  const fixedSize = sized || !!process.env.YAN_PROBE
  const placed = placeWindow(fixedSize ? null : readWindowState(), screen.getAllDisplays().map((display) => display.workArea), screen.getPrimaryDisplay().workArea)
  const resumed = takeUpdateResume(process.argv)
  const supportedMaterial = resolveWindowMaterial()
  windowMaterialActive = supportedMaterial !== 'none' && glassUsesNativeMaterial(initialSettings?.windowGlass)
  const initialBg = initialSettings
    ? WINDOW_BACKGROUND[initialSettings.theme === 'dark' && initialSettings.darkStyle === 'oled' ? 'oled' : initialSettings.theme]
    : WINDOW_BACKGROUND.dark

  win = new BrowserWindow({
    icon: trayResources.iconPath(),
    ...(fixedSize ? { width: sized ? winW : 1440, height: sized ? winH : 900 } : placed.bounds),
    minWidth: WINDOW_MIN_WIDTH,
    minHeight: WINDOW_MIN_HEIGHT,
    show: false,
    frame: false,
    roundedCorners: true,
    backgroundColor: initialBg,
    webPreferences: {
      preload: join(__dirname_, '../preload/index.cjs'),
      additionalArguments: [
        ...(process.env.YAN_PROBE && !app.isPackaged ? ['--yan-isolated-probe'] : []),
        ...(supportedMaterial !== 'none' ? [`--yan-window-material=${supportedMaterial}`] : [])
      ],
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      spellcheck: false
    }
  })
  if (windowMaterialActive) win.setBackgroundMaterial(supportedMaterial)
  if (!fixedSize) {
    trackWindowState(win)
    if (placed.maximized && !resumed) win.once('ready-to-show', () => win?.maximize())
  }
  guardHtmlArtifactFrames(win.webContents)
  win.webContents.once('did-finish-load', () => {
    const notice = pendingPinnedGuardNotice
    if (!notice) return
    pendingPinnedGuardNotice = null
    push({
      ch: 'notify',
      payload: { id: 'pinned-network-guard', method: 'notify', notifyType: 'error', message: notice.message }
    })
  })

  if (process.platform === 'win32') {
    win.setAppDetails({
      appId: APP_ID,
      appIconPath: app.isPackaged ? process.execPath : join(app.getAppPath(), 'build', 'icon.ico'),
      appIconIndex: 0
    })
    win.on('session-end', () => {
      osSessionEnding = true
      updateControl?.cancelInstallPreparation()
    })
  }

  // 没选过「关闭窗口时」就先在窗口里问一次；问的 30 秒内再点 × 按老规矩藏到托盘，渲染端卡死也关得掉
  let closeAskAt = 0
  win.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    void getSettings().then((s) => s.closeAction, () => undefined).then((action) => {
      if (!win || win.isDestroyed()) return
      const asking = Date.now() - closeAskAt < 30_000
      closeAskAt = 0
      if (action === 'quit') {
        void requestExit({ source: 'window-close' })
        return
      }
      if (action === 'tray' || asking || osSessionEnding || !win.isVisible()) {
        win.hide()
        return
      }
      closeAskAt = Date.now()
      push({ ch: 'close-ask', payload: null })
    })
  })

  // 窗口隐藏到托盘或最小化超过 15 秒后释放缓存并触发空闲 runner 扫描，降低后台常驻内存
  let hiddenTrimTimer: ReturnType<typeof setTimeout> | null = null
  const clearHiddenTrim = (): void => {
    if (!hiddenTrimTimer) return
    clearTimeout(hiddenTrimTimer)
    hiddenTrimTimer = null
  }
  const scheduleHiddenTrim = (): void => {
    clearHiddenTrim()
    hiddenTrimTimer = setTimeout(() => {
      hiddenTrimTimer = null
      if (!win || win.isDestroyed() || (win.isVisible() && !win.isMinimized())) return
      void win.webContents.session.clearCache().catch(() => undefined)
      clearSessionReaderCaches()
      void runners?.reclaimAllIdle().catch(() => undefined)
    }, 15_000)
    hiddenTrimTimer.unref?.()
  }
  for (const event of ['hide', 'minimize', 'show', 'restore'] as const) win.on(event as 'hide', windowAway.note)
  trackTray(win)
  win.on('hide', scheduleHiddenTrim)
  win.on('minimize', scheduleHiddenTrim)
  win.on('show', clearHiddenTrim)
  win.on('restore', clearHiddenTrim)
  win.once('closed', clearHiddenTrim)

  void getSettings().then((s) => {
    if (!win) return
    syncNativeThemeSource(s.theme, s.darkStyle, s.themeFollowSystem)
    if (s.alwaysOnTop) {
      win.setAlwaysOnTop(true)
      pushWinState()
    }
    applyZoom(win, s.uiScale)
  })

  win.webContents.on('dom-ready', () => {
    void getSettings().then((s) => {
      if (win && !win.isDestroyed()) applyZoom(win, s.uiScale)
    })
  })

  const reapply = (): void => {
    void getSettings().then((s) => {
      if (win && !win.isDestroyed()) applyZoom(win, s.uiScale)
    })
  }
  win.on('moved', reapply)
  screen.on('display-metrics-changed', reapply)
  screen.on('display-added', reapply)
  screen.on('display-removed', reapply)
  win.once('closed', () => {
    screen.removeListener('display-metrics-changed', reapply)
    screen.removeListener('display-added', reapply)
    screen.removeListener('display-removed', reapply)
  })

  win.once('ready-to-show', () => {
    if (process.env.YAN_PROBE) {
      if (process.env.YAN_PROBE_HIDDEN) win?.setSkipTaskbar(true)
      else win?.showInactive()
    } else if (resumed && win) {
      showResumedWindow(win, resumed, placed.maximized)
      if (!win.isVisible()) scheduleHiddenTrim()
    } else {
      win?.show()
    }
    setTimeout(() => {
      if (!win || win.isDestroyed()) return
      void reportExtensionSources().catch(error => console.error('[来源] 扩展诊断失败', error))
      void getSettings().then((s) => {
        if (win && !win.isDestroyed()) applyZoom(win, s.uiScale)
      })
    }, 1200)

    if (win) armProbeShots(win)
  })

  win.on('maximize', () => pushWinState())
  win.on('unmaximize', () => pushWinState())
  win.on('enter-full-screen', () => pushWinState())
  win.on('leave-full-screen', () => pushWinState())
  win.on('always-on-top-changed', () => pushWinState())

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return

    const ctrl = input.control || input.meta
    const key = String(input.key ?? '').toLowerCase()

    if (!hotkeyGuardPaused && ctrl && input.shift && !input.alt && key === 'p') {
      event.preventDefault()
      win?.webContents.send('yan:hotkey', { action: 'cycleModelBack' })
      return
    }

    if (!hotkeyGuardPaused && ctrl && !input.shift && !input.alt && key === 'p') {
      event.preventDefault()
      win?.webContents.send('yan:hotkey', { action: 'cycleModel' })
      return
    }

    if (!hotkeyGuardPaused && input.shift && !ctrl && !input.alt && input.key === 'Tab') {
      event.preventDefault()
      win?.webContents.send('yan:hotkey', { action: 'cycleThinking' })
      return
    }

    if (ctrl && !input.alt && (key === '=' || key === '+' || key === '-' || key === '_' || key === '0')) {
      event.preventDefault()
      const cur = peekUiScale()
      const next = key === '0' ? 0 : stepScale(win, cur, key === '-' || key === '_' ? -1 : 1)
      void setUiScale(next)
    }
  })

  win.webContents.on('context-menu', (_e, params) => {
    const editable = params.isEditable
    const hasSel = params.selectionText.trim().length > 0
    if (!editable && !hasSel) return
    void getSettings().then((s) => {
      const zh = String(s.lang ?? 'zh-CN').toLowerCase().startsWith('zh')
      const L = zh
        ? { cut: '剪切', copy: '复制', paste: '粘贴', selectAll: '全选' }
        : { cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select all' }
      const items: Electron.MenuItemConstructorOptions[] = []
      if (editable && hasSel) items.push({ role: 'cut', label: L.cut })
      if (hasSel) items.push({ role: 'copy', label: L.copy })
      if (editable) {
        if (items.length) items.push({ type: 'separator' })
        items.push({ role: 'paste', label: L.paste })
        items.push({ type: 'separator' })
        items.push({ role: 'selectAll', label: L.selectAll })
      }
      if (items.length) Menu.buildFromTemplate(items).popup({ window: win ?? undefined })
    })
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    const external = openableExternalUrl(url)
    if (external) void shell.openExternal(external)
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    const dev = process.env.ELECTRON_RENDERER_URL
    let own = false
    try {
      own = dev
        ? new URL(url).origin === new URL(dev).origin
        : url.startsWith('file://') && resolve(fileURLToPath(url)).toLowerCase() === resolve(__dirname_, '../renderer/index.html').toLowerCase()
    } catch {
      own = false
    }
    if (own) return
    event.preventDefault()
    const external = openableExternalUrl(url)
    if (external) void shell.openExternal(external)
  })

  win.webContents.on('console-message', (...args: unknown[]) => {
    const detail = args.find((x) => x && typeof x === 'object' && 'message' in x) as { level?: string; message?: string; sourceId?: string; lineNumber?: number } | undefined
    const entry = detail?.level === 'error'
      ? [detail.message, detail.sourceId, detail.lineNumber]
      : typeof args[2] === 'string' && Number(args[1]) >= 2 ? [args[2], args[4], args[3]] : undefined
    if (!entry) return
    appLog('error', 'renderer', `${String(entry[0])} (${String(entry[1] ?? '')}:${String(entry[2] ?? '')})`)
    consoleOnly('error', '[renderer console]', ...entry)
  })
  win.webContents.on('preload-error', (_e, preloadPath, error) => appLog('error', 'renderer', `preload-error ${preloadPath}\n${errorDetail(error)}`))
  win.webContents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (isMainFrame) appLog('error', 'renderer', `did-fail-load code=${code} ${description} url=${url.slice(0, 200)}`)
  })
  win.on('unresponsive', () => appLog('warn', 'renderer', 'window unresponsive'))
  win.on('responsive', () => appLog('info', 'renderer', 'window responsive again'))
  win.webContents.on('render-process-gone', (_e, details) => {
    runnerVisibility.reset()
    trayMotionAllowed = false
    refreshTaskbar()
    reportMainError('render-process-gone', new Error(`${details.reason} code=${details.exitCode}`))
    const crashed = win
    if (isQuitting || shuttingDown || !crashed || !rendererMayReload(details.reason)) return
    setTimeout(() => {
      if (win !== crashed || crashed.isDestroyed() || isQuitting || shuttingDown) return
      crashed.webContents.reload()
    }, 1000)
  })
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (!isMainFrame || isInPlace) return
    runnerVisibility.reset()
    trayMotionAllowed = false
    refreshTaskbar()
  })
  win.on('closed', () => {
    runnerVisibility.reset()
    trayMotionAllowed = false
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname_, '../renderer/index.html'))
  }

  armProbeRun(win, shutdown)
}

const sessionHost: SessionHost = {
  runners: () => runners,
  ac,
  sessionChains,
  push,
  pushRunners,
  pushRunnerSnapshot,
  validateCwd,
  relocateMissingCwd,
  startAgent,
  rememberRunnerSession,
  openSessionWorktree: (cwd, onCheckout) => isolation.openWorktree(cwd, onCheckout),
  sessionWorktrees: () => isolation.worktrees(),
  readHistoryWithArtifacts,
  readHistoryTail: async (file) => {
    if (liveTimingRunIdOf(file)) return null
    const tail = await readIndexedSessionPage(file)
    if (!tail?.page.first || !tail.sessionId) return null
    const files = await historyFiles(file, sessionChains)
    if (files.length !== 1 || !normalizeChainKey(file) || normalizeChainKey(files[0]) !== normalizeChainKey(file)) return null
    const bucket = timingKey(file)
    // Timing anchors can be ambiguous outside the page. Use the full reader.
    if (bucket && (await readTurnTimings(YAN_DIR, bucket)).length) return null
    const hydrated = await artifactStore.hydrateMessages(file, tail.messages)
    const messages = tail.sourceCwd ? hydrated.map(m => ({ ...m, sourceCwd: tail.sourceCwd })) : hydrated
    return { messages, bytes: tail.bytes, sessionId: tail.sessionId, total: tail.total, truncated: tail.truncated }
  },
  historyPreviewVersion: (file) => {
    const bucket = timingKey(file)
    return historyPreviewVersion(file, sessionChains, artifactStore, bucket ? turnTimingFile(YAN_DIR, bucket) : undefined, liveTimingRunIdOf(file))
  },
  projectIdForCwd
}

configureRemoteHost({
  ...sessionHost,
  approvals,
  noteUserStop,
  win: () => win,
  idleState: seconds => powerMonitor.getSystemIdleState(seconds),
  remoteAccess: () => remoteAccess,
  authorizeReadCwd
})

function rendererPageOrigin(): string {
  const dev = process.env.ELECTRON_RENDERER_URL
  if (!dev) return 'file://'
  try {
    return new URL(dev).origin
  } catch {
    return 'file://'
  }
}

function installDefaultSessionPermissions(): void {
  installSessionPermissionBoundary(session.defaultSession, {
    allow: ['clipboard-sanitized-write', 'media'],
    trust: trustedFrameTrust({
      isTrustedContents: (id) => !!win && !win.isDestroyed() && id === win.webContents.id,
      origins: [rendererPageOrigin()]
    })
  })
}

let packageProjectRoots: string[] = []

function refreshPackageProjectRoots(settings: Awaited<ReturnType<typeof getSettings>>): void {
  packageProjectRoots = [settings.cwd, ...settings.projects.map((project) => project.cwd)].filter(
    (path): path is string => typeof path === 'string' && path.length > 0
  )
}

function isKnownPackageProject(cwd: string): boolean {
  const wanted = normalizeCwdForIdentity(cwd)
  if (!wanted) return false
  if (packageProjectRoots.some((root) => normalizeCwdForIdentity(root) === wanted)) return true
  return (runners?.statuses() ?? []).some((status) => normalizeCwdForIdentity(status.cwd) === wanted)
}

const mainStallMonitor = createMainStallMonitor()
app.once('will-quit', () => mainStallMonitor.stop())

app.whenReady().then(async () => {
  mainStallMonitor.setPhase('whenReady')
  powerMonitor.on('suspend', () => mainStallMonitor.suspend())
  powerMonitor.on('resume', () => mainStallMonitor.resume())
  void warmSystemOemCodePage()
  identifyAppRequests(app, session.defaultSession)
  if (process.platform === 'win32') configurePiSystemProxy(yanThinResourcePath('system-proxy.js'), systemRoute)
  // 尽早并行启动固定网络代理防护，避免在窗口创建前额外串行等待
  const pinnedGuardReady = attachPinnedNetworkGuard(session.defaultSession).then((guard) => {
    const notice = pinnedGuardNotice(guard)
    if (notice) {
      pendingPinnedGuardNotice = notice
      reportMainError('pinned-network-guard', new Error(notice.message))
    }
  }, (error: unknown) => {
    pendingPinnedGuardNotice = { message: error instanceof Error ? error.message : String(error) }
    reportMainError('pinned-network-guard', error)
  })
  powerMonitor.on('shutdown', () => {
    osSessionEnding = true
    updateControl?.cancelInstallPreparation()
  })
  await storageMoveReady
  try { releaseDesktopDataRoot = await lockDataRoot(YAN_DIR); ownsDataRoot = true } catch (error) { exitReason = 'data-root-lock'; reportMainError('data-root-writer', error); dialog.showErrorBox(pick('砚无法启动', 'Inkstone failed to start'), `${error instanceof Error ? error.message : String(error)}\n\n${appLogNote()}`); app.exit(1); return }
  // 便携版：凭据用密码加密，先解锁（第一次设密码，可先不设）再启动其余部分；没解锁前读写凭据都会等着，不会写明文
  const credentialLock = portableCredentialLock
  let disposeUnlockWindow = (): void => undefined
  if (credentialLock && !(await credentialLock.restoreSkip()) && (!plaintextCredentialsRequested() || await credentialLock.exists())) {
    let unlocked = false
    try {
      const outcome = await unlockPortableCredentials(credentialLock, () => setAsideLockedCredentials(credentialLock))
      if (outcome.ok) {
        unlocked = true
        disposeUnlockWindow = outcome.dispose
      }
    } catch (error) {
      reportMainError('credential-lock', error)
      dialog.showErrorBox(pick('砚无法启动', 'Inkstone failed to start'), `${error instanceof Error ? error.message : String(error)}\n\n${appLogNote()}`)
    }
    if (!unlocked) { exitReason = 'credential-lock'; app.exit(0); return }
  }
  const initialSettings = await getSettings()
  refreshPackageProjectRoots(initialSettings)
  if (!IS_PORTABLE && !HEADLESS_SPEC_FILE) registerDeepLinkProtocol(app, { isPackaged: app.isPackaged, execPath: process.execPath, appPath: process.argv[1] })
  registerHtmlArtifactProtocol()
  const restoreReady = Promise.all([
    migrateLegacyPlaybooks().catch((error) => console.error('[yan] 办事模板导出失败：', error)),
    restorePreviousSession()
  ])
  restoreReady.catch(() => undefined)
  watchPowerSource()
  browser = new BrowserController(() => win, push, askProfileSyncApproval, askLargeDownloadApproval)
  browser.setDefaultZoom(initialSettings.browserZoom ?? 1)
  const resourcesRoot = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
  setUserHandoffRelease((sessionId) => browser?.releaseUserControlFor(sessionId))
  registerSessionBrowserCleanup(() => browser, userBrowser)
  onTerminalJobs((jobs) => push({ ch: 'terminal-jobs', payload: jobs }))
  onTerminalRemoved(id => push({ ch: 'terminal', payload: { kind: 'removed', id } }))
  setTerminalSink((event) => {
    if (event.kind === 'exit') {
      blockedTerminalNotices.delete(event.id)
    }
    if (event.kind === 'status') {
      notifyBlockedTerminal(event.id, event.status)
      refreshTaskbar()
    }
    push({
      ch: 'terminal',
      payload:
        event.kind === 'data'
          ? { id: event.id, kind: 'data', data: event.data, seq: event.seq }
          : event.kind === 'exit'
            ? { id: event.id, kind: 'exit', exitCode: event.exitCode }
            : event.kind === 'agent'
              ? { id: event.id, kind: 'agent', ...(event.owner ? { owner: event.owner } : {}), agentPhase: event.phase, agentAction: event.action }
              : { id: event.id, kind: 'status', status: event.status }
    })
  })
  const send = registerIpc()
  setPersistedNoticeSink((message) => push({ ch: 'notify', payload: { id: `persisted-newer-${Date.now()}`, method: 'notify', notifyType: 'warning', message } }))
  installDefaultSessionPermissions()
  void primeCachedTitles().catch(() => undefined)

  // 非首屏后台任务延后到主窗口首帧出现之后启动，避免冷启动阶段争抢 CPU 与磁盘 IO
  let deferredBootStarted = false
  const startDeferredBackgroundServices = (): void => {
    if (deferredBootStarted || shuttingDown) return
    deferredBootStarted = true
    void loadModelPricing()
    void userBrowser.start({
      dataDir: YAN_DIR,
      hostSource: join(resourcesRoot, 'browser-bridge-host', 'host.mjs'),
      extensionSource: join(resourcesRoot, 'browser-cookie-bridge'),
      execPath: process.execPath,
      register: !HEADLESS_SPEC_FILE && !isRestoredReadonly() && shouldRegisterBridge(process.env, process.platform, YAN_DIR, DEFAULT_YAN_DIR)
    }).catch((error) => reportMainError('user-browser', error))
    if (!isRestoredReadonly()) {
      stopMaintenance.push(startSessionPurgeSweep())
      const timer = setInterval(() => {
        if (!runners?.statuses().some(r => r.running || r.waiting)) {
          void projectMemory.tick().catch(() => logMainEvent('memory', 'Memory queue unavailable', 'warn'))
        }
      }, 30_000)
      timer.unref()
      stopMaintenance.push(() => { clearInterval(timer); projectMemory.stop() })
      void getSettings().then((settings) => refreshComputerUseEntry(settings.permissionMode)).catch(() => undefined)
      void sweepCredentialFiles().catch((error) => reportMainError('credential-vault', error))
      stopMaintenance.push(startDailyCredentialSweep((error) => reportMainError('credential-vault', error)))
      void sweepStaleTemps({ dirs: [YAN_DIR, PI_AGENT_DIR] }).catch((error) => reportMainError('stale-temp-sweep', error))
      void moveLegacyState(YAN_DIR).then((result) => {
        if (result.moved.length || result.failed.length) logMainEvent(pick('遗留状态', 'Legacy state'), pick(`已移到 ${result.target}（只移不删）：${result.moved.join('、') || '无'}${result.failed.length ? `；未能移动：${result.failed.join('、')}` : ''}`, `Moved to ${result.target} (moved, never deleted): ${result.moved.join(', ') || 'none'}${result.failed.length ? `; could not move: ${result.failed.join(', ')}` : ''}`))
      }).catch((error) => reportMainError('legacy-state', error))
    }
    void bundledPlugins.startInstalled().catch((error) => reportMainError('plugins-startup', error))
    void import('./mcp/native-describe')
      .then(({ fillNativeMcpDescriptions }) => fillNativeMcpDescriptions(join(PI_AGENT_DIR, 'mcp.json'), undefined, { cachePath: join(YAN_DIR, 'native-mcp-describe-cache.json') }))
      .catch((error) => reportMainError('mcp-describe', error))
    void startRemoteServer().catch((error) => reportMainError('remote-server', error))
  }

  const agentBoot = (async () => {
    try {
      runsHost = await createRunsHost({ push, onUpsert: noteClaudeRuns })
    } catch (error) {
      runsHost = null
      reportMainError('runs-host', error)
      push({
        ch: 'log',
        payload: {
          text: `[runs] 运行注册表初始化失败，运行状态不可用：${error instanceof Error ? error.message : String(error)}`,
          level: 'error'
        }
      })
    }

    let agentStartSettled = false
    let modelsChangedWhileStarting = false
    modelsWatcher ??= watchModelsFile({
      file: MODELS_FILE,
      onChange: () => {
        if (!agentStartSettled) {
          modelsChangedWhileStarting = true
          return
        }
        void restartAgent('models.json changed').catch((error) => reportMainError('models-watch-refresh', error))
      },
      onError: (error) => console.error('[models-watch]', error)
    })
    // 账号和 Key 不止在设置页里改：自动换号、pi 续期令牌、终端里 /login 都会写 auth.json，界面要跟着刷新
    authWatcher ??= watchAuthFile({
      file: authFilePath(),
      onChange: ({ providersChanged }) => {
        push({ ch: 'auth-changed', payload: { providersChanged } })
        if (!providersChanged) return
        if (!agentStartSettled) {
          modelsChangedWhileStarting = true
          return
        }
        void restartAgent('auth.json changed').catch((error) => reportMainError('auth-watch-refresh', error))
      },
      onError: (error) => console.error('[auth-watch]', error)
    })
    onAuthWritten((text) => {
      // 砚自己的写入由各自的处理函数决定要不要重启，这里只通知界面
      const change = authWatcher?.noteWritten(text)
      push({ ch: 'auth-changed', payload: { providersChanged: change?.providersChanged ?? false } })
    })

    const [, restore] = await restoreReady
    primaryRestoring = true
    primaryRestoreFile = restore?.sessionFile ?? null
    try {
      await startAgent(restore ? { sessionFile: restore.sessionFile } : undefined)
    } finally {
      primaryRestoring = false
      primaryRestoreFile = null
      agentStartSettled = true
    }
    if (modelsChangedWhileStarting) {
      modelsChangedWhileStarting = false
      void restartAgent('models.json changed').catch((error) => reportMainError('models-watch-refresh', error))
    }
    scheduleProviderModelAutoSync({ restartAgent, push })
  })()
  agentBoot.catch(() => undefined)
  if (HEADLESS_SPEC_FILE) {
    startDeferredBackgroundServices()
    await agentBoot
    await runHeadlessMode(HEADLESS_SPEC_FILE)
    return
  }
  trayLanguage = initialSettings.lang
  await pinnedGuardReady
  createWindow(initialSettings)
  disposeUnlockWindow()
  // 窗口已创建并开始加载渲染端，再初始化托盘与延后的后台服务
  trayResources.ensureAssets()
  attention?.ensureTray()
  const deferredFallback = setTimeout(startDeferredBackgroundServices, 1500)
  deferredFallback.unref?.()
  win?.once('ready-to-show', () => {
    clearTimeout(deferredFallback)
    const timer = setTimeout(startDeferredBackgroundServices, 600)
    timer.unref?.()
  })

  auxWindows = createAuxWindows({
    preloadPath: () => join(__dirname_, '../preload/index.cjs'),
    loadEntry: (target) => {
      const page = 'quick-ask'
      if (process.env.ELECTRON_RENDERER_URL) void target.loadURL(`${process.env.ELECTRON_RENDERER_URL}/auxwin/${page}.html`)
      else void target.loadFile(join(__dirname_, `../renderer/auxwin/${page}.html`))
    },
    locale: () => (trayLanguage === 'en-US' ? 'en-US' : 'zh-CN'),
    anchorBounds: () => (win && !win.isDestroyed() ? win.getBounds() : undefined),
    workArea: (bounds) => screen.getDisplayMatching(bounds).workArea,
    zoomFactor: () => zoomState(win, peekUiScale()).effective,
    listProjects: async () =>
      (await getSettings()).projects.map((project) => ({ id: project.id, name: project.name, path: project.cwd })),
    listModels: async () =>
      ((await ac()?.listModels()) ?? []).map((model) => ({
        key: `${model.provider}::${model.id}`,
        id: model.id,
        label: model.name,
        provider: model.provider
      })),
    currentSession: async () => {
      const status = runners?.statuses().find((item) => item.isActive)
      if (!status) return null
      return {
        ...(status.sessionId ? { sessionId: status.sessionId } : {}),
        ...(status.sessionFile ? { sessionPath: status.sessionFile } : {}),
        ...(status.projectId ? { projectId: status.projectId } : {}),
        cwd: status.cwd
      }
    },
    submitQuickAsk: (payload) =>
      submitQuickAsk(
        {
          activeRunId: () => runners?.activeRunnerId ?? null,
          agentOf: (runId) => runners?.agentOf(runId) ?? null,
          runtimeOf: (runId) => runners?.runtimeOf(runId) ?? null,
          sendProject: async (text, target) => send(text, undefined, undefined, target),
          start: () => sessionHost.startAgent(),
          createSession: async ({ projectId }) => {
            const target = quickAskSessionTarget(await getSettings(), projectId)
            if (!target.ok) return { ok: false, error: target.error }
            const project = target.projectId
            const cwdResult = await sessionHost.validateCwd(target.cwd)
            if (!cwdResult.ok) return { ok: false, error: cwdResult.error }
            if (!runners) {
              const started = await sessionHost.startAgent()
              if (!started.ok) return { ok: false, error: started.error }
            }
            const registry = runners
            if (!registry) return { ok: false, error: piDown() }
            const scope = project ? 'project' : 'global'
            const res = await registry.select({ cwd: cwdResult.cwd, projectId: project, scope })
            await sessionHost.rememberRunnerSession(res, {
              cwd: cwdResult.cwd,
              ...(project ? { projectId: project } : {}),
              scope
            })
            if (res.ok && res.id) void sessionHost.pushRunnerSnapshot(res.id)
            sessionHost.pushRunners()
            return res.ok && res.id ? { ok: true, id: res.id } : { ok: false, error: res.error }
          },
          applyModel: async (runId, model) =>
            (await runners?.agentOf(runId)?.setModel(model.provider, model.id)) ?? { ok: false, error: piDown() },
          abandonSession: async (runId, previous) => {
            const registry = runners
            const agent = registry?.agentOf(runId) ?? null
            let restored = false
            if (agent && previous.sessionFile) restored = (await agent.switchSession(previous.sessionFile)).ok
            if (!restored) await registry?.stopOne(runId)
            pushRunners()
          }
        },
        payload
      ),
    openSession: (target) => {
      const status = runners?.statuses().find(
        (item) =>
          (target.sessionId && item.sessionId === target.sessionId) ||
          (target.sessionPath && item.sessionFile === target.sessionPath)
      )
      push({
        ch: 'tray-select-session',
        payload: {
          ...(target.sessionPath ? { sessionFile: target.sessionPath } : {}),
          ...(target.sessionId ? { sessionId: target.sessionId } : {}),
          ...(target.projectId ? { projectId: target.projectId } : {}),
          cwd: status?.cwd ?? target.cwd ?? ''
        }
      })
    },
    showMainWindow,
    shortcut: () => 'Alt+Shift+Space'
  })
  registerAuxIpc(auxWindows)
  auxWindows.registerShortcut()

  const deliverStartupDeepLinks = (): void => {
    deepLinkRouter.flush()
    deepLinkRouter.handleArgv(process.argv)
  }
  if (win && !win.isDestroyed() && !win.webContents.isLoading()) deliverStartupDeepLinks()
  else win?.webContents.once('did-finish-load', deliverStartupDeepLinks)

  await agentBoot

  if (!isRestoredReadonly()) {
    const stop = dailyRequests({
      dir: YAN_DIR,
      load: async () => (await getSettings()).subscriptionSchedule,
      signedIn: subscriptionSignedIn,
      activeAccount: activeAccountKey,
      windows: subscriptionWindows,
      notify: async (provider, account) => {
        if (!Notification.isSupported()) return
        const name = await subscriptionAccountLabel(provider, account)
        const label = [provider === 'anthropic' ? 'Claude' : 'GPT', name].filter(Boolean).join(' · ')
        attentionNotices.show({
          key: `quota-reset:${provider}${account ? `:${account}` : ''}`,
          title: pick(`${label} · 5 小时额度已刷新`, `${label} · 5-hour quota reset`),
          body: pick('新的 5 小时额度已可用。', 'Your next 5-hour allowance is available.'),
          icon: trayResources.iconPath()
        })
      },
      send: (model, signal, account) => sendSubscriptionPing(model.startsWith('anthropic/') ? 'anthropic' : 'openai-codex', model, signal, account)
    }).start()
    app.once('will-quit', stop)
  }

  mainStallMonitor.setPhase('ready')
  const initialControl = decodeControlCommand(process.argv)
  if (initialControl) void dispatchControlCommand(initialControl)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
    else if (!ac()?.running) void startAgent()
  })
}).catch((error) => {
  reportMainError('whenReady', error)
  exitReason = 'whenReady'
  dialog.showErrorBox(pick('砚无法启动', 'Inkstone failed to start'), `${error instanceof Error ? error.message : String(error)}\n\n${appLogNote()}`)
  app.exit(1)
})

app.on('window-all-closed', () => {
  if (process.platform === 'darwin') void shutdown()
  else void quitAfterShutdown.request()
})

app.on('before-quit', (e) => {
  if (quitAfterShutdown.allowQuit()) return
  e.preventDefault()
  if (exitRequestInFlight) return
  if (!shuttingDown && !isQuitting && (runners?.needsQueueSaveCheck() || needsQuitConfirm({ quitting: isQuitting, reasons: quitReasons(quitActivity()), hasWindow: !!win && !win.isDestroyed() }))) {
    void requestExit({ source: 'before-quit' })
    return
  }
  isQuitting = true
  exitReason = exitReason ?? 'app-quit'
  void quitAfterShutdown.request()
})

app.on('child-process-gone', (_event, details) => {
  const label = [details.serviceName, details.name].filter((part, index, all) => part && all.indexOf(part) === index).join(' / ')
  reportMainError(`child-process-gone:${details.type}`, new Error(`${label ? `${label} ` : ''}${details.reason} code=${details.exitCode}`))
})
