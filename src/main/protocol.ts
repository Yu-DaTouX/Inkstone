import { CodexRpc } from './codex-rpc'
import { pick } from '../shared/ui-lang'
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { constants as osConstants, homedir, setPriority } from 'node:os'
import { join, delimiter, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PiInfo, PiSource, PiProbe, RpcResponse } from '../shared/ipc'
import { selectedPiRuntime } from './pi-runtime-location'
import { killPidTree } from './git-service'
import { piTreeRegistry, PI_TREE_FRESH_MS, PI_TREE_SNAPSHOT_CAP_MS, type ProcessTreeWatch } from './process-tree'
import { nativeMcpSelector } from './mcp/native-process-match'
import { PI_AGENT_DIR } from './paths'
import { keepHostDirect, piSystemProxy, servePiProxy } from './net/pi-system-proxy'
import { ignoresElectronRunAsNode, runtimeProbe, type PiRpcRuntime } from './pi-runtime-launch'

export type { PiRpcRuntime }

const PKG = '@earendil-works/pi-coding-agent'
const CLI_REL = join('dist', 'bundle', 'cli.js')

const __dirname_ = fileURLToPath(new URL('.', import.meta.url))

const MAX_STDERR_BUF_CHARS = 16 * 1024
const STDERR_LINE_TOO_LONG = `[yan] stderr 单行过长，已截断（整行省略，丢弃到下一个换行）`
const EXIT_DRAIN_MS = 300

function bundledRoots(): string[] {
  const candidates: string[] = []
  if (process.resourcesPath) candidates.push(join(process.resourcesPath, 'pi-runtime'))
  candidates.push(join(__dirname_, '..', '..', 'resources', 'pi-runtime'))
  candidates.push(join(process.cwd(), 'resources', 'pi-runtime'))
  const out: string[] = []
  for (const candidate of candidates) {
    try {
      out.push(selectedPiRuntime(candidate))
    } catch {
      out.push(candidate)
    }
  }
  return out
}

function isPackagedRuntime(): boolean {
  return Boolean(process.resourcesPath && !process.defaultApp)
}

export function bundledAvailable(): boolean {
  return bundledRoots().some((root) => existsSync(join(root, CLI_REL)))
}

function findPackageHome(cliPath: string): string | undefined {
  let dir = dirname(cliPath)
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'package.json'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return undefined
}

function hit(source: PiSource, args: string[], tried: string[]): PiProbe {
  const cli = args[args.length - 1]
  return {
    ok: true,
    source,
    cmd: process.execPath,
    args,
    home: cli ? findPackageHome(cli) : undefined,
    tried
  }
}

function packageRoots(): string[] {
  const roots: string[] = []
  const home = homedir()

  if (process.env.APPDATA) roots.push(join(process.env.APPDATA, 'npm', 'node_modules'))
  roots.push(join(home, '.npm-global', 'lib', 'node_modules'))
  roots.push('/usr/local/lib/node_modules')
  roots.push('/usr/lib/node_modules')
  if (process.env.NVM_BIN) roots.push(join(process.env.NVM_BIN, '..', 'lib', 'node_modules'))
  if (process.env.VOLTA_HOME) roots.push(join(process.env.VOLTA_HOME, 'tools', 'image', 'node_modules'))

  return roots
}

function pathCandidates(): string[] {
  const out: string[] = []
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : ['']
  for (const dir of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const shim = join(dir, `pi${ext}`)
      if (existsSync(shim)) {
        out.push(join(dir, 'node_modules', PKG, CLI_REL))
        out.push(join(dir, '..', 'lib', 'node_modules', PKG, CLI_REL))
      }
    }
  }
  return out
}

