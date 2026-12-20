import { spawn } from 'node:child_process'
import { join } from 'node:path'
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
    return { tool, command: input.command, timeout }
  }
  const path = projectFile(project, input.path)
  if (tool === 'read') return { tool, path }
  if (typeof input.content === 'string') {
    if (tool === 'write') return { tool, path, content: input.content }
    if (tool === 'edit' && typeof input.expected === 'string' && /^[a-f0-9]{64}$/.test(input.expected)) return { tool, path, content: input.content, expected: input.expected }
  }
  throw new Error('Invalid remote file operation')
}

// Only fixed bootstrap code is passed to the login shell. The project, file
// bytes and commands travel on stdin, never as interpolated shell arguments.
const linux = String.raw`import os,sys,stat,json,hashlib,base64,secrets
p=json.load(sys.stdin)
# Traversal needs search permission, not permission to list every parent.
flags=os.O_PATH|os.O_DIRECTORY|os.O_NOFOLLOW
d=os.open("/",flags)
def descend(name):
    global d
    child=os.open(name,flags,dir_fd=d)
    os.close(d)
    d=child
for part in p["root"].split("/"):
    if part: descend(part)
if "command" in p:
    os.fchdir(d)
    if p["tool"]=="bash": os.execl("/bin/bash","bash","--noprofile","--norc","-c",p["command"])
    os.execlp("pwsh","pwsh","-NoProfile","-NonInteractive","-Command",p["command"])
parts=p["path"].split("/")
for part in parts[:-1]:
    if p["tool"]=="write":
        try: os.mkdir(part,dir_fd=d)
        except FileExistsError: pass
    descend(part)
name=parts[-1]
def inspect():
    try: s=os.stat(name,dir_fd=d,follow_symlinks=False)
    except FileNotFoundError: return None
    if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1: raise ValueError("Not a regular unlinked file")
    return (s.st_ino,s.st_mtime_ns,s.st_size,s.st_mode)
prior=inspect()
if p["tool"]!="write":
    with os.fdopen(os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=d),"rb") as f:
        data=f.read(2097153)
    if len(data)>2097152: raise ValueError("File exceeds 2 MiB; use transfer")
    if p["tool"]=="read":
        print("DATA:"+base64.b64encode(data).decode())
        sys.exit(0)
    if hashlib.sha256(data).hexdigest()!=p["expected"]: raise ValueError("Remote file changed")
tmp=".inkstone-"+secrets.token_hex(16)
fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600,dir_fd=d)
try:
    with os.fdopen(fd,"wb") as f:
        f.write(p["content"].encode())
        if prior: os.fchmod(f.fileno(),prior[3]&0o777)
        f.flush()
        os.fsync(f.fileno())
    if inspect()!=prior: raise ValueError("Remote file changed")
    if prior: os.replace(tmp,name,src_dir_fd=d,dst_dir_fd=d)
    else: os.link(tmp,name,src_dir_fd=d,dst_dir_fd=d)
finally:
    try: os.unlink(tmp,dir_fd=d)
    except FileNotFoundError: pass
print("OK")`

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

export function projectPayload(root: string, op: ProjectOperation, win: boolean) {
  // ConvertFrom-Json can coerce ISO-looking strings into DateTime values.
  const payload = JSON.stringify(win && 'content' in op
    ? { root, ...op, content: undefined, body: Buffer.from(op.content).toString('base64') }
    : { root, ...op })
  if (!win) return { command: `python3 -I -c '${linux}'`, stdin: payload }
  return {
    command: 'pwsh.exe -NoLogo -NoProfile -NonInteractive -Command -',
    stdin: `& {\n$payload = '${Buffer.from(payload).toString('base64')}'\n${windows}\n}\n\n`
  }
}

export async function runProjectSsh(project: RemoteProject, op: ProjectOperation, signal?: AbortSignal) {
  const ssh = process.platform === 'win32' ? windowsSshExecutable() : '/usr/bin/ssh'
  const win = !project.alias.startsWith('ssh:')
  const dir = remoteControlSshDir()
  if (!ssh || (win && !dir)) throw new Error('OpenSSH unavailable')
  const host = win ? project.alias : project.alias.slice(4)
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(host)) throw new Error('Invalid remote host')
  const { command, stdin } = projectPayload(project.root, op, win)
  const options = [...linuxSshOptions, 'PermitLocalCommand=no', 'ServerAliveInterval=15', 'ServerAliveCountMax=3']
  const args = ['-T', ...(win ? ['-F', join(dir!, REMOTE_SSH_CONFIG)] : []), ...options.flatMap(value => ['-o', value]), host, command]
  const timeout = 'timeout' in op ? op.timeout * 1000 : 60_000
  const shell = 'command' in op
  signal?.throwIfAborted()
  return new Promise<{ base64?: string; output?: string; exitCode?: number }>((resolve, reject) => {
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
      if (shell) resolve({ output: text.slice(-48000), exitCode: code })
      else if (code !== 0) reject(new Error(error || `Remote file operation failed (${code})`))
      else if (op.tool === 'read' && /^DATA:[a-zA-Z0-9+/=]*$/.test(text.trim())) resolve({ base64: text.trim().slice(5) })
      else if (op.tool !== 'read' && text.trim() === 'OK') resolve({})
      else reject(new Error('Unexpected SSH response. Check remote state before retrying.'))
    })
    child.stdin.end(stdin)
  })
}
