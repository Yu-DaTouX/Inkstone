import { createHash, randomBytes } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { spawn } from 'node:child_process'
import { atomicWrite, nativeMcpTextFingerprint } from '../mcp/config-write'
import { pick } from '../../shared/ui-lang'

const STAMP = '.installed-by-inkstone'
const ARCHIVE_MAX_BYTES = 200 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i

export interface ArchiveMcpDecl {
  id: string
  script: string
  args?: string[]
  feature?: string
}

export interface ArchiveSkillDecl {
  name: string
  sourceDir: string
  feature?: string
}

export interface ArchivePluginSpec {
  id: string
  version: string
  archiveUrl: string
  sha256: string
  size: number
  mcp?: ArchiveMcpDecl[]
  skills?: ArchiveSkillDecl[]
}

export interface ArchivePluginPaths {
  pluginDir: string
  skillsDir: string
  agentDir: string
  runtime: string
  tempDir: string
  prepareRuntime?: () => void
}

export interface ArchivePluginStatus {
  id: string
  installed: boolean
  version?: string
  mcpConfigured: string[]
  mcpConflicts: string[]
  skillsInstalled: string[]
  pluginDir: string
}

export interface ArchiveInstallResult {
  ok: boolean
  error?: string
  status?: ArchivePluginStatus
}

type FetchLike = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string>; redirect?: 'error' | 'follow' }) => Promise<Response>

function safeId(value: string, label: string): string {
  if (!ID_RE.test(value) || value === '.' || value === '..') {
    throw new Error(pick(`${label} 不合法：${value}`, `Invalid ${label}: ${value}`))
  }
  return value
}

function safeHttpsUrl(url: string): string {
  let parsed: URL
  try { parsed = new URL(url) } catch { throw new Error(pick('归档地址不是合法 URL', 'Invalid archive URL')) }
  const local = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
  if ((parsed.protocol !== 'https:' && !local) || parsed.username || parsed.password) {
    throw new Error(pick('归档地址仅允许不含凭证的 HTTPS', 'Archive URL must be HTTPS without credentials'))
  }
  return parsed.href
}

function within(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function safeRel(root: string, relPath: string): string {
  const clean = relPath.replaceAll('\\', '/').replace(/^\/+/, '')
  if (!clean || clean.includes('\0') || clean.split('/').some((part) => part === '..' || part === '.')) {
    throw new Error(pick(`路径不安全：${relPath}`, `Unsafe path: ${relPath}`))
  }
  const full = resolve(root, clean)
  if (!within(root, full)) throw new Error(pick(`路径越界：${relPath}`, `Path escapes root: ${relPath}`))
  return full
}

function samePath(a: unknown, b: string): boolean {
  if (typeof a !== 'string') return false
  if (process.platform !== 'win32') return a === b
  return a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()
}

function isManagedMcpEntry(entry: unknown, scriptPath: string): boolean {
  if (!entry || typeof entry !== 'object') return false
  const args = (entry as { args?: unknown }).args
  return Array.isArray(args) && args.some((arg) => samePath(arg, scriptPath))
}

async function readMcpJson(agentDir: string): Promise<{ path: string; raw: string | null; doc: Record<string, unknown> & { mcpServers?: Record<string, unknown> } }> {
  const path = join(agentDir, 'mcp.json')
  let raw: string | null = null
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path, raw: null, doc: {} }
    throw error
  }
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch {
    throw new Error(pick(`${path} 不是合法 JSON，未改动`, `${path} is not valid JSON; left unchanged`))
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(pick(`${path} 顶层必须是对象`, `${path} must be a JSON object`))
  }
  return { path, raw, doc: parsed as Record<string, unknown> & { mcpServers?: Record<string, unknown> } }
}