export function resolvePi(opts: { override?: string; bundledOnly?: boolean } = {}): PiProbe {
  const tried: string[] = []

  if (opts.override) {
    tried.push(`设置项 piBin: ${opts.override}`)
    if (existsSync(opts.override)) {
      return hit('override', [opts.override], tried)
    }
  }

  const fromEnv = process.env.YAN_PI_BIN
  if (fromEnv) {
    tried.push(`env YAN_PI_BIN: ${fromEnv}`)
    if (existsSync(fromEnv)) {
      return hit('env', [fromEnv], tried)
    }
  }

  for (const root of bundledRoots()) {
    const cli = join(root, CLI_REL)
    tried.push(`内置运行时: ${cli}`)
    if (existsSync(cli)) return hit('bundled', [cli], tried)
  }

  if (opts.bundledOnly ?? isPackagedRuntime()) {
    return {
      ok: false,
      source: 'bundled',
      cmd: '',
      args: [],
      tried,
      error: pick(
        '内置 pi 运行时缺失或已损坏，已阻止回退到本机全局 pi；请重新安装砚或检查杀毒软件是否拦截了 resources/pi-runtime。',
        'The bundled pi runtime is missing or damaged; fallback to a global pi install is disabled. Reinstall Inkstone or check whether antivirus quarantined resources/pi-runtime.'
      )
    }
  }

  for (const root of packageRoots()) {
    const cli = join(root, PKG, CLI_REL)
    tried.push(cli)
    if (existsSync(cli)) return hit('global', [cli], tried)
  }

  for (const cli of pathCandidates()) {
    tried.push(cli)
    if (existsSync(cli)) return hit('path', [cli], tried)
  }

  tried.push('PATH 上的 pi（shell 兜底）')
  return {
    ok: true,
    source: 'shell',
    cmd: 'pi',
    args: [],
    tried,
    error: '未找到 JS 入口，改用 shell，特殊字符可能出错'
  }
}

export async function piInfo(override?: string, opts: { fresh?: boolean } = {}): Promise<PiInfo> {
  const probe = resolvePi({ override })
  const bin = probe.args[probe.args.length - 1] ?? probe.cmd
  const version = probe.ok ? (bundledVersion(probe) ?? await readPiVersion(probe, !!opts.fresh)) : undefined

  return {
    bin,
    home: probe.home,
    version,
    source: probe.source,
    bundled: probe.source === 'bundled',
    bundledAvailable: bundledAvailable(),
    error: probe.error
  }
}

function bundledVersion(probe: PiProbe): string | undefined {
  if (probe.source !== 'bundled' || !probe.home) return undefined
  try {
    const version = (JSON.parse(readFileSync(join(probe.home, 'package.json'), 'utf8')) as { version?: unknown }).version
    return typeof version === 'string' && /^\d+\.\d+\.\d+/.test(version) ? version : undefined
  } catch {
    return undefined
  }
}

export function resetPiVersionCache(): void {
  versionProbe = null
}

let versionProbe: { key: string; result: Promise<string | undefined> } | null = null

function readPiVersion(probe: PiProbe, fresh = false): Promise<string | undefined> {
  const key = JSON.stringify([probe.cmd, ...probe.args])
  if (!fresh && versionProbe?.key === key) return versionProbe.result

  const result = new Promise<string | undefined>((resolve) => {
    try {
      const useShell = probe.source === 'shell' && process.platform === 'win32'
      const env = { ...process.env }
      if (useShell) delete env.ELECTRON_RUN_AS_NODE
      else env.ELECTRON_RUN_AS_NODE = '1'
      const child = execFile(
        probe.cmd,
        [...probe.args, '--version'],
        {
          timeout: 8000,
          windowsHide: true,
          ...(useShell ? { shell: true } : {}),
          env,
          encoding: 'utf8',
          maxBuffer: 1024 * 1024
        },
        (err, stdout) => {
          if (err) {
            resolve(undefined)
            return
          }
          const m = String(stdout).match(/\d+\.\d+\.\d+[\w.-]*/)
          resolve(m ? m[0] : String(stdout).trim().split('\n')[0] || undefined)
        }
      )
      child.unref?.()
    } catch {
      resolve(undefined)
    }
  })

  versionProbe = { key, result }
  void result.then((version) => {
    if (version === undefined && versionProbe?.result === result) resetPiVersionCache()
  })
  return result
}

export interface PiRpcOptions {
  cwd: string
  args?: string[]
  piBin?: string
  env?: NodeJS.ProcessEnv
  inheritEnv?: boolean
  runtime?: PiRpcRuntime
  trackTree?: boolean
  sessionCodex?: boolean
}

