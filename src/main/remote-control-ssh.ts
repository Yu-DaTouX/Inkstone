// 控制端的 SSH：自己生成一把 ed25519 钥匙（只放在本机用户数据目录），公钥经已配对的隧道交给被控端；
// 被控端打开开关、配置好以后，这里用本机的 OpenSSH 客户端开一个终端窗口；Windows 上没有客户端时可经一次管理员确认装上。
// 砚不内置 SSH 客户端，也不改用户的 ~/.ssh：钥匙、known_hosts、ssh 配置都是砚自己目录里的专用文件。

import { execFile, spawn } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { parseSshEd25519PublicKey, parseSshHostKey, REMOTE_SSH_HOST_ALIAS } from '../shared/remote-ssh'
import type { RemoteSshClientInstallResult, RemoteSshOpenResult, RemoteSshTarget } from '../shared/remote-control'
import { EXIT_CANCELLED, EXIT_NOT_ELEVATED, runElevatedWindows, windowsClientInstallScript, type RunElevated } from './remote-ssh-provision'
import { pick } from '../shared/ui-lang'

const KEY_FILE = 'id_ed25519'
const KEY_COMMENT = 'inkstone-controller'

function sshString(data: Buffer | string): Buffer {
  const body = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.length)
  return Buffer.concat([length, body])
}

function uint32(value: number): Buffer {
  const out = Buffer.alloc(4)
  out.writeUInt32BE(value >>> 0)
  return out
}

export function ed25519PublicBlob(publicKey: Buffer): Buffer {
  return Buffer.concat([sshString('ssh-ed25519'), sshString(publicKey)])
}

