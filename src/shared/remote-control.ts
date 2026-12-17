// 「控制其他电脑」：本机打开一个独立窗口，跑随包的网页版，经被控电脑的加密隧道远程操作它。
// 窗口里的网页不能自己开 WebSocket（内容安全策略只许同源），隧道由主进程代开，这里放两边共用的约定。

export const REMOTE_CONTROL_SCHEME = 'inkstone-remote'
export const REMOTE_CONTROL_ORIGIN = `${REMOTE_CONTROL_SCHEME}://app`
export const REMOTE_CONTROL_PARTITION = 'persist:inkstone-remote-control'
export const REMOTE_CONTROL_SOCKET_CHANNEL = 'yan:remote-control:socket'
export const REMOTE_CONTROL_NOTIFY_CHANNEL = 'yan:remote-control:notify'
export const REMOTE_CONTROL_SSH_KEY_CHANNEL = 'yan:remote-control:sshKey'
export const REMOTE_CONTROL_SSH_OPEN_CHANNEL = 'yan:remote-control:sshOpen'
export const REMOTE_CONTROL_SSH_INSTALL_CHANNEL = 'yan:remote-control:sshInstallClient'
export const REMOTE_CONTROL_MAX_SOCKETS = 8
export const REMOTE_CONTROL_TUNNEL_PATH = '/remote/v1/tunnel'

// 主进程和预加载之间每个隧道用一对 MessagePort，帧格式如下
export type RemoteControlPortFrame =
  | { t: 'open' }
  | { t: 'msg'; d: string }
  | { t: 'send'; d: string }
  | { t: 'close'; code?: number; reason?: string }
  | { t: 'error'; message?: string }

export interface RemoteDesktopSocketHandlers {
  open(): void
  message(text: string): void
  close(code: number, reason: string): void
  error(): void
}

export interface RemoteDesktopSocket {
  send(text: string): void
  close(code?: number, reason?: string): void
}

export const REMOTE_CONTROL_SSH_PREPARE_CHANNEL = 'yan:remote-control:sshPrepare'
export const REMOTE_CONTROL_SSH_STREAM_CHANNEL = 'yan:remote-control:sshStream'

/**
 * SSH 目标：host 是本窗口直连隧道用的地址，经中继连着时为空（走加密隧道）；
 * 账号、端口、主机公钥来自被控端，computer 和 hostKey（被控端主机身份）用来起固定别名
 */
export interface RemoteSshTarget {
  host: string
  user: string
  port: number
  hostKeys: string[]
  computer: string
  hostKey: string
}

export interface RemoteSshPrepareResult {
  ok: boolean
  /** agent 和终端都用：ssh -F <config> <alias> */
  alias?: string
  error?: string
}

/** 主机进程交给网页的一条 SSH 字节流：网页把它接到加密隧道里，被控端再接到本机 sshd */
export interface RemoteDesktopSshStream {
  alias: string
  send(bytes: Uint8Array): void
  end(): void
  /** 经 contextBridge 传过来的是副本，回调只能这样交进去 */
  listen(onData: (bytes: Uint8Array) => void, onEnd: () => void): void
}

export interface RemoteSshOpenResult {
  ok: boolean
  alias?: string
  /** no-client：Windows 上没有 OpenSSH 客户端，可以一键装 */
  code?: 'no-client'
  /** 没能自动打开时给用户复制的命令 */
  command?: string
  error?: string
}

export interface RemoteSshClientInstallResult {
  ok: boolean
  /** declined：用户在管理员确认里点了「否」；not-elevated：UAC 关着、当前账户又不是管理员 */
  reason?: 'declined' | 'not-elevated' | 'install-failed' | 'unsupported' | 'busy' | 'forbidden'
  error?: string
}

/** 预加载挂到网页版 window 上的接口；手机和浏览器里没有它 */
export interface RemoteDesktopBridge {
  kind: 'desktop'
  deviceName: string
  openSocket(url: string, handlers: RemoteDesktopSocketHandlers): RemoteDesktopSocket
  notify(title: string, body: string): void
  /** 控制端的 SSH 公钥，交给被控端；被控端要自己打开开关才有用 */
  sshPublicKey(): Promise<string>
  openSsh(target: RemoteSshTarget): Promise<RemoteSshOpenResult>
  /** 登记这台电脑，给它一个固定别名；经中继连着时同时在本机开隧道入口 */
  prepareSsh?(target: RemoteSshTarget): Promise<RemoteSshPrepareResult>
  /** 有程序连上本机隧道入口时，主进程交来一条字节流 */
  onSshStream?(handler: (stream: RemoteDesktopSshStream) => void): void
  /** Windows：经一次管理员确认装 OpenSSH 客户端 */
  installSshClient(): Promise<RemoteSshClientInstallResult>
}

function stripIpv6Brackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
}

/**
 * 网页版只能让主进程代开两种隧道：
 * - 直连：ws/wss 到被控电脑的 /remote/v1/tunnel（Tailscale、Radmin、局域网或自填的直连地址）
 * - 中继：wss 到配对链接里写的中继服务器
 * 地址里带账号密码、片段或怪端口的一律拒绝。
 */
export function remoteControlSocketUrlAllowed(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length > 2048) return false
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return false
  if (url.username || url.password || url.hash) return false
  const host = stripIpv6Brackets(url.hostname)
  if (!host) return false
  if (url.port) {
    const port = Number(url.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  }
  if (url.pathname === REMOTE_CONTROL_TUNNEL_PATH && !url.search) return true
  return url.protocol === 'wss:'
}

/** 按被控端监听的 IPv4 地址判断它属于哪种网络，用来收紧防火墙规则的来源范围 */
function remoteFirewallKind(host: string): 'tailscale' | 'radmin' | 'lan' {
  const parts = host.trim().split('.').map(Number)
  if (parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127) return 'tailscale'
  if (parts[0] === 26) return 'radmin'
  return 'lan'
}

/**
 * 给被控端生成一条 Windows 防火墙放行命令，只放行监听地址和端口、只接受对应虚拟网段的来源。
 * 砚不替用户执行：这一步要管理员权限，由用户自己复制到管理员终端里运行
 */
export function remoteFirewallCommand(input: { host: string; port: number; kind?: 'tailscale' | 'radmin' | 'lan'; program?: string }): string | null {
  const host = input.host.trim()
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.split('.').some((n) => Number(n) > 255)) return null
  if (host.startsWith('127.')) return null
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) return null
  if (input.program !== undefined && (!input.program || /["\r\n]/.test(input.program))) return null
  const kind = input.kind ?? remoteFirewallKind(host)
  const remoteIp = kind === 'tailscale' ? '100.64.0.0/10' : kind === 'radmin' ? '26.0.0.0/8' : 'LocalSubnet'
  return [
    'netsh advfirewall firewall add rule',
    `name="Inkstone remote (${input.port})"`,
    'dir=in action=allow protocol=TCP',
    `localip=${host}`,
    `localport=${input.port}`,
    `remoteip=${remoteIp}`,
    ...(input.program ? [`program="${input.program}"`] : [])
  ].join(' ')
}
