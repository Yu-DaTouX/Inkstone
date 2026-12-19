import { BrowserWindow, Notification, WebContentsView, ipcMain, session, shell, type Session } from 'electron'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { hostname } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { openableExternalUrl } from './external-url'
import { defaultRemoteWebDir } from './remote-access'
import type { RemoteComputers } from './remote-computers'
import { createRemoteControlSockets, type BridgePort } from './remote-control-socket'
import {
  REMOTE_CONTROL_COMPUTERS_CHANNEL,
  REMOTE_CONTROL_FORGET_CHANNEL,
  REMOTE_CONTROL_NOTIFY_CHANNEL,
  REMOTE_CONTROL_OPTIONAL_FEATURES_CHANNEL,
  REMOTE_CONTROL_ORIGIN,
  REMOTE_CONTROL_PARTITION,
  REMOTE_CONTROL_SCHEME,
  REMOTE_CONTROL_SOCKET_CHANNEL,
  REMOTE_CONTROL_SSH_INSTALL_CHANNEL,
  REMOTE_CONTROL_SSH_OPEN_CHANNEL,
  REMOTE_CONTROL_SSH_STATUS_CHANNEL,
  type RemoteComputerConnection,
  type RemoteSshClientInstallResult
} from '../shared/remote-control'
import { pick } from '../shared/ui-lang'
import { openWindowsOptionalFeatures } from './windows-optional-features'

// 主窗口右栏里的「查看这台电脑」面板：随包的网页版跑在主窗口内嵌的一块原生视图里，
// 用自家协议加载、内容安全策略只许同源、独立的会话分区；隧道由主进程代开，配对记录从主进程取，网页自己不存

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf'
}

