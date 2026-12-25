import { cp, mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BRIDGE_REVISION, BrowserBridgeServer, type BridgeConnection, type BridgeConnectionInfo } from './bridge-server'
import { installBridgeHost, type BridgeBrowser } from './native-host'
import { UserBrowserError, UserBrowserSession, browserLabel } from './session-host'

export interface UserBrowserStartOptions {
  dataDir: string
  hostSource: string
  extensionSource: string
  execPath: string
  register: boolean
}

export type UserBrowserDiagnosticCode =
  | 'READY'
  | 'EXTENSION_NOT_INSTALLED'
  | 'EXTENSION_AWAY'
  | 'EXTENSION_OUTDATED'

export interface UserBrowserStatus {
  running: boolean
  extensionDir: string
  connections: BridgeConnectionInfo[]
  diagnosticCode: UserBrowserDiagnosticCode
  diagnosticHint: string
}

const BROWSERS = new Set<BridgeBrowser>(['chrome', 'edge', 'firefox'])

const MIN_BRIDGE_REVISION = 3

export async function sameExtensionFiles(source: string, target: string): Promise<boolean> {
  try {
    for (const name of await readdir(source)) {
      const [a, b] = await Promise.all([readFile(join(source, name)), readFile(join(target, name))])
      if (!a.equals(b)) return false
    }
    return true
  } catch {
    return false
  }
}

export class UserBrowserService {
  readonly server = new BrowserBridgeServer()
  private readonly sessions = new Map<string, UserBrowserSession>()
  private running = false
  private everConnected = false
  private extensionTarget = ''
  private readonly reloadRequested = new Set<string>()

  constructor() {
    this.server.on('connection', (connection) => {
      this.everConnected = true
      const info = connection.info
      if (info.revision >= 2 && info.revision < BRIDGE_REVISION && info.browser !== 'firefox') {
        const key = `${info.browser}\u0000${info.extensionId}\u0000${info.instanceId}`
        if (!this.reloadRequested.has(key)) {
          this.reloadRequested.add(key)
          void connection.call('runtime.reload', {}, 5_000).catch(() => undefined)
          return
        }
      }
      if (info.revision < MIN_BRIDGE_REVISION) return
      this.rebind(connection)
    })
    this.server.on('tabRemoved', (connection, tabId) => {
      for (const session of this.sessions.values()) if (session.info.id === connection.info.id) session.tabRemoved(tabId)
    })
  }

  async start(options: UserBrowserStartOptions): Promise<void> {
    if (this.running) return
    this.extensionTarget = join(options.dataDir, 'browser-cookie-bridge')
    if (!(await sameExtensionFiles(options.extensionSource, this.extensionTarget))) {
      await cp(options.extensionSource, this.extensionTarget, { recursive: true, force: true })
    }
    const dir = join(options.dataDir, 'browser-bridge')
    await mkdir(dir, { recursive: true })
    await installBridgeHost({ dir, hostSource: options.hostSource, execPath: options.execPath, register: options.register })
    await this.server.start(dir)
    this.running = true
  }

  async stop(): Promise<void> {
    this.running = false
    this.sessions.clear()
    await this.server.stop()
  }

  status(): UserBrowserStatus {
    const connections = this.server.connections().map((connection) => connection.info)
    const diag = diagnoseUserBrowserConnections(connections, {
      everConnected: this.everConnected,
      extensionDir: this.extensionTarget,
      minRevision: MIN_BRIDGE_REVISION
    })
    return { running: this.running, extensionDir: this.extensionTarget, connections, ...diag }
  }

  extensionDir(): string {
    return this.extensionTarget
  }

  private rebind(connection: BridgeConnection): void {
    if (!connection.info.instanceId) return
    for (const session of this.sessions.values()) {
      if (session.connected) continue
      if (
        session.info.browser !== connection.info.browser
        || session.info.extensionId !== connection.info.extensionId
        || !session.info.instanceId
        || session.info.instanceId !== connection.info.instanceId
      ) continue
      session.rebind(connection)
      void session.pruneClosedTabs()
    }
  }

