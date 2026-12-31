import { pick } from '../../shared/ui-lang'
import type { BrowserController } from '../browser'
import type { IpcRegistrar } from './registrar'
import type { PreviewSiteGate } from '../preview-site-gate'
import { fetchRemoteImage } from '../remote-image'
import { listLocalServers } from '../browser/local-servers'
import type { LocalServerControl } from '../browser/local-server-owner'
import { shell } from 'electron'
import { userBrowser } from '../user-browser/service'
import { BRIDGE_REVISION } from '../user-browser/bridge-server'

const CLOSED_STATE = { open: false, url: '', title: '', loading: false, canGoBack: false, canGoForward: false }
const notReady = () => ({ ok: false, error: pick('浏览器未初始化', 'Browser is not initialized') })

export function registerBrowserIpc(
  ipc: IpcRegistrar,
  browserOf: () => BrowserController | null,
  siteGate?: PreviewSiteGate,
  answerSiteAsk?: (id: string, allowed: boolean) => void,
  serverControl?: LocalServerControl
): void {
  const { rawHandle } = ipc
  const scoped = (sessionId?: string) => browserOf()?.userSession(typeof sessionId === 'string' ? sessionId : undefined) ?? null
  rawHandle('yan:browser:activateSession', (_e, sessionId?: string) =>
    browserOf()?.activateSession(typeof sessionId === 'string' && sessionId ? sessionId : 'workspace') ?? CLOSED_STATE
  )
  rawHandle('yan:browser:userBrowserStatus', () => {
    const status = userBrowser.status()
    return {
      running: status.running,
      connections: status.connections.map((info) => ({ browser: info.browser, browserVersion: info.browserVersion, extensionVersion: info.extensionVersion, trustedInput: info.debugger && info.browser !== 'firefox', stale: info.revision < BRIDGE_REVISION }))
    }
  })
  rawHandle('yan:browser:showUserBrowserExtension', async () => {
    const dir = userBrowser.extensionDir()
    if (!dir) throw new Error(pick('扩展目录还没准备好', 'The extension folder is not ready yet'))
    const error = await shell.openPath(dir)
    if (error) throw new Error(error)
  })
  rawHandle('yan:browser:getState', (_e, sessionId?: string) => {
    const browser = browserOf()
    return browser ? browser.getState(typeof sessionId === 'string' && sessionId ? sessionId : undefined) : CLOSED_STATE
  })
  rawHandle('yan:browser:open', async (_e, url?: string, sessionId?: string) => {
    const session = scoped(sessionId)
    if (!session) return CLOSED_STATE
    try {
      return await session.openFromUser(url, sessionId)
    } catch (error) {
      if ((error as { code?: string }).code === 'USER_CONTROL_ACTIVE') return session.getState()
      throw error
    }
  })
  rawHandle('yan:browser:observe', async () => browserOf()?.observe() ?? {
    generationId: '', url: '', title: '', text: '', elements: [], accessibilityNodeCount: 0
  })
  rawHandle('yan:browser:network', async () => browserOf()?.network() ?? { capturedAt: Date.now(), entries: [], limit: 80 })
  rawHandle('yan:browser:newTab', async (_e, url?: string, sessionId?: string) => scoped(sessionId)?.newTab(url))
  rawHandle('yan:browser:switchTab', async (_e, id: string, sessionId?: string) => scoped(sessionId)?.switchTab(id))
  rawHandle('yan:browser:closeTab', async (_e, id?: string, sessionId?: string) => scoped(sessionId)?.closeTab(id))
  rawHandle('yan:browser:close', async (_e, sessionId?: string) => {
    const browser = browserOf()
    return typeof sessionId === 'string' && sessionId ? browser?.closeSession(sessionId) : browser?.close()
  })
  rawHandle('yan:browser:navigate', async (_e, url: string, sessionId?: string) => scoped(sessionId)?.navigate(url) ?? notReady())
  rawHandle('yan:browser:siteAccess', async (_e, sessionId: unknown, url: unknown) => {
    const decision = siteGate ? siteGate.peek(typeof sessionId === 'string' ? sessionId : '', String(url ?? '')) : 'allow'
    return { decision: decision === 'ask' ? 'allow' : decision }
  })
  rawHandle('yan:browser:remoteImage', async (_e, sessionId: unknown, url: unknown, prompt: unknown) => {
    await siteGate?.ready()
    return fetchRemoteImage({ gate: siteGate ?? null }, typeof sessionId === 'string' ? sessionId : '', url, prompt === true)
  })
  const loadedGate = async (): Promise<PreviewSiteGate | undefined> => {
    await siteGate?.ready()
    return siteGate
  }
  rawHandle('yan:browser:allowedSites', async () => (await loadedGate())?.sites() ?? [])
  rawHandle('yan:browser:addAllowedSite', async (_e, value: unknown) =>
    (await loadedGate())?.addSite(String(value ?? '')) ?? { result: 'unavailable', list: [] }
  )
  rawHandle('yan:browser:removeAllowedSite', async (_e, value: unknown) =>
    (await loadedGate())?.removeSite(String(value ?? '')) ?? { removed: false, list: [] }
  )
  rawHandle('yan:browser:clearAllowedSites', async () => (await loadedGate())?.clearSites() ?? [])
  rawHandle('yan:browser:siteAskAnswer', (_e, id: unknown, allowed: unknown) => {
    if (typeof id === 'string') answerSiteAsk?.(id, allowed === true)
  })
  rawHandle('yan:browser:back', (_e, sessionId?: string) => scoped(sessionId)?.back() ?? notReady())
  rawHandle('yan:browser:forward', (_e, sessionId?: string) => scoped(sessionId)?.forward() ?? notReady())
  rawHandle('yan:browser:reload', (_e, sessionId?: string) => scoped(sessionId)?.reload() ?? notReady())
  rawHandle('yan:browser:stop', (_e, sessionId?: string) => scoped(sessionId)?.stop() ?? notReady())
  rawHandle('yan:browser:releaseUserControl', (_e, sessionId?: string) => scoped(sessionId)?.setUserControl(false) ?? CLOSED_STATE)
  rawHandle('yan:browser:openExternal', (_e, url?: string) => browserOf()?.openExternal(url) ?? notReady())
  rawHandle('yan:browser:openExternalChrome', (_e, url?: string) => browserOf()?.openExternalChromeFromUser(url) ?? notReady())
  rawHandle('yan:browser:closeExternalChrome', () => browserOf()?.closeExternalChromeFromUser())
  rawHandle('yan:browser:clearData', () => browserOf()?.clearData() ?? Promise.reject(new Error(notReady().error)))
  rawHandle('yan:browser:loginImportSources', () => browserOf()?.loginImportSources() ?? { firefox: [] })
  rawHandle('yan:browser:importFirefoxLogin', (_event, profileId?: unknown) =>
    browserOf()?.importFirefoxLogin(typeof profileId === 'string' ? profileId : undefined) ?? Promise.reject(new Error(notReady().error))
  )
  rawHandle('yan:browser:startLoginImport', () => browserOf()?.startLoginImport() ?? Promise.reject(new Error('浏览器未初始化')))
  rawHandle('yan:browser:showLoginImportExtension', () => browserOf()?.showLoginImportExtension() ?? Promise.reject(new Error(pick('浏览器未初始化', 'Browser is not initialized'))))
  rawHandle('yan:browser:loginImportStatus', (_event, id: string) => browserOf()?.loginImportStatus(id) ?? { id, phase: 'cancelled' })
  rawHandle('yan:browser:cancelLoginImport', (_event, id: string) => browserOf()?.cancelLoginImport(id) ?? { id, phase: 'cancelled' })
  rawHandle('yan:browser:setPermission', (_e, permission: string, origin: string, allowed: boolean) =>
    browserOf()?.setPermission(String(permission ?? ''), String(origin ?? ''), Boolean(allowed)) ?? notReady()
  )
  rawHandle('yan:browser:localServers', async () => ({ servers: await listLocalServers() }))
  rawHandle('yan:browser:stopLocalServer', async (_e, port: unknown) =>
    typeof port === 'number' && Number.isInteger(port) && serverControl ? serverControl.stop(port) : { ok: false, code: 'failed' }
  )
  const surfaceId = (sessionId: unknown): string | undefined => (typeof sessionId === 'string' && sessionId ? sessionId : undefined)
  rawHandle('yan:browser:setBounds', (_e, bounds: { x: number; y: number; width: number; height: number }, sessionId?: unknown) => {
    browserOf()?.setBounds(bounds, surfaceId(sessionId))
  })
  rawHandle('yan:browser:setVisible', (_e, visible: unknown, sessionId?: unknown) => {
    browserOf()?.setViewVisible(visible !== false, surfaceId(sessionId))
  })
  rawHandle('yan:browser:snapshot', (_e, sessionId?: unknown) => browserOf()?.snapshot(surfaceId(sessionId)) ?? null)
  rawHandle('yan:browser:setViewport', (_e, viewport: unknown, sessionId?: unknown) => browserOf()?.setViewport(viewport, surfaceId(sessionId)))
}