/** 网页版只在本机文件里取；路径越界、反斜杠、空字节都不给 */
export function remoteControlAssetPath(rootDir: string, requestUrl: string): string | null {
  let url: URL
  try {
    url = new URL(requestUrl)
  } catch {
    return null
  }
  // 标准协议在 Electron 里有 origin，在 Node 里是 'null'，按协议加主机名比对两边都成立
  if (`${url.protocol}//${url.host}` !== REMOTE_CONTROL_ORIGIN) return null
  let decoded: string
  try {
    decoded = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null
  const rel = decoded.replace(/^\/+/, '') || 'index.html'
  const root = resolve(rootDir)
  const target = resolve(root, rel)
  if (target !== root && !target.startsWith(`${root}${sep}`)) return null
  return target
}

/** 页面里的那段主题脚本是内联的，按内容算哈希放行，其余脚本只许同源 */
export function remoteControlCsp(html: string): string {
  const hashes: string[] = []
  for (const match of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    hashes.push(`'sha256-${createHash('sha256').update(match[1], 'utf8').digest('base64')}'`)
  }
  return [
    "default-src 'self'",
    `script-src 'self' ${hashes.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' blob:",
    "connect-src 'self' data: blob:",
    "frame-src 'self' blob: data:",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join('; ')
}

const HEADERS = {
  'Cache-Control': 'no-cache',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff'
}

export interface RemoteControlPanelDeps {
  preloadPath: () => string
  mainWindow: () => BrowserWindow | null
  computers: RemoteComputers
  /** 点了面板发出的系统通知：主窗口右栏打开这台电脑 */
  reveal: (id: string) => void
  log?: (text: string, level?: 'info' | 'error') => void
}

export interface PanelBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface RemoteControlPanel {
  /** 让面板显示这台电脑；位置由 setBounds 给 */
  show(id: string): Promise<{ ok: boolean; error?: string }>
  /** 主窗口量好的面板位置（CSS 像素）；null 表示右栏没在显示面板，先藏起来，页面留着继续收通知 */
  setBounds(bounds: PanelBounds | null): void
  /** 主程序里的配对变了：网页下次取的列表跟着变 */
  refresh(): Promise<void>
  /** 旧版窗口把配对存在网页本地存储里：取出来交给 take，收下了才从网页里删掉 */
  migrateLegacy(take: (raw: unknown) => Promise<unknown>): Promise<void>
  /** Windows：打开「设置 → 系统 → 可选功能」；主窗口设置页的「已配对设备」也走这里 */
  openOptionalFeatures(): Promise<{ ok: boolean }>
  close(): void
}

const LEGACY_KEY = 'inkstone.remote.connections.v1'
/** 搬旧配对时加载的空白页：同源才读得到那份本地存储，又不跑网页版本身 */
const LEGACY_PAGE = '/__legacy-migrate'

export function createRemoteControlPanel(deps: RemoteControlPanelDeps): RemoteControlPanel {
  let view: WebContentsView | null = null
  let host: BrowserWindow | null = null
  let activeId: string | null = null
  let visible = false
  let snapshot: RemoteComputerConnection[] = []
  let registered: Session | null = null
  const sockets = createRemoteControlSockets({ log: (text) => deps.log?.(text, 'error') })

  const ensureSession = (webDir: string): Session => {
    const ses = session.fromPartition(REMOTE_CONTROL_PARTITION)
    if (registered === ses) return ses
    ses.protocol.handle(REMOTE_CONTROL_SCHEME, async (request) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: HEADERS })
      if (new URL(request.url).pathname === LEGACY_PAGE) {
        return new Response('<!doctype html><title></title>', { status: 200, headers: { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
      }
      let file = remoteControlAssetPath(webDir, request.url)
      if (!file) return new Response('Bad path', { status: 400, headers: HEADERS })
      let info = await stat(file).catch(() => null)
      if (info?.isDirectory()) {
        file = join(file, 'index.html')
        info = await stat(file).catch(() => null)
      }
      if (!info?.isFile()) {
        if (extname(new URL(request.url).pathname)) return new Response('Not found', { status: 404, headers: HEADERS })
        file = join(resolve(webDir), 'index.html')
      }
      const ext = extname(file).toLowerCase()
      const body = await readFile(file).catch(() => null)
      if (!body) return new Response('Not found', { status: 404, headers: HEADERS })
      const headers: Record<string, string> = { ...HEADERS, 'Content-Type': MIME[ext] ?? 'application/octet-stream' }
      if (ext === '.html') {
        headers['Content-Security-Policy'] = remoteControlCsp(body.toString('utf8'))
        headers['Cache-Control'] = 'no-store'
      }
      return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), { status: 200, headers })
    })
    // 剪贴板写入、通知、语音输入要麦克风；其余一律不给
    ses.setPermissionRequestHandler((_contents, permission, callback, details) => {
      if (permission === 'clipboard-sanitized-write' || permission === 'notifications') return callback(true)
      if (permission === 'media') {
        const types = (details as { mediaTypes?: string[] }).mediaTypes ?? []
        return callback(types.length > 0 && types.every((type) => type === 'audio'))
      }
      callback(false)
    })
    ses.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write' || permission === 'notifications' || permission === 'media')
    // 面板除了本机网页版什么也不加载；外部网络全走主进程代开的隧道
    ses.webRequest.onBeforeRequest((details, callback) => {
      const ok = details.url.startsWith(`${REMOTE_CONTROL_ORIGIN}/`) || /^(?:data|blob|devtools):/.test(details.url)
      callback({ cancel: !ok })
    })
    registered = ses
    return ses
  }

  const fromPanel = (sender: Electron.WebContents): boolean => !!view && !view.webContents.isDestroyed() && sender === view.webContents

  const attach = (): void => {
    if (!view) return
    const win = deps.mainWindow()
    if (!win || win.isDestroyed()) return
    if (host && host !== win && !host.isDestroyed() && host.contentView.children.includes(view)) host.contentView.removeChildView(view)
    host = win
    // 内置浏览器会清掉不认识的原生视图；每次摆放前确认还挂着
    if (!win.contentView.children.includes(view)) win.contentView.addChildView(view)
  }

  ipcMain.on(REMOTE_CONTROL_COMPUTERS_CHANNEL, (event) => {
    event.returnValue = fromPanel(event.sender) ? { connections: snapshot, activeId } : { connections: [], activeId: null }
  })

  ipcMain.on(REMOTE_CONTROL_SOCKET_CHANNEL, (event, payload: unknown) => {
    const port = event.ports?.[0] as unknown as BridgePort | undefined
    if (!port) return
    if (!fromPanel(event.sender)) {
      port.close()
      return
    }
    const url = payload && typeof payload === 'object' ? (payload as { url?: unknown }).url : undefined
    sockets.open(url, port)
  })

  ipcMain.handle(REMOTE_CONTROL_SSH_STATUS_CHANNEL, async (event, id: unknown) => {
    if (!fromPanel(event.sender) || typeof id !== 'string') return null
    return deps.computers.refresh(id)
  })

  ipcMain.handle(REMOTE_CONTROL_SSH_OPEN_CHANNEL, async (event, id: unknown) => {
    if (!fromPanel(event.sender) || typeof id !== 'string') return { ok: false, error: 'forbidden' }
    try {
      return await deps.computers.openSsh(id)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle(REMOTE_CONTROL_SSH_INSTALL_CHANNEL, async (event): Promise<RemoteSshClientInstallResult> => {
    if (!fromPanel(event.sender)) return { ok: false, reason: 'forbidden' }
    return deps.computers.installSshClient()
  })

  ipcMain.handle(REMOTE_CONTROL_OPTIONAL_FEATURES_CHANNEL, async (event) => {
    if (!fromPanel(event.sender)) return { ok: false }
    return openWindowsOptionalFeatures()
  })

  ipcMain.handle(REMOTE_CONTROL_FORGET_CHANNEL, async (event, id: unknown) => {
    if (!fromPanel(event.sender) || typeof id !== 'string') return false
    const removed = await deps.computers.remove(id)
    await refresh()
    return removed
  })

  ipcMain.on(REMOTE_CONTROL_NOTIFY_CHANNEL, (event, payload: unknown) => {
    if (!fromPanel(event.sender) || !payload || typeof payload !== 'object') return
    const win = deps.mainWindow()
    if (!win || win.isDestroyed()) return
    // 正看着面板时不打扰；面板收起来或主窗口不在前台才弹
    if (visible && win.isFocused()) return
    const { title, body } = payload as { title?: unknown; body?: unknown }
    const clean = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '')
    const text = clean(title, 80)
    if (!text) return
    if (!win.isFocused()) win.flashFrame(true)
    if (!Notification.isSupported()) return
    const notice = new Notification({ title: text, body: clean(body, 200), silent: false })
    const id = activeId
    notice.on('click', () => {
      const target = deps.mainWindow()
      if (!target || target.isDestroyed()) return
      if (target.isMinimized()) target.restore()
      target.show()
      target.focus()
      if (id) deps.reveal(id)
    })
    notice.show()
  })

  const refresh = async (): Promise<void> => {
    snapshot = await deps.computers.connections()
  }

  const create = (webDir: string): WebContentsView => {
    const next = new WebContentsView({
      webPreferences: {
        preload: deps.preloadPath(),
        session: ensureSession(webDir),
        additionalArguments: [`--yan-remote-device=${encodeURIComponent(hostname().slice(0, 60))}`],
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webviewTag: false,
        spellcheck: false
      }
    })
    next.setBackgroundColor('#00000000')
    next.setVisible(false)
    next.webContents.setWindowOpenHandler(({ url }) => {
      const external = openableExternalUrl(url)
      if (external) void shell.openExternal(external)
      return { action: 'deny' }
    })
    next.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith(`${REMOTE_CONTROL_ORIGIN}/`)) event.preventDefault()
    })
    next.webContents.on('will-attach-webview', (event) => event.preventDefault())
    next.webContents.on('render-process-gone', () => {
      if (view !== next) return
      sockets.closeAll()
      view = null
      if (host && !host.isDestroyed() && host.contentView.children.includes(next)) host.contentView.removeChildView(next)
    })
    return next
  }

  return {
    async show(id) {
      await refresh()
      if (!snapshot.some((item) => item.id === id)) return { ok: false, error: pick('没有这台电脑', 'Unknown computer') }
      const webDir = defaultRemoteWebDir()
      if (!webDir) return { ok: false, error: pick('没有找到网页版文件，请重新安装砚', 'Remote web files are missing. Reinstall Inkstone') }
      const reload = !view || activeId !== id
      view ??= create(webDir)
      activeId = id
      attach()
      if (reload) {
        // 换一台电脑就整页重载，网页版只认这一台，旧电脑的连接随旧页面一起关掉
        sockets.closeAll()
        const target = `${REMOTE_CONTROL_ORIGIN}/index.html?computer=${encodeURIComponent(id)}`
        void view.webContents.loadURL(target).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error)
          deps.log?.(pick(`远程控制面板加载失败：${message}`, `Remote control panel failed to load: ${message}`), 'error')
        })
      }
      return { ok: true }
    },

    setBounds(bounds) {
      if (!view) return
      const win = deps.mainWindow()
      if (!bounds || !win || win.isDestroyed() || !(bounds.width > 0 && bounds.height > 0)) {
        visible = false
        view.setVisible(false)
        return
      }
      if (![bounds.x, bounds.y, bounds.width, bounds.height].every((value) => typeof value === 'number' && Number.isFinite(value))) return
      // 渲染进程量的是 CSS 像素，主窗口有缩放时换算成窗口坐标
      const zoom = win.webContents.getZoomFactor() || 1
      attach()
      view.setBounds({
        x: Math.max(0, Math.round(bounds.x * zoom)),
        y: Math.max(0, Math.round(bounds.y * zoom)),
        width: Math.max(1, Math.round(bounds.width * zoom)),
        height: Math.max(1, Math.round(bounds.height * zoom))
      })
      visible = true
      view.setVisible(true)
    },

    refresh,

    openOptionalFeatures: openWindowsOptionalFeatures,

    async migrateLegacy(take) {
      const webDir = defaultRemoteWebDir()
      if (!webDir) throw new Error('remote web assets missing')
      const reader = new BrowserWindow({
        show: false,
        webPreferences: { session: ensureSession(webDir), sandbox: true, nodeIntegration: false, contextIsolation: true }
      })
      try {
        await reader.loadURL(`${REMOTE_CONTROL_ORIGIN}${LEGACY_PAGE}`)
        const raw = (await reader.webContents.executeJavaScript(`localStorage.getItem(${JSON.stringify(LEGACY_KEY)})`)) as unknown
        if (typeof raw !== 'string' || !raw) return
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch {
          return
        }
        await take(parsed)
        await reader.webContents.executeJavaScript(`localStorage.removeItem(${JSON.stringify(LEGACY_KEY)})`)
      } finally {
        if (!reader.isDestroyed()) reader.destroy()
      }
    },

    close() {
      sockets.closeAll()
      if (view) {
        if (host && !host.isDestroyed() && host.contentView.children.includes(view)) host.contentView.removeChildView(view)
        if (!view.webContents.isDestroyed()) view.webContents.close()
      }
      view = null
      host = null
      activeId = null
    }
  }
}
