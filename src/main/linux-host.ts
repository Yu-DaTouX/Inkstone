import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { pick } from '../shared/ui-lang'
import { windowsSshExecutable } from './remote-control-ssh'
import { operationSshOptions, sshExitError, withSshConnectRetry } from './ssh-connect-retry'
import { sftpEnvironment } from './remote-transfer'

const OUTPUT_CHARS = 48_000
const FILE_TIMEOUT_MS = 60_000
// Covers connecting plus the remote side's own stop sequence.
const CONNECT_GRACE_MS = 25_000
const STDOUT_MAX = 4 * 1024 * 1024

export type LinuxOperation =
  | { tool: 'read'; path: string }
  | { tool: 'write' | 'edit'; path: string; content: string; expected?: string }
  | { tool: 'bash'; command: string; timeout: number }

export interface LinuxHostInfo {
  user: string
  system: string
  bash: boolean
  /** PATH of the user's own login shell; plain ssh commands only get the system default */
  path?: string
  /** Real path of the requested directory */
  root?: string
}

interface Reply {
  error?: string
  data?: string
  output?: string
  total?: number
  code?: number
  timedOut?: boolean
  info?: LinuxHostInfo & { missing?: string; denied?: string; file?: string }
}

// Sent on stdin after the fixed bootstrap below, followed by one JSON line with the
// paths, file bytes or command. stdin then stays open: EOF means the controller is
// gone, and the running command must not outlive it.
// Keep it compatible with Python 3.6 (RHEL 8 platform-python). Names and commands go to
// the OS as UTF-8 bytes: under a C locale that Python cannot encode them itself.
const program = String.raw`import os,sys,stat,json,hashlib,base64,secrets,signal,subprocess,select,shutil,tempfile,time,pwd
print("inkstone-started",flush=True)
p=json.loads(sys.stdin.buffer.readline().decode())
KEEP=192000
class Stop(Exception): pass
def reply(**r):
    sys.stdout.write("\n"+p["mark"]+json.dumps(r)+"\n")
    sys.stdout.flush()
def end_group(pid,child):
    for sig in (signal.SIGTERM,signal.SIGKILL):
        for _ in range(20):
            child.poll()
            try: os.killpg(pid,sig if _==0 else 0)
            except OSError: return
            time.sleep(0.1)
def login_path(shell):
    if os.path.basename(shell) not in ("bash","zsh","fish","ksh","sh","dash","ash"): return None
    with tempfile.TemporaryFile() as out:
        child=subprocess.Popen([shell,"-i","-l","-c","echo "+p["mark"]+"; /usr/bin/env"],stdin=subprocess.DEVNULL,stdout=out,stderr=subprocess.DEVNULL,start_new_session=True)
        try: child.wait(8)
        except subprocess.TimeoutExpired: end_group(child.pid,child)
        out.seek(0)
        lines=out.read().decode("utf-8","replace").split(p["mark"])[-1].split("\n")
    found=[x[5:] for x in lines if x.startswith("PATH=/")]
    return found[0] if found and len(found[0])<8192 else None
def probe():
    me=pwd.getpwuid(os.getuid())
    system="Linux"
    try:
        with open("/etc/os-release",errors="replace") as f:
            for line in f:
                if line.startswith("PRETTY_NAME="): system=line[12:].strip().strip("\"")
    except OSError: pass
    try: path=login_path(me.pw_shell)
    except OSError: path=None
    info={"user":me.pw_name,"system":system[:80],"bash":bool(bash_path()),"path":path}
    want=p.get("root")
    if want:
        if want=="~" or want.startswith("~/"): want=os.path.expanduser("~")+want[1:]
        real=os.path.realpath(want.encode())
        try:
            os.stat(real)
            if not os.path.isdir(real): info["file"]=want
            elif os.access(real,os.R_OK|os.X_OK): info["root"]=real.decode()
            else: info["denied"]=want
        except (FileNotFoundError,NotADirectoryError): info["missing"]=want
        except OSError: info["denied"]=want
    reply(info=info)
def bash_path(): return "/bin/bash" if os.path.exists("/bin/bash") else shutil.which("bash")
# Traversal needs search permission, not permission to list every parent.
def descend(d,name,shown):
    try: child=os.open(name.encode(),os.O_PATH|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=d)
    except FileNotFoundError: raise Stop("Directory not found: "+shown)
    except NotADirectoryError: raise Stop("Not a directory, or a symbolic link that is not followed: "+shown)
    os.close(d)
    return child
def open_root():
    d=os.open("/",os.O_PATH|os.O_DIRECTORY)
    shown=""
    for part in p["root"].split("/"):
        if part:
            shown+="/"+part
            d=descend(d,part,shown)
    return d
def command(d):
    shell=bash_path()
    if not shell: raise Stop("Bash is not installed on this host")
    os.fchdir(d)
    env=dict(os.environb)
    if p.get("loginPath"): env[b"PATH"]=p["loginPath"].encode()
    child=subprocess.Popen([shell,"--noprofile","--norc","-c",p["command"].encode()],env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,start_new_session=True)
    pipe=child.stdout.fileno()
    watch=[0,pipe]
    tail=b""
    total=0
    late=False
    settle=None
    deadline=time.monotonic()+p["timeout"]
    while True:
        ready=select.select(watch,[],[],0.1)[0]
        if 0 in ready and not os.read(0,4096):
            end_group(child.pid,child)
            return
        if pipe in ready:
            chunk=os.read(pipe,65536)
            total+=len(chunk)
            tail=(tail+chunk)[-KEEP:]
            if not chunk:
                watch.remove(pipe)
                try: child.wait(0.1)
                except subprocess.TimeoutExpired: pass
        now=time.monotonic()
        if child.poll() is not None:
            # A background job may hold the pipe open after the shell is done.
            if settle is None: settle=now+0.3
            if pipe not in watch or now>=settle: break
        if now>=deadline:
            late=True
            end_group(child.pid,child)
            break
    code=child.poll()
    if code is not None and code<0: code=128-code
    reply(code=code,total=total,timedOut=late,output=base64.b64encode(tail).decode())
def files(d):
    parts=p["path"].split("/")
    shown=""
    for part in parts[:-1]:
        shown=os.path.join(shown,part)
        if p["tool"]=="write":
            try: os.mkdir(part.encode(),dir_fd=d)
            except FileExistsError: pass
        d=descend(d,part,shown)
    name=parts[-1].encode()
    def inspect():
        try: s=os.stat(name,dir_fd=d,follow_symlinks=False)
        except FileNotFoundError: return None
        if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1: raise Stop("Not a regular unlinked file: "+p["path"])
        return (s.st_ino,s.st_mtime_ns,s.st_size,s.st_mode)
    prior=inspect()
    if p["tool"]!="write":
        if not prior: raise Stop("File not found: "+p["path"])
        with os.fdopen(os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=d),"rb") as f:
            data=f.read(2097153)
        if len(data)>2097152: raise Stop("File exceeds 2 MiB; use transfer")
        if p["tool"]=="read": return reply(data=base64.b64encode(data).decode())
        if hashlib.sha256(data).hexdigest()!=p["expected"]: raise Stop("Remote file changed")
    tmp=(".inkstone-"+secrets.token_hex(16)).encode()
    fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600,dir_fd=d)
    try:
        with os.fdopen(fd,"wb") as f:
            f.write(p["content"].encode())
            os.fchmod(f.fileno(),prior[3]&0o777 if prior else 0o666&~umask)
            f.flush()
            os.fsync(f.fileno())
        if inspect()!=prior: raise Stop("Remote file changed")
        if prior: os.replace(tmp,name,src_dir_fd=d,dst_dir_fd=d)
        else: os.link(tmp,name,src_dir_fd=d,dst_dir_fd=d)
    finally:
        try: os.unlink(tmp,dir_fd=d)
        except FileNotFoundError: pass
    reply()
umask=os.umask(0)
os.umask(umask)
try:
    if p["tool"]=="probe": probe()
    elif "command" in p: command(open_root())
    else: files(open_root())
except Stop as e: reply(error=str(e))
except OSError as e: reply(error="%s: %s"%(e.strerror or type(e).__name__,p.get("path") or p.get("root") or ""))`

