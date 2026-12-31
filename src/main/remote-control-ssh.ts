// 控制端的 SSH：自己生成一把 ed25519 钥匙（只放在本机用户数据目录），公钥经已配对的隧道交给被控端；
// 被控端打开开关、配置好以后，这里用本机的 OpenSSH 客户端开一个终端窗口；Windows 上没有客户端时可经一次管理员确认装上。
// 砚不内置 SSH 客户端，也不改用户的 ~/.ssh：钥匙、known_hosts、ssh 配置都是砚自己目录里的专用文件。

import { execFile, spawn } from 'node:child_process'
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { atomicWriteFile } from './atomic-write'
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { parseSshEd25519PublicKey } from '../shared/remote-ssh'
import type { RemoteSshClientInstallResult, RemoteSshOpenResult, RemoteSshPrepareResult, RemoteSshTarget } from '../shared/remote-control'
import { REMOTE_SSH_CONFIG, REMOTE_SSH_KEY_FILE as KEY_FILE, saveRemoteSshTarget, setRemoteSshTunnelPort, writeRemoteSshConfig } from './remote-control-ssh-targets'
import { EXIT_CANCELLED, EXIT_NOT_ELEVATED, runElevatedWindows, windowsClientInstallScript, type RunElevated } from './remote-ssh-provision'
import { pick } from '../shared/ui-lang'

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

const keyError = () => new Error(pick('生成 SSH 密钥失败', 'Failed to generate an SSH key'))

