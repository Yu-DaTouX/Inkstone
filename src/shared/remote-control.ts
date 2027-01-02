// 「控制其他电脑」：配对、交 SSH 公钥、中继上的 SSH 隧道都由砚主进程管；想看对方进度、批准操作时，
// 主窗口右栏里开一个面板跑随包的网页版。面板里的网页不能自己开 WebSocket（内容安全策略只许同源），隧道由主进程代开，这里放两边共用的约定。

export const REMOTE_CONTROL_SCHEME = 'inkstone-remote'
export const REMOTE_CONTROL_ORIGIN = `${REMOTE_CONTROL_SCHEME}://app`
export const REMOTE_CONTROL_PARTITION = 'persist:inkstone-remote-control'
export const REMOTE_CONTROL_SOCKET_CHANNEL = 'yan:remote-control:socket'
export const REMOTE_CONTROL_NOTIFY_CHANNEL = 'yan:remote-control:notify'
export const REMOTE_CONTROL_COMPUTERS_CHANNEL = 'yan:remote-control:computers'
export const REMOTE_CONTROL_SSH_STATUS_CHANNEL = 'yan:remote-control:sshStatus'
export const REMOTE_CONTROL_SSH_OPEN_CHANNEL = 'yan:remote-control:sshOpen'
export const REMOTE_CONTROL_SSH_INSTALL_CHANNEL = 'yan:remote-control:sshInstallClient'
export const REMOTE_CONTROL_OPTIONAL_FEATURES_CHANNEL = 'yan:remote-control:optionalFeatures'
export const REMOTE_CONTROL_FORGET_CHANNEL = 'yan:remote-control:forget'
export const REMOTE_CONTROL_MAX_SOCKETS = 8
/** 会话绑定远程项目时，pi 扩展 remote-project.js 用这个键报告绑定的目标 */
export const REMOTE_PROJECT_STATUS_KEY = 'inkstone_remote_project'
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

/** 主程序记下的一台被控电脑：配对拿到的设备令牌和隧道钥匙，面板里的网页版拿它连对方 */
export interface RemoteComputerConnection {
  id: string
  baseUrl: string
  relay: { join?: string; hybrid?: boolean; backups?: string[]; direct?: string[]; hostKey: string; clientKey: string }
  token: string
  deviceId: string
  nickname?: string
  computerName: string
  deviceName: string
  fingerprint?: string
  pairedAt: number
}

export interface RemoteComputerSsh {
  alias: string
  user: string
  /** direct：直接连对方地址；tunnel：连本机入口，主进程经加密隧道转给对方 */
  via: 'direct' | 'tunnel'
  pinned: boolean
}

/** 设置页和面板看到的一台电脑；不含令牌和钥匙 */
export interface RemoteComputerView {
  id: string
  nickname?: string
  linuxHost?: string
  desktop?: boolean
  computerName: string
  deviceName: string
  fingerprint?: string
  pairedAt: number
  /** unknown：还没连过；revoked：被控端吊销了这台设备 */
  state: 'unknown' | 'online' | 'offline' | 'revoked'
  via: 'direct' | 'relay' | null
  /** null：被控端没给这台设备打开 SSH */
  ssh: RemoteComputerSsh | null
  /** Linux 主机：最近一次检查看到的账号和系统 */
  system?: string
  checking?: boolean
  error?: string
  checkedAt?: number
}

export interface RemoteComputerPairResult {
  ok: boolean
  computer?: RemoteComputerView
  error?: string
}

/**
 * SSH 目标：host 是直连隧道用的地址，经中继连着时为空（走加密隧道）；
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

/** 预加载挂到面板网页版 window 上的接口；手机和浏览器里没有它 */
export interface RemoteDesktopBridge {
  kind: 'desktop'
  deviceName: string
  openSocket(url: string, handlers: RemoteDesktopSocketHandlers): RemoteDesktopSocket
  notify(title: string, body: string): void
  /** 主程序里配对过的电脑，和面板这次要显示的那台 */
  computers(): { connections: RemoteComputerConnection[]; activeId: string | null }
  /** 主进程重新问一次对方：交公钥、看 SSH 开没开、登记别名 */
  sshStatus(id: string): Promise<RemoteComputerView | null>
  openSsh(id: string): Promise<RemoteSshOpenResult>
  /** Windows：经一次管理员确认装 OpenSSH 客户端 */
  installSshClient(): Promise<RemoteSshClientInstallResult>
  /** Windows：打开「设置 → 系统 → 可选功能」；旧版砚的面板没有 */
  openOptionalFeatures?(): Promise<{ ok: boolean }>
  /** 解除配对：通知对方吊销，再从主程序里删掉 */
  forget(id: string): Promise<void>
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

export interface RemoteFirewallRule {
  name: string
  host: string
  port: number
  /** netsh 和 New-NetFirewallRule 都认的来源写法：网段或 LocalSubnet */
  remoteIp: string
}

/** 被控端的入站放行规则：只放行监听地址和端口、只接受对应虚拟网段的来源；只监听本机或地址不对时没有 */
export function remoteFirewallRule(input: { host: string; port: number; kind?: 'tailscale' | 'radmin' | 'lan' }): RemoteFirewallRule | null {
  const host = input.host.trim()
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.split('.').some((n) => Number(n) > 255)) return null
  if (host.startsWith('127.')) return null
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) return null
  const kind = input.kind ?? remoteFirewallKind(host)
  const remoteIp = kind === 'tailscale' ? '100.64.0.0/10' : kind === 'radmin' ? '26.0.0.0/8' : 'LocalSubnet'
  return { name: `Inkstone remote (${input.port})`, host, port: input.port, remoteIp }
}

/** 同一条规则写成 netsh 命令，给一键放行不成或想自己运行的人复制到管理员终端里 */
export function remoteFirewallCommand(input: { host: string; port: number; kind?: 'tailscale' | 'radmin' | 'lan'; program?: string }): string | null {
  const rule = remoteFirewallRule(input)
  if (!rule) return null
  if (input.program !== undefined && (!input.program || /["\r\n]/.test(input.program))) return null
  return [
    'netsh advfirewall firewall add rule',
    `name="${rule.name}"`,
    'dir=in action=allow protocol=TCP',
    `localip=${rule.host}`,
    `localport=${rule.port}`,
    `remoteip=${rule.remoteIp}`,
    ...(input.program ? [`program="${input.program}"`] : [])
  ].join(' ')
}
