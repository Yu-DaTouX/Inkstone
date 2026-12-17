import { BrowserWindow, MessageChannelMain, Notification, ipcMain, session, shell, type Session } from 'electron'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { hostname } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { openableExternalUrl } from './external-url'
import { defaultRemoteWebDir } from './remote-access'
import { createRemoteControlSockets, type BridgePort } from './remote-control-socket'
import { createRemoteControlSsh } from './remote-control-ssh'
import { setRemoteSshTunnelPort, writeRemoteSshConfig } from './remote-control-ssh-targets'
import { RELAY_TCP_MAX_STREAMS } from '../shared/relay-stream'
import {
  REMOTE_CONTROL_NOTIFY_CHANNEL,
  REMOTE_CONTROL_SSH_KEY_CHANNEL,
  REMOTE_CONTROL_SSH_OPEN_CHANNEL,
  REMOTE_CONTROL_SSH_PREPARE_CHANNEL,
  REMOTE_CONTROL_SSH_STREAM_CHANNEL,
  REMOTE_CONTROL_SSH_INSTALL_CHANNEL,
  REMOTE_CONTROL_TUNNEL_PATH,
  remoteControlSocketUrlAllowed,
  type RemoteSshClientInstallResult,
  type RemoteSshTarget,
  REMOTE_CONTROL_ORIGIN,
  REMOTE_CONTROL_PARTITION,
  REMOTE_CONTROL_SCHEME,
  REMOTE_CONTROL_SOCKET_CHANNEL
} from '../shared/remote-control'
import { pick } from '../shared/ui-lang'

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

export interface RemoteControlWindowDeps {
  preloadPath: () => string
  iconPath?: () => string | undefined
  /** 控制端 SSH 钥匙和专用 ssh 配置放在哪 */
  sshDir: () => string
  log?: (text: string, level?: 'info' | 'error') => void
}

/** 直连隧道地址里的主机名；中继地址不算（经中继的 SSH 走加密隧道，不直连对方地址） */
export function directTunnelHost(raw: unknown): string | null {
  if (!remoteControlSocketUrlAllowed(raw)) return null
  const url = new URL(raw as string)
  if (url.pathname !== REMOTE_CONTROL_TUNNEL_PATH) return null
  return url.hostname.replace(/^\[|\]$/g, '') || null
}

export interface RemoteControlWindow {
  open(): { ok: boolean; error?: string }
  close(): void
}