async function downloadAndVerify(url: string, dest: string, expectedSha256: string, expectedSize: number, fetchImpl: FetchLike): Promise<void> {
  if (!/^[a-f0-9]{64}$/i.test(expectedSha256)) throw new Error(pick('归档缺少合法 SHA-256 校验值', 'Archive lacks a valid SHA-256 digest'))
  if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0 || expectedSize > ARCHIVE_MAX_BYTES) {
    throw new Error(pick('归档大小超出安全限制', 'Archive size exceeds safe limit'))
  }
  const response = await fetchImpl(safeHttpsUrl(url), { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS), redirect: 'follow' })
  if (!response.ok || !response.body) throw new Error(pick(`下载归档失败：HTTP ${response.status}`, `Failed to download archive: HTTP ${response.status}`))
  const hash = createHash('sha256')
  let total = 0
  const writer = createWriteStream(dest)
  const source = Readable.fromWeb(response.body as never)
  source.on('data', (chunk: Buffer) => {
    total += chunk.byteLength
    if (total > expectedSize) source.destroy(new Error(pick('归档实际大小超过声明值', 'Archive exceeds declared size')))
    else hash.update(chunk)
  })
  await pipeline(source, writer)
  if (total !== expectedSize) throw new Error(pick(`归档大小不符（期望 ${expectedSize}，实际 ${total}）`, `Archive size mismatch (expected ${expectedSize}, got ${total})`))
  const actual = hash.digest('hex')
  if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw new Error(pick('归档 SHA-256 校验失败，已中止安装', 'Archive SHA-256 verification failed; installation aborted'))
  }
}