/** OpenSSH 自己的私钥格式（openssh-key-v1，不加密）；Windows 自带的 ssh 也认 */
export function encodeOpenSshPrivateKey(seed: Buffer, publicKey: Buffer, comment = KEY_COMMENT, check = randomBytes(4).readUInt32BE()): string {
  const blob = ed25519PublicBlob(publicKey)
  let secret = Buffer.concat([
    uint32(check),
    uint32(check),
    sshString('ssh-ed25519'),
    sshString(publicKey),
    sshString(Buffer.concat([seed, publicKey])),
    sshString(comment)
  ])
  const pad: number[] = []
  for (let i = 1; (secret.length + pad.length) % 8 !== 0; i++) pad.push(i)
  secret = Buffer.concat([secret, Buffer.from(pad)])
  const body = Buffer.concat([
    Buffer.from('openssh-key-v1\0', 'binary'),
    sshString('none'),
    sshString('none'),
    sshString(''),
    uint32(1),
    sshString(blob),
    sshString(secret)
  ]).toString('base64')
  const lines = body.match(/.{1,70}/g) ?? []
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines.join('\n')}\n-----END OPENSSH PRIVATE KEY-----\n`
}

function generateEd25519(): { seed: Buffer; publicKey: Buffer } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const priv = privateKey.export({ format: 'jwk' }) as { d?: string }
  const pub = publicKey.export({ format: 'jwk' }) as { x?: string }
  return { seed: Buffer.from(priv.d ?? '', 'base64url'), publicKey: Buffer.from(pub.x ?? '', 'base64url') }
}

function execText(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 20_000 }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))))
  })
}

/**
 * Windows 上 chmod 不改 ACL，私钥会继承目录给其他账户的读权限，OpenSSH 见到就拒用这把钥匙。
 * 断开继承，只给当前账户（按 SID，不受账户名语言和空格影响）完全控制
 */
async function restrictWindowsFile(file: string): Promise<void> {
  const csv = await execText('whoami', ['/user', '/fo', 'csv', '/nh'])
  const sid = csv.match(/"(S-1-[\d-]+)"/)?.[1]
  if (!sid) throw new Error(pick('读不到当前账户的 SID', 'Cannot read the current account SID'))
  await execText(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe'), [file, '/inheritance:r', '/grant:r', `*${sid}:F`])
}

async function restrictPrivateFile(file: string): Promise<void> {
  if (process.platform === 'win32') await restrictWindowsFile(file)
  else await chmod(file, 0o600)
}

async function writePrivate(file: string, text: string, restrict: (file: string) => Promise<void>): Promise<void> {
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, text, { encoding: 'utf8', mode: 0o600 })
  try {
    await restrict(temporary)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
  await rename(temporary, file)
}

export interface RemoteControlSsh {
  /** 控制端公钥（一行 ssh-ed25519 …），第一次用时生成 */
  publicKey(): Promise<string>
  /** 打开 SSH 终端；不能自动打开时给出可复制的命令 */
  open(target: RemoteSshTarget): Promise<RemoteSshOpenResult>
  /** Windows：经一次管理员确认装 OpenSSH 客户端 */
  installClient(onProgress?: (step: string) => void): Promise<RemoteSshClientInstallResult>
}

export interface RemoteControlSshDeps {
  dir: string
  platform?: NodeJS.Platform
  /** 本窗口开过直连隧道的主机；SSH 只连这些地址 */
  allowedHost(host: string): boolean
  launch?(file: string, args: string[], verbatim: boolean): void
  sshExecutable?(): string | null
  runElevated?: RunElevated
  /** 测试用：Linux 上的终端程序 */
  linuxTerminal?(): string | null
  /** 测试用：把私钥收紧到只有本人可读 */
  restrictFile?(file: string): Promise<void>
}

/** cmd.exe 的 start 一行里不能出现会被 cmd 解释的字符 */
function cmdSafe(value: string): boolean {
  return !/["%^&|<>\r\n]/.test(value)
}

function configQuote(value: string): string {
  return `"${value.replace(/\\/g, '/')}"`
}

function hostOk(host: string): boolean {
  return /^(?:\d{1,3}(?:\.\d{1,3}){3}|[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|[0-9A-Fa-f:]{2,45})$/.test(host)
}

function userOk(user: string): boolean {
  return user.length >= 1 && user.length <= 64 && !/["\\\u0000-\u001f\u007f%]/.test(user)
}

/**
 * Windows 上的 ssh.exe：系统自带的（Win10 1809 起，家庭版也有）、微软安装包装的、Git 带的，
 * 最后再看 PATH 里的绝对路径
 */
export function windowsSshCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const root = env.SystemRoot || 'C:\\Windows'
  const programFiles = [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']].filter((value): value is string => !!value)
  const out = [
    join(root, 'System32', 'OpenSSH', 'ssh.exe'),
    ...programFiles.map((dir) => join(dir, 'OpenSSH', 'ssh.exe')),
    ...programFiles.map((dir) => join(dir, 'Git', 'usr', 'bin', 'ssh.exe')),
    ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Programs', 'Git', 'usr', 'bin', 'ssh.exe')] : []),
    ...String(env.Path ?? env.PATH ?? '').split(';').map((dir) => dir.trim().replace(/^"|"$/g, '')).filter((dir) => /^[A-Za-z]:\\/.test(dir)).map((dir) => join(dir, 'ssh.exe'))
  ]
  return [...new Set(out)]
}

export function windowsSshExecutable(exists: (file: string) => boolean = existsSync, env: NodeJS.ProcessEnv = process.env): string | null {
  return windowsSshCandidates(env).find((file) => exists(file)) ?? null
}

function linuxTerminal(): string | null {
  for (const dir of String(process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue
    const file = join(dir, 'x-terminal-emulator')
    if (existsSync(file)) return file
  }
  return null
}

/** sh 单引号字面量 */
function shq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function createRemoteControlSsh(deps: RemoteControlSshDeps): RemoteControlSsh {
  const platform = deps.platform ?? process.platform
  const keyFile = join(deps.dir, KEY_FILE)
  const restrict = deps.restrictFile ?? restrictPrivateFile
  let pending: Promise<string> | null = null

  const ensureKey = (): Promise<string> => {
    pending ??= (async () => {
      await mkdir(deps.dir, { recursive: true })
      const existing = await readFile(`${keyFile}.pub`, 'utf8').catch(() => '')
      const parsed = parseSshEd25519PublicKey(existing)
      if (parsed && existsSync(keyFile)) {
        // 旧版只 chmod 过，Windows 上权限仍是继承来的，每次启动补收紧一次
        await restrict(keyFile)
        return parsed
      }
      const { seed, publicKey } = generateEd25519()
      if (seed.length !== 32 || publicKey.length !== 32) throw new Error(pick('生成 SSH 密钥失败', 'Failed to generate an SSH key'))
      await writePrivate(keyFile, encodeOpenSshPrivateKey(seed, publicKey), restrict)
      const line = `ssh-ed25519 ${ed25519PublicBlob(publicKey).toString('base64')}`
      await writeFile(`${keyFile}.pub`, `${line} ${KEY_COMMENT}\n`, 'utf8')
      return line
    })().catch((error: unknown) => {
      pending = null
      throw error
    })
    return pending
  }

  return {
    publicKey: ensureKey,
    async open(target) {
      const host = String(target?.host ?? '').replace(/^\[|\]$/g, '')
      const user = String(target?.user ?? '')
      const port = Number(target?.port)
      if (!hostOk(host) || !userOk(user) || !Number.isInteger(port) || port < 1 || port > 65535) {
        return { ok: false, error: pick('SSH 目标无效', 'Invalid SSH target') }
      }
      if (!deps.allowedHost(host)) {
        return { ok: false, error: pick('SSH 只能连到经 Tailscale、Radmin 或局域网直连的电脑，经中继连接时用不了', 'SSH only works for computers connected directly over Tailscale, Radmin or LAN, not through the relay') }
      }
      const hostKeys = (Array.isArray(target.hostKeys) ? target.hostKeys : []).map(parseSshHostKey).filter((key): key is string => !!key).slice(0, 6)
      await ensureKey()
      const stem = `${host.replace(/[^A-Za-z0-9.-]/g, '_')}-${port}`
      const knownHosts = join(deps.dir, `known_hosts-${stem}`)
      const config = join(deps.dir, `config-${stem}`)
      const hostPattern = port === 22 ? host : `[${host}]:${port}`
      // 主机公钥是经已核对主机身份的隧道拿到的，直接钉住；拿不到时第一次连接记住对方
      if (hostKeys.length) await writeFile(knownHosts, `${hostKeys.map((key) => `${hostPattern} ${key}`).join('\n')}\n`, 'utf8')
      await writeFile(config, [
        `Host ${REMOTE_SSH_HOST_ALIAS}`,
        `  HostName ${host}`,
        `  Port ${port}`,
        `  User ${/\s/.test(user) ? `"${user}"` : user}`,
        `  IdentityFile ${configQuote(keyFile)}`,
        '  IdentitiesOnly yes',
        `  UserKnownHostsFile ${configQuote(knownHosts)}`,
        `  StrictHostKeyChecking ${hostKeys.length ? 'yes' : 'accept-new'}`,
        '  ForwardAgent no',
        '  ForwardX11 no',
        '  PasswordAuthentication no',
        '  KbdInteractiveAuthentication no',
        ''
      ].join('\n'), 'utf8')
      const command = `ssh -F "${config}" ${REMOTE_SSH_HOST_ALIAS}`
      const launch = deps.launch ?? ((file, args, verbatim) => {
        const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: verbatim })
        child.on('error', () => undefined)
        child.unref()
      })
      const manual = pick('请在终端里运行这条命令', 'Run this command in a terminal')
      if (platform === 'darwin') {
        // macOS：写一个只有本人能跑的 .command 文件，交给「终端」打开
        const script = join(deps.dir, `open-${stem}.command`)
        await writeFile(script, `#!/bin/sh\nexec ssh -F ${shq(config)} ${REMOTE_SSH_HOST_ALIAS}\n`, { encoding: 'utf8', mode: 0o700 })
        await chmod(script, 0o700).catch(() => undefined)
        launch('/usr/bin/open', ['-a', 'Terminal', script], false)
        return { ok: true, command }
      }
      if (platform !== 'win32') {
        const terminal = (deps.linuxTerminal ?? linuxTerminal)()
        if (!terminal) return { ok: false, command, error: manual }
        launch(terminal, ['-e', 'ssh', '-F', config, REMOTE_SSH_HOST_ALIAS], false)
        return { ok: true, command }
      }
      const ssh = (deps.sshExecutable ?? (() => windowsSshExecutable()))()
      if (!ssh) return { ok: false, code: 'no-client', command, error: pick('这台电脑没有 OpenSSH 客户端', 'OpenSSH Client is not installed on this computer') }
      if (![ssh, config].every(cmdSafe)) return { ok: false, command, error: pick('路径里有特殊字符，请在终端里运行这条命令', 'The path has special characters. Run this command in a terminal') }
      // 经 cmd 的 start 开一个新控制台窗口跑 ssh，窗口关掉连接就断；连不上时停在窗口里，让人看清出错原因
      const line = `/d /c start "Inkstone SSH" cmd /d /c ""${ssh}" -F "${config}" ${REMOTE_SSH_HOST_ALIAS} || pause"`
      launch(process.env.ComSpec || 'cmd.exe', [line], true)
      return { ok: true, command }
    },
    async installClient(onProgress) {
      if (platform !== 'win32') return { ok: false, reason: 'unsupported' }
      if ((deps.sshExecutable ?? (() => windowsSshExecutable()))()) return { ok: true }
      await mkdir(deps.dir, { recursive: true })
      const work = await mkdtemp(join(deps.dir, 'install-'))
      try {
        const run = deps.runElevated ?? runElevatedWindows
        const { exitCode, result } = await run(windowsClientInstallScript(join(work, 'progress.txt'), join(work, 'result.json')), work, (step) => onProgress?.(step))
        if (exitCode === EXIT_CANCELLED) return { ok: false, reason: 'declined' }
        if (exitCode === EXIT_NOT_ELEVATED || result?.error === 'not_elevated') return { ok: false, reason: 'not-elevated' }
        if (result?.ok === true) return { ok: true }
        const error = typeof result?.error === 'string' ? result.error : `exit ${exitCode}`
        return { ok: false, reason: 'install-failed', error: error.slice(0, 300) }
      } finally {
        await rm(work, { recursive: true, force: true }).catch(() => undefined)
      }
    }
  }
}