// 只接收本模块写出的单把、未加密 OpenSSH Ed25519 私钥；核对内外公钥和完整封装。
function storedPublicKey(text: string): string {
  const pem = text.trim().replaceAll('\r', '')
  const body = Buffer.from(pem.split('\n').slice(1, -1).join(''), 'base64')
  const prefix = Buffer.concat([Buffer.from('openssh-key-v1\0'), sshString('none'), sshString('none'), sshString(''), uint32(1)])
  let offset = prefix.length
  const field = (): Buffer => {
    if (offset + 4 > body.length) throw keyError()
    const length = body.readUInt32BE(offset)
    offset += 4
    if (length > body.length - offset) throw keyError()
    const value = body.subarray(offset, offset + length)
    offset += length
    return value
  }
  if (!body.subarray(0, offset).equals(prefix)) throw keyError()
  const blob = field()
  const secret = field()
  if (secret.length < 8) throw keyError()
  offset = body.length - secret.length + 8
  if (field().toString() !== 'ssh-ed25519') throw keyError()
  const pub = field()
  const pair = field()
  const comment = field().toString()
  if (pub.length !== 32 || pair.length !== 64 || !blob.equals(ed25519PublicBlob(pub))) throw keyError()
  const seed = pair.subarray(0, 32)
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: pub.toString('base64url'), d: seed.toString('base64url') } })
  if (createPublicKey(key).export({ format: 'jwk' }).x !== pub.toString('base64url') ||
      encodeOpenSshPrivateKey(seed, pub, comment, secret.readUInt32BE()).trim() !== pem) throw keyError()
  return `ssh-ed25519 ${blob.toString('base64')}`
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
  // 写全路径：PATH 里有 Git 的 usr/bin 时，裸 whoami 会找到不认 /user 的 GNU whoami
  const csv = await execText(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'])
  const sid = csv.match(/"(S-1-[\d-]+)"/)?.[1]
  if (!sid) throw new Error(pick('读不到当前账户的 SID', 'Cannot read the current account SID'))
  await execText(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe'), [file, '/inheritance:r', '/grant:r', `*${sid}:F`])
}

async function restrictPrivateFile(file: string): Promise<void> {
  if (process.platform === 'win32') await restrictWindowsFile(file)
  else await chmod(file, 0o600)
}

async function writePrivate(file: string, text: string, restrict: (file: string) => Promise<void>): Promise<void> {
  await atomicWriteFile(file, text, { createOnly: true, mode: 0o600, restrict, durable: true })
}

export interface RemoteControlSsh {
  /** 控制端公钥（一行 ssh-ed25519 …），第一次用时生成 */
  publicKey(): Promise<string>
  /** 登记这台电脑、写好 ssh 配置，经中继连着时在本机开隧道入口；返回固定别名 */
  prepare(target: RemoteSshTarget): Promise<RemoteSshPrepareResult>
  /** 打开 SSH 终端；不能自动打开时给出可复制的命令 */
  open(target: RemoteSshTarget): Promise<RemoteSshOpenResult>
  /** 用本机自己的 SSH 配置打开 Linux 主机的终端：可以在里面核对指纹、输口令 */
  openHost(host: string): Promise<RemoteSshOpenResult>
  /** Windows：经一次管理员确认装 OpenSSH 客户端 */
  installClient(onProgress?: (step: string) => void): Promise<RemoteSshClientInstallResult>
}

export interface RemoteControlSshDeps {
  dir: string
  platform?: NodeJS.Platform
  /** 本窗口开过直连隧道的主机；SSH 只连这些地址 */
  allowedHost(host: string): boolean
  /** 经中继连着的电脑：在本机 127.0.0.1 开隧道入口，返回端口 */
  openTunnel?(alias: string): Promise<number | null>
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
      const inspect = (file: string) => lstat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      const secret = await inspect(keyFile)
      const publicFile = `${keyFile}.pub`
      const pub = await inspect(publicFile)
      if ((secret && !secret.isFile()) || (pub && !pub.isFile())) throw keyError()
      const existing = pub ? parseSshEd25519PublicKey(await readFile(publicFile, 'utf8')) : null
      const aside = () => rename(publicFile, `${publicFile}.${randomBytes(8).toString('hex')}.bak`)
      if (secret) {
        await restrict(keyFile)
        const line = storedPublicKey(await readFile(keyFile, 'utf8'))
        if (existing !== line) {
          if (pub) await aside()
          await writeFile(publicFile, `${line} ${KEY_COMMENT}\n`, { encoding: 'utf8', flag: 'wx' })
        }
        return line
      }
      if (pub) await aside()
      const { seed, publicKey } = generateEd25519()
      if (seed.length !== 32 || publicKey.length !== 32) throw keyError()
      await writePrivate(keyFile, encodeOpenSshPrivateKey(seed, publicKey), restrict)
      const line = `ssh-ed25519 ${ed25519PublicBlob(publicKey).toString('base64')}`
      await writeFile(`${keyFile}.pub`, `${line} ${KEY_COMMENT}\n`, { encoding: 'utf8', flag: 'wx' })
      return line
    })().catch((error: unknown) => {
      pending = null
      throw error
    })
    return pending
  }

  const invalid = (): RemoteSshPrepareResult => ({ ok: false, error: pick('SSH 目标无效', 'Invalid SSH target') })

  const prepare = async (target: RemoteSshTarget): Promise<RemoteSshPrepareResult> => {
    const host = String(target?.host ?? '').replace(/^\[|\]$/g, '')
    const user = String(target?.user ?? '')
    const port = Number(target?.port)
    const hostKey = String(target?.hostKey ?? '')
    if ((host && !hostOk(host)) || !userOk(user) || !Number.isInteger(port) || port < 1 || port > 65535 || !/^[A-Za-z0-9_-]{16,128}$/.test(hostKey)) return invalid()
    // 直连的只连本窗口直连过的地址；没有地址就是经中继连着，走加密隧道
    if (host && !deps.allowedHost(host)) {
      return { ok: false, error: pick('只能连到本窗口直连过的电脑', 'SSH can only reach computers this window is directly connected to') }
    }
    if (!host && !deps.openTunnel) return { ok: false, error: pick('这里不能经中继开 SSH', 'SSH through the relay is not available here') }
    await ensureKey()
    const record = await saveRemoteSshTarget(deps.dir, {
      computer: String(target?.computer ?? ''),
      hostKey,
      user,
      host: host || '127.0.0.1',
      port,
      via: host ? 'direct' : 'tunnel',
      hostKeys: Array.isArray(target.hostKeys) ? target.hostKeys.map(String) : []
    })
    if (record.via === 'tunnel') {
      const local = await deps.openTunnel!(record.alias)
      if (!local) return { ok: false, error: pick('没能在本机开出 SSH 隧道入口', 'Could not open the local SSH tunnel entrance') }
      setRemoteSshTunnelPort(record.alias, local)
      await writeRemoteSshConfig(deps.dir)
    }
    return { ok: true, alias: record.alias }
  }

  // 参数里只有别名、-F 和配置路径；别名不加引号，路径加
  const openTerminal = async (args: string[], stem: string): Promise<RemoteSshOpenResult> => {
    const quoted = (quote: (value: string) => string): string => args.map((arg) => (/^[A-Za-z0-9._-]+$/.test(arg) ? arg : quote(arg))).join(' ')
    const command = `ssh ${quoted((arg) => `"${arg}"`)}`
    const launch = deps.launch ?? ((file, launchArgs, verbatim) => {
      const child = spawn(file, launchArgs, { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: verbatim })
      child.on('error', () => undefined)
      child.unref()
    })
    const manual = pick('请在终端里运行这条命令', 'Run this command in a terminal')
    if (platform === 'darwin') {
      // macOS：写一个只有本人能跑的 .command 文件，交给「终端」打开
      await mkdir(deps.dir, { recursive: true })
      const script = join(deps.dir, `open-${stem}.command`)
      await writeFile(script, `#!/bin/sh\nexec ssh ${quoted(shq)}\n`, { encoding: 'utf8', mode: 0o700 })
      await chmod(script, 0o700).catch(() => undefined)
      launch('/usr/bin/open', ['-a', 'Terminal', script], false)
      return { ok: true, command }
    }
    if (platform !== 'win32') {
      const terminal = (deps.linuxTerminal ?? linuxTerminal)()
      if (!terminal) return { ok: false, command, error: manual }
      launch(terminal, ['-e', 'ssh', ...args], false)
      return { ok: true, command }
    }
    const ssh = (deps.sshExecutable ?? (() => windowsSshExecutable()))()
    if (!ssh) return { ok: false, code: 'no-client', command, error: pick('这台电脑没有 OpenSSH 客户端', 'OpenSSH Client is not installed on this computer') }
    if (![ssh, ...args].every(cmdSafe)) return { ok: false, command, error: pick('路径里有特殊字符，请在终端里运行这条命令', 'The path has special characters. Run this command in a terminal') }
    // 经 cmd 的 start 开一个新控制台窗口跑 ssh，窗口关掉连接就断；连不上时停在窗口里，让人看清出错原因
    const line = `/d /c start "Inkstone SSH" cmd /d /c ""${ssh}" ${quoted((arg) => `"${arg}"`)} || pause"`
    launch(process.env.ComSpec || 'cmd.exe', [line], true)
    return { ok: true, command }
  }

  return {
    publicKey: ensureKey,
    prepare,
    async open(target) {
      const prepared = await prepare(target)
      if (!prepared.ok || !prepared.alias) return { ok: false, error: prepared.error }
      return openTerminal(['-F', join(deps.dir, REMOTE_SSH_CONFIG), prepared.alias], prepared.alias)
    },
    async openHost(host) {
      // 别名不能以 - 开头，否则会被 ssh 当成选项
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(host)) return { ok: false, error: pick('SSH 目标无效', 'Invalid SSH target') }
      return openTerminal([host], host)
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
