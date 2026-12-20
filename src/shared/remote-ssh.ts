// SSH 完全控制：配对设备的附加开关，默认关，只能在被控端打开。
// 走的是被控电脑系统自带的 OpenSSH 服务（sshd）。Windows 的一键配置在主进程里，这里
// 只把用户需要自己在管理员终端里运行的命令拼出来；控制端用自己生成的密钥，经已配对的加密隧道把公钥交给被控端。

export const REMOTE_SSH_PORT = 22

const ED25519 = 'ssh-ed25519'
const HOST_KEY_TYPES = new Set(['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa'])
const DEVICE_ID_RE = /^device-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function decodeBase64(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length % 4 !== 0) return null
  try {
    const binary = atob(text)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

function readString(bytes: Uint8Array, offset: number): { value: Uint8Array; next: number } | null {
  if (offset + 4 > bytes.length) return null
  const length = ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0
  const start = offset + 4
  if (start + length > bytes.length) return null
  return { value: bytes.subarray(start, start + length), next: start + length }
}

function ascii(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes)
}

/** 只认 ssh-ed25519 公钥；去掉注释，返回「类型 base64」，不合法返回 null */
export function parseSshEd25519PublicKey(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 400) return null
  const [type, body] = raw.trim().split(/\s+/)
  if (type !== ED25519 || !body) return null
  const bytes = decodeBase64(body)
  if (!bytes || bytes.length !== 51) return null
  const name = readString(bytes, 0)
  if (!name || ascii(name.value) !== ED25519) return null
  const key = readString(bytes, name.next)
  if (!key || key.value.length !== 32 || key.next !== bytes.length) return null
  return `${ED25519} ${body}`
}

/** sshd 主机公钥：类型对、base64 里写的类型和外面一致，返回「类型 base64」 */
export function parseSshHostKey(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null
  const [type, body] = raw.trim().split(/\s+/)
  if (!type || !body || !HOST_KEY_TYPES.has(type)) return null
  const bytes = decodeBase64(body)
  if (!bytes) return null
  const name = readString(bytes, 0)
  if (!name || ascii(name.value) !== type) return null
  return `${type} ${body}`
}

/** 授权文件里每台设备那一行的标记，删除时按它找 */
export function remoteSshKeyTag(deviceId: string): string | null {
  return DEVICE_ID_RE.test(deviceId) ? `inkstone-${deviceId}` : null
}

/** 被控端监听的 IPv4 属于哪种网络；SSH 的来源范围和防火墙规则都按它收紧 */
export function remoteNetworkKind(host: string): 'tailscale' | 'radmin' | 'lan' | null {
  const trimmed = host.trim()
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(trimmed)) return null
  const parts = trimmed.split('.').map(Number)
  if (parts.some((n) => n > 255) || parts[0] === 127 || parts[0] === 0) return null
  if (parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127) return 'tailscale'
  if (parts[0] === 26) return 'radmin'
  return 'lan'
}

/**
 * 允许用这把钥匙登录的来源网段（写进授权行的 from=）；认不出的地址不给范围。
 * 局域网按网卡实际前缀算：WSL 是 /20，控制端（宿主 172.x.0.1）不在被控端地址所在的 /24 里；不知道前缀时才按 /24
 */
export function remoteSshSourceRange(host: string, prefix?: number): string | null {
  const kind = remoteNetworkKind(host)
  if (kind === 'tailscale') return '100.64.0.0/10'
  if (kind === 'radmin') return '26.0.0.0/8'
  if (kind === 'lan') {
    const bits = typeof prefix === 'number' && Number.isInteger(prefix) && prefix >= 8 && prefix <= 30 ? prefix : 24
    const value = host.trim().split('.').reduce((acc, part) => acc * 256 + Number(part), 0)
    const network = value - (value % 2 ** (32 - bits))
    return `${[24, 16, 8, 0].map((shift) => Math.floor(network / 2 ** shift) % 256).join('.')}/${bits}`
  }
  return null
}

/** 被控端只开了中转（远程服务只监听本机或没有直连地址）：SSH 只经加密隧道进来 */
export function remoteSshTunnelOnly(host: string): boolean {
  const trimmed = host.trim()
  return !trimmed || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(trimmed)
}

/**
 * 允许用这把钥匙登录的来源：直连的虚拟网段，加上本机——经加密隧道来的连接由被控端的砚从本机转给 sshd，
 * 隧道两端已经互相核对过身份。认不出网段、又不是只走隧道时不限来源（设置页会提示）
 */
export function remoteSshAllowedSources(host: string, prefix?: number): string | null {
  const range = remoteSshSourceRange(host, prefix)
  if (range) return `${range},127.0.0.1`
  return remoteSshTunnelOnly(host) ? '127.0.0.1' : null
}