const NO_PYTHON = 'inkstone: python3 not found'
// The only text the login shell parses. It may be fish or csh: one line, plain single quotes.
const bootstrap = `exec /bin/sh -c 'for p in python3 /usr/libexec/platform-python; do command -v "$p" >/dev/null 2>&1 && exec "$p" -I -c "$0"; done; echo "${NO_PYTHON}" >&2; exit 127' 'import sys,json;exec(json.loads(sys.stdin.buffer.readline().decode()))'`

const validHost = (host: string): boolean => /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(host)

/** 本机的 SSH 配置或私钥允许别的账户访问时，ssh 会拒绝使用它。Windows 版会点名是哪个账户，反斜杠成对出现 */
function permissionProblem(text: string): string | null {
  const config = /Bad owner or permissions on (.+)/i.exec(text)?.[1].trim()
  // 换别的密钥登录成功时这只是警告，不是失败的原因
  const key = /Permission denied/i.test(text) && /Permissions (?:\d+ )?for '(.+?)' are too open/i.exec(text)?.[1]
  const path = config || key
  if (!path) return null
  const file = /^[a-z]:/i.test(path) ? path.replace(/[\\/]+/g, '\\') : path
  const [, name, sid] = /Try removing permissions for user: (.+?) \((S-[^)]*)\)/i.exec(text) ?? []
  const account = /^UNKNOWN\b/i.test(name ?? '') ? sid : name?.replace(/\\+/g, '\\')
  return [
    config
      ? pick('本机的 SSH 配置文件允许其他账户访问，SSH 拒绝使用它。', 'Other accounts can access the SSH config file on this computer, so SSH refuses to use it.')
      : pick('本机的私钥允许其他账户访问，SSH 拒绝使用它。', 'Other accounts can access the private key on this computer, so SSH refuses to use it.'),
    account
      ? pick(`删掉 ${account} 对 ${file} 的权限，再试一次。`, `Remove the permissions of ${account} on ${file}, then try again.`)
      : pick(`把 ${file} 改成只有你自己能读写，再试一次。`, `Make ${file} accessible to you only, then try again.`)
  ].join(pick('', ' '))
}

