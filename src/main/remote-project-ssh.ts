import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { runLinuxOperation, type LinuxOperation } from './linux-host'
import { windowsSshExecutable } from './remote-control-ssh'
import { REMOTE_SSH_CONFIG, remoteControlSshDir } from './remote-control-ssh-targets'
import { projectFile, type RemoteProject } from './remote-project'
import { linuxSshOptions } from './remote-targets'
import { sftpEnvironment } from './remote-transfer'

export type ProjectOperation =
  | { tool: 'read'; path: string }
  | { tool: 'write' | 'edit'; path: string; content: string; expected?: string }
  | { tool: 'bash' | 'powershell'; command: string; timeout: number }

export function projectOperation(project: RemoteProject, input: Record<string, unknown>): ProjectOperation {
  if (!project.root) throw new Error('Specify @' + project.alias + ' followed by an absolute project directory first. No local fallback.')
  const tool = input.tool
  if (tool === 'bash' || tool === 'powershell') {
    if (typeof input.command !== 'string' || !input.command.trim() || input.command.includes('\0')) throw new Error('Expected a shell command')
    const timeout = input.timeout ?? 120
    if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0 || timeout > 900) throw new Error('Timeout must be in (0, 900] seconds')
    // A Linux host always runs Bash, also when the local shell tool is PowerShell.
    return { tool: project.alias.startsWith('ssh:') ? 'bash' : tool, command: input.command, timeout }
  }
  const path = projectFile(project, input.path)
  if (tool === 'read') return { tool, path }
  if (typeof input.content === 'string') {
    if (tool === 'write') return { tool, path, content: input.content }
    if (tool === 'edit' && typeof input.expected === 'string' && /^[a-f0-9]{64}$/.test(input.expected)) return { tool, path, content: input.content, expected: input.expected }
  }
  throw new Error('Invalid remote file operation')
}