async function extractZip(zipFile: string, destDir: string): Promise<void> {
  await mkdir(destDir, { recursive: true })
  await new Promise<void>((done, fail) => {
    const cmd = process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${zipFile.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`]] as const
      : ['unzip', ['-oq', zipFile, '-d', destDir]] as const
    const child = spawn(cmd[0], [...cmd[1]], { windowsHide: true })
    let err = ''
    child.stderr?.on('data', (d: Buffer) => { err = (err + d.toString('utf8')).slice(-2000) })
    child.on('error', fail)
    child.on('close', (code) => code === 0 ? done() : fail(new Error(err.trim() || `extract exit ${code}`)))
  })
}

async function rejectSymlinksAndPickRoot(extractDir: string): Promise<string> {
  const entries = await readdir(extractDir, { withFileTypes: true })
  const root = entries.length === 1 && entries[0].isDirectory() ? join(extractDir, entries[0].name) : extractDir
  const walk = async (dir: string): Promise<void> => {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, item.name)
      const stat = await lstat(full)
      if (stat.isSymbolicLink()) throw new Error(pick(`归档包含符号链接，拒绝安装：${item.name}`, `Archive contains symlink; refused: ${item.name}`))
      if (stat.isDirectory()) await walk(full)
    }
  }
  await walk(root)
  return root
}

export async function archivePluginStatus(spec: ArchivePluginSpec, paths: ArchivePluginPaths): Promise<ArchivePluginStatus> {
  const installed = existsSync(join(paths.pluginDir, STAMP))
  let version: string | undefined
  if (installed) {
    version = await readFile(join(paths.pluginDir, STAMP), 'utf8').then((s) => s.trim() || undefined, () => undefined)
  }
  const mcpConfigured: string[] = []
  const mcpConflicts: string[] = []
  try {
    const { doc } = await readMcpJson(paths.agentDir)
    const servers = doc.mcpServers ?? {}
    for (const decl of spec.mcp ?? []) {
      const entry = servers[decl.id]
      if (entry === undefined) continue
      const scriptPath = safeRel(paths.pluginDir, decl.script)
      if (!isManagedMcpEntry(entry, scriptPath)) mcpConflicts.push(decl.id)
      else if ((entry as { enabled?: unknown }).enabled !== false) mcpConfigured.push(decl.id)
    }
  } catch {}
  const skillsInstalled = (spec.skills ?? [])
    .filter((s) => existsSync(join(paths.skillsDir, s.name, 'SKILL.md')))
    .map((s) => s.name)
  return { id: spec.id, installed, version, mcpConfigured, mcpConflicts, skillsInstalled, pluginDir: paths.pluginDir }
}

export async function installArchivePlugin(
  spec: ArchivePluginSpec,
  paths: ArchivePluginPaths,
  deps: { fetch: FetchLike; enabledFeatures?: readonly string[] }
): Promise<ArchiveInstallResult> {
  safeId(spec.id, pick('插件 ID', 'plugin ID'))
  const features = new Set(deps.enabledFeatures ?? [])
  const workDir = join(paths.tempDir, `archive-${spec.id}-${randomBytes(6).toString('hex')}`)
  const zipFile = join(workDir, 'archive.zip')
  const extractDir = join(workDir, 'extract')
  const staging = `${paths.pluginDir}.${randomBytes(6).toString('hex')}.new`
  const previous = `${paths.pluginDir}.${randomBytes(6).toString('hex')}.old`
  let swapped = false

  try {
    await mkdir(workDir, { recursive: true })
    await downloadAndVerify(spec.archiveUrl, zipFile, spec.sha256, spec.size, deps.fetch)
    await extractZip(zipFile, extractDir)
    const payloadRoot = await rejectSymlinksAndPickRoot(extractDir)

    await cp(payloadRoot, staging, { recursive: true })
    await writeFile(join(staging, STAMP), `${spec.version}\n`, 'utf8')
    await mkdir(join(paths.pluginDir, '..'), { recursive: true })

    if (existsSync(paths.pluginDir)) {
      await rename(paths.pluginDir, previous)
      swapped = true
    }
    try {
      await rename(staging, paths.pluginDir)
    } catch (error) {
      if (swapped) { await rename(previous, paths.pluginDir); swapped = false }
      throw error
    }

    paths.prepareRuntime?.()

    // 写入受管 MCP 配置（跳过被用户占用的同名冲突）
    if (spec.mcp && spec.mcp.length > 0) {
      const { path, raw, doc } = await readMcpJson(paths.agentDir)
      const servers: Record<string, unknown> = { ...(doc.mcpServers ?? {}) }
      for (const decl of spec.mcp) {
        safeId(decl.id, 'MCP ID')
        const scriptPath = safeRel(paths.pluginDir, decl.script)
        const existing = servers[decl.id]
        if (existing !== undefined && !isManagedMcpEntry(existing, scriptPath)) {
          throw new Error(pick(`mcp.json 里已有非砚管理的同名服务「${decl.id}」，请先处理冲突`, `mcp.json already has a non-managed server "${decl.id}"`))
        }
        const active = !decl.feature || features.has(decl.feature)
        servers[decl.id] = {
          command: paths.runtime,
          args: ['--no-warnings', scriptPath, ...(decl.args ?? [])],
          env: { ELECTRON_RUN_AS_NODE: '1' },
          ...(active ? {} : { enabled: false })
        }
      }
      await atomicWrite(path, `${JSON.stringify({ ...doc, mcpServers: servers }, null, 2)}\n`, nativeMcpTextFingerprint(raw))
    }

    // 写入受管技能
    for (const skill of spec.skills ?? []) {
      safeId(skill.name, pick('技能名', 'skill name'))
      const active = !skill.feature || features.has(skill.feature)
      const dest = join(paths.skillsDir, skill.name)
      if (!active) continue
      const src = safeRel(paths.pluginDir, skill.sourceDir)
      if (!existsSync(join(src, 'SKILL.md'))) continue
      if (existsSync(dest) && !existsSync(join(dest, STAMP))) continue
      await rm(dest, { recursive: true, force: true })
      await mkdir(paths.skillsDir, { recursive: true })
      await cp(src, dest, { recursive: true })
      await writeFile(join(dest, STAMP), `${spec.id}@${spec.version}\n`, 'utf8')
    }

    if (swapped) await rm(previous, { recursive: true, force: true }).catch(() => undefined)
    return { ok: true, status: await archivePluginStatus(spec, paths) }
  } catch (error) {
    if (swapped) {
      await rm(paths.pluginDir, { recursive: true, force: true }).catch(() => undefined)
      await rename(previous, paths.pluginDir).catch(() => undefined)
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function removeArchivePlugin(spec: ArchivePluginSpec, paths: ArchivePluginPaths): Promise<ArchiveInstallResult> {
  try {
    if (spec.mcp && spec.mcp.length > 0) {
      const { path, raw, doc } = await readMcpJson(paths.agentDir)
      const servers: Record<string, unknown> = { ...(doc.mcpServers ?? {}) }
      let changed = false
      for (const decl of spec.mcp) {
        const scriptPath = safeRel(paths.pluginDir, decl.script)
        if (isManagedMcpEntry(servers[decl.id], scriptPath)) {
          delete servers[decl.id]
          changed = true
        }
      }
      if (changed) {
        await atomicWrite(path, `${JSON.stringify({ ...doc, mcpServers: servers }, null, 2)}\n`, nativeMcpTextFingerprint(raw))
      }
    }
    for (const skill of spec.skills ?? []) {
      const dest = join(paths.skillsDir, skill.name)
      if (existsSync(join(dest, STAMP))) {
        await rm(dest, { recursive: true, force: true })
      }
    }
    if (existsSync(join(paths.pluginDir, STAMP))) {
      await rm(paths.pluginDir, { recursive: true, force: true })
    }
    return { ok: true, status: await archivePluginStatus(spec, paths) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