/**
 * 授权文件里的一行：restrict 关掉端口转发、代理转发、X11 等，再单独放开交互终端（pty）；
 * from= 限定来源。结尾是设备标记，方便以后删
 */
export function remoteSshAuthorizedLine(input: { publicKey: string; deviceId: string; host: string; prefix?: number }): string | null {
  const key = parseSshEd25519PublicKey(input.publicKey)
  const tag = remoteSshKeyTag(input.deviceId)
  if (!key || !tag) return null
  const sources = remoteSshAllowedSources(input.host, input.prefix)
  return `restrict,pty${sources ? `,from="${sources}"` : ''} ${key} ${tag}`
}

export type RemoteSshPlatform = 'windows' | 'mac' | 'linux'

export interface RemoteSshSetup {
  /** 安装并启动系统自带的 SSH 服务；没有通用命令时为 null，看 installHint */
  install: string | null
  /** 把这台设备的公钥加进授权文件 */
  addKey: string
  /** 只放行虚拟网段来源的 22 端口；只有 Windows 给 */
  firewall: string | null
  /** 关掉开关或吊销设备后，把这台设备的公钥从授权文件里删掉 */
  remove: string
  /** 授权行里有没有限定来源网段 */
  limitedToNetwork: boolean
}

/** 自动清理与手动命令共用；调用方设置 $f 和 Stop，读失败不能拿空内容覆盖授权文件。 */
export function windowsRemoveKeyBlock(tag: string): string {
  if (remoteSshKeyTag(tag.slice('inkstone-'.length)) !== tag) throw new Error('invalid device tag')
  return [
    'if (Test-Path -LiteralPath $f) {',
    '  $original = [IO.File]::ReadAllText($f, [Text.UTF8Encoding]::new($false, $true))',
    `  $kept = $original -creplace '(?m)^[^\\r\\n]*[ \\t]${tag}[ \\t]*(?:\\r?\\n|\\z)', ''`,
    '  if ($kept.Length -ne $original.Length) { [IO.File]::WriteAllText($f, $kept) }',
    '}'
  ].join('\n')
}

/** 关掉 SSH 或吊销设备时用：只需要设备 id */
export function remoteSshRemoveCommand(platform: RemoteSshPlatform, deviceId: string): string | null {
  const tag = remoteSshKeyTag(deviceId)
  if (!tag) return null
  if (platform === 'windows') {
    return [
      '& {',
      "$ErrorActionPreference = 'Stop'",
      'if (whoami /groups | Select-String \'S-1-5-32-544\') {',
      '  $me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()',
      `  if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run PowerShell as administrator.' }`,
      '  $f = "$env:ProgramData\\ssh\\administrators_authorized_keys"',
      '} else { $f = "$env:USERPROFILE\\.ssh\\authorized_keys" }',
      windowsRemoveKeyBlock(tag),
      '}'
    ].join('\n')
  }
  // -i 带后缀才能在 GNU 和 BSD sed 上都用；备份里还留着这把公钥，删完一并删掉
  return `sed -i.bak '/${tag}/d' ~/.ssh/authorized_keys && rm -f ~/.ssh/authorized_keys.bak`
}

export function remoteSshSetup(input: { platform: RemoteSshPlatform; publicKey: string; deviceId: string; host: string; prefix?: number }): RemoteSshSetup | null {
  const line = remoteSshAuthorizedLine(input)
  const remove = remoteSshRemoveCommand(input.platform, input.deviceId)
  if (!line || !remove) return null
  const range = remoteSshSourceRange(input.host, input.prefix)
  if (input.platform === 'windows') {
    const host = remoteNetworkKind(input.host) ? input.host.trim() : null
    const remoteAddress = remoteNetworkKind(input.host) === 'lan' ? 'LocalSubnet' : range
    return {
      install: [
        'Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0',
        'Set-Service -Name sshd -StartupType Automatic',
        'Start-Service sshd'
      ].join('\n'),
      addKey: [
        `$line = '${line}'`,
        `if (whoami /groups | Select-String 'S-1-5-32-544') { $f = "$env:ProgramData\\ssh\\administrators_authorized_keys" } else { $f = "$env:USERPROFILE\\.ssh\\authorized_keys"; New-Item -ItemType Directory -Force -Path (Split-Path $f) | Out-Null }`,
        'Add-Content -Path $f -Value $line -Encoding ascii',
        `if ($f -like "$env:ProgramData*") { icacls $f /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F' | Out-Null }`
      ].join('\n'),
      // 装 OpenSSH 服务时 Windows 会自带一条放行所有来源的 22 端口规则；这里把它收紧到虚拟网段，没有就新建一条收紧的
      firewall: host && remoteAddress
        ? [
            `if (Get-NetFirewallRule -Name OpenSSH-Server-In-TCP -ErrorAction SilentlyContinue) {`,
            `  Set-NetFirewallRule -Name OpenSSH-Server-In-TCP -LocalAddress ${host} -RemoteAddress ${remoteAddress}`,
            '} else {',
            `  New-NetFirewallRule -Name OpenSSH-Server-In-TCP -DisplayName 'OpenSSH Server (sshd)' -Direction Inbound -Protocol TCP -LocalPort ${REMOTE_SSH_PORT} -LocalAddress ${host} -RemoteAddress ${remoteAddress} -Action Allow`,
            '}'
          ].join('\n')
        : null,
      remove,
      limitedToNetwork: !!remoteSshAllowedSources(input.host, input.prefix)
    }
  }
  return {
    install: input.platform === 'mac' ? 'sudo systemsetup -setremotelogin on' : null,
    // 原文件末尾没换行时先补一个，不然新行会接在上一把钥匙后面，两行都失效；开着 SELinux 的发行版要给新建的 ~/.ssh 恢复上下文，sshd 才读得到
    addKey: [
      'mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys',
      `{ [ -z "$(tail -c1 ~/.ssh/authorized_keys)" ] || echo >> ~/.ssh/authorized_keys; }`,
      `printf '%s\\n' '${line}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`,
      '{ ! command -v restorecon >/dev/null 2>&1 || restorecon -R ~/.ssh; }'
    ].join(' && '),
    firewall: null,
    remove,
    limitedToNetwork: !!remoteSshAllowedSources(input.host, input.prefix)
  }
}

