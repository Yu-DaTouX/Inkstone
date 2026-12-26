import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { app, shell, BrowserWindow, nativeImage, session, View, WebContentsView } from 'electron'
import { cp, mkdir } from 'node:fs/promises'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type {
  BrowserBlockedRequest,
  BrowserBounds,
  BrowserNetworkSnapshot,
  BrowserObservation,
  BrowserPermissionRecord,
  BrowserState,
  BrowserTabState,
  BrowserLoginImport,
  BrowserLoginImportSources,
  BrowserLoginImportStart,
  BrowserLoginImportStatus,
  MainPush
} from '../shared/ipc'
import { sharedResources, INTERACTIVE_RESOURCE, ResourceBusyError } from './interactive-resources'
import { failureUrl, proxyLoadFailure, shouldSurfaceLoadError } from '../shared/browser-navigation'
import { browserViewportPreset, isBrowserViewport, viewportRect } from '../shared/browser-viewport'
import { CDPBridge } from './browser/CDPBridge'
import type { CdpChannel } from './browser/CdpChannel'
import { ElementRegistry } from './browser/ElementRegistry'
import { InputController, type SelectOutcome } from './browser/InputController'
import { Observer, type CaptureOptions } from './browser/Observer'
import { NetworkTracker } from './browser/NetworkTracker'
import {
  RawCdp,
  createTab as createCdpTab,
  closeTarget as closeCdpTarget,
  listTargets,
  pickPageTarget,
  waitForCdp,
  type CdpTarget
} from './browser/RawCdp'
import { clearChromeProfile, defaultProfileDir, launchChrome, pickFreePort, stopChrome } from './chrome'
import { syncLocalChromeData, type ChromeSyncReport } from './chrome-profile'
import { YAN_DIR } from './paths'
import { createCookieBridge, PAIRING_FILE, writeBridgeCookies, type BridgeCookie } from './browser/cookie-bridge'
import { discoverFirefoxProfiles, listFirefoxProfiles, readFirefoxCookies } from './browser/firefox-cookies'
import type { BrowserActionOptions, BrowserActionReceipt, BrowserDialogRecord, BrowserObserveOptions } from './browser/receipt'
import { EVALUATE_RESULT_MAX_CHARS, SCRIPT_GUIDE, ScriptError, disposeScriptRuntimes, localEvaluateExpression, runBrowserScript, type ScriptResult } from './browser/script-runner'
import { transferCookies } from './browser/cookie-transfer'
import { transferPageStorage } from './browser/storage-transfer'
import { PrivateDnsGuard } from './browser/network-policy'
import { closeAllLocalFileServers } from './browser/local-file-server'
import { MAX_TABS_PER_SESSION, POPUP_NOTICE_INTERVAL_MS, SessionClosedError, TabNotFoundError, TabQuotaError } from './browser/tab-quota'
import { isForbiddenOrigin, normalizeSiteOrigin } from './preview-site-access'
import { decideRequestBoundary } from './browser/network-boundary'
import { decideExternalRequest } from './browser/external-boundary'
import { createStateFlush, ownedViewVisible } from './browser/host-state'
import { pick } from '../shared/ui-lang'
import { SessionScope } from './browser/session-scope'
import { BrowserSessionControl, browserResource } from './browser/session-control'
import { browserLocks } from './browser/browser-locks'
import { attachPinnedNetworkGuard, pinnedGuardStatus } from './net/pinned-network'
import { proxyErrorReason } from './net/pinned-proxy'
import { PAGE_SCROLLBAR_CSS } from './browser/page-scrollbar'
import { createTabFaviconLoader, tabFaviconCandidates, type FaviconResponse } from './browser/tab-favicon'
import { REMOTE_CONTROL_PARTITION } from '../shared/remote-control'

type Push = (msg: MainPush) => void
type BrowserActionResult = { ok: boolean; error?: string; code?: string }
type BrowserActionOutcome = BrowserActionResult & { observation?: BrowserObservation; receipt?: BrowserActionReceipt }
const INITIAL_URL = 'about:blank'
const UNATTRIBUTED = '\u0000unattributed'
const EXTERNAL_KEY = '\u0000external'
const PROMPT_TOKEN = `yan-prompt-${randomBytes(6).toString('hex')}:`
const PROMPT_SHIM = `(() => { if (window.__yanPromptShim) return; Object.defineProperty(window, '__yanPromptShim', { value: true }); const log = console.debug.bind(console); window.prompt = function (message) { try { log(${JSON.stringify(PROMPT_TOKEN)} + String(message === undefined ? '' : message)) } catch {} return null } })()`
export const DOWNLOAD_CONFIRM_BYTES = 100 * 1024 * 1024

export interface LargeDownload {
  filename: string
  bytes: number
  source: string
}
const HIDDEN_LAYOUT_SIZE = { width: 1280, height: 800 }
const HIDDEN_LAYOUT_MIN_WIDTH = 320
const HIDDEN_LAYOUT_MIN_HEIGHT = 240
const HIDDEN_LAYOUT_TIMEOUT_MS = 1_500
const HIDDEN_PAINT_TIMEOUT_MS = 500
const HIDDEN_PAINT_SCRIPT = 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'

function safeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const value = raw.trim()
  if (value === 'about:blank') return value
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    const origin = normalizeSiteOrigin(url.toString())
    return origin && !isForbiddenOrigin(origin) ? url.toString() : null
  } catch {
    return null
  }
}

function normalizePermissionOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin
  } catch {
    return null
  }
}

function permissionKey(permission: string, origin: string): string {
  return `${permission}\u0000${origin}`
}

interface BrowserTab {
  id: string
  sessionId: string
  view: WebContentsView
  cdp: CDPBridge
  registry: ElementRegistry
  observer: Observer
  input: InputController
  network: NetworkTracker
  state: BrowserTabState
  committedUrl: string
  pendingMainFrameUrl: string | null
  proxyFailure?: { url: string; reason: string }
  openerUrl: string
  dialogs: BrowserDialogRecord[]
  dialogPolicy?: BrowserActionOptions
  acting?: boolean
  emulatedKey?: string
  mobileUa?: boolean
  loadedUa?: string
  uaReloadTimer?: ReturnType<typeof setTimeout>
  faviconSeq: number
  faviconOrigin?: string
}

const UA_RELOAD_DELAY_MS = 600
const FAVICON_MAX_BYTES = 256 * 1024
const NO_FAVICON: FaviconResponse = { ok: false, contentType: '', body: new Uint8Array() }

const loadTabFavicon = createTabFaviconLoader({
  png: async (bytes) => {
    const image = nativeImage.createFromBuffer(Buffer.from(bytes))
    const size = image.getSize()
    if (image.isEmpty() || size.width > 1024 || size.height > 1024) return null
    return image.resize({ width: 32, height: 32, quality: 'best' }).toDataURL()
  }
})