  pick(browser?: string): BridgeConnection {
    const connections = this.server.connections()
    const wanted = browser?.trim().toLowerCase()
    if (wanted && !BROWSERS.has(wanted as BridgeBrowser)) throw new UserBrowserError('invalid_browser', `--browser 只接受 chrome、edge 或 firefox，收到 ${browser}`)
    if (!connections.length) {
      const diag = diagnoseUserBrowserConnections([], {
        everConnected: this.everConnected,
        extensionDir: this.extensionTarget,
        minRevision: MIN_BRIDGE_REVISION
      })
      throw new UserBrowserError('user_browser_not_connected', `[${diag.diagnosticCode}] ${diag.diagnosticHint}`)
    }
    const candidates = wanted ? connections.filter((connection) => connection.info.browser === wanted) : connections
    if (!candidates.length) {
      throw new UserBrowserError('user_browser_not_found', `没有连上的 ${wanted}；当前连着：${connections.map((connection) => browserLabel(connection.info)).join('、')}`)
    }
    const kinds = new Set(candidates.map((connection) => connection.info.browser))
    if (kinds.size > 1) {
      throw new UserBrowserError('user_browser_ambiguous', `连着多个浏览器（${candidates.map((connection) => browserLabel(connection.info)).join('、')}），用 --browser chrome|edge|firefox 指定`)
    }
    return candidates.reduce((latest, connection) => (connection.info.connectedAt > latest.info.connectedAt ? connection : latest))
  }

  attach(sessionId: string, connection: BridgeConnection): UserBrowserSession {
    const previous = this.sessions.get(sessionId)
    if (previous && previous.info.id === connection.info.id) return previous
    if (previous) void previous.release()
    const session = new UserBrowserSession(sessionId, connection)
    this.sessions.set(sessionId, session)
    return session
  }

  async detach(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId)
    if (!session) return false
    this.sessions.delete(sessionId)
    await session.release()
    return true
  }

  hostFor(sessionId: string): UserBrowserSession | undefined {
    return this.sessions.get(sessionId)
  }
}

export function diagnoseUserBrowserConnections(
  connections: readonly Pick<BridgeConnectionInfo, 'revision' | 'browser'>[],
  options: { everConnected: boolean; extensionDir: string; minRevision?: number }
): { diagnosticCode: UserBrowserDiagnosticCode; diagnosticHint: string } {
  const minRev = options.minRevision ?? MIN_BRIDGE_REVISION
  if (connections.length > 0) {
    const ready = connections.some((c) => c.revision >= minRev)
    if (ready) {
      return { diagnosticCode: 'READY', diagnosticHint: '用户浏览器扩展已就绪。' }
    }
    return {
      diagnosticCode: 'EXTENSION_OUTDATED',
      diagnosticHint: `检测到旧版「砚 · 浏览器连接」扩展（需要修订 ${minRev}+）。请在扩展管理页点击一次重新加载，或从 ${options.extensionDir} 重新加载后再重试。`
    }
  }
  if (options.everConnected) {
    return {
      diagnosticCode: 'EXTENSION_AWAY',
      diagnosticHint: '此前已连上「砚 · 浏览器连接」扩展，但当前浏览器可能已关闭或休眠。请重新打开浏览器（或在扩展页点一次刷新）后再 connect-user。'
    }
  }
  return {
    diagnosticCode: 'EXTENSION_NOT_INSTALLED',
    diagnosticHint: `没有连上的用户浏览器。请用户在自己的浏览器里装好「砚 · 浏览器连接」扩展并保持浏览器打开：Chrome / Edge 打开扩展管理页（chrome://extensions 或 edge://extensions），开启开发者模式，「加载已解压的扩展」选 ${options.extensionDir}；已装过旧版的，在扩展管理页点一次重新加载。Firefox（140 及以上）把 ${join(options.extensionDir, 'firefox.xpi')} 拖进火狐窗口安装。装好后再 connect-user。`
  }
}

export const userBrowser = new UserBrowserService()