/** ssh 自己的英文报错换成用户能照做的一句话；这些都发生在远端程序启动之前。认不出的返回 null */
function connectProblem(host: string, stderr: string): string | null {
  const text = stderr.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim()
  // 要排在 Permission denied 前面：私钥被忽略后，ssh 最后报的也是它
  const permissions = permissionProblem(text)
  if (permissions) return permissions
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(text)) {
    return pick(`${host} 的主机公钥和以前记住的不一样，已停止连接。先向服务器管理员核实，再更新本机 known_hosts。`, `The host key of ${host} differs from the one on record, so the connection was stopped. Verify it with the server's administrator before updating known_hosts.`)
  }
  if (/Host key verification failed|host key is known for/i.test(text)) {
    return pick(`本机还没确认过 ${host} 的主机公钥。先打开一次「SSH 终端」，核对指纹后输入 yes。`, `This computer has not confirmed the host key of ${host}. Open “SSH terminal” once, check the fingerprint and type yes.`)
  }
  if (/Permission denied|Too many authentication failures/i.test(text)) {
    return pick(`${host} 没接受本机的密钥。检查公钥是否已加到服务器；密钥有口令时先加进 ssh-agent。`, `${host} did not accept this computer's key. Check that the public key is on the server, and add a passphrase-protected key to ssh-agent first.`)
  }
  if (/Could not resolve hostname/i.test(text)) {
    return pick(`找不到 ${host}。检查本机 SSH 配置里有没有这个 Host 别名。`, `Cannot find ${host}. Check that this Host alias exists in your SSH config.`)
  }
  if (/Connection refused/i.test(text)) return pick(`${host} 拒绝了连接，SSH 服务可能没开，或端口不对。`, `${host} refused the connection. SSH may be off, or the port is wrong.`)
  if (/timed out|No route to host|Network is unreachable|Host is down/i.test(text)) return pick(`连不上 ${host}：没有响应。检查网络、地址和防火墙。`, `Cannot reach ${host}: no response. Check the network, address and firewall.`)
  if (text.includes(NO_PYTHON)) return pick(`${host} 上没有 Python 3，装上后才能读写文件和运行命令。`, `${host} has no Python 3. Install it to read, write and run commands there.`)
  return null
}

export function explainSshFailure(host: string, stderr: string, mayHaveRun = false, stopped = false): string {
  const known = connectProblem(host, stderr)
  if (known) return known
  return [
    pick(`连接 ${host} 失败。`, `Connection to ${host} failed.`),
    stopped ? pick('已超时或中断。', 'Timed out or interrupted.') : '',
    stderr.trim().slice(-300),
    mayHaveRun ? 'Check remote state before retrying.' : ''
  ].filter(Boolean).join(' ')
}