export function createRemoteControlWindow(deps: RemoteControlWindowDeps): RemoteControlWindow {
  let win: BrowserWindow | null = null
  let registered: Session | null = null
  const sockets = createRemoteControlSockets({ log: (text) => deps.log?.(text, 'error') })
  const directHosts = new Set<string>()
  // 经中继连着的电脑：本机 127.0.0.1 上一个入口，ssh 连进来的每条连接交给网页，网页经加密隧道送到被控端的 sshd
  const tunnels = new Map<string, { server: Server; port: number; open: number }>()
  const openTunnel = async (alias: string): Promise<number | null> => {
    const existing = tunnels.get(alias)
    if (existing) return existing.port
    const entry = { server: createServer(), port: 0, open: 0 }
    entry.server.on('connection', (socket) => {
      if (!win || win.isDestroyed() || entry.open >= RELAY_TCP_MAX_STREAMS) return void socket.destroy()
      entry.open += 1
      const { port1, port2 } = new MessageChannelMain()
      let done = false
      const finish = (): void => {
        if (done) return
        done = true
        entry.open -= 1
        port1.close()
        socket.destroy()
      }
      socket.on('data', (chunk: Buffer) => port1.postMessage({ t: 'data', d: new Uint8Array(chunk) }))
      socket.on('end', () => {
        if (!done) port1.postMessage({ t: 'end' })
      })
      socket.on('close', finish)
      socket.on('error', finish)
      port1.on('message', (event) => {
        const frame = event.data as { t?: unknown; d?: unknown }
        if (frame?.t === 'data' && frame.d instanceof Uint8Array) socket.write(frame.d)
        else if (frame?.t === 'end') socket.end()
      })
      port1.on('close', finish)
      port1.start()
      win.webContents.postMessage(REMOTE_CONTROL_SSH_STREAM_CHANNEL, { alias }, [port2])
    })
    const port = await new Promise<number | null>((resolve) => {
      entry.server.once('error', () => resolve(null))
      entry.server.listen(0, '127.0.0.1', () => {
        const address = entry.server.address()
        resolve(address && typeof address === 'object' ? address.port : null)
      })
    })
    if (!port) {
      entry.server.close()
      return null
    }
    entry.port = port
    tunnels.set(alias, entry)
    return port
  }
  const closeTunnels = (): void => {
    if (!tunnels.size) return
    for (const [alias, entry] of tunnels) {
      entry.server.close()
      setRemoteSshTunnelPort(alias, null)
    }
    tunnels.clear()
    // 入口关了，配置里对应的端口也换掉，免得连到本机别的程序
    void writeRemoteSshConfig(deps.sshDir()).catch(() => undefined)
  }

  let ssh: ReturnType<typeof createRemoteControlSsh> | null = null
  const sshOf = (): ReturnType<typeof createRemoteControlSsh> => {
    ssh ??= createRemoteControlSsh({ dir: deps.sshDir(), allowedHost: (host) => directHosts.has(host), openTunnel })
    return ssh
  }

  const ensureSession = (webDir: string): Session => {
    const ses = session.fromPartition(REMOTE_CONTROL_PARTITION)
    if (registered === ses) return ses
    ses.protocol.handle(REMOTE_CONTROL_SCHEME, async (request) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: HEADERS })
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
    // 这个窗口除了本机网页版什么也不加载；外部网络全走主进程代开的隧道
    ses.webRequest.onBeforeRequest((details, callback) => {
      const ok = details.url.startsWith(`${REMOTE_CONTROL_ORIGIN}/`) || /^(?:data|blob|devtools):/.test(details.url)
      callback({ cancel: !ok })
    })
    registered = ses
    return ses
  }

  const fromControl = (sender: Electron.WebContents): boolean => !!win && !win.isDestroyed() && sender === win.webContents

  ipcMain.on(REMOTE_CONTROL_SOCKET_CHANNEL, (event, payload: unknown) => {
    const port = event.ports?.[0] as unknown as BridgePort | undefined
    if (!port) return
    if (!fromControl(event.sender)) {
      port.close()
      return
    }
    const url = payload && typeof payload === 'object' ? (payload as { url?: unknown }).url : undefined
    if (sockets.open(url, port)) {
      const host = directTunnelHost(url)
      if (host) directHosts.add(host)
    }
  })

  ipcMain.handle(REMOTE_CONTROL_SSH_KEY_CHANNEL, async (event) => {
    if (!fromControl(event.sender)) throw new Error('forbidden')
    return sshOf().publicKey()
  })

  ipcMain.handle(REMOTE_CONTROL_SSH_OPEN_CHANNEL, async (event, target: RemoteSshTarget) => {
    if (!fromControl(event.sender)) return { ok: false, error: 'forbidden' }
    try {
      return await sshOf().open(target)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle(REMOTE_CONTROL_SSH_PREPARE_CHANNEL, async (event, target: RemoteSshTarget) => {
    if (!fromControl(event.sender)) return { ok: false, error: 'forbidden' }
    try {
      return await sshOf().prepare(target)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  // 装客户端要等管理员确认和下载，同一时间只跑一个
  let installing: Promise<RemoteSshClientInstallResult> | null = null
  ipcMain.handle(REMOTE_CONTROL_SSH_INSTALL_CHANNEL, async (event): Promise<RemoteSshClientInstallResult> => {
    if (!fromControl(event.sender)) return { ok: false, reason: 'forbidden' }
    if (installing) return installing
    installing = sshOf().installClient().catch((error: unknown) => ({ ok: false, reason: 'install-failed' as const, error: error instanceof Error ? error.message : String(error) }))
    try {
      return await installing
    } finally {
      installing = null
    }
  })

  ipcMain.on(REMOTE_CONTROL_NOTIFY_CHANNEL, (event, payload: unknown) => {
    if (!fromControl(event.sender) || !win || !payload || typeof payload !== 'object') return
    if (win.isFocused()) return
    const { title, body } = payload as { title?: unknown; body?: unknown }
    const clean = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '')
    const text = clean(title, 80)
    if (!text) return
    win.flashFrame(true)
    if (!Notification.isSupported()) return
    const notice = new Notification({ title: text, body: clean(body, 200), silent: false })
    notice.on('click', () => {
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    })
    notice.show()
  })

  const open = (): { ok: boolean; error?: string } => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      return { ok: true }
    }
    const webDir = defaultRemoteWebDir()
    if (!webDir) return { ok: false, error: pick('没有找到网页版文件，请重新安装砚', 'Remote web files are missing. Reinstall Inkstone') }
    const ses = ensureSession(webDir)
    const next = new BrowserWindow({
      width: 1280,
      height: 820,
      minWidth: 420,
      minHeight: 520,
      show: false,
      title: pick('控制其他电脑 · 砚', 'Control another computer · Inkstone'),
      icon: deps.iconPath?.(),
      autoHideMenuBar: true,
      backgroundColor: '#0f0f0f',
      webPreferences: {
        preload: deps.preloadPath(),
        session: ses,
        additionalArguments: [`--yan-remote-device=${encodeURIComponent(hostname().slice(0, 60))}`],
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webviewTag: false,
        spellcheck: false
      }
    })
    next.removeMenu()
    next.webContents.setWindowOpenHandler(({ url }) => {
      const external = openableExternalUrl(url)
      if (external) void shell.openExternal(external)
      return { action: 'deny' }
    })
    next.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith(`${REMOTE_CONTROL_ORIGIN}/`)) event.preventDefault()
    })
    next.webContents.on('will-attach-webview', (event) => event.preventDefault())
    next.once('ready-to-show', () => next.show())
    next.on('focus', () => next.flashFrame(false))
    next.on('closed', () => {
      if (win === next) win = null
      sockets.closeAll()
      directHosts.clear()
      closeTunnels()
    })
    win = next
    void next.loadURL(`${REMOTE_CONTROL_ORIGIN}/index.html`).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      deps.log?.(pick(`远程控制窗口加载失败：${message}`, `Remote control window failed to load: ${message}`), 'error')
    })
    return { ok: true }
  }

  return {
    open,
    close() {
      if (win && !win.isDestroyed()) win.destroy()
      win = null
      sockets.closeAll()
      closeTunnels()
    }
  }
}