const windows = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)) | ConvertFrom-Json
if ($p.PSObject.Properties['body']) { $body = [Convert]::FromBase64String($p.body) }
function Check-Item($item) {
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType) { throw 'Remote links are not allowed' }
}
$dir = [IO.Path]::GetPathRoot($p.root)
foreach ($part in $p.root.Substring($dir.Length).Split('\')) {
  $dir = Join-Path $dir $part
  $item = Get-Item -LiteralPath $dir -Force
  Check-Item $item
  if (!$item.PSIsContainer) { throw 'Project is not a directory' }
}
if ($p.command) {
  Set-Location -LiteralPath $dir
  if ($p.tool -eq 'bash') {
    $bash = Join-Path $env:ProgramFiles 'Git/bin/bash.exe'
    if (!(Test-Path -LiteralPath $bash)) { throw 'Git Bash is not installed on the remote computer' }
    & $bash --noprofile --norc -c $p.command
  } else { & (Join-Path $PSHOME 'pwsh.exe') -NoProfile -NonInteractive -Command $p.command }
  if ($null -eq $LASTEXITCODE) { throw 'Remote shell did not start' }
  exit $LASTEXITCODE
}
$parts = $p.path.Split('/')
for ($i=0; $i -lt $parts.Length-1; $i++) {
  $dir = Join-Path $dir $parts[$i]
  if ($p.tool -eq 'write') { [void][IO.Directory]::CreateDirectory($dir) }
  Check-Item (Get-Item -LiteralPath $dir -Force)
}
$file = Join-Path $dir $parts[-1]
$exists = Test-Path -LiteralPath $file
if ($exists) {
  $item = Get-Item -LiteralPath $file -Force
  Check-Item $item
  if ($item.PSIsContainer) { throw 'Expected a regular file' }
}
if ($p.tool -ne 'write') {
  if (!$exists -or $item.Length -gt 2097152) { throw 'File missing or larger than 2 MiB' }
  $data = [IO.File]::ReadAllBytes($file)
  if ($p.tool -eq 'read') { [Console]::WriteLine('DATA:' + [Convert]::ToBase64String($data)); return }
  $hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($data)).Replace('-','')
  if ($hash -ne $p.expected) { throw 'Remote file changed' }
}
$tmp = Join-Path $dir ('.inkstone-' + [Guid]::NewGuid())
try {
  $stream = [IO.File]::Open($tmp,'CreateNew','Write','None')
  try { $stream.Write($body,0,$body.Length); $stream.Flush($true) } finally { $stream.Dispose() }
  if ($exists) {
    $now = Get-Item -LiteralPath $file -Force
    Check-Item $now
    if ($now.LastWriteTimeUtc -ne $item.LastWriteTimeUtc -or $now.Length -ne $item.Length) { throw 'Remote file changed' }
    [IO.File]::Replace($tmp,$file,[NullString]::Value)
  } else { [IO.File]::Move($tmp,$file) }
} finally { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } }
[Console]::WriteLine('OK')`

export async function runProjectSsh(project: RemoteProject, op: ProjectOperation, signal?: AbortSignal): Promise<{ base64?: string; output?: string; exitCode?: number; omitted?: number; timedOut?: boolean }> {
  if (project.alias.startsWith('ssh:')) return runLinuxOperation(project.alias.slice(4), project.root, op as LinuxOperation, signal)
  const ssh = process.platform === 'win32' ? windowsSshExecutable() : '/usr/bin/ssh'
  const dir = remoteControlSshDir()
  if (!ssh || !dir) throw new Error('OpenSSH unavailable')
  const host = project.alias
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(host)) throw new Error('Invalid remote host')
  // Only a fixed command is passed to the login shell. The project, file bytes and
  // commands travel on stdin. ConvertFrom-Json can coerce ISO-looking strings into
  // DateTime values, so file content goes as base64.
  const payload = JSON.stringify('content' in op
    ? { root: project.root, ...op, content: undefined, body: Buffer.from(op.content).toString('base64') }
    : { root: project.root, ...op })
  const command = 'pwsh.exe -NoLogo -NoProfile -NonInteractive -Command -'
  const stdin = `& {\n$payload = '${Buffer.from(payload).toString('base64')}'\n${windows}\n}\n\n`
  const options = [...linuxSshOptions, 'PermitLocalCommand=no', 'ServerAliveInterval=15', 'ServerAliveCountMax=3']
  const args = ['-T', '-F', join(dir, REMOTE_SSH_CONFIG), ...options.flatMap(value => ['-o', value]), host, command]
  const timeout = 'timeout' in op ? op.timeout * 1000 : 60_000
  const shell = 'command' in op
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(ssh, args, { windowsHide: true, env: sftpEnvironment(), timeout, signal })
    const chunks: Buffer[] = []
    let error = ''
    let bytes = 0
    const output = (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes <= 3 * 1024 * 1024) chunks.push(chunk)
      else child.kill()
    }
    child.stdout.on('data', output)
    child.stderr.on('data', (chunk: Buffer) => {
      error = (error + chunk.toString()).slice(-1000)
      if (shell) output(chunk)
    })
    child.on('error', reject)
    child.stdin.on('error', () => {})
    child.on('close', code => {
      if (code === null || code === 255 || child.killed || bytes > 3 * 1024 * 1024) {
        reject(new Error(`SSH failed, timed out or exceeded output limit. Check remote state before retrying. ${error}`))
        return
      }
      const text = Buffer.concat(chunks).toString('utf8')
      if (shell) resolve({ output: text.slice(-48000), exitCode: code, ...(text.length > 48000 ? { omitted: text.length - 48000 } : {}) })
      else if (code !== 0) reject(new Error(error || `Remote file operation failed (${code})`))
      else if (op.tool === 'read' && /^DATA:[a-zA-Z0-9+/=]*$/.test(text.trim())) resolve({ base64: text.trim().slice(5) })
      else if (op.tool !== 'read' && text.trim() === 'OK') resolve({})
      else reject(new Error('Unexpected SSH response. Check remote state before retrying.'))
    })
    child.stdin.end(stdin)
  })
}