// ---------- 一键配置：先识别这台电脑上已有的 SSH 服务，按它自己的配置来，不重装、不改它的配置文件 ----------

/** 已装的 sshd 是哪一种：系统可选功能、Win32-OpenSSH 安装包（MSI / GitHub 压缩包）、Cygwin、Git for Windows，或认不出 */
export type RemoteSshServiceKind = 'capability' | 'win32-openssh' | 'cygwin' | 'git' | 'other'

export interface RemoteSshServiceInfo {
  name: string
  /** 服务的可执行文件路径（Win32_Service.PathName） */
  path: string
  state: string
  startMode: string
}

export function sshServiceKind(path: string): RemoteSshServiceKind {
  const p = path.replace(/\//g, '\\').toLowerCase()
  if (/\\windows\\system32\\openssh\\sshd\.exe/.test(p)) return 'capability'
  if (/cygwin/.test(p) || /\\cygrunsrv\.exe/.test(p)) return 'cygwin'
  if (/\\git\\usr\\(?:s?bin)\\/.test(p)) return 'git'
  if (/\\openssh(?:-win(?:32|64|arm64))?\\sshd\.exe/.test(p)) return 'win32-openssh'
  return 'other'
}

export interface SshdConfig {
  port: number
  listenAddresses: string[]
  pubkeyAuthentication: boolean
  /** 全局的 AuthorizedKeysFile（可能多个，空格分开）；没写时是 sshd 的默认值 */
  authorizedKeysFiles: string[]
  /** Match Group administrators 块里的 AuthorizedKeysFile；没有这个块为 null */
  adminAuthorizedKeysFiles: string[] | null
}

const DEFAULT_AUTHORIZED_KEYS = ['.ssh/authorized_keys']

function splitConfigArgs(value: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(value))) out.push(m[1] ?? m[2]!)
  return out
}

/**
 * 读 sshd_config：只认这里用得到的几项。和 sshd 一样，同一项以第一次出现为准；
 * Match 之后的行只对匹配的连接生效，这里只关心 Match Group administrators 里的授权文件
 */
export function parseSshdConfig(text: string | null | undefined): SshdConfig {
  const config: SshdConfig = { port: REMOTE_SSH_PORT, listenAddresses: [], pubkeyAuthentication: true, authorizedKeysFiles: DEFAULT_AUTHORIZED_KEYS, adminAuthorizedKeysFiles: null }
  if (!text) return config
  const seen = new Set<string>()
  let block: 'global' | 'admin' | 'other' = 'global'
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim()
    if (!line) continue
    const match = /^(\S+?)(?:\s*=\s*|\s+)(.*)$/.exec(line)
    if (!match) continue
    const key = match[1]!.toLowerCase()
    const args = splitConfigArgs(match[2] ?? '')
    if (key === 'match') {
      const criteria = args.map((a) => a.toLowerCase())
      const groupAt = criteria.indexOf('group')
      block = groupAt >= 0 && (criteria[groupAt + 1] ?? '').split(',').includes('administrators') && criteria.length === 2 ? 'admin' : 'other'
      continue
    }
    if (block === 'admin') {
      if (key === 'authorizedkeysfile' && config.adminAuthorizedKeysFiles === null) config.adminAuthorizedKeysFiles = args
      continue
    }
    if (block === 'other') continue
    if (key === 'listenaddress') { if (args[0]) config.listenAddresses.push(args[0]); continue }
    if (seen.has(key)) continue
    seen.add(key)
    if (key === 'port') {
      const port = Number(args[0])
      if (Number.isInteger(port) && port > 0 && port < 65536) config.port = port
    } else if (key === 'pubkeyauthentication') {
      config.pubkeyAuthentication = (args[0] ?? '').toLowerCase() !== 'no'
    } else if (key === 'authorizedkeysfile') {
      config.authorizedKeysFiles = args.length ? args : DEFAULT_AUTHORIZED_KEYS
    }
  }
  return config
}

