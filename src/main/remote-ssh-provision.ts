// SSH 完全控制的一键配置（被控端，目前只有 Windows）。
// 用户在设置里打开开关、确认红色提示后，砚经一次 Windows 管理员确认（UAC）运行一段 PowerShell：
// 先识别已有的 sshd，有就用它、按它自己的 sshd_config 来；没有才装（先用系统可选功能，失败再用微软签名的官方安装包），
// 加这台设备那一行授权、建一条只放行虚拟网段的防火墙规则。关开关或吊销设备时同样经一次确认删掉那一行；
// 最后一台设备收回时删掉防火墙规则；sshd 是砚装的、而且没有别的钥匙在用时停掉，原来就有的恢复成第一次打开前的启动方式和运行状态。
// 提权被拒、UAC 关闭又不是管理员、装不上，都退回到设置页里可复制的命令。

import { readStrictJson, validatePersistedDocument } from './persisted-document'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import {
  planWindowsSsh,
  remoteNetworkKind,
  remoteSshAuthorizedLine,
  remoteSshKeyTag,
  remoteSshSourceRange,
  remoteSshTunnelOnly,
  windowsRemoveKeyBlock,
  type RemoteSshDetected,
  type RemoteSshPlan,
  type RemoteSshServiceInfo
} from '../shared/remote-ssh'
import type { RemoteSshJob, RemoteSshJobReason, RemoteSshStatus } from '../shared/remote-protocol'

export const INKSTONE_FIREWALL_RULE = 'Inkstone-SSH'
const OPENSSH_RELEASES = 'https://api.github.com/repos/PowerShell/Win32-OpenSSH/releases?per_page=10'
export const EXIT_CANCELLED = 1_001_223
export const EXIT_NOT_ELEVATED = 5

/** PowerShell 单引号字面量；拒绝换行和控制字符 */
export function psq(value: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error('unsafe value')
  return `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, "''")}'`
}

function psArray(values: string[]): string {
  return `@(${values.map(psq).join(', ')})`
}