// Fetched in the tab's own session, so the browser's network guards apply and nothing goes to a third-party icon service.
async function fetchFavicon(source: Electron.Session, url: string, signal: AbortSignal): Promise<FaviconResponse> {
  const response = await source.fetch(url, { signal, credentials: 'omit', headers: { Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5' } })
  if (!response.ok || Number(response.headers.get('content-length') ?? 0) > FAVICON_MAX_BYTES || !response.body) {
    void response.body?.cancel().catch(() => undefined)
    return NO_FAVICON
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > FAVICON_MAX_BYTES) {
      void reader.cancel().catch(() => undefined)
      return NO_FAVICON
    }
    chunks.push(value)
  }
  return { ok: true, contentType: response.headers.get('content-type') ?? '', body: Buffer.concat(chunks) }
}

function pageOrigin(url: string): string | undefined {
  try {
    const origin = new URL(url).origin
    return origin === 'null' ? undefined : origin
  } catch {
    return undefined
  }
}

// Chrome ships reduced UA strings (major.0.0.0); matching that avoids exposing the exact Electron build.
function chromeVersion(): string {
  return `${(process.versions.chrome || '140').split('.')[0]}.0.0.0`
}

function mobileUserAgent(): string {
  return `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion()} Mobile Safari/537.36`
}

// Electron's default UA carries `<AppName>/<ver> Electron/<ver>`, which marks the built-in browser as non-Chrome.
export function desktopUserAgent(platform: NodeJS.Platform = process.platform): string {
  const os = platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64'
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion()} Safari/537.36`
}

interface ExternalTarget {
  cdp: RawCdp
  registry: ElementRegistry
  observer: Observer
  input: InputController
  network: NetworkTracker
  chrome: ChildProcess | null
  port: number
  profileDir: string
  targetId: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  chromeTabs: BrowserTabState[]
  syncReport?: ChromeSyncReport
}

interface TargetParts {
  cdp: CdpChannel
  registry: ElementRegistry
  observer: Observer
  input: InputController
  network: NetworkTracker
}

export class BrowserController {
  private readonly tabs = new Map<string, BrowserTab>()
  private readonly sessionScope = new SessionScope()
  private readonly popupNoticeAt = new Map<string, number>()
  private readonly sessionEpochs = new Map<string, number>()
  private ambientFocusSessionId = 'workspace'
  private get focusSessionId(): string {
    return this.sessionScope.current() ?? this.ambientFocusSessionId
  }
  private set focusSessionId(id: string) {
    this.ambientFocusSessionId = id
  }
  private viewerSessionId = 'workspace'
  private readonly activeBySession = new Map<string, string | null>()
  private get activeTabId(): string | null {
    return this.activeBySession.get(this.focusSessionId) ?? null
  }
  private set activeTabId(id: string | null) {
    this.activeBySession.set(this.focusSessionId, id)
  }
  forSession(sessionId: string): this {
    if (!sessionId) return this
    if (sessionId !== this.ambientFocusSessionId) {
      this.ambientFocusSessionId = sessionId
      this.updateState()
    }
    return this.sessionScope.bind(this, sessionId)
  }
  userSession(sessionId?: string): this {
    const target = sessionId || this.viewerSessionId
    const changed = target !== this.ambientFocusSessionId || target !== this.viewerSessionId
    this.viewerSessionId = target
    this.ambientFocusSessionId = target
    if (changed) this.showOnlyOwnedView(this.activeBySession.get(target) ?? null)
    return this.sessionScope.bind(this, target)
  }
  activateSession(sessionId: string): BrowserState {
    this.viewerSessionId = sessionId
    if (!this.lastAgentSessionId || this.lastAgentSessionId === sessionId) this.focusSessionId = sessionId
    this.showOnlyOwnedView(this.activeBySession.get(this.focusSessionId) ?? null)
    this.updateState()
    return this.getState(sessionId)
  }
  private readonly control = new BrowserSessionControl()
  private readonly lastDownloads = new Map<string, NonNullable<BrowserState['lastDownload']>>()
  private externalLastDownload: BrowserState['lastDownload']
  private readonly ownedDownloads = new Map<string, NonNullable<BrowserState['lastDownload']>>()
  setAutomationOwner(owner?: string): void { this.control.setOwner(this.focusSessionId, owner) }
  private lastAgentSessionId: string | undefined
  setAgentSession(sessionId: string): void {
    const added = this.control.markAgent(sessionId)
    if (!added && this.lastAgentSessionId === sessionId) return
    this.lastAgentSessionId = sessionId
    this.updateState()
  }
  getOwnedDownload(owner: string): BrowserState['lastDownload'] { return this.ownedDownloads.get(owner) }
  private readonly downloadsInProgress = new Map<Electron.DownloadItem, { filename: string; sessionId?: string }>()
  pendingDownloads(): string[] {
    const sessionId = this.focusSessionId
    return [...this.downloadsInProgress.values()].filter((item) => !item.sessionId || item.sessionId === sessionId).map((item) => item.filename)
  }
  private downloadSessionAttached = false
  private permissionHandlersAttached = false
  private requestBoundaryAttached = false
  private permissionLog: BrowserPermissionRecord[] = []
  private readonly blockedRequests = new Map<string, BrowserBlockedRequest[]>()
  private readonly permissionGrants = new Set<string>()
  private readonly privateDns = new PrivateDnsGuard()
  private viewVisibleRequested = false
  private readonly stateFlush = createStateFlush(() => this.updateState())
  private external: ExternalTarget | null = null
  private externalOpening: Promise<BrowserActionResult> | null = null
  private profileCleanup: Promise<void> | null = null
  private externalBoundaryCdp: RawCdp | null = null
  private externalPendingUrl = ''
  private activeMode: 'embedded' | 'external' = 'embedded'

  private externalTabId(targetId: string): string {
    return `chrome:${targetId}`
  }

  private externalTargetId(tabId: string): string | null {
    return tabId.startsWith('chrome:') ? tabId.slice('chrome:'.length) : null
  }
  private readonly externalDownloads = new Map<string, { filename: string; url: string }>()
  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly push: Push,
    private readonly approveProfileSync: () => Promise<boolean> = async () => false,
    private readonly approveLargeDownload: (download: LargeDownload) => Promise<boolean> = async () => false
  ) {}

  private defaultZoom = 1

  setDefaultZoom(factor: number): void {
    this.defaultZoom = factor
    for (const tab of this.tabs.values()) {
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.setZoomFactor(factor)
    }
  }

  async clearData(): Promise<void> {
    const browserSession = session.fromPartition('persist:yan-browser')
    await browserSession.clearStorageData()
    await browserSession.clearCache()
    await browserSession.clearAuthCache()
  }

  private networkGuard: Promise<void> | null = null

  private ensureNetworkGuard(): Promise<void> {
    if (!this.networkGuard) {
      const attempt: Promise<void> = attachPinnedNetworkGuard(session.fromPartition('persist:yan-browser'), 'https://example.com/')
        .then((result) => {
          if (result.status === 'attached') return
          if (this.networkGuard === attempt) this.networkGuard = null
          const detail = result.status === 'failed' ? result.message : result.status
          this.pushError(pick(`内置浏览器连接防护未启用：${detail}`, `Embedded browser connection guard unavailable: ${detail}`))
        })
        .catch((error) => {
          if (this.networkGuard === attempt) this.networkGuard = null
          this.pushError(pick(`内置浏览器连接防护未启用：${error instanceof Error ? error.message : String(error)}`, `Embedded browser connection guard unavailable: ${error instanceof Error ? error.message : String(error)}`))
        })
      this.networkGuard = attempt
    }
    return this.networkGuard
  }

  private loginImport?: Awaited<ReturnType<typeof createCookieBridge>>
  private loginImportStarting = false

  loginImportSources(): BrowserLoginImportSources {
    return { firefox: listFirefoxProfiles() }
  }

  private async readAndReceiveFirefoxCookies(profileId?: string): Promise<BrowserLoginImport> {
    const profiles = discoverFirefoxProfiles()
    const profile = profileId ? profiles.find((item) => item.id === profileId) : profiles[0]
    if (!profile) throw new Error('read_failed')
    let extracted: { cookies: BridgeCookie[]; skipped: number }
    try {
      extracted = await readFirefoxCookies(profile.dir)
    } catch {
      throw new Error('read_failed')
    }
    const written = await this.receiveLoginCookies(extracted.cookies)
    return { ...written, skipped: written.skipped + extracted.skipped }
  }

  async importFirefoxLogin(profileId?: string): Promise<BrowserLoginImportStatus> {
    if (this.loginImportStarting || this.loginImport?.status().phase === 'importing') {
      throw new Error(pick('登录态正在写入，请稍后再试', 'Sign-in data is being written; try again shortly'))
    }
    this.loginImportStarting = true
    const id = randomUUID()
    try {
      if (this.loginImport?.status().phase === 'waiting') this.loginImport.cancel()
      const result = await this.readAndReceiveFirefoxCookies(profileId)
      return { id, phase: 'done', result }
    } catch (error) {
      const reason = error instanceof Error && error.message === 'read_failed' ? 'read_failed' : 'import_failed'
      return { id, phase: 'failed', error: reason }
    } finally {
      this.loginImportStarting = false
    }
  }

  private loginImportExtensionPath(): string {
    return join(YAN_DIR, 'browser-cookie-bridge')
  }

  async showLoginImportExtension(): Promise<void> {
    const error = await shell.openPath(this.loginImportExtensionPath())
    if (error) throw new Error(pick('无法打开扩展目录', 'Cannot open the extensions folder'))
  }

  async startLoginImport(): Promise<BrowserLoginImportStart> {
    if (this.loginImportStarting || this.loginImport?.status().phase === 'importing') throw new Error(pick('登录态正在写入，请稍后再试', 'Sign-in data is being written; try again shortly'))
    this.loginImportStarting = true
    try {
      if (this.loginImport?.status().phase !== 'waiting') {
        const source = app.isPackaged ? join(process.resourcesPath, 'browser-cookie-bridge') : join(app.getAppPath(), 'resources', 'browser-cookie-bridge')
        await cp(source, this.loginImportExtensionPath(), { recursive: true, force: true })
        this.loginImport = await createCookieBridge({
          extensionPath: this.loginImportExtensionPath(),
          pairingPath: join(this.loginImportExtensionPath(), PAIRING_FILE),
          showExtension: () => this.showLoginImportExtension(),
          receive: (cookies) => this.receiveLoginCookies(cookies),
          firefoxProfiles: () => listFirefoxProfiles(),
          importFirefox: (profileId) => this.readAndReceiveFirefoxCookies(profileId)
        })
      }
      // The pairing page has to open in Chrome or Edge; when the default browser
      // is something else, or opening fails, the guide offers the link to copy.
      const opened = await shell.openExternal(this.loginImport.url).then(() => true, () => false)
      return { id: this.loginImport.id, url: this.loginImport.url, opened, defaultBrowser: app.getApplicationNameForProtocol('https://') }
    } finally { this.loginImportStarting = false }
  }

  loginImportStatus(id: string): BrowserLoginImportStatus {
    if (!this.loginImport || this.loginImport.id !== id) return { id, phase: 'cancelled' }
    return this.loginImport.status()
  }

  cancelLoginImport(id: string): BrowserLoginImportStatus {
    if (this.loginImport?.id === id) this.loginImport.cancel()
    return this.loginImportStatus(id)
  }

  private async receiveLoginCookies(cookies: BridgeCookie[]): Promise<BrowserLoginImport> {
    const view = new WebContentsView({ webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, partition: 'persist:yan-browser' } })
    try {
      await view.webContents.loadURL('about:blank')
      view.webContents.debugger.attach('1.3')
      return await writeBridgeCookies((method, params) => view.webContents.debugger.sendCommand(method, params), cookies)
    } finally {
      if (view.webContents.debugger.isAttached()) view.webContents.debugger.detach()
      view.webContents.close()
    }
  }

  getState(sessionId: string = this.focusSessionId): BrowserState {
    const isFocus = sessionId === this.focusSessionId
    const ext = isFocus ? this.external : null
    const activeId = this.activeBySession.get(sessionId) ?? null
    const active = activeId ? this.tabs.get(activeId) ?? null : null
    const activeIsExternal = isFocus && this.activeMode === 'external' && Boolean(ext)
    const embeddedTabs = [...this.tabs.values()].filter((tab) => tab.sessionId === sessionId).map((tab) => ({ ...tab.state }))
    const externalTabs = ext ? ext.chromeTabs.map((tab) => ({ ...tab, id: this.externalTabId(tab.id) })) : []
    const handoff = this.control.handoff(sessionId)
    return {
      sessionId,
      open: Boolean(active) || Boolean(ext),
      url: activeIsExternal ? ext?.url ?? '' : active?.state.url ?? '',
      title: activeIsExternal ? ext?.title ?? '' : active?.state.title ?? '',
      loading: activeIsExternal ? ext?.loading ?? false : active?.state.loading ?? false,
      canGoBack: activeIsExternal ? ext?.canGoBack ?? false : active?.state.canGoBack ?? false,
      canGoForward: activeIsExternal ? ext?.canGoForward ?? false : active?.state.canGoForward ?? false,
      tabs: [...embeddedTabs, ...externalTabs],
      activeTabId: activeIsExternal ? this.externalTabId(ext!.targetId) : activeId ?? undefined,
      userControl: Boolean(handoff),
      ...(handoff ? { userControlRequest: { reason: handoff.reason, sessionId: handoff.sessionId, at: handoff.at } } : {}),
      lastDownload: activeIsExternal ? this.externalLastDownload : this.lastDownloads.get(sessionId),
      ...(this.control.isAgent(sessionId) ? { agentSessionId: sessionId } : {}),
      loadError: activeIsExternal ? undefined : active?.state.loadError,
      permissions: this.permissionLog,
      blockedRequests: this.blockedRequestsFor(sessionId, Boolean(ext)),
      mode: activeIsExternal ? 'external' : 'embedded',
      external: ext
        ? {
            url: ext.url,
            title: ext.title,
            loading: ext.loading,
            profileDir: ext.profileDir,
            debuggingPort: ext.port,
            sync: ext.syncReport
          }
        : undefined
    }
  }

  private publish(): void {
    this.push({ ch: 'browser-state', payload: this.getState(this.viewerSessionId) })
    if (this.focusSessionId !== this.viewerSessionId) {
      this.push({ ch: 'browser-state', payload: this.getState(this.focusSessionId) })
    }
  }

  private updateState(): void {
    this.control.syncPaused()
    this.publish()
  }

  private parts(): TargetParts | null {
    if (this.external && this.activeMode === 'external') return this.external
    const tab = this.activeTab()
    return tab ? { cdp: tab.cdp, registry: tab.registry, observer: tab.observer, input: tab.input, network: tab.network } : null
  }

  private assertTabQuota(sessionId: string): void {
    let count = 0
    for (const tab of this.tabs.values()) if (tab.sessionId === sessionId) count += 1
    if (count >= MAX_TABS_PER_SESSION) throw new TabQuotaError()
  }

  private sessionEpoch(sessionId: string): number {
    return this.sessionEpochs.get(sessionId) ?? 0
  }

  private assertSessionEpoch(sessionId: string, epoch: number): void {
    if (this.sessionEpoch(sessionId) !== epoch) throw new SessionClosedError()
  }

  private reportBackgroundTabFailure(sessionId: string, error: unknown): void {
    if (error instanceof SessionClosedError) return
    if (error instanceof TabQuotaError) {
      const now = Date.now()
      const last = this.popupNoticeAt.get(sessionId)
      if (last !== undefined && now - last < POPUP_NOTICE_INTERVAL_MS) return
      this.popupNoticeAt.set(sessionId, now)
    }
    this.pushError(pick(`无法打开后台标签：${error instanceof Error ? error.message : String(error)}`, `Cannot open background tab: ${error instanceof Error ? error.message : String(error)}`))
  }

  private handleWindowOpen(tab: BrowserTab, rawUrl: string): { action: 'deny' } {
    const target = safeUrl(rawUrl)
    if (target) {
      try {
        this.assertTabQuota(tab.sessionId)
      } catch (error) {
        this.reportBackgroundTabFailure(tab.sessionId, error)
        return { action: 'deny' }
      }
      void this.openBackgroundTab(target, tab.committedUrl || tab.openerUrl, tab.sessionId).catch((error) =>
        this.reportBackgroundTabFailure(tab.sessionId, error)
      )
    }
    return { action: 'deny' }
  }

  private applyProxyFailure(tab: BrowserTab): void {
    const failure = tab.proxyFailure
    if (!failure || failure.url !== tab.committedUrl) return
    tab.state.loadError = proxyLoadFailure(failure.reason, failure.url)
    this.updateState()
  }

  private refreshFavicon(tab: BrowserTab, declared: string[]): void {
    const seq = ++tab.faviconSeq
    const contents = tab.view.webContents
    if (contents.isDestroyed()) return
    const source = contents.session
    void loadTabFavicon(tabFaviconCandidates(declared, contents.getURL()), (url, signal) => fetchFavicon(source, url, signal)).then((favicon) => {
      if (tab.faviconSeq !== seq || this.tabs.get(tab.id) !== tab || favicon === null) return
      if (tab.state.favicon === favicon) return
      tab.state.favicon = favicon
      this.updateState()
    })
  }

  private createTab(sessionId: string = this.focusSessionId): BrowserTab {
    this.assertTabQuota(sessionId)
    const view = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        partition: 'persist:yan-browser'
      }
    })
    view.setBackgroundColor('#ffffff')
    view.webContents.session.setUserAgent(desktopUserAgent())
    view.webContents.setUserAgent(desktopUserAgent())
    view.webContents.setZoomMode('isolated')
    view.webContents.setZoomFactor(this.defaultZoom)
    const id = `tab-${randomBytes(5).toString('hex')}`
    const cdp = new CDPBridge(view.webContents)
    const registry = new ElementRegistry()
    const tab: BrowserTab = {
      id,
      sessionId,
      view,
      cdp,
      registry,
      observer: new Observer(cdp, registry),
      input: new InputController(cdp),
      network: new NetworkTracker(cdp),
      state: { id, url: '', title: '', loading: false, canGoBack: false, canGoForward: false },
      committedUrl: '',
      pendingMainFrameUrl: null,
      openerUrl: '',
      dialogs: [],
      faviconSeq: 0
    }
    void tab.network.start()
    cdp.on('Network.responseReceived', (params, cdpSession) => {
      if (cdpSession || params.type !== 'Document') return
      const response = params.response as { url?: unknown; headers?: Record<string, unknown> } | undefined
      const reason = proxyErrorReason(response?.headers)
      if (!reason || typeof response?.url !== 'string') return
      tab.proxyFailure = { url: response.url, reason }
      this.applyProxyFailure(tab)
    })
    cdp.on('Page.javascriptDialogOpening', (params) => this.answerDialog(tab, params))
    view.webContents.on('dom-ready', () => {
      void view.webContents.executeJavaScript(PROMPT_SHIM, true).catch(() => undefined)
      void view.webContents.insertCSS(PAGE_SCROLLBAR_CSS, { cssOrigin: 'user' }).catch(() => undefined)
    })
    // 加载前设的 isolated 缩放会在首次导航后丢失，只能导航后再补
    view.webContents.on('did-navigate', () => {
      if (view.webContents.getZoomFactor() !== this.defaultZoom) view.webContents.setZoomFactor(this.defaultZoom)
    })
    view.webContents.on('console-message', (details) => {
      const message = String((details as unknown as { message?: unknown }).message ?? '')
      if (!message.startsWith(PROMPT_TOKEN)) return
      tab.dialogs.push({ type: 'prompt', message: message.slice(PROMPT_TOKEN.length, PROMPT_TOKEN.length + 300), accepted: false, unsupported: true })
      if (tab.dialogs.length > 10) tab.dialogs.shift()
    })
    view.webContents.on('did-start-loading', () => {
      tab.state.loading = true
      tab.state.loadError = undefined
      tab.proxyFailure = undefined
      this.updateState()
    })
    view.webContents.on('did-stop-loading', () => {
      tab.state.loading = false
      tab.pendingMainFrameUrl = null
      this.syncTabProgress(tab)
      tab.registry.clear()
      this.updateState()
    })
    view.webContents.on('did-navigate', (_event, url) => {
      tab.loadedUa = view.webContents.getUserAgent()
      const origin = pageOrigin(url)
      if (origin !== tab.faviconOrigin) {
        tab.faviconOrigin = origin
        tab.faviconSeq += 1
        tab.state.favicon = undefined
      }
      tab.state.url = url
      tab.committedUrl = url
      tab.state.loadError = undefined
      tab.pendingMainFrameUrl = null
      tab.state.canGoBack = view.webContents.canGoBack()
      tab.state.canGoForward = view.webContents.canGoForward()
      tab.registry.clear()
      this.applyProxyFailure(tab)
      this.updateState()
    })
    view.webContents.on('did-navigate-in-page', (_event, url) => {
      tab.state.url = url
      tab.committedUrl = url
      tab.state.loadError = undefined
      tab.state.canGoBack = view.webContents.canGoBack()
      tab.state.canGoForward = view.webContents.canGoForward()
      tab.registry.clear()
      this.updateState()
    })
    view.webContents.on('page-title-updated', (_event, title) => {
      tab.state.title = title
      this.updateState()
    })
    view.webContents.on('page-favicon-updated', (_event, favicons) => this.refreshFavicon(tab, favicons))
    view.webContents.on('render-process-gone', () => {
      tab.state.loading = false
      tab.registry.clear()
      this.updateState()
    })
    view.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      tab.pendingMainFrameUrl = null
      tab.state.loading = false
      if (shouldSurfaceLoadError(errorCode, isMainFrame !== false)) {
        tab.state.loadError = {
          code: errorCode,
          description: errorDescription,
          url: failureUrl(validatedURL, tab.state.url)
        }
      }
      this.updateState()
    })
    view.webContents.setWindowOpenHandler(({ url }) => this.handleWindowOpen(tab, url))
    view.webContents.on('will-navigate', (event, url) => this.guardNavigation(event, url))
    view.webContents.on('will-redirect', (event, url) => this.guardNavigation(event, url))
    view.webContents.debugger.on('message', (_event, method) => {
      if (method === 'Page.frameNavigated' || method === 'DOM.documentUpdated') {
        tab.registry.clear()
      }
    })
    if (!this.downloadSessionAttached) {
      try {
        view.webContents.session.on('will-download', (_event, item, contents) => {
          const source = contents ? [...this.tabs.values()].find((candidate) => candidate.view.webContents?.id === contents.id) : undefined
          const sessionId = source?.sessionId
          if (sessionId) this.control.noteDownload(sessionId, item.getFilename())
          const owner = source && sessionId && !this.control.controlled(sessionId) && this.activeMode !== 'external' && this.activeBySession.get(sessionId) === source.id ? this.control.downloadOwner(sessionId) : undefined
          void this.handleDownload(item, sessionId, owner).catch((error) => {
            item.cancel()
            this.pushError(pick(`浏览器下载无法保存：${error instanceof Error ? error.message : String(error)}`, `Browser download cannot be saved: ${error instanceof Error ? error.message : String(error)}`))
          })
        })
        this.downloadSessionAttached = true
      } catch (error) {
        this.pushError(pick(`浏览器下载监听未能启用：${error instanceof Error ? error.message : String(error)}`, `Browser download listener failed to start: ${error instanceof Error ? error.message : String(error)}`))
      }
    }
    if (!this.permissionHandlersAttached) {
      try {
        const ses = view.webContents.session
        ses.setPermissionRequestHandler((wc, permission, callback, details) => {
          const name = String(permission)
          const rawUrl = (details as { requestingUrl?: unknown } | undefined)?.requestingUrl
          const origin = normalizePermissionOrigin(rawUrl) ?? normalizePermissionOrigin(wc.getURL()) ?? ''
          const allowed = Boolean(origin && this.permissionGrants.has(permissionKey(name, origin)))
          this.recordPermission(name, origin, allowed ? 'allowed' : 'blocked')
          this.updateState()
          callback(allowed)
        })
        ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
          const origin = normalizePermissionOrigin(requestingOrigin)
          return Boolean(origin && this.permissionGrants.has(permissionKey(String(permission), origin)))
        })
        this.permissionHandlersAttached = true
      } catch (error) {
        this.pushError(pick(`浏览器权限处理未能启用：${error instanceof Error ? error.message : String(error)}`, `Browser permission handling failed to start: ${error instanceof Error ? error.message : String(error)}`))
      }
    }
    if (!this.requestBoundaryAttached) {
      try {
        const browserSession = view.webContents.session
        browserSession.webRequest.onBeforeRequest((details, callback) => {
        let target: URL
        try {
          target = new URL(details.url)
        } catch {
          callback({})
          return
        }
        if (!['http:', 'https:', 'ws:', 'wss:'].includes(target.protocol)) {
          callback({})
          return
        }
        if (pinnedGuardStatus(browserSession).status !== 'ready') {
          callback({ cancel: true })
          return
        }
        const owner = [...this.tabs.values()].find(
          (t) => t.view.webContents?.id === details.webContentsId
        )
        const requestFrame = details.frame
        const frameUrl = details.resourceType === 'subFrame' ? requestFrame?.parent?.url : requestFrame?.url
        const initiator = frameUrl || (details.resourceType === 'mainFrame' ? owner?.committedUrl || owner?.openerUrl : '') || ''
        const decision = decideRequestBoundary({
          targetHost: target.hostname,
          initiatorUrl: initiator,
          resourceType: details.resourceType,
          requestedByUs:
            details.resourceType === 'mainFrame' && owner?.pendingMainFrameUrl === details.url
        })
        if (decision === 'allow') {
          callback({})
          return
        }
        if (decision === 'block-private') {
          this.recordBlockedRequest(target.hostname, 'private-host', initiator, owner?.sessionId)
          callback({ cancel: true })
          return
        }
        void this.resolvesToPrivateTarget(target.hostname)
          .then((privateTarget) => {
            if (privateTarget) this.recordBlockedRequest(target.hostname, 'dns-rebind', initiator, owner?.sessionId)
            callback(privateTarget ? { cancel: true } : {})
          })
          .catch(() => callback({ cancel: true }))
      })
        this.requestBoundaryAttached = true
      } catch (error) {
        this.pushError(pick(`浏览器网络边界未能启用：${error instanceof Error ? error.message : String(error)}`, `Browser network boundary failed to start: ${error instanceof Error ? error.message : String(error)}`))
      }
    }
    void cdp.attach().catch((error) => {
      const message = error instanceof Error ? error.message : String(error)
      if (!tab.view.webContents || tab.view.webContents.isDestroyed() || /target closed|closed|destroyed/i.test(message)) return
      this.pushError(pick(`浏览器 CDP 启动失败：${message}`, `Browser CDP failed to start: ${message}`))
    })
    this.tabs.set(id, tab)
    view.webContents.once('destroyed', () => {
      if (this.tabs.get(id) === tab) void this.closeTab(id, { anySession: true }).catch((error) => this.pushError(String(error)))
    })
    return tab
  }

  private syncTabNavigation(tab: BrowserTab): void {
    tab.state.url = tab.view.webContents.getURL()
    this.syncTabProgress(tab)
  }

  private syncTabProgress(tab: BrowserTab): void {
    tab.state.canGoBack = tab.view.webContents.canGoBack()
    tab.state.canGoForward = tab.view.webContents.canGoForward()
  }

  private activeTab(): BrowserTab | null {
    return this.activeTabId ? this.tabs.get(this.activeTabId) ?? null : null
  }

  private removeForeignBrowserViews(win: BrowserWindow): void {
    const owned = new Set([...this.tabs.values()].map((tab) => tab.view))
    for (const child of [...win.contentView.children]) {
      if (owned.has(child as WebContentsView)) continue
      const contents = (child as WebContentsView).webContents
      if (!contents || contents.id === win.webContents.id) continue
      // 「控制其他电脑」面板也是挂在主窗口上的原生视图，不是浏览器留下的
      if (contents.session === session.fromPartition(REMOTE_CONTROL_PARTITION)) continue
      win.contentView.removeChildView(child)
    }
  }

  async openFromUser(url?: string, sessionId = 'workspace'): Promise<BrowserState> {
    const key = this.focusSessionId
    const open = async (): Promise<BrowserState> => {
      // 导航本身就可能开始下载，不能等页面打开后才清除上次自动化的归属。
      this.control.clearAgent(key)
      if (this.lastAgentSessionId === key) this.lastAgentSessionId = undefined
      await this.open(url, false)
      this.updateState()
      return this.getState()
    }
    if (this.control.controlled(key)) {
      const resourceIds = new Set([INTERACTIVE_RESOURCE, browserResource(key)])
      const busy = sharedResources.snapshot().some((item) => resourceIds.has(item.resourceId) && (item.owner || item.uncertain) && (item.resourceId !== INTERACTIVE_RESOURCE || Boolean(this.external)))
      if (busy) throw new Error(pick('浏览器操作尚未结束，请稍后重试', 'A browser operation is still running; try again shortly'))
      return open()
    }
    return browserLocks.run({ sessionId: key, owner: `browser-user:${sessionId}`, external: () => Boolean(this.external) }, open)
  }

  async open(url = INITIAL_URL, waitForLoad = true): Promise<BrowserState> {
    const next = safeUrl(url)
    if (!next) throw new Error(pick('只允许打开 http(s) 网页', 'Only http(s) pages can be opened'))
    const sessionId = this.focusSessionId
    const epoch = this.sessionEpoch(sessionId)
    await this.ensureNetworkGuard()
    this.assertSessionEpoch(sessionId, epoch)
    this.activeMode = 'embedded'
    let tab = this.activeTab()
    if (!tab) {
      tab = this.createTab()
      this.activeTabId = tab.id
    }
    const win = this.getWindow()
    if (!win) return this.getState()
    this.removeForeignBrowserViews(win)
    this.showOnlyOwnedView(tab.id)
    if (!win.contentView.children.includes(tab.view)) win.contentView.addChildView(tab.view)
    if (next !== tab.view.webContents.getURL() || tab.state.loadError) {
      tab.state.url = next
      tab.state.title = ''
      tab.state.loading = true
      tab.pendingMainFrameUrl = next
      this.updateState()
      const loading = tab.view.webContents.loadURL(next).catch(() => undefined)
      if (waitForLoad) await loading
    }
    if (tab.view.webContents.isDestroyed()) return this.getState()
    this.syncTabNavigation(tab)
    this.updateState()
    return this.getState()
  }

  private guardNavigation(event: { preventDefault(): void }, rawUrl: string): void {
    if (!safeUrl(rawUrl)) event.preventDefault()
  }

  private async openBackgroundTab(rawUrl: string, openerUrl: string, sessionId: string): Promise<void> {
    const url = safeUrl(rawUrl)
    if (!url) return
    const epoch = this.sessionEpoch(sessionId)
    await this.ensureNetworkGuard()
    this.assertSessionEpoch(sessionId, epoch)
    const tab = this.createTab(sessionId)
    const win = this.getWindow()
    if (win) {
      this.removeForeignBrowserViews(win)
      win.contentView.addChildView(tab.view)
    }
    tab.view.setVisible(false)
    tab.state.url = url
    tab.state.loading = true
    tab.openerUrl = openerUrl
    this.updateState()
    try {
      await tab.view.webContents.loadURL(url)
    } catch {
    }
    if (tab.view.webContents.isDestroyed() || this.tabs.get(tab.id) !== tab) return
    this.syncTabNavigation(tab)
    this.updateState()
  }

  async newTab(rawUrl = INITIAL_URL): Promise<BrowserState> {
    const url = safeUrl(rawUrl)
    if (!url) throw new Error(pick('只允许打开 http(s) 网页', 'Only http(s) pages can be opened'))
    if (this.external && this.activeMode === 'external') {
      const created = await createCdpTab(this.external.port, url)
      if (created?.webSocketDebuggerUrl) await this.attachExternalTarget(created)
      else await this.navigateExternal(url)
      return this.getState()
    }
    const sessionId = this.focusSessionId
    const epoch = this.sessionEpoch(sessionId)
    await this.ensureNetworkGuard()
    this.assertSessionEpoch(sessionId, epoch)
    const tab = this.createTab()
    this.activeTabId = tab.id
    const win = this.getWindow()
    if (win) {
      this.removeForeignBrowserViews(win)
      win.contentView.addChildView(tab.view)
    }
    this.showOnlyOwnedView(tab.id)
    tab.state.url = url
    tab.state.loading = true
    tab.pendingMainFrameUrl = url
    this.updateState()
    await tab.view.webContents.loadURL(url).catch(() => undefined)
    if (tab.view.webContents.isDestroyed()) return this.getState()
    this.syncTabNavigation(tab)
    this.updateState()
    return this.getState()
  }

  async switchTab(id: string): Promise<BrowserState> {
    const externalTargetId = this.externalTargetId(id)
    if (externalTargetId && this.external) {
      const target = (await listTargets(this.external.port)).find(
        (t) => t.id === externalTargetId && !!t.webSocketDebuggerUrl
      )
      if (!target) throw new Error(pick('找不到浏览器标签页', 'Browser tab not found'))
      await this.attachExternalTarget(target)
      this.activeMode = 'external'
      this.hideOwnedViews()
      this.updateState()
      return this.getState()
    }
    const tab = this.tabs.get(id)
    if (!tab || tab.sessionId !== this.focusSessionId) throw new TabNotFoundError()
    this.activeMode = 'embedded'
    this.activeBySession.set(tab.sessionId, id)
    this.showOnlyOwnedView(this.activeTabId)
    this.updateState()
    return this.getState()
  }

  async closeTab(id = this.activeTabId ?? '', options: { silent?: boolean; anySession?: boolean } = {}): Promise<BrowserState> {
    const externalTargetId = this.externalTargetId(id)
    if (externalTargetId && this.external) {
      const ext = this.external
      const targetId = externalTargetId
      await closeCdpTarget(ext.port, targetId)
      if (targetId === ext.targetId) {
        let remaining: CdpTarget | undefined
        try {
          remaining = (await listTargets(ext.port)).find((t) => t.type === 'page' && !!t.webSocketDebuggerUrl)
        } catch {
          remaining = undefined
        }
        if (remaining) await this.attachExternalTarget(remaining)
        else return this.closeExternalChrome()
      } else {
        await this.syncExternalTabs()
      }
      this.updateState()
      return this.getState()
    }
    const tab = this.tabs.get(id)
    if (!tab) return this.getState()
    if (!options.anySession && tab.sessionId !== this.focusSessionId) throw new TabNotFoundError()
    this.detachViewFromAllWindows(tab.view)
    tab.observer.dispose()
    const sameSession = [...this.tabs.values()].filter((candidate) => candidate.sessionId === tab.sessionId)
    const priorIndex = sameSession.indexOf(tab)
    this.tabs.delete(id)
    if (this.activeBySession.get(tab.sessionId) === id) {
      const remaining = sameSession.filter((candidate) => candidate !== tab)
      const next = remaining[Math.min(Math.max(0, priorIndex), remaining.length - 1)]
      this.activeBySession.set(tab.sessionId, next?.id ?? null)
      this.showOnlyOwnedView(this.activeTabId)
    }
    if (!options.silent) this.updateState()
    await tab.cdp.detach().catch(() => undefined)
    const contents = tab.view.webContents
    if (contents && !contents.isDestroyed()) contents.close()
    return this.getState()
  }

  async closeSession(sessionId: string, options: { keepExternal?: boolean } = {}): Promise<BrowserState> {
    this.sessionEpochs.set(sessionId, this.sessionEpoch(sessionId) + 1)
    disposeScriptRuntimes(sessionId)
    const ids = [...this.tabs.values()].filter((tab) => tab.sessionId === sessionId).map((tab) => tab.id)
    for (const id of ids) await this.closeTab(id, { silent: true, anySession: true })
    this.activeBySession.delete(sessionId)
    this.popupNoticeAt.delete(sessionId)
    this.control.forget(sessionId)
    this.lastDownloads.delete(sessionId)
    this.blockedRequests.delete(sessionId)
    if (this.lastAgentSessionId === sessionId) this.lastAgentSessionId = undefined
    if (!options.keepExternal && this.focusSessionId === sessionId) await this.closeExternalChrome()
    this.updateState()
    return this.getState(sessionId)
  }

  async close(): Promise<BrowserState> {
    const ids = [...this.tabs.keys()]
    for (const id of ids) await this.closeTab(id, { silent: true, anySession: true })
    await this.closeExternalChrome()
    this.control.clear()
    this.lastAgentSessionId = undefined
    this.viewVisibleRequested = false
    this.stateFlush.cancel()
    this.updateState()
    return this.getState()
  }

  private showOnlyOwnedView(activeId: string | null): void {
    const shownId = this.viewerSessionId === this.focusSessionId ? activeId : this.activeBySession.get(this.viewerSessionId) ?? null
    for (const tab of this.tabs.values()) {
      const visible = ownedViewVisible(shownId, tab.id, this.viewVisibleRequested)
      if (visible) void this.placeTab(tab)
      tab.view.setVisible(visible)
    }
  }

  private hideOwnedViews(): void {
    for (const tab of this.tabs.values()) {
      tab.view.setVisible(false)
    }
  }

  private detachViewFromAllWindows(view: WebContentsView): void {
    for (const candidate of BrowserWindow.getAllWindows()) {
      if (candidate.isDestroyed()) continue
      if (candidate.contentView.children.includes(view)) candidate.contentView.removeChildView(view)
    }
  }

  async navigate(raw: string): Promise<BrowserActionResult> {
    const url = safeUrl(raw)
    if (!url) return { ok: false, error: pick('只允许打开 http(s) 网页', 'Only http(s) pages can be opened') }
    try {
      const automated = Boolean(this.control.owner(this.focusSessionId))
      if (automated) await this.parts()?.input.showActivity('open')
      if (this.external && this.activeMode === 'external') await this.navigateExternal(url)
      else await this.open(url)
      if (automated) await this.parts()?.input.showActivity('open')
      const failed = this.activeMode === 'embedded' ? this.activeTab()?.state.loadError : undefined
      if (failed) return { ok: false, error: pick(`网页加载失败：${failed.description || failed.code}`, `Page failed to load: ${failed.description || failed.code}`) }
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async back(): Promise<BrowserActionResult> {
    if (this.external && this.activeMode === 'external') return this.externalHistory(-1)
    const tab = this.activeTab()
    if (!tab?.view.webContents.canGoBack()) return { ok: false, error: pick('没有可返回的页面', 'Nothing to go back to') }
    const settled = this.navigationSettled(tab)
    tab.view.webContents.goBack()
    await settled
    return { ok: true }
  }

  async forward(): Promise<BrowserActionResult> {
    if (this.external && this.activeMode === 'external') return this.externalHistory(1)
    const tab = this.activeTab()
    if (!tab?.view.webContents.canGoForward()) return { ok: false, error: pick('没有可前进的页面', 'Nothing to go forward to') }
    const settled = this.navigationSettled(tab)
    tab.view.webContents.goForward()
    await settled
    return { ok: true }
  }

  async reload(): Promise<BrowserActionResult> {
    if (this.external && this.activeMode === 'external') {
      try {
        this.external.registry.clear()
        await this.external.cdp.send('Page.reload', {})
        await this.syncExternalHistory()
        this.updateState()
        return { ok: true }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    const tab = this.activeTab()
    if (!tab) return { ok: false, error: '浏览器尚未打开' }
    tab.registry.clear()
    const settled = this.navigationSettled(tab)
    tab.view.webContents.reload()
    await settled
    return { ok: true }
  }

  async stop(): Promise<BrowserActionResult> {
    if (this.external && this.activeMode === 'external') {
      try {
        await this.external.cdp.send('Page.stopLoading', {})
        return { ok: true }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    const tab = this.activeTab()
    if (tab && !tab.view.webContents.isDestroyed()) tab.view.webContents.stop()
    return { ok: true }
  }

  openExternal(raw?: string): BrowserActionResult {
    const tab = this.activeTab()
    const value = raw && raw.trim() ? raw.trim() : tab?.state.url ?? ''
    const url = safeUrl(value)
    if (!url || url === 'about:blank') return { ok: false, error: pick('没有可打开的外部地址', 'No external address to open') }
    void shell.openExternal(url).catch((error) => {
      this.pushError(pick(`无法用系统浏览器打开：${error instanceof Error ? error.message : String(error)}`, `Cannot open in the system browser: ${error instanceof Error ? error.message : String(error)}`))
    })
    return { ok: true }
  }

  private externalFromUser<T>(work: () => Promise<T>): Promise<T> {
    const desktop = sharedResources.snapshot().find((item) => item.resourceId === INTERACTIVE_RESOURCE)
    if (desktop?.paused || desktop?.uncertain) {
      if (desktop.owner) throw new ResourceBusyError(INTERACTIVE_RESOURCE, desktop.owner)
      return browserLocks.gate(work)
    }
    return browserLocks.run({ sessionId: this.focusSessionId, owner: 'browser-user:external', external: () => true, connecting: true }, () => work())
  }

  private externalBusyMessage(): string {
    return pick('浏览器正在执行其他操作，暂时不能接入或断开本机 Chrome，请稍后再试', 'The browser is busy with another operation; try connecting or disconnecting local Chrome again shortly')
  }

  async openExternalChromeFromUser(rawUrl?: string): Promise<BrowserActionResult> {
    try {
      return await this.externalFromUser(() => this.openExternalChrome(rawUrl))
    } catch (error) {
      if (error instanceof ResourceBusyError) return { ok: false, code: error.code, error: this.externalBusyMessage() }
      throw error
    }
  }

  async closeExternalChromeFromUser(): Promise<BrowserState> {
    try {
      return await this.externalFromUser(() => this.closeExternalChrome())
    } catch (error) {
      if (!(error instanceof ResourceBusyError)) throw error
      this.pushError(this.externalBusyMessage())
      return this.getState()
    }
  }

  async openExternalChrome(rawUrl?: string): Promise<BrowserActionResult> {
    if (this.externalOpening) return this.externalOpening
    const opening = this.openExternalChromeImpl(rawUrl)
    this.externalOpening = opening
    try {
      return await opening
    } finally {
      if (this.externalOpening === opening) this.externalOpening = null
    }
  }

  private async openExternalChromeImpl(rawUrl?: string): Promise<BrowserActionResult> {
    const url = safeUrl(rawUrl ?? this.activeTab()?.state.url ?? INITIAL_URL)
    if (!url) return { ok: false, error: pick('只允许打开 http(s) 网页', 'Only http(s) pages can be opened') }
    if (this.external) {
      this.activeMode = 'external'
      await this.navigateExternal(url)
      return { ok: true }
    }

    await this.profileCleanup
    const port = await pickFreePort()
    const profileDir = defaultProfileDir(YAN_DIR)
    let chrome: ChildProcess | null = null
    let cdp: RawCdp | null = null
    try {
      await mkdir(profileDir, { recursive: true })
      const syncReport = await this.profileSyncReport(profileDir)
      chrome = launchChrome({
        profileDir,
        port,
        url: INITIAL_URL,
        headless: process.env.YAN_CHROME_HEADLESS === '1'
      })
      const launched = chrome
      let failLaunch: (error: Error) => void = () => undefined
      const launchFailure = new Promise<never>((_resolve, reject) => { failLaunch = reject })
      void launchFailure.catch(() => undefined)
      launched.on('error', (error) => {
        if (this.external?.chrome === launched) void this.closeExternalChrome()
        failLaunch(error)
      })
      await Promise.race([waitForCdp(port, 20_000), launchFailure])
      const page = pickPageTarget(await listTargets(port))
      if (!page?.webSocketDebuggerUrl) throw new Error(pick('Chrome 已启动，但没有可调试的页面目标', 'Chrome started, but there is no debuggable page target'))

      cdp = new RawCdp(page.webSocketDebuggerUrl)
      await cdp.attach()
      const registry = new ElementRegistry()
      await this.enableExternalBoundary(cdp)
      await this.setupExternalDownloads(cdp)
      this.external = {
        cdp,
        registry,
        observer: new Observer(cdp, registry),
        input: new InputController(cdp),
        network: new NetworkTracker(cdp),
        chrome,
        port,
        profileDir,
        targetId: page.id,
        url: page.url || url,
        title: page.title || '',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        chromeTabs: [],
        syncReport
      }
      void this.external.network.start()
      this.activeMode = 'external'
      this.hideOwnedViews()
      chrome.once('exit', () => {
        if (this.external?.chrome === chrome) void this.closeExternalChrome()
      })
      await this.navigateExternal(url)
      await this.syncExternalTabs()
      await this.syncExternalHistory()
      this.updateState()
      return { ok: true }
    } catch (error) {
      if (this.external?.cdp === cdp) this.external.observer.dispose()
      if (this.externalBoundaryCdp === cdp) this.externalBoundaryCdp = null
      await cdp?.detach().catch(() => undefined)
      stopChrome(chrome)
      this.external = null
      this.updateState()
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private async setupExternalDownloads(cdp: RawCdp): Promise<void> {
    const directory = app.getPath('downloads')
    try {
      await mkdir(directory, { recursive: true })
      try {
        await cdp.send('Browser.setDownloadBehavior', {
          behavior: 'allow',
          downloadPath: directory,
          eventsEnabled: true
        })
      } catch {
        await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: directory })
      }
    } catch (error) {
      this.pushError(pick(`外部 Chrome 下载监听未能启用：${error instanceof Error ? error.message : String(error)}`, `External Chrome download listener failed to start: ${error instanceof Error ? error.message : String(error)}`))
      return
    }
    cdp.on('Browser.downloadWillBegin', (params) => {
      const guid = String(params.guid ?? '')
      const name = String(params.suggestedFilename ?? '')
      const url = String(params.url ?? '')
      if (guid && name) this.externalDownloads.set(guid, { filename: name, url })
    })
    cdp.on('Browser.downloadProgress', (params) => {
      if (String(params.state ?? '') !== 'completed') return
      const guid = String(params.guid ?? '')
      const begun = this.externalDownloads.get(guid)
      const filename = (begun?.filename ?? `download-${Date.now()}`).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+$/, '') || `download-${Date.now()}`
      this.externalDownloads.delete(guid)
      const size = Number(params.receivedBytes ?? 0)
      this.externalLastDownload = {
        path: join(directory, filename),
        filename,
        size: Number.isFinite(size) && size > 0 ? size : undefined,
        source: begun?.url || undefined
      }
      this.updateState()
    })
  }

  async syncLocalProfile(): Promise<ChromeSyncReport> {
    if (this.external) {
      const embedded = this.activeTab()
      if (!embedded) throw new Error(pick('请先打开内置浏览器页面，再复制 Cookie', 'Open a built-in browser page first, then copy cookies'))
      const fromChrome = this.activeMode === 'external'
      const result = await transferCookies(
        fromChrome ? this.external.cdp : embedded.cdp,
        fromChrome ? embedded.cdp : this.external.cdp
      )
      const report: ChromeSyncReport = {
        found: true, chromeRunning: true, cookiesSynced: result.failed === 0,
        source: fromChrome ? 'Chrome' : pick('内置浏览器', 'Built-in browser'),
        target: fromChrome ? pick('内置浏览器', 'Built-in browser') : 'Chrome',
        copied: [`Cookies: ${result.copied}`],
        failed: result.failed ? [{ item: 'Cookies', reason: pick(`${result.failed} 项未能复制`, `${result.failed} failed to copy`) }] : []
      }
      this.external.syncReport = report
      this.updateState()
      return report
    }
    const profileDir = defaultProfileDir(YAN_DIR)
    await mkdir(profileDir, { recursive: true })
    const report = await syncLocalChromeData(profileDir)
    return report
  }

  async syncPageStorage(): Promise<ChromeSyncReport> {
    if (!this.external) throw new Error(pick('请先接入本机 Chrome', 'Connect local Chrome first'))
    const embedded = this.activeTab()
    if (!embedded) throw new Error(pick('请先打开内置浏览器页面，再复制当前页面存储', 'Open a built-in browser page first, then copy page storage'))
    const externalUrl = safeUrl(this.external.url)
    const embeddedUrl = safeUrl(embedded.state.url)
    if (!externalUrl || !embeddedUrl || externalUrl === 'about:blank' || embeddedUrl === 'about:blank') throw new Error(pick('两个页面都需要先打开 http(s) 网站，才能复制当前页面存储', 'Both pages must have an http(s) site open to copy page storage'))
    if (new URL(externalUrl).origin !== new URL(embeddedUrl).origin) throw new Error(pick('两个页面必须处于同一网站，才能复制当前页面存储', 'Both pages must be on the same site to copy page storage'))
    const from = this.activeMode === 'external' ? this.external.cdp : embedded.cdp
    const to = this.activeMode === 'external' ? embedded.cdp : this.external.cdp
    const results = await Promise.all([transferPageStorage(from, to, 'localStorage'), transferPageStorage(from, to, 'sessionStorage')])
    const report: ChromeSyncReport = { found: true, chromeRunning: true, cookiesSynced: false, source: this.activeMode === 'external' ? pick('Chrome 当前页面', 'Chrome current page') : pick('内置浏览器当前页面', 'Built-in browser current page'), target: this.activeMode === 'external' ? pick('内置浏览器当前页面', 'Built-in browser current page') : pick('Chrome 当前页面', 'Chrome current page'), copied: results.map((r) => `${r.kind}: ${r.copied}`), failed: results.flatMap((r) => r.failed ? [{ item: r.kind, reason: pick(`${r.failed} 项未能复制`, `${r.failed} failed to copy`) }] : []) }
    this.external.syncReport = report
    this.updateState()
    return report
  }

  async closeExternalChrome(): Promise<BrowserState> {
    const ext = this.external
    if (!ext) return this.getState()
    this.external = null
    this.externalDownloads.clear()
    this.externalBoundaryCdp = null
    this.externalPendingUrl = ''
    ext.observer.dispose()
    await ext.cdp.detach().catch(() => undefined)
    stopChrome(ext.chrome)
    this.profileCleanup = clearChromeProfile(ext.chrome, ext.profileDir).then(() => undefined)
    this.activeMode = 'embedded'
    const active = this.activeTab()
    this.showOnlyOwnedView(active?.id ?? null)
    this.control.releaseExternal()
    browserLocks.clearExternalUncertain()
    this.updateState()
    return this.getState()
  }

  private async attachExternalTarget(target: CdpTarget): Promise<void> {
    if (!this.external || !target.webSocketDebuggerUrl) return
    const ext = this.external
    const previousCdp = ext.cdp
    const previousObserver = ext.observer
    const cdp = new RawCdp(target.webSocketDebuggerUrl)
    try {
      await cdp.attach()
      await this.enableExternalBoundary(cdp)
    } catch (error) {
      await cdp.detach().catch(() => undefined)
      throw error
    }
    const registry = new ElementRegistry()
    ext.cdp = cdp
    ext.registry = registry
    ext.observer = new Observer(cdp, registry)
    ext.input = new InputController(cdp)
    ext.network = new NetworkTracker(cdp)
    void ext.network.start()
    previousObserver.dispose()
    ext.targetId = target.id
    ext.url = target.url
    ext.title = target.title
    await previousCdp.detach().catch(() => undefined)
    await this.setupExternalDownloads(cdp)
    await this.syncExternalTabs()
    await this.syncExternalHistory()
    this.updateState()
  }

  private async syncExternalHistory(): Promise<void> {
    const ext = this.external
    if (!ext) return
    try {
      const history = await ext.cdp.send<{ currentIndex: number; entries: unknown[] }>(
        'Page.getNavigationHistory'
      )
      ext.canGoBack = history.currentIndex > 0
      ext.canGoForward = history.currentIndex < history.entries.length - 1
    } catch {
    }
  }

  private async syncExternalTabs(): Promise<void> {
    const ext = this.external
    if (!ext) return
    try {
      ext.chromeTabs = (await listTargets(ext.port))
        .filter((t) => t.type === 'page' && !!t.webSocketDebuggerUrl)
        .map((t) => ({
          id: t.id,
          url: t.url,
          title: t.title,
          loading: false,
          canGoBack: false,
          canGoForward: false
        }))
    } catch {
    }
  }

  private async navigateExternal(url: string): Promise<void> {
    const ext = this.external
    if (!ext) return
    ext.loading = true
    this.externalPendingUrl = url
    this.updateState()
    try {
      await ext.cdp.send('Page.navigate', { url })
      ext.url = url
      await this.syncExternalHistory()
    } finally {
      if (this.external === ext) {
        ext.loading = false
        this.updateState()
      }
    }
  }

  private async enableExternalBoundary(cdp: RawCdp): Promise<void> {
    if (this.externalBoundaryCdp === cdp) return
    const unsubscribe = cdp.on('Fetch.requestPaused', (params) => {
      void this.handleExternalRequest(cdp, params)
    })
    try {
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
      this.externalBoundaryCdp = cdp
    } catch (error) {
      unsubscribe()
      throw new Error(pick(`外部 Chrome 的网络边界未能启用：${error instanceof Error ? error.message : String(error)}`, `External Chrome network boundary failed to start: ${error instanceof Error ? error.message : String(error)}`))
    }
  }

  private async handleExternalRequest(cdp: RawCdp, params: Record<string, unknown>): Promise<void> {
    const requestId = String(params.requestId ?? '')
    if (!requestId) return
    const request = (params.request ?? {}) as { url?: unknown }
    const url = String(request.url ?? '')
    const resourceType = String(params.resourceType ?? '')
    const pageUrl = this.external?.url ?? ''
    const decision = decideExternalRequest({
      url,
      resourceType,
      pageUrl,
      requestedByUs: Boolean(this.externalPendingUrl) && this.externalPendingUrl === url
    })
    let blocked = decision === 'block-private'
    if (decision === 'check-dns') {
      try {
        blocked = await this.privateDns.resolves(new URL(url).hostname)
      } catch {
        blocked = true
      }
    }
    try {
      if (blocked) {
        await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
        try {
          this.recordBlockedRequest(new URL(url).hostname, 'private-host', pageUrl, EXTERNAL_KEY)
        } catch {
        }
        return
      }
      await cdp.send('Fetch.continueRequest', { requestId })
    } catch {
    }
  }

  private async profileSyncReport(profileDir: string): Promise<ChromeSyncReport | undefined> {
    if (existsSync(join(profileDir, 'Local State'))) return undefined
    const approved = await this.approveProfileSync().catch(() => false)
    if (!approved) return undefined
    return syncLocalChromeData(profileDir)
  }

  private async externalHistory(delta: 1 | -1): Promise<BrowserActionResult> {
    const ext = this.external
    if (!ext) return { ok: false, error: pick('外部浏览器未接入', 'External browser is not connected') }
    try {
      const history = await ext.cdp.send<{ currentIndex: number; entries: Array<{ id: number }> }>(
        'Page.getNavigationHistory'
      )
      const index = history.currentIndex + delta
      if (index < 0 || index >= history.entries.length) {
        return { ok: false, error: delta < 0 ? pick('没有可返回的页面', 'Nothing to go back to') : pick('没有可前进的页面', 'Nothing to go forward to') }
      }
      await ext.cdp.send('Page.navigateToHistoryEntry', { entryId: history.entries[index].id })
      await this.syncExternalHistory()
      this.updateState()
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  setViewVisible(visible: boolean): void {
    this.viewVisibleRequested = visible
    if (!visible) {
      this.hideOwnedViews()
      return
    }
    if (this.activeMode !== 'embedded') return
    this.showOnlyOwnedView(this.activeTabId)
  }

  setBounds(bounds: BrowserBounds): void {
    if (this.external && this.activeMode === 'external') return
    const viewerActive = this.activeBySession.get(this.viewerSessionId) ?? null
    const tab = viewerActive ? this.tabs.get(viewerActive) ?? null : null
    if (!tab) return
    const win = this.getWindow()
    const zoom = win && !win.isDestroyed() ? win.webContents.getZoomFactor() || 1 : 1
    if (![bounds.x, bounds.y, bounds.width, bounds.height].every((value) => typeof value === 'number' && Number.isFinite(value))) return
    const clean = {
      x: Math.max(0, Math.round(bounds.x * zoom)),
      y: Math.max(0, Math.round(bounds.y * zoom)),
      width: Math.max(1, Math.round(bounds.width * zoom)),
      height: Math.max(1, Math.round(bounds.height * zoom))
    }
    this.pane = clean
    void this.placeTab(tab)
  }

  private pane: BrowserBounds | null = null

  private placeTab(tab: BrowserTab): Promise<void> {
    const pane = this.pane
    const viewport = tab.state.viewport ?? 'responsive'
    if (!pane || tab.view.webContents.isDestroyed()) return Promise.resolve()
    const fitted = viewportRect(pane, viewport)
    tab.view.setBounds({ x: fitted.x, y: fitted.y, width: fitted.width, height: fitted.height })
    const mobileUa = browserViewportPreset(viewport)?.group === 'mobile'
    const key = `${viewport}:${mobileUa ? 'm' : 'd'}:${fitted.emulated ? `${fitted.emulated.width}x${fitted.emulated.height}@${fitted.scale.toFixed(4)}` : ''}`
    if (tab.emulatedKey === key) return Promise.resolve()
    tab.emulatedKey = key
    const uaChanged = (tab.mobileUa ?? false) !== mobileUa
    tab.mobileUa = mobileUa
    return this.applyViewport(tab, fitted, mobileUa).then(() => {
      if (uaChanged) this.scheduleUaReload(tab)
    })
  }

  private scheduleUaReload(tab: BrowserTab): void {
    clearTimeout(tab.uaReloadTimer)
    tab.uaReloadTimer = setTimeout(() => {
      tab.uaReloadTimer = undefined
      const contents = tab.view.webContents
      if (this.tabs.get(tab.id) !== tab || contents.isDestroyed() || !tab.state.url) return
      if (contents.getUserAgent() === tab.loadedUa) return
      contents.reload()
    }, UA_RELOAD_DELAY_MS)
  }

  private async applyViewport(tab: BrowserTab, fitted: ReturnType<typeof viewportRect>, mobileUa: boolean): Promise<void> {
    const preset = fitted.emulated
    const userAgent = mobileUa ? mobileUserAgent() : desktopUserAgent()
    tab.view.webContents.setUserAgent(userAgent)
    await tab.cdp.send('Emulation.setUserAgentOverride', mobileUa ? { userAgent, platform: 'Android' } : { userAgent }).catch(() => undefined)
    if (!preset) {
      await tab.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined)
      await tab.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => undefined)
      return
    }
    const mobile = mobileUa
    await tab.cdp.send('Emulation.setDeviceMetricsOverride', { width: preset.width, height: preset.height, deviceScaleFactor: mobile ? 2 : 0, mobile, scale: fitted.scale }).catch(() => undefined)
    await tab.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 }).catch(() => undefined)
  }

  async setViewport(value: unknown): Promise<void> {
    const viewport = isBrowserViewport(value) ? value : 'responsive'
    const viewerActive = this.activeBySession.get(this.viewerSessionId) ?? null
    const tab = viewerActive ? this.tabs.get(viewerActive) ?? null : null
    if (!tab || (tab.state.viewport ?? 'responsive') === viewport) return
    tab.state.viewport = viewport
    this.updateState()
    await this.placeTab(tab)
  }

  async snapshot(): Promise<string | null> {
    if (this.external && this.activeMode === 'external') return null
    const viewerActive = this.activeBySession.get(this.viewerSessionId) ?? null
    const tab = viewerActive ? this.tabs.get(viewerActive) ?? null : null
    if (!tab || tab.view.webContents.isDestroyed()) return null
    const image = await tab.view.webContents.capturePage().catch(() => null)
    if (!image || image.isEmpty()) return null
    return `data:image/jpeg;base64,${image.toJPEG(82).toString('base64')}`
  }

  runScript(code: string, signal?: AbortSignal): Promise<ScriptResult> {
    const sessionId = this.focusSessionId
    return runBrowserScript(code, {
      navigate: (url) => this.navigate(url),
      observe: (options) => this.observe(options),
      text: () => this.text(),
      evaluate: (expression) => this.evaluate(expression),
      scope: () => {
        const p = this.parts()
        return p ? `${this.getState().activeTabId ?? ''}:${p.registry.generationKey()}` : ''
      },
      click: (ref, options) => this.click(ref, options),
      type: (ref, text, options) => this.type(ref, text, options),
      select: (ref, value, options) => this.select(ref, value, options),
      press: (key, options) => this.press(key, options),
      scroll: (deltaX, deltaY) => this.scroll(deltaX, deltaY),
      back: () => this.back(),
      forward: () => this.forward(),
      reload: () => this.reload(),
      state: () => {
        const state = this.getState()
        return { url: state.url, title: state.title, activeTabId: state.activeTabId, tabs: state.tabs?.map(({ favicon: _favicon, ...tab }) => tab) }
      },
      newTab: (url) => this.newTab(url),
      switchTab: (id) => this.switchTab(id),
      closeTab: (id) => this.closeTab(id)
    }, {
      signal,
      persistKey: sessionId,
      withSession: (work) => this.sessionScope.run(sessionId, work),
      beforeAction: () => {
        if (this.control.controlled(sessionId)) throw new ScriptError('USER_CONTROL_ACTIVE', 'USER_CONTROL_ACTIVE: 浏览器当前由用户接管，请等待用户交还 Agent 控制。')
      }
    })
  }

  async guide(): Promise<string> {
    return SCRIPT_GUIDE
  }

  async dispose(): Promise<void> {
    disposeScriptRuntimes()
    try {
      await this.close()
      await this.profileCleanup
      await clearChromeProfile(null, defaultProfileDir(YAN_DIR))
    } finally {
      await closeAllLocalFileServers()
    }
  }

  private openParts(): TargetParts {
    const p = this.parts()
    if (!p) throw new Error('浏览器尚未打开')
    return p
  }

  async observe(options: BrowserObserveOptions = {}): Promise<BrowserObservation> {
    const p = this.openParts()
    const scope = options.scope ? p.registry.resolve(options.scope) : undefined
    if (!this.control.controlled(this.focusSessionId)) await p.input.showActivity('read')
    return this.observeTarget(p, { all: options.all === true, waitText: options.waitText, ...(scope ? { scope: { backendNodeId: scope.backendNodeId, sessionId: scope.sessionId } } : {}) })
  }

  async evaluate(expression: string): Promise<unknown> {
    const p = this.openParts()
    if (!this.control.controlled(this.focusSessionId)) await p.input.showActivity('read')
    await this.readyTarget(p)
    const reply = await p.cdp.send<{ result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>('Runtime.evaluate', {
      expression: localEvaluateExpression(expression),
      returnByValue: true,
      awaitPromise: true
    })
    if (reply.exceptionDetails) {
      const detail = reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text ?? 'error'
      throw new ScriptError('EVALUATE_FAILED', `EVALUATE_FAILED: ${detail.slice(0, 2000)}`)
    }
    const outcome = reply.result?.value as { denied?: unknown; url?: unknown; value?: unknown } | undefined
    if (!outcome || typeof outcome !== 'object') throw new ScriptError('EVALUATE_FAILED', 'EVALUATE_FAILED: 页面没有返回结果')
    if (outcome.denied !== false) throw new ScriptError('EVALUATE_NOT_LOCAL', `EVALUATE_NOT_LOCAL: page.evaluate 只能在本机地址的页面里用，当前是 ${typeof outcome.url === 'string' ? outcome.url.slice(0, 300) : '未知页面'}`)
    const size = JSON.stringify(outcome.value ?? null)?.length ?? 0
    if (size > EVALUATE_RESULT_MAX_CHARS) throw new ScriptError('EVALUATE_RESULT_TOO_LARGE', `EVALUATE_RESULT_TOO_LARGE: 返回值约 ${size} 字符，超过 ${EVALUATE_RESULT_MAX_CHARS}；在页面里先筛选或分段返回`)
    return outcome.value ?? null
  }

  async text(): Promise<{ text: string; url: string; title: string }> {
    const p = this.openParts()
    if (!this.control.controlled(this.focusSessionId)) await p.input.showActivity('read')
    await this.readyTarget(p)
    return p.observer.readText()
  }

  private async readyTarget(p: TargetParts): Promise<{ tab?: BrowserTab; external: ExternalTarget | null }> {
    const tab = [...this.tabs.values()].find((candidate) => candidate.cdp === p.cdp)
    const external = this.external?.observer === p.observer ? this.external : null
    if (!tab && !external) throw new Error('浏览器目标已失效，请重新 observe')
    await p.cdp.attach()
    if (tab && !external) await this.layoutHiddenTab(tab)
    return { tab, external }
  }

  private async observeTarget(p: TargetParts, options: CaptureOptions = {}): Promise<BrowserObservation> {
    const { tab, external } = await this.readyTarget(p)
    if (external) {
      const observation = await p.observer.capture(external.url, external.title, options)
      if (this.external?.observer === p.observer) {
        external.url = observation.url
        external.title = observation.title
        await this.syncExternalHistory()
        await this.syncExternalTabs()
        this.updateState()
      }
      return observation
    }
    return p.observer.capture(tab!.state.url, tab!.state.title, options)
  }

  private async layoutHiddenTab(tab: BrowserTab, repaint = false): Promise<void> {
    const win = this.getWindow()
    const contents = tab.view.webContents
    if (!win || win.isDestroyed() || contents.isDestroyed() || tab.view.getVisible()) return
    const viewport = async (): Promise<[number, number]> => {
      const size = await contents.executeJavaScript('[innerWidth, innerHeight]', true).catch(() => [0, 0])
      return Array.isArray(size) ? [Number(size[0]) || 0, Number(size[1]) || 0] : [0, 0]
    }
    const [width, height] = await viewport()
    const sized = width >= HIDDEN_LAYOUT_MIN_WIDTH && height >= HIDDEN_LAYOUT_MIN_HEIGHT
    if (sized && !repaint) return
    const target = sized ? tab.view.getBounds() : HIDDEN_LAYOUT_SIZE
    const parking = new View()
    parking.setBounds({ x: 0, y: 0, width: 1, height: 1 })
    win.contentView.addChildView(parking)
    try {
      parking.addChildView(tab.view)
      tab.view.setBounds({ x: 0, y: 0, width: target.width, height: target.height })
      tab.view.setVisible(true)
      const deadline = Date.now() + HIDDEN_LAYOUT_TIMEOUT_MS
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25))
        if ((await viewport())[0] >= HIDDEN_LAYOUT_MIN_WIDTH) break
      }
      await Promise.race([
        contents.executeJavaScript(HIDDEN_PAINT_SCRIPT, true).catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, HIDDEN_PAINT_TIMEOUT_MS))
      ])
    } finally {
      if (!win.isDestroyed()) {
        tab.view.setVisible(false)
        if (this.tabs.get(tab.id) === tab) win.contentView.addChildView(tab.view)
        else parking.removeChildView(tab.view)
        win.contentView.removeChildView(parking)
        if (this.activeTabId === tab.id && this.viewVisibleRequested && this.activeMode === 'embedded') this.showOnlyOwnedView(tab.id)
      }
    }
  }

  async network(): Promise<BrowserNetworkSnapshot> {
    const p = this.parts()
    if (!p) throw new Error('浏览器尚未打开')
    await p.network.start()
    return p.network.snapshot()
  }

  async click(ref: string, options: BrowserActionOptions = {}): Promise<BrowserActionOutcome> {
    return this.act(async (p) => {
      await p.input.click(p.registry.resolve(ref))
      return {}
    }, options)
  }

  async type(ref: string, text: string, options: BrowserActionOptions = {}): Promise<BrowserActionOutcome> {
    return this.act(async (p) => {
      const typed = await p.input.type(p.registry.resolve(ref), text)
      return { receipt: { value: typed.value, ...(typed.picker ? { picker: typed.picker } : {}) } }
    }, options)
  }

  async press(key: string, options: BrowserActionOptions = {}): Promise<BrowserActionOutcome> {
    return this.act(async (p) => {
      await p.input.press(key)
      return {}
    }, options)
  }

  async select(ref: string, value: string, options: BrowserActionOptions = {}): Promise<BrowserActionOutcome & { chosen?: SelectOutcome }> {
    return this.act(async (p) => ({ chosen: await p.input.select(p.registry.resolve(ref), value) }), options)
  }

  async scroll(deltaX: number, deltaY: number): Promise<BrowserActionOutcome> {
    return this.act(async (p) => {
      const position = await p.input.scroll(deltaX, deltaY)
      return position ? { receipt: { scroll: position } } : {}
    })
  }

  private async act(
    work: (p: TargetParts) => Promise<{ receipt?: BrowserActionReceipt; chosen?: SelectOutcome }>,
    options: BrowserActionOptions = {}
  ): Promise<BrowserActionOutcome & { chosen?: SelectOutcome }> {
    const p = this.parts()
    if (!p) return { ok: false, error: '浏览器尚未打开' }
    const sessionId = this.focusSessionId
    if (this.control.controlled(sessionId)) return { ok: false, code: 'USER_CONTROL_ACTIVE', error: '浏览器当前由用户接管，请先由用户完成敏感操作并恢复 Agent 控制。' }
    const tab = [...this.tabs.values()].find((candidate) => candidate.cdp === p.cdp)
    const tabsBefore = new Set(this.tabs.keys())
    const startedAt = Date.now()
    if (tab) {
      tab.dialogs = []
      tab.dialogPolicy = options
      tab.acting = true
    }
    try {
      const { receipt: workReceipt, chosen } = await work(p)
      await this.waitForPage()
      const observation = await this.observeTarget(p)
      const receipt: BrowserActionReceipt = { ...workReceipt }
      if (tab?.dialogs.length) receipt.dialogs = [...tab.dialogs]
      const opened = [...this.tabs.values()].filter((candidate) => candidate.sessionId === sessionId && !tabsBefore.has(candidate.id))
      if (opened.length) receipt.openedTabs = opened.map((candidate) => ({ id: candidate.id, url: candidate.state.url }))
      const downloadStarted = this.control.downloadSince(sessionId, startedAt)
      if (downloadStarted) receipt.downloadStarted = downloadStarted
      return { ok: true, ...(chosen ? { chosen } : {}), observation, receipt }
    } catch (error) {
      return this.actionError(error)
    } finally {
      if (tab) {
        tab.dialogPolicy = undefined
        tab.acting = false
      }
    }
  }

  private answerDialog(tab: BrowserTab, params: Record<string, unknown>): void {
    if (!tab.acting && tab.view.getVisible()) return
    const type = String(params.type ?? 'alert')
    const policy = tab.dialogPolicy
    const accepted = type === 'alert' || type === 'beforeunload' || policy?.dialog === 'accept'
    tab.dialogs.push({ type, message: String(params.message ?? '').slice(0, 300), accepted })
    if (tab.dialogs.length > 10) tab.dialogs.shift()
    void tab.cdp.send('Page.handleJavaScriptDialog', { accept: accepted }).catch(() => undefined)
  }

  private navigationSettled(tab: BrowserTab, timeoutMs = 10_000): Promise<void> {
    const contents = tab.view.webContents
    return new Promise((resolve) => {
      const events = ['did-stop-loading', 'did-navigate-in-page', 'did-fail-load', 'destroyed'] as const
      const done = (): void => {
        clearTimeout(timer)
        for (const name of events) contents.removeListener(name as 'destroyed', done)
        resolve()
      }
      const timer = setTimeout(done, timeoutMs)
      for (const name of events) contents.once(name as 'destroyed', done)
    })
  }

  requestUserControl(request: { reason?: string; sessionId?: string } = {}): BrowserState {
    void this.parts()?.input.hideActivity()
    this.control.request(this.focusSessionId, { ...request, external: this.activeMode === 'external' && Boolean(this.external) })
    this.updateState()
    return this.getState()
  }

  releaseUserControlFor(sessionId: string): void {
    if (this.control.releaseFor(sessionId)) this.updateState()
  }

  async screenshot(): Promise<{ mimeType: string; data: Buffer }> {
    const p = this.parts()
    if (!p) throw new Error('浏览器尚未打开')
    const tab = [...this.tabs.values()].find((candidate) => candidate.cdp === p.cdp)
    if (tab) await this.layoutHiddenTab(tab, true)
    return { mimeType: 'image/png', data: await p.cdp.screenshot() }
  }

  setUserControl(value: boolean): BrowserState {
    if (value) {
      void this.parts()?.input.hideActivity()
      this.control.request(this.focusSessionId, { sessionId: this.focusSessionId, external: this.activeMode === 'external' && Boolean(this.external) })
    } else {
      this.control.releaseVisible(this.focusSessionId)
    }
    this.updateState()
    return this.getState()
  }

  setPermission(permission: string, origin: string, allowed: boolean): BrowserActionResult {
    const name = typeof permission === 'string' ? permission.trim() : ''
    const normalizedOrigin = normalizePermissionOrigin(origin)
    if (!name) return { ok: false, error: pick('权限名称不能为空', 'Permission name cannot be empty') }
    if (!normalizedOrigin) return { ok: false, error: pick('权限只接受 http/https origin', 'Permissions only accept http/https origins') }
    const key = permissionKey(name, normalizedOrigin)
    if (allowed) this.permissionGrants.add(key)
    else this.permissionGrants.delete(key)
    this.recordPermission(name, normalizedOrigin, allowed ? 'allowed' : 'blocked')
    this.updateState()
    return { ok: true }
  }

  private recordPermission(permission: string, origin: string, status: BrowserPermissionRecord['status']): void {
    const at = Date.now()
    const index = this.permissionLog.findIndex((item) => item.permission === permission && item.origin === origin)
    const next = { permission, origin, status, at }
    if (index >= 0) this.permissionLog[index] = next
    else this.permissionLog.push(next)
    if (this.permissionLog.length > 40) this.permissionLog.splice(0, this.permissionLog.length - 40)
  }

  private recordBlockedRequest(
    rawHost: string,
    reason: BrowserBlockedRequest['reason'],
    fromUrl: string,
    sessionId: string = UNATTRIBUTED
  ): void {
    const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
    if (!host) return
    let from = ''
    try {
      from = new URL(fromUrl).hostname
    } catch {
      from = ''
    }
    const list = this.blockedRequests.get(sessionId) ?? []
    this.blockedRequests.set(sessionId, list)
    const index = list.findIndex((item) => item.host === host && item.reason === reason)
    if (index >= 0) {
      const previous = list[index]
      list[index] = { ...previous, from, at: Date.now(), count: previous.count + 1 }
    } else {
      list.push({ host, reason, from, at: Date.now(), count: 1 })
    }
    if (list.length > 20) {
      list.splice(0, list.length - 20)
    }
    this.stateFlush.schedule()
  }

  private blockedRequestsFor(sessionId: string, external: boolean): BrowserBlockedRequest[] {
    const keys = [sessionId, UNATTRIBUTED, ...(external ? [EXTERNAL_KEY] : [])]
    const merged = keys.flatMap((key) => this.blockedRequests.get(key) ?? [])
    return merged.length > 20 ? merged.sort((a, b) => a.at - b.at).slice(-20) : merged
  }

  private resolvesToPrivateTarget(hostname: string): Promise<boolean> {
    return this.privateDns.resolves(hostname)
  }

  private actionError(error: unknown): BrowserActionResult {
    const message = error instanceof Error ? error.message : String(error)
    if (/detached|Could not find node|No node with given id|Cannot find context/i.test(message)) {
      return { ok: false, code: 'STALE_ELEMENT', error: `元素引用已失效，请重新调用 yan browser observe。（${message}）` }
    }
    if (error && typeof error === 'object' && 'code' in error) {
      const typed = error as { code: string; message: string }
      return { ok: false, code: typed.code, error: typed.message }
    }
    return { ok: false, error: message }
  }

  private async waitForPage(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 120))
  }

  private async handleDownload(item: Electron.DownloadItem, sessionId?: string, owner?: string): Promise<void> {
    const directory = app.getPath('downloads')
    const filename = item.getFilename().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || `download-${Date.now()}`
    const path = join(directory, `${randomUUID()}-${filename}`)
    const origin = item.getURL()
    mkdirSync(directory, { recursive: true })
    item.setSavePath(path)
    this.downloadsInProgress.set(item, { filename, ...(sessionId ? { sessionId } : {}) })
    item.once('done', () => this.downloadsInProgress.delete(item))
    let asked = false
    const confirmIfLarge = (bytes: number): void => {
      if (asked || bytes <= DOWNLOAD_CONFIRM_BYTES) return
      asked = true
      item.pause()
      void this.approveLargeDownload({ filename, bytes: Math.max(item.getTotalBytes(), bytes), source: origin })
        .catch(() => false)
        .then((allowed) => {
          if (item.getState() !== 'progressing') return
          if (allowed) {
            item.resume()
            return
          }
          item.cancel()
          this.pushError(pick(`已取消下载 ${filename}：文件超过 ${DOWNLOAD_CONFIRM_BYTES / 1024 / 1024} MB，没有得到确认`, `Download of ${filename} canceled: file exceeds ${DOWNLOAD_CONFIRM_BYTES / 1024 / 1024} MB and was not confirmed`))
        })
    }
    confirmIfLarge(item.getTotalBytes())
    item.on('updated', () => confirmIfLarge(item.getReceivedBytes()))
    item.once('done', (_event, state) => {
      if (state !== 'completed') return
      const download = { path, filename, size: item.getReceivedBytes(), source: origin }
      this.lastDownloads.set(sessionId ?? this.viewerSessionId, download)
      if (owner) {
        this.ownedDownloads.delete(owner)
        this.ownedDownloads.set(owner, download)
        while (this.ownedDownloads.size > 50) this.ownedDownloads.delete(this.ownedDownloads.keys().next().value!)
      }
      this.updateState()
    })
  }

  private pushError(detail: string): void {
    this.push({ ch: 'notify', payload: { id: `browser-${Date.now()}`, method: 'notify', notifyType: 'error', message: detail } })
  }
}
