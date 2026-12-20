import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { chmod, copyFile, link, lstat, mkdtemp, realpath, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { windowsSshExecutable } from './remote-control-ssh'
import { linuxSshOptions } from './remote-targets'

export type Transfer = { direction: 'upload' | 'download'; local: string; remote: string }
type Batch = (cwd: string, commands: string[], signal?: AbortSignal) => Promise<void>

function filePath(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 2048 || /[\x00-\x1f\x7f"*?\[\]{}\u202a-\u202e\u2066-\u2069]/.test(value)) throw new Error('Expected a single file path without wildcards or control characters')
  const path = value.replaceAll('\\', '/')
  if (path.includes('//') || /:/.test(path.replace(/^\/?[a-z]:\//i, '')) || path.split('/').some(part => /^(?:\.{1,2}|\.ssh|\.gnupg|\.aws|\.azure|\.git|\.inkstone|\.pi|\.codex|\.env(?:\..*)?|auth\.json|credentials?(?:\..*)?|tokens?(?:\..*)?|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|pfx|p12|key)|.*[. ])$/i.test(part)) || path.endsWith('/')) throw new Error('Invalid or protected transfer path')
  return path
}

export function planTransfer(cwd: string, params: Record<string, unknown>): Transfer {
  const direction = params.direction
  if (direction !== 'upload' && direction !== 'download') throw new Error('Expected direction upload or download')
  const local = resolve(cwd, filePath(params.local))
  const rel = relative(cwd, local)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw new Error('Local file must be in the current project')
  const remote = filePath(params.remote).replace(/^([a-z]:\/)/i, '/$1')
  if (!remote.startsWith('/')) throw new Error('Use an absolute remote file path')
  return { direction, local, remote }
}

export function sftpEnvironment(): NodeJS.ProcessEnv {
  // Windows OpenSSH exits with code 255 and no stderr if ProgramData is missing.
  const allowed = /^(?:SystemRoot|Windir|ProgramData|UserProfile|Home|Path|Tmp|Temp|SSH_AUTH_SOCK|LANG|LC_CTYPE)$/i
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)))
}

export function sftpBatch(host: string, config?: string): Batch {
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(host)) throw new Error('Invalid host alias')
  const ssh = process.platform === 'win32' ? windowsSshExecutable() : '/usr/bin/ssh'
  if (!ssh) throw new Error('Install OpenSSH client')
  const client = join(dirname(ssh), process.platform === 'win32' ? 'sftp.exe' : 'sftp')
  if (!existsSync(client)) throw new Error('OpenSSH SFTP client missing')
  const opts = [...linuxSshOptions, 'ServerAliveInterval=15', 'ServerAliveCountMax=3', 'PermitLocalCommand=no']
  const args = ['-q', '-b', '-', '-S', ssh, ...(config ? ['-F', config] : []), ...opts.flatMap(v => ['-o', v]), host]
  return (cwd, commands, signal) => new Promise<void>((done, fail) => {
    const child = spawn(client, args, { cwd, env: sftpEnvironment(), windowsHide: true, timeout: 300_000, signal })
    let error = ''
    child.stdout.resume()
    child.stderr.on('data', chunk => { error = (error + chunk).slice(-800) })
    child.stdin.on('error', () => {})
    let failure: Error | undefined
    child.on('error', err => { failure = err })
    child.on('close', code => {
      if (failure) fail(failure)
      else if (code === 0) done()
      else fail(new Error(`SFTP failed (${code}): ${error.trim()}`))
    })
    child.stdin.end(commands.join('\n') + '\n')
  })
}

async function digest(file: string, signal?: AbortSignal) {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const part of createReadStream(file, { signal })) {
    bytes += part.length
    hash.update(part)
  }
  return { bytes, sha256: hash.digest('hex') }
}

// Only the private staging files can be resumed or replaced. Publishing via a
// hard link is atomic and fails if a concurrent writer created the destination.
export async function transferFile(plan: Transfer, batch: Batch, signal?: AbortSignal) {
  const { direction, local, remote } = plan
  signal?.throwIfAborted()
  const parent = dirname(local)
  if (relative(parent, await realpath(parent))) throw new Error('Local destination cannot pass through a symlink')
  const upload = direction === 'upload'
  const existing = await lstat(local).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e })
  if (upload ? !existing?.isFile() || existing.nlink !== 1 : !!existing) throw new Error(upload ? 'Need a regular, unlinked local file' : 'Local destination already exists')
  const stage = await mkdtemp(join(parent, '.inkstone-transfer-'))
  const part = join(stage, 'payload')
  const check = join(stage, 'verify')
  const pending = remote.slice(0, remote.lastIndexOf('/') + 1) + `.inkstone-${randomUUID()}.part`
  let staged = false
  let receipt: { direction: Transfer['direction']; file: string; bytes: number; sha256: string; cleanupPending?: string } | undefined
  try {
    if (upload) {
      await copyFile(local, part)
      await chmod(part, 0o600)
    }
    const readBack = `get "${upload ? pending : remote}" verify`
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted()
      try {
        if (upload) staged = true
        const send = upload ? `put ${attempt ? '-a ' : ''}payload "${pending}"` : `get ${attempt ? '-a ' : ''}"${remote}" payload`
        await batch(stage, [send, readBack], signal)
        break
      } catch (err) {
        if (attempt >= 2 || !/connection (?:closed|reset|timed out)|broken pipe|connection lost|disconnected/i.test(String(err))) throw err
        await wait(500 * (attempt + 1), undefined, { signal })
      }
    }
    const result = await digest(part, signal)
    if ((await digest(check, signal)).sha256 !== result.sha256) throw new Error('SHA-256 mismatch: file changed or transfer incomplete; not published')
    signal?.throwIfAborted()
    if (upload) {
      // Never repeat a publish after a lost acknowledgement.
      try {
        await batch(stage, [`ln "${pending}" "${remote}"`], signal)
      } catch (error) {
        throw new Error(`Cannot confirm publication. Check the destination before retrying (requires SFTP hardlink support): ${String(error)}`)
      }
    } else await link(part, local)
    receipt = { direction, file: basename(local), ...result }
    return receipt
  } finally {
    if (staged) {
      try {
        await batch(stage, [`rm "${pending}"`], AbortSignal.timeout(10_000))
      } catch {
        if (receipt) receipt.cleanupPending = pending
      }
    }
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}