/** 提权脚本的公共开头：确认真的拿到了管理员权限，进度写一行、结果写一个 JSON */
export function prelude(progressFile: string, resultFile: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$progress = ${psq(progressFile)}`,
    `$resultFile = ${psq(resultFile)}`,
    '$r = [ordered]@{ ok = $false }',
    'function Step([string]$s) { $r.step = $s; Add-Content -LiteralPath $progress -Value $s -Encoding utf8 }',
    'function Done([int]$code) { $r | ConvertTo-Json -Compress | Set-Content -LiteralPath $resultFile -Encoding utf8; exit $code }',
    '$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()',
    // UAC 关着、当前又不是管理员时，「以管理员身份运行」会悄悄以普通权限跑起来
    `if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { $r.error = 'not_elevated'; Done ${EXIT_NOT_ELEVATED} }`
  ].join('\n')
}

/** 写入 ProgramData 下的管理员授权文件时按 sshd 的要求收紧权限。 */
function keyBlock(file: string, tag: string, line: string): string {
  return [
    `$f = ${psq(file)}`,
    'New-Item -ItemType Directory -Force -Path (Split-Path -Parent $f) | Out-Null',
    '$lines = @()',
    `if (Test-Path -LiteralPath $f) { $lines = @(Get-Content -LiteralPath $f | Where-Object { $_ -notlike ${psq(`*${tag}*`)} }) }`,
    `$lines += ${psq(line)}`,
    'Set-Content -LiteralPath $f -Value $lines -Encoding ascii',
    "icacls $f /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F' | Out-Null"
  ].filter(Boolean).join('\n')
}

/**
 * 装 OpenSSH（服务端或客户端）：先用系统可选功能，家庭版、公司 WSUS、离线时常装不上，
 * 再改用 GitHub 上微软签名的 Win32-OpenSSH 安装包
 */
export function opensshInstallBlock(feature: 'Server' | 'Client'): string {
  const server = feature === 'Server'
  const present = server
    ? '(Get-Service -Name sshd -ErrorAction SilentlyContinue)'
    : "((Test-Path -LiteralPath (Join-Path $env:SystemRoot 'System32\\OpenSSH\\ssh.exe')) -or (Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'OpenSSH\\ssh.exe')))"
  return [
    "Step 'install'",
    server ? '$before = @(Get-NetFirewallRule -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })' : '',
    'try {',
    `  $cap = Get-WindowsCapability -Online -Name ${psq(`OpenSSH.${feature}*`)} | Select-Object -First 1`,
    `  if (-not $cap) { throw ${psq(`OpenSSH.${feature} is not offered on this Windows`)} }`,
    "  if ($cap.State -ne 'Installed') { Add-WindowsCapability -Online -Name $cap.Name | Out-Null }",
    "  $r.installedBy = 'capability'",
    '} catch { $r.capabilityError = $_.Exception.Message }',
    `if (-not ${present}) {`,
    "  Step 'install-msi'",
    '  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12',
    "  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'ARM64' } elseif ([Environment]::Is64BitOperatingSystem) { 'Win64' } else { 'Win32' }",
    `  $releases = Invoke-RestMethod -UseBasicParsing -Uri ${psq(OPENSSH_RELEASES)} -Headers @{ 'User-Agent' = 'Inkstone' }`,
    '  $asset = $null',
    '  foreach ($rel in (@($releases | Where-Object { -not $_.prerelease }) + @($releases | Where-Object { $_.prerelease }))) { $asset = $rel.assets | Where-Object { $_.name -like "OpenSSH-$arch-*.msi" } | Select-Object -First 1; if ($asset) { break } }',
    "  if (-not $asset) { throw 'No OpenSSH installer found for this computer' }",
    // 下载到只有管理员能写的新目录，校验签名后再装，避免普通权限的程序在校验和安装之间换掉文件
    "  $d = Join-Path $env:ProgramData ('Inkstone-ssh-' + [guid]::NewGuid().ToString('N'))",
    '  New-Item -ItemType Directory -Force -Path $d | Out-Null',
    "  icacls $d /inheritance:r /grant '*S-1-5-32-544:(OI)(CI)F' /grant '*S-1-5-18:(OI)(CI)F' | Out-Null",
    "  $msi = Join-Path $d 'openssh.msi'",
    '  try {',
    '    Invoke-WebRequest -UseBasicParsing -Uri $asset.browser_download_url -OutFile $msi',
    '    $sig = Get-AuthenticodeSignature -FilePath $msi',
    "    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') { throw 'The OpenSSH installer is not signed by Microsoft' }",
    `    $p = Start-Process -FilePath msiexec.exe -ArgumentList @('/i', ('"' + $msi + '"'), ${psq(`ADDLOCAL=${feature}`)}, '/qn', '/norestart') -Wait -PassThru`,
    '    if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { throw ("msiexec exit " + $p.ExitCode) }',
    '  } finally { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }',
    "  $r.installedBy = 'msi'",
    '}',
    `if (-not ${present}) { throw ${psq(`OpenSSH ${feature} is still missing`)} }`,
    '$r.installed = $true',
    // 新装的 sshd 自带一条对所有来源放行 22 端口的规则，关掉它，只留砚那条收紧过的
    server ? "$r.disabledRules = @(Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Name -and ($_.Name -like '*ssh*' -or $_.DisplayName -like '*ssh*') } | ForEach-Object { Disable-NetFirewallRule -Name $_.Name; $_.Name })" : ''
  ].filter(Boolean).join('\n')
}

/** 控制端：经一次管理员确认装 OpenSSH 客户端 */
export function windowsClientInstallScript(progressFile: string, resultFile: string): string {
  return [
    prelude(progressFile, resultFile),
    'try {',
    opensshInstallBlock('Client'),
    '$r.ok = $true',
    '} catch { $r.error = $_.Exception.Message }',
    'Done 0'
  ].join('\n')
}

export interface WindowsSetupInput {
  plan: RemoteSshPlan
  host: string
  line: string
  tag: string
  progressFile: string
  resultFile: string
}

/** 打开开关时在提权后运行的脚本 */
export function windowsSetupScript(input: WindowsSetupInput): string {
  const { plan } = input
  const remoteAddress = remoteNetworkKind(input.host) === 'lan' ? 'LocalSubnet' : remoteSshSourceRange(input.host)
  // 只走加密隧道时 sshd 只接本机来的连接，不开防火墙
  const tunnelOnly = remoteSshTunnelOnly(input.host)
  if (!remoteAddress && !tunnelOnly) throw new Error('no range')
  const install = plan.install ? opensshInstallBlock('Server') : ''
  return [
    prelude(input.progressFile, input.resultFile),
    'try {',
    install,
    "Step 'start'",
    '$svc = Get-Service -Name sshd',
    '$r.previousStartType = [string]$svc.StartType',
    "$r.wasRunning = ($svc.Status -eq 'Running')",
    "if ($svc.StartType -ne 'Automatic') { Set-Service -Name sshd -StartupType Automatic }",
    'if (-not $r.wasRunning) { Start-Service -Name sshd }',
    plan.keyFileElevated ? ["Step 'key'", keyBlock(plan.keyFile, input.tag, input.line), '$r.keyWritten = $true'].join('\n') : '',
    remoteAddress ? [
      "Step 'firewall'",
      `Remove-NetFirewallRule -Name ${psq(INKSTONE_FIREWALL_RULE)} -ErrorAction SilentlyContinue`,
      `New-NetFirewallRule -Name ${psq(INKSTONE_FIREWALL_RULE)} -DisplayName 'Inkstone SSH' -Direction Inbound -Protocol TCP -LocalPort ${plan.port} -LocalAddress ${psq(input.host)} -RemoteAddress ${psq(remoteAddress)} -Action Allow -Profile Any | Out-Null`
    ].join('\n') : '',
    '$r.ok = $true',
    '} catch { $r.error = $_.Exception.Message }',
    'Done 0'
  ].filter(Boolean).join('\n')
}

export interface WindowsCleanupInput {
  tag: string
  /** 可能写过这台设备那一行的授权文件（提权后删） */
  keyFiles: string[]
  /** 最后一台设备收回：删防火墙规则，必要时停 sshd */
  last: boolean
  /** sshd 是砚装的：没有别的钥匙在用时停掉 */
  stopService: boolean
  /** sshd 原来就有：收回最后一台时恢复成第一次打开开关前的启动方式和运行状态 */
  restoreService?: SshServiceBefore
  /** 判断「有没有别的钥匙在用」要看的授权文件（含当前用户自己的） */
  inspectFiles: string[]
  progressFile: string
  resultFile: string
}

/** 已经是目标状态时不申请服务写权限；确实要改启动方式时只要求更改配置的权限。 */
function restoreSshService({ startType, running }: SshServiceBefore): string {
  const mode = { Automatic: 'auto', Manual: 'demand', Disabled: 'disabled' }[startType]
  return [
    '$svc = Get-Service -Name sshd',
    running ? '' : "if ($svc.Status -ne 'Stopped') { Stop-Service -Name sshd -Force -ErrorAction Stop }",
    `if ($svc.StartType -ne ${psq(startType)}) {`,
    `  $output = & ([IO.Path]::Combine([Environment]::SystemDirectory, 'sc.exe')) config sshd start= ${mode}`,
    '  if ($LASTEXITCODE -ne 0) { throw "sc.exe config sshd ($LASTEXITCODE): $output" }',
    '}'
  ].filter(Boolean).join('\n')
}

/** 关开关、吊销设备时在提权后运行的脚本 */
export function windowsCleanupScript(input: WindowsCleanupInput): string {
  const keys = input.keyFiles.map((file) => `$f = ${psq(file)}\n${windowsRemoveKeyBlock(input.tag)}`).join('\n')
  return [
    prelude(input.progressFile, input.resultFile),
    'try {',
    "Step 'key'",
    keys,
    '$r.keyRemoved = $true',
    input.last ? ["Step 'firewall'", `Get-NetFirewallRule -Name '${INKSTONE_FIREWALL_RULE}*' | Where-Object { $_.Name -eq '${INKSTONE_FIREWALL_RULE}' } | Remove-NetFirewallRule`].join('\n') : '',
    input.last && input.stopService ? [
      "Step 'service'",
      '$foreign = $false',
      `foreach ($k in ${psArray(input.inspectFiles)}) { if (Test-Path -LiteralPath $k) { if (@(Get-Content -LiteralPath $k | Where-Object { $_.Trim() -and -not $_.Trim().StartsWith('#') -and $_ -notlike '*inkstone-device-*' }).Count -gt 0) { $foreign = $true } } }`,
      "if ($foreign) { $r.keptService = 'other-keys' } else {",
      restoreSshService({ startType: 'Manual', running: false }),
      '$r.stopped = $true',
      '}'
    ].join('\n') : '',
    input.last && !input.stopService && input.restoreService ? [
      "Step 'service'",
      restoreSshService(input.restoreService),
      '$r.restored = $true'
    ].filter(Boolean).join('\n') : '',
    '$r.ok = $true',
    '} catch { $r.error = $_.Exception.Message }',
    'Done 0'
  ].filter(Boolean).join('\n')
}

export interface SshServiceBefore {
  startType: 'Automatic' | 'Manual' | 'Disabled'
  running: boolean
}

/** 打开脚本记下的 sshd 原状态；认不出的启动方式不恢复 */
export function serviceBeforeOf(result: Record<string, unknown> | null | undefined): SshServiceBefore | null {
  const startType = result?.previousStartType
  if (startType !== 'Automatic' && startType !== 'Manual' && startType !== 'Disabled') return null
  if (typeof result?.wasRunning !== 'boolean') return null
  return { startType, running: result.wasRunning }
}

/**
 * 提权运行：脚本写进文件，提权进程的命令行里只带一个很短的引导，读入文件、核对 SHA-256、从内存执行，
 * 这样普通权限的程序在用户点「是」之前换掉文件也没用
 */
export function elevatedBootstrap(scriptFile: string, sha256: string): string {
  return [
    `$b = [IO.File]::ReadAllBytes(${psq(scriptFile)})`,
    "$h = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-', '')",
    `if ($h -ne ${psq(sha256.toUpperCase())}) { exit 97 }`,
    '& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString($b)))'
  ].join('; ')
}

function encodePs(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

export interface ElevatedRun {
  /** 提权进程的退出码；用户在 UAC 里点「否」为 EXIT_CANCELLED */
  exitCode: number
  result: Record<string, unknown> | null
}

export type RunElevated = (script: string, workDir: string, onProgress: (step: string) => void) => Promise<ElevatedRun>

function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, '')
}

/** Windows：经 Start-Process -Verb RunAs 弹出 UAC，等提权进程结束 */
export const runElevatedWindows: RunElevated = async (script, workDir, onProgress) => {
  const scriptFile = join(workDir, 'run.ps1')
  const progressFile = join(workDir, 'progress.txt')
  const resultFile = join(workDir, 'result.json')
  const bytes = Buffer.from(script, 'utf8')
  await writeFile(scriptFile, bytes)
  const sha = createHash('sha256').update(bytes).digest('hex')
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const outer = [
    '$enc = $env:INKSTONE_ELEVATED',
    'try {',
    `  $p = Start-Process -FilePath ${psq(powershell)} -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc)`,
    '  exit $p.ExitCode',
    '} catch {',
    '  $e = $_.Exception',
    '  while ($e) { if ($e -is [ComponentModel.Win32Exception]) { exit (1000000 + $e.NativeErrorCode) }; $e = $e.InnerException }',
    '  exit 999',
    '}'
  ].join('\n')
  let seen = ''
  const poll = setInterval(() => {
    void readFile(progressFile, 'utf8').then((text) => {
      const last = stripBom(text).trim().split(/\r?\n/).pop() ?? ''
      if (last && last !== seen) {
        seen = last
        onProgress(last)
      }
    }, () => undefined)
  }, 400)
  try {
    const exitCode = await new Promise<number>((resolve) => {
      const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePs(outer)], {
        windowsHide: true,
        stdio: 'ignore',
        env: { ...process.env, INKSTONE_ELEVATED: encodePs(elevatedBootstrap(scriptFile, sha)) }
      })
      child.on('error', () => resolve(998))
      child.on('exit', (code) => resolve(code ?? 998))
    })
    const result = await readFile(resultFile, 'utf8').then((text) => JSON.parse(stripBom(text)) as Record<string, unknown>, () => null)
    return { exitCode, result }
  } finally {
    clearInterval(poll)
  }
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024 }, (_error, stdout) => resolve(String(stdout ?? '')))
  })
}

/** 解析 Win32_Service 查询结果；名叫 sshd 的优先，其次 Cygwin 的 cygsshd 等 */
export function pickSshService(json: string): RemoteSshServiceInfo | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(json.trim() || 'null')
  } catch {
    return null
  }
  const list = (Array.isArray(parsed) ? parsed : parsed ? [parsed] : []) as Array<Record<string, unknown>>
  const services = list
    .map((s) => ({ name: String(s.Name ?? ''), path: String(s.PathName ?? ''), state: String(s.State ?? ''), startMode: String(s.StartMode ?? '') }))
    .filter((s) => s.name && /sshd/i.test(`${s.name} ${s.path}`))
  return services.find((s) => s.name.toLowerCase() === 'sshd') ?? services[0] ?? null
}

/** 不提权就能做的检测：服务、sshd_config、账户是不是管理员 */
export async function detectWindowsSsh(): Promise<RemoteSshDetected> {
  const programData = process.env.ProgramData || 'C:\\ProgramData'
  const json = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Service | Where-Object { $_.Name -like '*sshd*' -or $_.PathName -like '*sshd*' } | Select-Object Name,PathName,State,StartMode | ConvertTo-Json -Compress"])
  const service = pickSshService(json)
  const configText = await readFile(join(programData, 'ssh', 'sshd_config'), 'utf8').catch(() => null)
  const groups = await run(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'), ['/groups', '/fo', 'csv', '/nh'])
  return {
    service,
    configText,
    isAdmin: groups.includes('S-1-5-32-544'),
    home: homedir(),
    user: userInfo().username,
    programData
  }
}

/** 当前用户自己的授权文件不用提权，砚直接写 */
export async function editUserKeyFile(file: string, tag: string, line: string | null): Promise<void> {
  const current = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  const kept = (current ?? '').split(/(?<=\n)/).filter((row) => {
    const text = row.trimEnd()
    return !text.endsWith(` ${tag}`) && !text.endsWith(`\t${tag}`)
  }).join('')
  if (!line && (current === null || current === kept)) return
  const next = line ? `${kept}${kept && !kept.endsWith('\n') ? '\n' : ''}${line}\n` : kept
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, next, 'utf8')
  await rename(temporary, file)
}

interface StateFile {
  version: 1
  /** sshd 是砚装的；只有这样收回最后一台设备时才会停掉它 */
  installedByInkstone?: boolean
  /** 第一台设备打开前 sshd 的状态（sshd 不是砚装的时候记），收回最后一台时恢复 */
  serviceBefore?: SshServiceBefore
  /** 已经写过授权行的设备，以及写在哪个文件 */
  devices: Record<string, { keyFile: string; elevated: boolean }>
}

export interface RemoteSshProvisionerDeps {
  dir: string
  platform?: NodeJS.Platform
  detect?: () => Promise<RemoteSshDetected>
  runElevated?: RunElevated
  editUserKey?: typeof editUserKeyFile
  log?: (text: string, level?: 'info' | 'error') => void
  now?: () => number
}

const REASONS: Record<string, RemoteSshJobReason> = { 'foreign-sshd': 'foreign-sshd', 'pubkey-off': 'pubkey-off', 'keys-file': 'keys-file', 'no-range': 'no-range' }

export class RemoteSshProvisioner {
  private readonly file: string
  private readonly platform: NodeJS.Platform
  private state: StateFile | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private readonly jobs = new Map<string, RemoteSshJob>()

  constructor(private readonly deps: RemoteSshProvisionerDeps) {
    this.file = join(deps.dir, 'remote-ssh-state.json')
    this.platform = deps.platform ?? process.platform
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private async load(): Promise<StateFile> {
    if (this.state) return this.state
    const parsed = await readStrictJson<StateFile>(this.file, (value) => {
      const state = validatePersistedDocument(value, { devices: 'object' }) as unknown as StateFile
      if (state.version !== 1 || (state.installedByInkstone !== undefined && typeof state.installedByInkstone !== 'boolean')) throw new TypeError(this.file)
      for (const [id, entry] of Object.entries(state.devices)) {
        if (!remoteSshKeyTag(id) || typeof entry?.keyFile !== 'string' || !entry.keyFile.trim() || typeof entry.elevated !== 'boolean') throw new TypeError(this.file)
      }
      if (state.serviceBefore !== undefined && !serviceBeforeOf({ previousStartType: state.serviceBefore?.startType, wasRunning: state.serviceBefore?.running })) throw new TypeError(this.file)
      return state
    }, () => ({ version: 1, devices: {} }))
    this.state ??= parsed
    return this.state
  }

  private async save(): Promise<void> {
    if (!this.state) return
    await mkdir(this.deps.dir, { recursive: true })
    const temporary = `${this.file}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify(this.state, null, 2), 'utf8')
    await rename(temporary, this.file)
  }

  /** 设置页看的状态：能不能一键配置、哪些设备已写过授权、正在跑或失败的任务 */
  async status(): Promise<RemoteSshStatus> {
    const state = await this.load()
    return { auto: this.platform === 'win32', provisioned: Object.keys(state.devices), installedByInkstone: !!state.installedByInkstone, jobs: [...this.jobs.values()] }
  }

  /** 等排队的任务都跑完（测试和退出时用） */
  idle(): Promise<void> {
    return this.queue.then(() => undefined, () => undefined)
  }

  private enqueue(deviceId: string, action: RemoteSshJob['action'], work: (job: RemoteSshJob) => Promise<void>): Promise<RemoteSshJob> {
    const job: RemoteSshJob = { deviceId, action, phase: 'running', at: this.now() }
    this.jobs.set(deviceId, job)
    const task = this.queue.then(async () => {
      if (this.jobs.get(deviceId) !== job) return
      try {
        await work(job)
        if (job.phase === 'running') job.phase = 'done'
      } catch (error) {
        job.phase = 'failed'
        job.reason ??= 'failed'
        job.error ??= error instanceof Error ? error.message : String(error)
      }
      job.at = this.now()
      this.deps.log?.(`SSH ${action} ${job.phase}${job.reason ? ` (${job.reason})` : ''}`, job.phase === 'failed' ? 'error' : 'info')
    })
    this.queue = task.catch(() => undefined)
    return task.then(() => job)
  }

  private async elevated(job: RemoteSshJob, build: (files: { progressFile: string; resultFile: string }) => string): Promise<Record<string, unknown> | null> {
    const runElevated = this.deps.runElevated ?? runElevatedWindows
    await mkdir(this.deps.dir, { recursive: true })
    const workDir = await mkdtemp(join(this.deps.dir, 'ssh-run-'))
    try {
      const script = build({ progressFile: join(workDir, 'progress.txt'), resultFile: join(workDir, 'result.json') })
      job.step = 'elevate'
      const { exitCode, result } = await runElevated(script, workDir, (step) => { job.step = step })
      if (exitCode === EXIT_CANCELLED) {
        job.phase = 'failed'
        job.reason = 'declined'
        return null
      }
      if (exitCode === EXIT_NOT_ELEVATED || result?.error === 'not_elevated') {
        job.phase = 'failed'
        job.reason = 'not-elevated'
        return null
      }
      if (!result) {
        job.phase = 'failed'
        job.reason = 'failed'
        job.error = `exit ${exitCode}`
        return null
      }
      if (typeof result.step === 'string') job.step = result.step
      if (result.ok !== true) {
        job.phase = 'failed'
        job.reason = result.step === 'install-msi' || result.step === 'install' ? 'install-failed' : 'failed'
        job.error = [result.capabilityError, result.error].filter((v) => typeof v === 'string' && v).join(' / ') || `exit ${exitCode}`
      }
      return result
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** 打开开关后：检测、提权配置、记下写在哪 */
  enable(input: { deviceId: string; publicKey: string; host: string; prefix?: number }): Promise<RemoteSshJob> {
    return this.enqueue(input.deviceId, 'enable', async (job) => {
      if (this.platform !== 'win32') {
        job.phase = 'failed'
        job.reason = 'unsupported'
        return
      }
      const tag = remoteSshKeyTag(input.deviceId)
      const line = remoteSshAuthorizedLine(input)
      if (!tag || !line) throw new Error('invalid device or key')
      const state = await this.load()
      job.step = 'detect'
      const detected = await (this.deps.detect ?? detectWindowsSsh)()
      const planned = planWindowsSsh(detected, input.host)
      if (!planned.ok) {
        job.phase = 'failed'
        job.reason = REASONS[planned.reason] ?? 'failed'
        return
      }
      const { plan } = planned
      if (plan.listenWarning) job.warning = 'listen'
      const result = await this.elevated(job, (files) => windowsSetupScript({ plan, host: input.host, line, tag, ...files }))
      if (result?.installed === true) state.installedByInkstone = true
      // 只记第一次：之后再打开时 sshd 已经被砚启动过，那时读到的不是用户原来的状态
      const before = serviceBeforeOf(result)
      if (before && !state.installedByInkstone && !state.serviceBefore && !Object.keys(state.devices).length) state.serviceBefore = before
      if (result?.keyWritten === true) state.devices[input.deviceId] = { keyFile: plan.keyFile, elevated: true }
      if (result?.ok === true && !plan.keyFileElevated) {
        job.step = 'key'
        await (this.deps.editUserKey ?? editUserKeyFile)(plan.keyFile, tag, line)
        state.devices[input.deviceId] = { keyFile: plan.keyFile, elevated: false }
      }
      await this.save()
    })
  }

  /** 关开关或吊销后：删掉那一行；最后一台时删防火墙规则，砚装的 sshd 没人用就停掉 */
  /** 没写过授权的设备不用清理，返回 null（同时清掉之前失败的打开任务） */
  async disable(input: { deviceId: string }): Promise<RemoteSshJob | null> {
    const tag = remoteSshKeyTag(input.deviceId)
    const pending = this.jobs.get(input.deviceId)
    const enabling = pending?.action === 'enable' && pending.phase === 'running'
    if (!tag || this.platform !== 'win32' || (!enabling && !(await this.load()).devices[input.deviceId])) {
      if (pending?.phase !== 'running') this.jobs.delete(input.deviceId)
      return null
    }
    return this.enqueue(input.deviceId, 'disable', async (job) => {
      const state = await this.load()
      const entry = state.devices[input.deviceId]
      if (!entry) return
      const last = Object.keys(state.devices).every((id) => id === input.deviceId)
      if (!entry.elevated) {
        job.step = 'key'
        await (this.deps.editUserKey ?? editUserKeyFile)(entry.keyFile, tag, null)
        job.keyRemoved = true
      }
      if (entry.elevated || last) {
        const detected = await (this.deps.detect ?? detectWindowsSsh)().catch(() => null)
        const userFile = detected ? resolveUserKeys(detected) : null
        const result = await this.elevated(job, (files) => windowsCleanupScript({
          tag,
          keyFiles: entry.elevated ? [entry.keyFile] : [],
          last,
          stopService: !!state.installedByInkstone,
          ...(state.serviceBefore ? { restoreService: state.serviceBefore } : {}),
          inspectFiles: [...new Set([entry.keyFile, ...(userFile ? [userFile] : []), ...Object.values(state.devices).map((d) => d.keyFile)])],
          ...files
        }))
        if (result?.keyRemoved === true) job.keyRemoved = true
        if (result?.ok !== true) return
        if (result.stopped === true) state.installedByInkstone = false
        if (result.restored === true) delete state.serviceBefore
        if (result.keptService === 'other-keys') job.warning = 'kept-service'
      }
      delete state.devices[input.deviceId]
      await this.save()
    })
  }
}

function resolveUserKeys(detected: RemoteSshDetected): string | null {
  return `${detected.home.replace(/[\\/]+$/, '')}\\.ssh\\authorized_keys`
}