async function call(host: string, payload: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal, beforeRetry?: () => Promise<void>): Promise<Reply> {
  if (!validHost(host)) throw new Error('Invalid remote host')
  const ssh = process.platform === 'win32' ? windowsSshExecutable() : '/usr/bin/ssh'
  if (!ssh) throw new Error(pick('这台电脑没有 OpenSSH 客户端', 'OpenSSH client is not installed on this computer'))
  signal?.throwIfAborted()
  const mark = `inkstone-${randomBytes(12).toString('hex')}:`
  const args = ['-T', ...operationSshOptions.flatMap(value => ['-o', value]), host, bootstrap]
  const attempt = (timeout: number) => new Promise<Reply>((resolve, reject) => {
    const child = spawn(ssh, args, { windowsHide: true, env: sftpEnvironment(), timeout, signal })
    const chunks: Buffer[] = []
    let bytes = 0
    let stderr = ''
    let stderrBytes = 0
    let reply: Reply | undefined
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > STDOUT_MAX) return void child.kill()
      chunks.push(chunk)
      if (reply || !chunk.includes(10)) return
      // Shell startup files may print before the program starts, so only the marked line counts.
      const line = Buffer.concat(chunks).toString('utf8').split(mark)[1]
      if (!line?.includes('\n')) return
      try { reply = JSON.parse(line.slice(0, line.indexOf('\n'))) } catch { return }
      child.stdin.end()
      if (reply!.error) reject(new Error(reply!.error))
      else resolve(reply!)
      setTimeout(() => child.kill(), 3000).unref()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length
      stderr = (stderr + chunk.toString()).slice(-4000)
      if (stderr.includes(NO_PYTHON)) child.stdin.end()
    })
    child.on('error', reject)
    child.stdin.on('error', () => {})
    child.on('close', code => {
      if (reply) return
      const message = explainSshFailure(host, stderr, payload.tool !== 'probe' && payload.tool !== 'read', child.killed)
      reject(sshExitError(message, code, child.killed, bytes > STDOUT_MAX, bytes, stderrBytes <= 4000 ? stderr : undefined))
    })
    child.stdin.write(`${JSON.stringify(program)}\n${JSON.stringify({ ...payload, mark })}\n`)
  })
  return withSshConnectRetry(timeoutMs, signal, attempt, beforeRetry)
}

/** 只留结尾。从代理对中间切开会留下半个字符，那半个也不要；total 是远端输出的总字节数 */
export function outputTail(text: string, total = Buffer.byteLength(text), limit = OUTPUT_CHARS): { output: string; omitted?: number } {
  let start = Math.max(0, text.length - limit)
  if (start && /[\udc00-\udfff]/.test(text[start])) start += 1
  const output = text.slice(start)
  return start ? { output, omitted: Math.max(1, total - Buffer.byteLength(output)) } : { output }
}

const loginPaths = new Map<string, string>()

/** 连一次，确认密钥登录、Python 和 Bash 都能用；给了目录就换成服务器上的真实路径 */
export async function inspectLinuxHost(host: string, root?: string, signal?: AbortSignal, beforeRetry?: () => Promise<void>): Promise<LinuxHostInfo> {
  const { info } = await call(host, { tool: 'probe', ...(root ? { root } : {}) }, 30_000, signal, beforeRetry)
  if (!info || typeof info.user !== 'string') throw new Error('Unexpected SSH response')
  loginPaths.set(host, info.path ?? '')
  if (info.missing) throw new Error(pick(`${host} 上没有这个目录：${info.missing}`, `No such directory on ${host}: ${info.missing}`))
  if (info.file) throw new Error(pick(`${host} 上这个路径不是目录：${info.file}`, `Not a directory on ${host}: ${info.file}`))
  if (info.denied) throw new Error(pick(`${host} 上打不开这个目录：${info.denied}`, `Cannot open this directory on ${host}: ${info.denied}`))
  return info
}

export async function runLinuxOperation(host: string, root: string, op: LinuxOperation, signal?: AbortSignal, beforeRetry?: () => Promise<void>): Promise<{ base64?: string; output?: string; exitCode?: number; omitted?: number; timedOut?: boolean }> {
  if (op.tool !== 'bash') {
    const reply = await call(host, { root, ...op }, FILE_TIMEOUT_MS, signal, beforeRetry)
    if (op.tool === 'read' && typeof reply.data !== 'string') throw new Error('Unexpected SSH response')
    return op.tool === 'read' ? { base64: reply.data } : {}
  }
  // Sessions restored after a restart are bound without a probe in this process.
  if (!loginPaths.has(host)) await inspectLinuxHost(host, undefined, signal, beforeRetry)
  const reply = await call(host, { root, ...op, loginPath: loginPaths.get(host) }, op.timeout * 1000 + CONNECT_GRACE_MS, signal, beforeRetry)
  const tail = outputTail(Buffer.from(reply.output ?? '', 'base64').toString('utf8'), reply.total)
  return { ...tail, exitCode: reply.code ?? 1, ...(reply.timedOut ? { timedOut: true } : {}) }
}
