import { pick } from '../shared/ui-lang'
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile, spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { cp, mkdtemp, rename, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { PI_AGENT_DIR, YAN_DIR } from './paths'
import { parseRemoteUrl } from './git-remote-identity'

export interface PackageEntry {
  source: string
  scope: 'user' | 'project'
  name: string
  version: string | null
  description: string | null
  repository: string | null
  license: string | null
  installed: boolean
  path: string | null
}

export interface PackageListing {
  ok: boolean
  agentDir: string
  userSettings: string
  projectSettings: string
  entries: PackageEntry[]
  error?: string
}

function gitPackageRepo(source: string): ReturnType<typeof parseRemoteUrl> {
  if (!/^(?:git:|https?:\/\/|ssh:\/\/)/.test(source)) return null
  const body = source.replace(/^git:(?!\/\/)/, '').split('#', 1)[0]
  const url = body.includes('://') || body.startsWith('git@') ? body : `https://${body}`
  const pathStart = url.startsWith('git@') ? url.indexOf(':') : url.indexOf('/', url.indexOf('://') + 3)
  const refStart = pathStart < 0 ? -1 : url.indexOf('@', pathStart)
  const remote = parseRemoteUrl(refStart < 0 ? url : url.slice(0, refStart))
  if (!remote || [remote.host, ...remote.owner.split('/'), remote.name].some(part => part === '.' || part === '..')) return null
  return remote
}

const LOCAL_PATH_SOURCE = /^(?:\.{1,2}(?:[\\/]|$)|~(?:[\\/]|$)|[a-zA-Z]:[\\/]|\/)/

export function packageNameOf(source: string): string {
  const raw = String(source ?? '').trim()
  if (!raw) return ''
  const body = raw.replace(/^(npm|git|https?|ssh):/, '')
  if (LOCAL_PATH_SOURCE.test(body)) {
    return body.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? body
  }
  if (raw.startsWith('git:') || /^https?:|^ssh:/.test(raw)) {
    return gitPackageRepo(raw)?.name ?? (body.replace(/(?:\.git)?(?:[#@][^/#@]+)?$/, '').split('/').pop()?.split(':').pop() ?? body)
  }
  const noVersion = body.replace(/@[^@/]+$/, '')
  return noVersion
}

export function versionOf(source: string): string | null {
  const raw = String(source ?? '').trim()
  if (!raw.startsWith('npm:')) return null
  const m = /@([^@/]+)$/.exec(raw)
  return m ? m[1] : null
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error(pick(`无法读取或解析 ${path}：${error instanceof Error ? error.message : String(error)}`, `Cannot read or parse ${path}: ${error instanceof Error ? error.message : String(error)}`))
  }
}

const NPM_SOURCE_BODY = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[^\s@/\\]+)?$/i

export function readPackageSources(settingsPath: string, includeObjects = true): string[] {
  const json = readJson<{ packages?: unknown }>(settingsPath)
  if (json === null) return []
  const list = json?.packages
  if (!Array.isArray(list)) return []
  const valid = NPM_SOURCE_BODY
  return list.flatMap((entry) => {
    const value: unknown = includeObjects && entry && typeof entry === 'object' ? entry.source : entry
    if (typeof value !== 'string' || !value.trim()) return []
    const source = value.trim()
    const safe = source.startsWith('npm:')
      ? valid.test(source.slice(4))
      : /^(?:git:|https?:|ssh:)/.test(source)
        ? !source.slice(source.indexOf(':') + 1).startsWith('-')
        : LOCAL_PATH_SOURCE.test(source)
    if (!safe) throw new Error(pick(`packages 中有无效来源「${source}」：${settingsPath}`, `Invalid source "${source}" in packages: ${settingsPath}`))
    return [source]
  })
}

export function packageDirOf(agentDir: string, source: string, settingsDir = agentDir): string | null {
  const raw = String(source ?? '').trim()
  if (LOCAL_PATH_SOURCE.test(raw)) return raw === '~' || /^~[\\/]/.test(raw) ? join(homedir(), raw.slice(2)) : resolve(settingsDir, raw)
  if (raw.startsWith('npm:') && NPM_SOURCE_BODY.test(raw.slice(4))) {
    return join(settingsDir, 'npm', 'node_modules', packageNameOf(raw))
  }
  const git = gitPackageRepo(raw)
  return git ? join(settingsDir, 'git', git.host, git.owner, git.name) : null
}

export function describePackage(
  agentDir: string,
  source: string,
  scope: 'user' | 'project',
  settingsDir?: string
): PackageEntry {
  const name = packageNameOf(source)
  const dir = packageDirOf(agentDir, source, settingsDir)
  const meta = dir ? readJson<{ name?: string; version?: string; description?: string; repository?: { url?: string } | string; license?: string }>(
    join(dir, 'package.json')
  ) : null
  return {
    source,
    scope,
    name: typeof meta?.name === 'string' && meta.name ? meta.name : name,
    version: typeof meta?.version === 'string' ? meta.version : versionOf(source),
    description: typeof meta?.description === 'string' ? meta.description : null,
    repository:
      typeof meta?.repository === 'string'
        ? meta.repository
        : typeof meta?.repository?.url === 'string'
          ? meta.repository.url
          : null,
    license: typeof meta?.license === 'string' ? meta.license : null,
    installed: !!meta,
    path: meta ? dir : null
  }
}

export function listPackages(cwd: string, agentDirOverride?: string): PackageListing {
  const agentDir = agentDirOverride ?? agentDirNow()
  const userSettings = join(agentDir, 'settings.json')
  const projectSettings = join(String(cwd ?? ''), '.pi', 'settings.json')
  const projectSettingsDir = join(String(cwd ?? ''), '.pi')
  try {
    const entries: PackageEntry[] = []
    for (const src of readPackageSources(userSettings)) entries.push(describePackage(agentDir, src, 'user', agentDir))
    if (cwd && existsSync(projectSettings)) {
      for (const src of readPackageSources(projectSettings)) {
        entries.push(describePackage(agentDir, src, 'project', projectSettingsDir))
      }
    }
    return { ok: true, agentDir, userSettings, projectSettings, entries }
  } catch (error) {
    return {
      ok: false,
      agentDir,
      userSettings,
      projectSettings,
      entries: [],
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export function projectPackageDirs(cwd: string, agentDirOverride?: string): string[] {
  const agentDir = agentDirOverride ?? agentDirNow()
  if (!cwd) return []
  const settingsDir = join(cwd, '.pi')
  const seen = new Set<string>()
  const out: string[] = []
  for (const src of readPackageSources(join(settingsDir, 'settings.json'), false)) {
    const dir = packageDirOf(agentDir, src, settingsDir)
    if (!dir) continue
    const resolved = resolve(dir)
    if (seen.has(resolved)) continue
    const meta = readJson<{ pi?: unknown }>(join(resolved, 'package.json'))
    if (!meta || !meta.pi || typeof meta.pi !== 'object') continue
    seen.add(resolved)
    out.push(resolved)
  }
  return out
}

export type PackageActionKind = 'install' | 'remove' | 'update'

export interface PackageActionRequest {
  kind: PackageActionKind
  source: string
  local?: boolean
  cwd: string
  allowLifecycleScripts?: boolean
}

export interface PackageActionResult {
  ok: boolean
  output?: string
  detail?: string
  error?: string
  listing?: PackageListing
}

export function validatePackageSource(source: string): string | null {
  const s = String(source ?? '').trim()
  if (!s) return pick('请填一个包名或来源', 'Enter a package name or source')
  if (s.startsWith('-')) return pick('来源不能以 - 开头（那会被当成命令行选项）', 'Source cannot start with - (it would be read as a CLI option)')
  if (/\s/.test(s)) return pick('来源里不能有空格', 'Source cannot contain spaces')
  const ok =
    (process.platform !== 'win32' && /^\/[^/\\]/.test(s)) ||
    /^npm:[^\s]+$/.test(s) ||
    /^git:[^\s]+$/.test(s) ||
    /^https?:\/\/[^\s]+$/.test(s) ||
    /^ssh:\/\/[^\s]+$/.test(s) ||
    /^\.{1,2}[\\/][^\s]*$/.test(s) ||
    /^[a-zA-Z]:[\\/][^\s]*$/.test(s)
  if (!ok) return pick('只接受 npm: / git: / https:// / ssh:// 或本地路径', 'Only npm: / git: / https:// / ssh:// or a local path is accepted')
  if (s.startsWith('ssh://')) {
    try {
      const url = new URL(s)
      if (!url.hostname || url.hostname.startsWith('-')) return pick('SSH 来源必须使用有效主机名，不能以 - 开头', 'SSH source needs a valid host name that does not start with -')
    } catch {
      return pick('SSH 来源 URL 无效', 'Invalid SSH source URL')
    }
  }
  const body = s.replace(/^(?:npm|git|https?|ssh):/, '')
  if (body.startsWith('-')) return pick('来源内容不能以 - 开头（那会被当成命令行选项）', 'Source content cannot start with - (it would be read as a CLI option)')
  if (s.startsWith('npm:') && !NPM_SOURCE_BODY.test(body)) {
    return pick('npm 来源必须是有效的包名，可选版本号', 'npm source must be a valid package name with optional version')
  }
  return null
}

export interface PackageSmokeOutcome {
  ok: boolean
  problems: string[]
  skipped?: boolean
  kind?: 'load-error' | 'inconclusive'
}

export interface PackageContext {
  hasRunningTask?: (cwd: string) => boolean
  hasAnyRunningTask?: () => boolean
  smoke?: (packageDir: string) => Promise<PackageSmokeOutcome>
  review?: (packageDir: string, name: string) => Promise<{ keep: boolean; note?: string }>
  isProjectTrusted?: (cwd: string) => boolean | Promise<boolean>
  isKnownProject?: (cwd: string) => boolean
  bin?: () => string | null
  agentDir?: () => string
}

// 安装、内容审查、试跑和回滚必须沿用同一次请求的权限与 pi 目录。
const packageAction = new AsyncLocalStorage<PackageContext>()
function actionContext(): PackageContext {
  return packageAction.getStore() ?? ctx
}

function agentDirNow(): string {
  return actionContext().agentDir?.() ?? PI_AGENT_DIR
}

let ctx: PackageContext = {}
export function configurePackageContext(next: PackageContext): void {
  ctx = next
}

function runPi(
  args: string[],
  cwd: string,
  envOverrides: Record<string, string | undefined> = {}
): Promise<{ ok: boolean; output: string }> {
  const bin = actionContext().bin?.() ?? null
  if (!bin) {
    return Promise.resolve({ ok: false, output: pick('找不到 pi 的可执行入口（resolvePi 没解析出来）', 'Cannot find the pi executable (resolvePi failed)') })
  }
  return new Promise((resolve) => {
    let timedOut = false
    let settled = false
    let child: ReturnType<typeof execFile>
    const timer = setTimeout(() => {
      timedOut = true
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        killer.on('error', () => child.kill('SIGKILL'))
        killer.unref()
      } else child.kill('SIGKILL')
    }, 180_000)
    child = execFile(
      process.execPath,
      [bin, ...args],
      {
        cwd,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        encoding: 'utf8',
        env: {
          ...process.env,
          ...envOverrides,
          PI_CODING_AGENT_DIR: agentDirNow(),
          ELECTRON_RUN_AS_NODE: '1',
          GIT_TERMINAL_PROMPT: '0'
        }
      },
      (error, stdout, stderr) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const out = `${String(stdout ?? '')}${String(stderr ?? '')}`.trim()
        resolve({ ok: !error, output: timedOut ? `${out}${out ? '\n' : ''}${pick('操作超时；Windows 已尝试结束 pi/npm/git 进程树，仍可能有未能结束的外部进程。', 'Timed out. Windows tried to end the pi/npm/git process tree, but some external processes may remain.')}` : out })
      }
    )
  })
}

function managedPackageBusy(): PackageActionResult {
  return {
    ok: false,
    error: pick('这个目录仍有会话在运行，等待安全边界后再安装', 'Sessions are still running in this folder. Install after a safe boundary'),
    detail: pick('pi 包在启动时加载；不能在该项目任何 runner 忙碌时更改项目包配置。', 'pi packages load at startup. Project package config cannot change while any runner in the project is busy.')
  }
}

export async function installManagedPiPackage(request: {
  sourceDir: string
  managedRoot: string
  cwd: string
  name: string
  version: string
  allowLifecycleScripts: boolean
}): Promise<PackageActionResult> {
  const sourceDir = resolve(String(request.sourceDir ?? ''))
  const managedRoot = resolve(String(request.managedRoot ?? ''))
  const rel = relative(managedRoot, sourceDir)
  if (!isAbsolute(request.sourceDir) || !rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { ok: false, error: pick('受管包路径无效（来源必须位于该事务的 staging 目录内）', 'Invalid managed package path (source must be inside the transaction\'s staging folder)') }
  }
  try {
    if (lstatSync(sourceDir).isSymbolicLink() || !lstatSync(sourceDir).isDirectory()) {
      return { ok: false, error: pick('受管包目录必须是普通目录，拒绝符号链接', 'Managed package folder must be a regular folder. Symlinks are refused') }
    }
    const realRoot = realpathSync(managedRoot)
    const realSource = realpathSync(sourceDir)
    const realRel = relative(realRoot, realSource)
    if (!realRel || realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
      return { ok: false, error: pick('受管包目录真实路径逃出了 staging 根', 'Managed package folder\'s real path escapes the staging root') }
    }
    const manifestPath = join(realSource, 'package.json')
    const manifestInfo = lstatSync(manifestPath)
    const manifest = readJson<{ name?: unknown; version?: unknown }>(manifestPath)
    if (manifestInfo.isSymbolicLink() || !manifestInfo.isFile() || manifest?.name !== request.name || manifest.version !== request.version) {
      return { ok: false, error: pick('staging 内 package.json 与已固定的包名 / 版本不一致', 'package.json in staging does not match the pinned package name / version') }
    }
    const cwd = String(request.cwd ?? '')
    if (!cwd) return { ok: false, error: pick('缺少当前项目目录，拒绝改为用户级安装', 'No current project folder. Refusing to fall back to a user-level install') }
    if (ctx.hasRunningTask?.(cwd)) return managedPackageBusy()
    if (!(await ctx.isProjectTrusted?.(cwd))) {
      return {
        ok: false,
        error: pick('当前项目尚未获 Pi 项目信任；请先在会话里用 /trust 或会话面板的「信任此项目」显式信任该目录，再重试安装', 'The project is not trusted by Pi. Trust the folder with /trust or "Trust this project" in the session panel, then retry'),
        detail: pick('拒绝用 --approve 临时扩大本次命令的信任范围。Pi 安装命令只允许在 trust.json 已明确包含该项目时修改项目级包配置。', 'Refusing to widen trust with --approve. Pi install may change project package config only when trust.json explicitly includes the project.')
      }
    }
    const env: Record<string, string | undefined> = {
      npm_config_ignore_scripts: request.allowLifecycleScripts ? 'false' : 'true'
    }
    if (ctx.hasRunningTask?.(cwd)) return managedPackageBusy()
    const safeSlug = `${request.name}@${request.version}`.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120)
    const stableStore = join(YAN_DIR, 'managed-packages')
    mkdirSync(stableStore, { recursive: true })
    const stableTarget = join(stableStore, safeSlug)
    const stagingTemp = await mkdtemp(join(stableStore, '.install-'))
    try {
      await cp(realSource, stagingTemp, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true })
      await rm(stableTarget, { recursive: true, force: true })
      await rename(stagingTemp, stableTarget)
    } catch (error) {
      await rm(stagingTemp, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    const installSource = realpathSync(stableTarget)
    const installed = await runPi(['install', installSource, '-l'], cwd, env)
    if (!installed.ok) return { ok: false, error: pick('pi 项目级包安装失败', 'pi project-level package install failed'), detail: installed.output }
    const listing = listPackages(cwd)
    const match = listing.entries.find(
      (entry) => entry.scope === 'project' && entry.name === request.name && entry.version === request.version && entry.installed
    )
    if (!listing.ok || !match) {
      return {
        ok: false,
        error: pick('pi 返回成功，但当前项目清单未确认到固定版本的已安装包', 'pi reported success, but the project manifest does not confirm the pinned version as installed'),
        detail: installed.output,
        listing
      }
    }
    return { ok: true, output: installed.output || 'ok', listing }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function globalPackageCwd(): string {
  const dir = join(YAN_DIR, 'tmp', 'package-ops')
  mkdirSync(dir, { recursive: true })
  return dir
}

function scriptPolicyEnv(request: PackageActionRequest): Record<string, string | undefined> {
  if (request.kind === 'remove') return {}
  return { npm_config_ignore_scripts: request.allowLifecycleScripts === true ? 'false' : 'true' }
}

export function runPackageAction(request: PackageActionRequest, context: PackageContext = ctx): Promise<PackageActionResult> {
  return packageAction.run(context, runAction, request)
}

async function runAction(request: PackageActionRequest): Promise<PackageActionResult> {
  const ctx = actionContext()
  const cwd = String(request.cwd ?? '')
  const source = String(request.source ?? '').trim()
  const invalid = validatePackageSource(source)
  if (invalid) return { ok: false, error: invalid }

  const userLevel = request.local !== true
  if (userLevel && ctx.hasAnyRunningTask?.()) {
    return {
      ok: false,
      error: pick('有会话正在运行，等它们跑完再改用户级插件', 'A session is running. Change user-level plugins after they finish'),
      detail: pick('用户级的 pi 包对所有项目生效，扩展在 pi 启动时加载；现在动手不会有即时效果，还会让正在跑的回合与磁盘状态对不上', 'User-level pi packages apply to every project and load when pi starts. Changing now has no immediate effect and desyncs running turns from disk')
    }
  }
  if ((!userLevel || !ctx.hasAnyRunningTask) && ctx.hasRunningTask?.(cwd)) {
    return {
      ok: false,
      error: pick('这个目录有任务正在运行，等它跑完再改插件', 'A task is running in this folder. Change plugins after it finishes'),
      detail: pick('扩展是在 pi 启动时加载的，装/卸/更新只对新开的实例生效 —— 现在动手不会有任何即时效果，还会让正在跑的回合与磁盘状态对不上', 'Extensions load when pi starts, so install, remove and update only affect new runtimes. Changing now has no immediate effect and desyncs the running turn from disk')
    }
  }

  const local = request.local === true
  if (local && !cwd) return { ok: false, error: pick('缺少当前项目目录，拒绝改为项目级安装', 'No current project folder. Refusing to fall back to a project-level install') }
  if (local && ctx.isKnownProject && !ctx.isKnownProject(cwd)) {
    return { ok: false, error: pick('这个目录不是当前打开的项目，拒绝按项目级安装', 'This folder is not an open project. Refusing a project-level install') }
  }
  if (local && !(await ctx.isProjectTrusted?.(cwd))) {
    return { ok: false, error: pick('当前项目尚未获 Pi 项目信任；请先显式信任该目录，再重试安装', 'The project is not trusted by Pi. Trust the folder first, then retry') }
  }
  const asArg =
    request.kind === 'install'
      ? source
      : LOCAL_PATH_SOURCE.test(source)
        ? (packageDirOf(agentDirNow(), source, local ? join(cwd, '.pi') : agentDirNow()) ?? source)
        : source
  const args =
    request.kind === 'install'
      ? ['install', ...(local ? ['-l'] : []), asArg]
      : request.kind === 'remove'
        ? ['remove', ...(local ? ['-l'] : []), asArg]
        : ['update', asArg]

  const runCwd = local ? cwd : globalPackageCwd()
  const verifying = request.kind !== 'remove' && ctx.smoke !== undefined
  const existed = verifying && (() => {
    const before = listPackages(cwd)
    return before.ok && targetEntries(before, source, request.kind, local).length > 0
  })()
  const previous = verifying ? await backupInstalled(cwd, source, request.kind, local) : []
  const res = await runPi(args, runCwd, scriptPolicyEnv(request))
  if (!res.ok) {
    await discardBackups(previous)
    return {
      ok: false,
      error: pick(`${request.kind === 'install' ? '安装' : request.kind === 'remove' ? '卸载' : '更新'}失败`, `${request.kind === 'install' ? 'Install' : request.kind === 'remove' ? 'Uninstall' : 'Update'} failed`),
      detail: res.output
    }
  }
  if (!verifying) return { ok: true, output: res.output || 'ok', listing: listPackages(cwd) }
  return verifyInstalled({ request, source, local, cwd, runCwd, output: res.output, previous, existed })
}

interface PackageBackup {
  dir: string
  backup: string
  root: string
  source: string
}

function packageKey(source: string): string {
  const trimmed = String(source ?? '').trim()
  return trimmed.startsWith('npm:') ? `npm:${packageNameOf(trimmed).toLowerCase()}` : trimmed
}

function targetEntries(listing: PackageListing, source: string, kind: PackageActionKind, local: boolean): PackageEntry[] {
  const key = packageKey(source)
  return listing.entries.filter((entry) => packageKey(entry.source) === key && (kind === 'update' || entry.scope === (local ? 'project' : 'user')))
}

async function backupInstalled(cwd: string, source: string, kind: PackageActionKind, local: boolean): Promise<PackageBackup[]> {
  if (!source.startsWith('npm:')) return []
  const listing = listPackages(cwd)
  if (!listing.ok) return []
  const backups: PackageBackup[] = []
  for (const entry of targetEntries(listing, source, kind, local)) {
    const dir = entry.path
    if (!dir || !existsSync(join(dir, 'package.json'))) continue
    try {
      const root = await mkdtemp(join(globalPackageCwd(), 'rollback-'))
      const backup = join(root, 'package')
      await cp(dir, backup, { recursive: true })
      backups.push({ dir, backup, root, source: entry.source })
    } catch {
    }
  }
  return backups
}

async function discardBackups(backups: readonly PackageBackup[]): Promise<void> {
  await Promise.all(backups.map((entry) => rm(entry.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined)))
}

async function restoreDirectory(dir: string, backup: string): Promise<{ ok: boolean; error?: string }> {
  const aside = `${dir}.yan-old-${Date.now()}`
  try {
    await rename(dir, aside)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  try {
    await cp(backup, dir, { recursive: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined)
    try {
      await rename(aside, dir)
    } catch (back) {
      return { ok: false, error: `${message}\n${pick(`原目录也没能改回，仍在 ${aside}：`, `The original folder could not be renamed back either; it is still at ${aside}: `)}${back instanceof Error ? back.message : String(back)}` }
    }
    return { ok: false, error: message }
  }
  await rm(aside, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => undefined)
  return { ok: true }
}

async function verifyInstalled(input: {
  request: PackageActionRequest
  source: string
  local: boolean
  cwd: string
  runCwd: string
  output: string
  previous: readonly PackageBackup[]
  existed: boolean
}): Promise<PackageActionResult> {
  const { request, source, local, cwd, runCwd, previous } = input
  const ctx = actionContext()
  const smoke = ctx.smoke!
  const listing = listPackages(cwd)
  const targets = listing.ok ? targetEntries(listing, source, request.kind, local) : []
  const checked: string[] = []
  const notChecked: string[] = []
  const warnings: string[] = []
  for (const entry of targets) {
    const dir = entry.path
    if (!dir) {
      notChecked.push(entry.name)
      continue
    }
    let gate: { keep: boolean; note?: string } = { keep: true }
    if (ctx.review) {
      try {
        gate = await ctx.review(dir, entry.name)
      } catch (error) {
        warnings.push(pick(`${entry.name} 的内容审查没能完成：${error instanceof Error ? error.message : String(error)}`, `The content review for ${entry.name} could not finish: ${error instanceof Error ? error.message : String(error)}`))
      }
    }
    let outcome: PackageSmokeOutcome
    if (!gate.keep) {
      outcome = { ok: false, kind: 'load-error', problems: gate.note ? [gate.note] : [] }
    } else {
      try {
        outcome = await smoke(dir)
      } catch (error) {
        outcome = { ok: false, kind: 'inconclusive', problems: [error instanceof Error ? error.message : String(error)] }
      }
    }
    if (outcome.skipped) {
      notChecked.push(entry.name)
      continue
    }
    if (outcome.ok) {
      checked.push(entry.name)
      continue
    }
    if (outcome.kind === 'inconclusive') {
      warnings.push(pick(`${entry.name} 的加载试跑没能完成（${outcome.problems.join('；')}），不能确认包是否可用，已保留，请自行检查。`, `The load check for ${entry.name} could not finish (${outcome.problems.join('; ')}), so it is unclear whether the package works. It was kept; please check it yourself.`))
      continue
    }
    const rollback = await rollbackFailedPackage({ request, source, local, runCwd, dir, previous, existed: input.existed })
    if (rollback.restored || !rollback.hadPrevious) await discardBackups(previous)
    const verb = request.kind === 'install' ? pick('安装', 'Install') : pick('更新', 'Update')
    const after = listPackages(cwd)
    const sourceNote = rollback.hadPrevious && rollback.restored ? sourceChangeNote(after, source, request.kind, local, previous) : ''
    if (!gate.keep) {
      return {
        ok: false,
        error: pick(`已按你的选择撤销${verb}，${rollback.restored ? (rollback.hadPrevious ? '已恢复旧版本' : '已卸载') : '自动回滚未完成'}`, `${verb} undone as you chose; ${rollback.restored ? (rollback.hadPrevious ? 'the previous version was restored' : 'it was uninstalled') : 'automatic rollback did not finish'}`),
        detail: [gate.note, rollback.note, sourceNote].filter(Boolean).join('\n\n'),
        listing: after
      }
    }
    return {
      ok: false,
      error: pick(`${verb}后的加载试跑未通过，${rollback.restored ? (rollback.hadPrevious ? '已恢复旧版本' : '已自动卸载') : '自动回滚未完成'}`, `Load check failed after ${verb.toLowerCase()}; ${rollback.restored ? (rollback.hadPrevious ? 'the previous version was restored' : 'it was uninstalled automatically') : 'automatic rollback did not finish'}`),
      detail: [outcome.problems.join('\n'), rollback.note, sourceNote, input.output].filter(Boolean).join('\n\n'),
      listing: after
    }
  }
  await discardBackups(previous)
  const notes: string[] = []
  if (checked.length) notes.push(pick(`加载试跑通过：${checked.join('、')}`, `Load check passed: ${checked.join(', ')}`))
  if (targets.length === 0 || notChecked.length) {
    notes.push(pick('未能定位包目录或包没有可加载的扩展 / 技能，未做加载试跑', 'Could not locate the package folder, or it has no loadable extensions or skills; load check skipped'))
  }
  notes.push(...warnings)
  return { ok: true, output: [input.output || 'ok', ...notes].join('\n'), listing: listPackages(cwd) }
}

function sourceChangeNote(listing: PackageListing, source: string, kind: PackageActionKind, local: boolean, previous: readonly PackageBackup[]): string {
  if (!listing.ok) return ''
  const now = targetEntries(listing, source, kind, local).map((entry) => entry.source)
  const before = previous.map((entry) => entry.source)
  if (now.length === 0 || before.length === 0 || now.every((value) => before.includes(value))) return ''
  return pick(`注意：settings 里这个包的来源现在是 ${now.join('、')}，操作前是 ${before.join('、')}；目录已恢复为旧版本，来源写法没有改回，需要的话请在设置里重新安装旧来源。`, `Note: the package source in settings is now ${now.join(', ')} (it was ${before.join(', ')}). The folder was restored to the old version but the source entry was not changed back; reinstall the old source in settings if needed.`)
}

async function rollbackFailedPackage(input: {
  request: PackageActionRequest
  source: string
  local: boolean
  runCwd: string
  dir: string
  previous: readonly PackageBackup[]
  existed: boolean
}): Promise<{ restored: boolean; hadPrevious: boolean; note: string }> {
  const prior = input.previous.find((entry) => resolve(entry.dir) === resolve(input.dir))
  if (prior) {
    const restored = await restoreDirectory(input.dir, prior.backup)
    if (restored.ok) return { restored: true, hadPrevious: true, note: pick('已把包目录恢复到操作前的版本。', 'The package folder was restored to its previous version.') }
    return {
      restored: false,
      hadPrevious: true,
      note: pick(`恢复旧版本失败：${restored.error ?? ''}\n旧版本的备份保留在 ${prior.backup}，可手动复制回 ${input.dir}。`, `Could not restore the previous version: ${restored.error ?? ''}\nThe backup is kept at ${prior.backup}; copy it back to ${input.dir} manually.`)
    }
  }
  if (input.existed) {
    return { restored: false, hadPrevious: true, note: pick('操作前已有同名包，但没能备份旧版本，所以没有自动卸载（pi remove 按包名匹配，会把原来的包一起删掉）。请手动检查该包。', 'A package with the same name existed before but could not be backed up, so it was not uninstalled automatically (pi remove matches by name and would delete the original too). Check the package manually.') }
  }
  if (input.request.kind === 'update') {
    return { restored: false, hadPrevious: false, note: pick('更新前没有可恢复的旧版本备份，请手动检查该包。', 'No backup of the previous version exists; check the package manually.') }
  }
  const removed = await runPi(['remove', ...(input.local ? ['-l'] : []), input.source], input.runCwd)
  return removed.ok
    ? { restored: true, hadPrevious: false, note: pick('已执行 pi remove 撤销本次安装。', 'Ran pi remove to undo this install.') }
    : { restored: false, hadPrevious: false, note: pick(`自动 pi remove 失败，请在设置里手动卸载：${removed.output}`, `Automatic pi remove failed; uninstall it manually in settings: ${removed.output}`) }
}