type Pending = {
  resolve: (r: RpcResponse) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface PiRpcEvents {
  event: (evt: Record<string, unknown>) => void
  ui: (req: Record<string, unknown>) => void
  exit: (code: number | null, signal: string | null) => void
  stderr: (line: string) => void
  'spawn-error': (err: Error) => void
}

const REQUEST_TIMEOUT = 30_000

interface RpcCommandOptions {
  id?: string
  timeoutMs?: number
  /** 到时限时 pi 还在为这条命令做事，就再等一个时限 */
  stillWorking?: () => boolean
}
const MAX_RPC_LINE_CHARS = 64 * 1024 * 1024
const RPC_SLICE_MS = 4
const RPC_SLICE_LINES = 64

export class PiRpc extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null
  private childEpoch = 0
  private closing: Promise<void> | null = null
  private parts: string[] = []
  private partsLen = 0
  private droppingLine = false
  private pending = new Map<string, Pending>()
  private seq = 0
  private closed = false
  private errBuf = ''
  private errDropping = false
  private spawnError: Error | null = null
  private finished = false
  private sawExit = false
  private exitDrainTimer: NodeJS.Timeout | null = null
  private tree: ProcessTreeWatch | null = null
  private treeSweep: Promise<unknown> | null = null

  readonly probe: PiProbe
  private accounts!: CodexRpc
  private hostCodex = false

  constructor(private opts: PiRpcOptions) {
    super()
    this.probe = opts.runtime ? runtimeProbe(opts.runtime) : resolvePi({ override: opts.piBin })
  }

  get hasCodexInstances(): boolean { return this.accounts?.hasInstances ?? false }

  get launchOptions(): Readonly<PiRpcOptions> {
    return this.opts
  }

  get running(): boolean {
    return this.child !== null && !this.closed
  }

  get pid(): number | undefined {
    return this.running ? this.child?.pid : undefined
  }

  spawn(): void {
    if (this.child || this.closing) return
    this.closed = false
    this.accounts = new CodexRpc(this.opts.args ?? [], this.opts.sessionCodex !== undefined)
    this.finished = false
    this.parts = []
    this.partsLen = 0
    this.droppingLine = false
    this.errBuf = ''
    this.errDropping = false
    this.sawExit = false
    this.spawnError = null
    if (this.exitDrainTimer) {
      clearTimeout(this.exitDrainTimer)
      this.exitDrainTimer = null
    }

    const useShell = this.probe.source === 'shell' && process.platform === 'win32'
    const optimizeForSize =
      !useShell &&
      !ignoresElectronRunAsNode(this.opts.runtime) &&
      this.probe.cmd === process.execPath &&
      this.probe.args.length > 0 &&
      !this.probe.args.includes('--optimize-for-size')
    const nodeOptions = (this.opts.env?.NODE_OPTIONS ?? (this.opts.inheritEnv === false ? '' : process.env.NODE_OPTIONS) ?? '')
    const capOldSpace =
      optimizeForSize &&
      !this.probe.args.some((arg) => arg.startsWith('--max-old-space-size')) &&
      !/--max-old-space-size(?:=|\s|$)/.test(nodeOptions)
    const rpcArgs = [
      ...(optimizeForSize ? ['--optimize-for-size'] : []),
      ...(capOldSpace ? ['--max-old-space-size=768'] : []),
      ...this.probe.args,
      '--mode',
      'rpc',
      ...this.accounts.args
    ]

    const env: NodeJS.ProcessEnv = {
      ...(this.opts.inheritEnv === false ? {} : process.env),
      ...(this.opts.env ?? {})
    }
    if (useShell || ignoresElectronRunAsNode(this.opts.runtime)) delete env.ELECTRON_RUN_AS_NODE
    else env.ELECTRON_RUN_AS_NODE = '1'
    delete env.ELECTRON_NO_ATTACH_CONSOLE
    delete env.ELECTRON_FORCE_IS_PACKAGED
    delete env.YAN_REMOTE_TOKEN
    this.hostCodex = this.opts.sessionCodex === true || this.accounts.explicit
    if (this.hostCodex) env.PI_RPC_HOST_CODEX = '1'
    else delete env.PI_RPC_HOST_CODEX
    if (env.YAN_CLI_URL) keepHostDirect(env)

    const proxy = this.probe.source === 'bundled' && this.opts.inheritEnv !== false ? piSystemProxy() : undefined
    if (proxy) rpcArgs.push('--extension', proxy.extension)
    const spawnedAt = Date.now()
    const child = spawn(this.probe.cmd, rpcArgs, {
      cwd: this.opts.cwd,
      env,
      ...(useShell ? { shell: true } : {}),
      stdio: proxy ? ['pipe', 'pipe', 'pipe', 'ipc'] : 'pipe',
      windowsHide: true
    }) as ChildProcessWithoutNullStreams
    if (child.pid) {
      try {
        setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL)
      } catch {
      }
    }
    if (proxy) servePiProxy(child, proxy.resolve)

    this.child = child
    const epoch = ++this.childEpoch
    const current = (): boolean => this.childEpoch === epoch
    const watch = this.opts.trackTree === true
      ? piTreeRegistry.watch(child.pid, {
          now: () => spawnedAt,
          select: nativeMcpSelector({ agentDir: this.opts.env?.PI_CODING_AGENT_DIR ?? PI_AGENT_DIR, cwd: this.opts.cwd }),
          onSkipped: (rows) => {
            if (rows.length) console.warn(pick(`[pi-process-tree] 未结束 pi 的 ${rows.length} 个子进程（不是 pi 原生 MCP 服务）：`, `[pi-process-tree] Left ${rows.length} pi child process(es) running (not pi native MCP servers): `) + rows.map((row) => `${row.name ?? '?'}(${row.pid})`).join(', '))
          }
        })
      : null
    this.tree = watch

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { if (current()) this.feed(chunk, child.stdout) })
    child.stdout.on('error', () => {})

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => { if (current()) this.feedStderr(chunk) })
    child.stderr.on('end', () => { if (current()) this.flushStderr() })
    child.stderr.on('error', () => {})

    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (!current()) return
      this.sweepTree(watch, Date.now())
      if (this.finished) return
      this.sawExit = true
      this.closed = true
      this.exitDrainTimer = setTimeout(() => this.finishExit(code, signal), EXIT_DRAIN_MS)
      this.exitDrainTimer.unref?.()
    })

    child.on('error', (err: Error) => {
      if (!current() || this.finished) return
      this.closed = true
      this.spawnError = err
      this.failAll(new Error(pick(`无法启动 pi：${err.message}`, `Could not start pi: ${err.message}`)))
    })

    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => { if (current()) this.finishExit(code, signal) })

    child.stdin.on('error', () => {})
  }

  private feedStderr(chunk: string): void {
    if (this.finished) return
    let rest = chunk
    while (rest.length > 0) {
      if (this.errDropping) {
        const drop = rest.indexOf('\n')
        if (drop < 0) return
        rest = rest.slice(drop + 1)
        this.errDropping = false
        continue
      }
      const nl = rest.indexOf('\n')
      if (nl < 0) {
        this.errBuf += rest
        if (this.errBuf.length > MAX_STDERR_BUF_CHARS) {
          this.errBuf = ''
          this.errDropping = true
          this.emit('stderr', STDERR_LINE_TOO_LONG)
        }
        return
      }
      const line = this.errBuf + rest.slice(0, nl)
      rest = rest.slice(nl + 1)
      this.errBuf = ''
      if (line.length > MAX_STDERR_BUF_CHARS) {
        this.emit('stderr', STDERR_LINE_TOO_LONG)
        continue
      }
      const cleaned = line.replace(/\r$/, '')
      if (cleaned.trim()) this.emit('stderr', cleaned)
    }
  }

  private flushStderr(): void {
    if (this.errDropping) {
      this.errDropping = false
      return
    }
    if (!this.errBuf) return
    const line = this.errBuf.replace(/\r$/, '')
    this.errBuf = ''
    if (line.trim()) this.emit('stderr', line)
  }

  private finishExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.finished) return
    this.finished = true
    if (this.exitDrainTimer) {
      clearTimeout(this.exitDrainTimer)
      this.exitDrainTimer = null
    }
    this.closed = true
    this.child = null
    this.parts = []
    this.partsLen = 0
    this.droppingLine = false
    this.flushStderr()
    this.failAll(new Error(pick(`pi 进程已退出（code=${code ?? 'null'}）`, `pi process exited (code=${code ?? 'null'})`)))
    if (this.spawnError) this.emit('spawn-error', this.spawnError)
    this.emit('exit', code, signal)
  }

  private feed(chunk: string, stdout?: ChildProcessWithoutNullStreams['stdout']): void {
    if (this.finished) return
    const deadline = performance.now() + RPC_SLICE_MS
    let lines = 0
    let start = 0
    while (start < chunk.length) {
      const newline = chunk.indexOf('\n', start)
      const end = newline < 0 ? chunk.length : newline
      const length = end - start
      if (this.droppingLine) {
        if (newline < 0) return
        this.droppingLine = false
      } else if (this.partsLen + length > MAX_RPC_LINE_CHARS) {
        this.parts = []
        this.partsLen = 0
        this.droppingLine = newline < 0
        this.emit('stderr', pick('[yan] 单条记录超过 64MB，已丢弃', '[yan] Discarded an RPC record larger than 64 MB'))
      } else {
        const piece = chunk.slice(start, end)
        if (newline < 0) {
          this.parts.push(piece)
          this.partsLen += length
        } else {
          let line = piece
          if (this.partsLen) {
            this.parts.push(piece)
            line = this.parts.join('')
            this.parts = []
            this.partsLen = 0
          }
          if (line.endsWith('\r')) line = line.slice(0, -1)
          if (line.trim()) this.handleLine(line)
        }
      }
      start = end + 1
      // 未读部分交还管道施加背压，不另建无界队列。退出宽限期内优先收完回执。
      if (stdout && !this.sawExit && !this.closed && !stdout.destroyed && !stdout.readableEnded && start < chunk.length && (++lines >= RPC_SLICE_LINES || performance.now() >= deadline)) {
        try {
          stdout.pause()
          stdout.unshift(chunk.slice(start))
          setImmediate(() => {
            if (!this.closed && !stdout.destroyed && !stdout.readableEnded) stdout.resume()
          })
          return
        } catch {
        }
      }
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      const preview = line.length > 4096 ? Buffer.from(line.slice(0, 500), 'utf16le').toString('utf16le') : line.slice(0, 500)
      this.emit('stderr', `[非 JSON 输出] ${preview}`)
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.emit('stderr', pick('[yan] RPC 记录不是 JSON 对象，已忽略', '[yan] Ignored an RPC record that is not a JSON object'))
      return
    }
    const obj = parsed as Record<string, unknown>
    if (line.length > 4 * 1024 * 1024) {
      const kind = [obj.type, obj.command, (obj as { event?: { type?: unknown } }).event?.type].filter((v) => typeof v === 'string').join('/')
      this.emit('stderr', `[yan] 大 RPC 记录 ${kind || '?'}：${(line.length / 1024 / 1024).toFixed(1)}MB`)
    }

    if (obj.type === 'codex_access_required') {
      const child = this.child
      const requestId = obj.requestId
      if (!this.hostCodex || !child || typeof requestId !== 'string') return
      void this.accounts.grant(obj).catch(() => undefined).then((access) => {
        if (this.child !== child || this.closed || !child.stdin.writable) return
        child.stdin.write(JSON.stringify({ type: 'codex_access', requestId, access }) + '\n')
      }).catch(() => undefined)
      return
    }

    if (obj.type === 'response') {
      const res = obj as unknown as RpcResponse
      const id = res.id
      if (id && this.pending.has(id)) {
        const p = this.pending.get(id)!
        clearTimeout(p.timer)
        this.pending.delete(id)
        p.resolve(res)
      } else {
        this.emit('event', obj)
      }
      return
    }

    if (obj.type === 'extension_ui_request') {
      this.emit('ui', obj)
      return
    }

    this.emit('event', obj)
  }

  command<T = unknown>(
    type: string,
    payload: Record<string, unknown> = {},
    opts: RpcCommandOptions = {}
  ): Promise<RpcResponse & { data?: T }> {
    if (!this.accounts) return this.sendCommand(type, payload, opts) as Promise<RpcResponse & { data?: T }>
    return this.accounts.command(type, payload, (body) => this.sendCommand(type, body, opts)) as Promise<RpcResponse & { data?: T }>
  }

  private sendCommand(type: string, payload: Record<string, unknown>, opts: RpcCommandOptions): Promise<RpcResponse> {
    const child = this.child
    if (!child || this.closed) return Promise.reject(new Error(pick('pi 未运行', 'pi is not running')))

    let id = opts.id
    if (id === undefined) {
      do { id = `yan-${++this.seq}` } while (this.pending.has(id))
    }
    if (!id || this.pending.has(id)) return Promise.reject(new Error(pick(`RPC 请求 ID 无效或正在使用：${id}`, `RPC request ID is invalid or already in use: ${id}`)))
    const limit = opts.timeoutMs ?? REQUEST_TIMEOUT

    return new Promise((resolve, reject) => {
      const line = JSON.stringify({ ...payload, id, type }) + '\n'
      const fail = (error: Error): void => {
        if (this.pending.get(id) !== pending) return
        clearTimeout(pending.timer)
        this.pending.delete(id)
        reject(error)
      }
      const writeError = (error: unknown): void => {
        const message = error instanceof Error ? error.message : String(error)
        fail(new Error(pick(`写入 stdin 失败：${message}`, `Could not write to stdin: ${message}`)))
      }
      const arm = (): NodeJS.Timeout => {
        const timer = setTimeout(() => {
          if (opts.stillWorking?.()) pending.timer = arm()
          else fail(new Error(pick(`命令 ${type} 超时（${limit}ms）`, `Command ${type} timed out (${limit}ms)`)))
        }, limit)
        timer.unref?.()
        return timer
      }
      const pending: Pending = { resolve: resolve as Pending['resolve'], reject, timer: arm() }
      this.pending.set(id, pending)
      try {
        child.stdin.write(line, 'utf8', (error) => { if (error) writeError(error) })
      } catch (error) {
        writeError(error)
      }
    })
  }

  respondUi(res: Record<string, unknown>): Promise<boolean> {
    const child = this.child
    const stdin = child?.stdin
    if (!child || this.closed || !stdin || stdin.destroyed || !stdin.writable) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      try {
        const line = JSON.stringify({ ...res, type: 'extension_ui_response' }) + '\n'
        stdin.write(line, 'utf8', (error) => resolve(!error))
      } catch {
        resolve(false)
      }
    })
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }

  close(options: { killTree?: boolean } = {}): Promise<void> {
    if (this.closing) return this.closing
    const child = this.child
    if (!child) return this.settleTree()

    this.closed = true
    this.child = null
    this.failAll(new Error(pick('pi 连接已关闭', 'pi connection closed')))

    const watch = this.tree
    const exit = this.sawExit ? Promise.resolve() : new Promise<void>((resolve) => {
      let done = false
      let timer: NodeJS.Timeout | null = null
      const finish = (): void => {
        if (done) return
        done = true
        if (timer) clearTimeout(timer)
        child.off('exit', finish)
        child.off('close', finish)
        resolve()
      }

      child.once('exit', finish)
      child.once('close', finish)
      const snapshot = watch && watch.snapshotAge() > PI_TREE_FRESH_MS
        ? Promise.race([watch.snapshot(), new Promise<void>((done) => setTimeout(done, PI_TREE_SNAPSHOT_CAP_MS).unref?.())]).catch(() => undefined)
        : Promise.resolve()
      void snapshot.then(() => {
        if (done) return
        try {
          child.stdin.end()
        } catch {
        }

        timer = setTimeout(() => {
          const killChild = (): void => {
            try {
              child.kill()
            } catch {
            }
          }
          if (options.killTree === false) {
            killChild()
            setTimeout(finish, 1000).unref?.()
            return
          }
          void killPidTree(child.pid, killChild).finally(finish)
        }, 1500)
        timer.unref?.()
      })
    })
    this.closing = exit.then(() => this.settleTree()).finally(() => { this.closing = null })
    return this.closing
  }

  private sweepTree(watch: ProcessTreeWatch | null, exitedAt: number): void {
    if (!watch) return
    if (this.tree === watch) this.tree = null
    watch.markExited(exitedAt)
    const run = watch.sweep().catch(() => []).finally(() => piTreeRegistry.release(watch))
    this.treeSweep = run
    void run.finally(() => {
      if (this.treeSweep === run) this.treeSweep = null
    })
  }

  private async settleTree(): Promise<void> {
    if (this.tree) this.sweepTree(this.tree, Date.now())
    await this.treeSweep
  }
}

export interface PiRpc {
  on<K extends keyof PiRpcEvents>(event: K, listener: PiRpcEvents[K]): this
  emit<K extends keyof PiRpcEvents>(event: K, ...args: Parameters<PiRpcEvents[K]>): boolean
}