/** 把 sshd 授权文件路径里的 __PROGRAMDATA__、%h、%u、%% 展开；相对路径相对用户主目录。认不出的 %x 返回 null */
export function resolveAuthorizedKeysPath(pattern: string, ctx: { home: string; user: string; programData: string }): string | null {
  if (!pattern || pattern.toLowerCase() === 'none') return null
  let bad = false
  let out = pattern.replace(/__PROGRAMDATA__/gi, ctx.programData).replace(/%(.)/g, (_all, c: string) => {
    if (c === '%') return '%'
    if (c === 'h') return ctx.home
    if (c === 'u') return ctx.user
    bad = true
    return ''
  })
  if (bad) return null
  out = out.replace(/\//g, '\\')
  if (!/^[A-Za-z]:\\/.test(out) && !out.startsWith('\\\\')) out = `${ctx.home.replace(/[\\/]+$/, '')}\\${out.replace(/^\\+/, '')}`
  return out
}

export interface RemoteSshDetected {
  service: RemoteSshServiceInfo | null
  /** sshd_config 的内容；读不到为 null */
  configText: string | null
  /** 当前登录的账户在不在本机管理员组（UAC 下也算） */
  isAdmin: boolean
  home: string
  user: string
  programData: string
}

export type RemoteSshManualReason = 'foreign-sshd' | 'pubkey-off' | 'keys-file' | 'no-range'

export interface RemoteSshPlan {
  /** 没有 sshd，要装；装哪个由提权脚本决定（先系统可选功能，失败再用官方安装包） */
  install: boolean
  serviceKind: RemoteSshServiceKind | null
  /** 已有服务没在运行，要启动 */
  start: boolean
  port: number
  /** 这台设备的公钥写到哪个授权文件 */
  keyFile: string
  /** 授权文件在 ProgramData 里（管理员账户），只能在提权脚本里写；否则砚直接以当前用户写 */
  keyFileElevated: boolean
  /** sshd 只监听特定地址且不含当前地址：SSH 可能连不上，提示但不改它的配置 */
  listenWarning: boolean
}

/** 按检测结果定方案；Cygwin、Git 的 sshd 和关掉公钥登录的配置不自动改，交给用户手动 */
export function planWindowsSsh(detected: RemoteSshDetected, host: string): { ok: true; plan: RemoteSshPlan } | { ok: false; reason: RemoteSshManualReason } {
  if (!remoteSshAllowedSources(host)) return { ok: false, reason: 'no-range' }
  const kind = detected.service ? sshServiceKind(detected.service.path) : null
  if (kind && kind !== 'capability' && kind !== 'win32-openssh') return { ok: false, reason: 'foreign-sshd' }
  const config = parseSshdConfig(detected.configText)
  if (!config.pubkeyAuthentication) return { ok: false, reason: 'pubkey-off' }
  // 新装的 Win32-OpenSSH 默认配置里有 Match Group administrators → administrators_authorized_keys
  const adminFiles = detected.service ? config.adminAuthorizedKeysFiles : ['__PROGRAMDATA__/ssh/administrators_authorized_keys']
  const patterns = detected.isAdmin && adminFiles ? adminFiles : config.authorizedKeysFiles
  const keyFile = patterns.length ? resolveAuthorizedKeysPath(patterns[0]!, detected) : null
  if (!keyFile) return { ok: false, reason: 'keys-file' }
  const programData = detected.programData.replace(/[\\/]+$/, '').toLowerCase()
  const listen = config.listenAddresses.map((a) => a.replace(/:\d+$/, '').replace(/^\[|\]$/g, ''))
  return {
    ok: true,
    plan: {
      install: !detected.service,
      serviceKind: kind,
      start: !!detected.service && detected.service.state.toLowerCase() !== 'running',
      port: config.port,
      keyFile,
      keyFileElevated: keyFile.toLowerCase().startsWith(`${programData}\\`),
      listenWarning: listen.length > 0 && !listen.some((a) => a === (remoteSshTunnelOnly(host) ? '127.0.0.1' : host.trim()) || a === '0.0.0.0' || a === '::')
    }
  }
}
