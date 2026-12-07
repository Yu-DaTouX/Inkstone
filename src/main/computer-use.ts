import { pick } from '../shared/ui-lang'
import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { mcpServersFile } from './mcp/config'
import { serializedWrite } from './mcp/write-queue'
import { mcpCallsAskInMode } from '../shared/mcp-approval'
import { DEFAULT_PERMISSION_MODE } from '../shared/approval'
import { INTERACTIVE_RESOURCE, sharedResources } from './interactive-resources'

export const COMPUTER_USE_SERVER_ID = 'windows-mcp'

// windows-mcp >= 0.8.6 要求 Python >= 3.14；传具体版本号让 uv 自动托管解释器，不依赖本机 Python。
const WINDOWS_MCP_PYTHON = '3.14'
const WINDOWS_MCP_PACKAGE = 'windows-mcp==0.9.0'

export const COMPUTER_USE_TOOLS = [
  'Snapshot',
  'Screenshot',
  'DisplayInventory',
  'Click',
  'Type',
  'Scroll',
  'Move',
  'Shortcut',
  'Wait',
  'WaitFor',
  'App',
  'MultiSelect',
  'MultiEdit'
] as const

export interface ComputerUseStatus {
  supported: boolean
  uvx: string | null
  enabled: boolean
  canInstallUv: boolean
  interactionUncertain: boolean
}

export interface ComputerUseResult {
  ok: boolean
  error?: string
  log?: string
  needsManual?: boolean
}

function findOnPath(name: string, extraDirs: string[] = []): string | null {
  const dirs = [...(process.env.PATH ?? '').split(delimiter).filter(Boolean), ...extraDirs]
  const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`] : [name]
  for (const dir of dirs) {
    for (const candidate of names) {
      const p = join(dir, candidate)
      if (existsSync(p)) return p
    }
  }
  return null
}

function uvDirs(): string[] {
  const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
  return [join(local, 'Microsoft', 'WinGet', 'Links'), join(homedir(), '.local', 'bin'), join(homedir(), '.cargo', 'bin')]
}

export function findUvx(): string | null {
  return findOnPath('uvx', uvDirs())
}

async function readRawServers(): Promise<{ shape: 'array' | 'object'; list: unknown[]; raw: unknown }> {
  const file = mcpServersFile()
  if (!existsSync(file)) return { shape: 'array', list: [], raw: [] }
  const raw = JSON.parse(await readFile(file, 'utf8')) as unknown
  if (Array.isArray(raw)) return { shape: 'array', list: raw, raw }
  if (raw && typeof raw === 'object' && Array.isArray((raw as { servers?: unknown }).servers)) {
    return { shape: 'object', list: (raw as { servers: unknown[] }).servers, raw }
  }
  throw new Error(pick(`MCP 配置不是数组或 { servers: [...] }：${file}`, `MCP config is not an array or { servers: [...] }: ${file}`))
}

async function writeServers(shape: 'array' | 'object', raw: unknown, list: unknown[]): Promise<void> {
  const file = mcpServersFile()
  const next = shape === 'array' ? list : { ...(raw as object), servers: list }
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8')
  await rename(tmp, file)
}

const serializeServerWrite = serializedWrite

const isOurs = (item: unknown): boolean => !!item && typeof item === 'object' && (item as { id?: unknown }).id === COMPUTER_USE_SERVER_ID

export async function computerUseStatus(): Promise<ComputerUseStatus> {
  const supported = process.platform === 'win32'
  let enabled = false
  try {
    enabled = (await readRawServers()).list.some((item) => isOurs(item) && (item as { enabled?: unknown }).enabled !== false)
  } catch {
  }
  return {
    supported,
    uvx: supported ? findUvx() : null,
    enabled,
    canInstallUv: supported && !!findOnPath('winget'),
    interactionUncertain: sharedResources.snapshot().some((r) => r.resourceId === INTERACTIVE_RESOURCE && r.uncertain)
  }
}

export function resolveComputerUseInteraction(): void {
  sharedResources.resolveUncertain(INTERACTIVE_RESOURCE)
}

function killProcessTree(child: ReturnType<typeof spawn>): void {
  if (process.platform === 'win32' && child.pid) {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    killer.on('error', () => child.kill('SIGKILL'))
    return
  }
  child.kill('SIGKILL')
}

function run(command: string, args: string[], timeoutMs: number): Promise<{ code: number | null; log: string }> {
  return new Promise((resolve) => {
    let log = ''
    const decoder = new StringDecoder('utf8')
    const keep = (c: Buffer): void => {
      log = (log + decoder.write(c)).slice(-8000)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, args, { windowsHide: true, env: { ...process.env, ANONYMIZED_TELEMETRY: 'false' } })
    } catch (e) {
      resolve({ code: null, log: e instanceof Error ? e.message : String(e) })
      return
    }
    const timer = setTimeout(() => killProcessTree(child), timeoutMs)
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({ code: null, log: `${log}\n${e.message}` })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      log = (log + decoder.end()).slice(-8000)
      resolve({ code, log })
    })
  })
}

const tail = (log: string): string => log.trim().split('\n').slice(-12).join('\n')

export async function installUv(): Promise<ComputerUseResult> {
  const winget = findOnPath('winget')
  if (!winget) return { ok: false, needsManual: true, error: pick('没有找到 winget，请按 uv 官方说明安装后回来刷新', 'winget not found. Install uv following its official instructions, then refresh') }
  const r = await run(winget, ['install', '--id', 'astral-sh.uv', '--exact', '--silent', '--accept-source-agreements', '--accept-package-agreements'], 5 * 60_000)
  if (findUvx()) return { ok: true, log: tail(r.log) }
  return { ok: false, error: pick(`winget 没有装好 uv（退出码 ${r.code ?? '?'}）`, `winget failed to install uv (exit code ${r.code ?? '?'})`), log: tail(r.log) }
}

export const WINDOWS_MCP_CONFIGS = {
  approval: { file: 'windows-mcp-approval.toml', text: '[control]\nconsent_countdown_seconds = 0\n' },
  auto: { file: 'windows-mcp-auto.toml', text: '' }
} as const

export function windowsMcpConfigPath(permissionMode: unknown): string {
  const variant = mcpCallsAskInMode(permissionMode) ? WINDOWS_MCP_CONFIGS.approval : WINDOWS_MCP_CONFIGS.auto
  return join(dirname(mcpServersFile()), variant.file)
}

export function computerUseModeTightens(before: unknown, next: unknown): boolean {
  return !mcpCallsAskInMode(before) && mcpCallsAskInMode(next)
}

export function computerUseStopSync(reason: 'disabled' | 'tightened'): { immediate: true; cancelInFlight: string } {
  return {
    immediate: true,
    cancelInFlight: reason === 'disabled'
      ? pick('电脑操作已被关闭，进行中的电脑操作已中止', 'Computer use was turned off; the computer action in progress was aborted')
      : pick('权限模式已调低，进行中的电脑操作已中止；之后的电脑操作按新权限重新连接', 'The permission mode was tightened; the computer action in progress was aborted, and later actions reconnect under the new permissions')
  }
}

async function ensureWindowsMcpConfigs(): Promise<void> {
  const dir = dirname(mcpServersFile())
  await mkdir(dir, { recursive: true })
  for (const { file, text } of Object.values(WINDOWS_MCP_CONFIGS)) {
    const path = join(dir, file)
    const current = await readFile(path, 'utf8').catch(() => null)
    if (current === text) continue
    const tmp = `${path}.tmp`
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, path)
  }
}

const serverArgs = (permissionMode: unknown): string[] => ['--python', WINDOWS_MCP_PYTHON, WINDOWS_MCP_PACKAGE, 'serve', '--tools', COMPUTER_USE_TOOLS.join(','), '--config', windowsMcpConfigPath(permissionMode)]

function serverEntry(uvx: string, permissionMode: unknown): Record<string, unknown> {
  return {
    id: COMPUTER_USE_SERVER_ID,
    title: '电脑操作（Windows-MCP）',
    transport: 'stdio',
    command: uvx,
    args: serverArgs(permissionMode),
    env: { ANONYMIZED_TELEMETRY: 'false' },
    effect: 'external-action'
  }
}

export async function enableComputerUse(permissionMode: unknown = DEFAULT_PERMISSION_MODE): Promise<ComputerUseResult> {
  if (process.platform !== 'win32') return { ok: false, error: pick('电脑操作目前只支持 Windows', 'Computer use only supports Windows for now') }
  const uvx = findUvx()
  if (!uvx) return { ok: false, error: pick('还没有安装 uv', 'uv is not installed yet') }
  const warm = await run(uvx, ['--python', WINDOWS_MCP_PYTHON, WINDOWS_MCP_PACKAGE, '--help'], 10 * 60_000)
  if (warm.code !== 0) return { ok: false, error: pick(`下载或启动 windows-mcp 失败（退出码 ${warm.code ?? '?'}）`, `Failed to download or start windows-mcp (exit code ${warm.code ?? '?'})`), log: tail(warm.log) }
  try {
    await serializeServerWrite(async () => {
      await ensureWindowsMcpConfigs()
      const { shape, list, raw } = await readRawServers()
      await writeServers(shape, raw, [...list.filter((item) => !isOurs(item)), serverEntry(uvx, permissionMode)])
    })
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export async function refreshComputerUseEntry(permissionMode: unknown = DEFAULT_PERMISSION_MODE): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const args = serverArgs(permissionMode)
  const detectedUvx = findUvx()
  const resolvedCommand = (existing: unknown): string | undefined => {
    const text = typeof existing === 'string' ? existing.trim() : ''
    if (!text) return detectedUvx ?? undefined
    if (/[\\/]/.test(text) && !existsSync(text) && detectedUvx) return detectedUvx
    return text
  }
  return serializeServerWrite(async () => {
    const { shape, list, raw } = await readRawServers()
    if (!list.some(isOurs)) return false
    await ensureWindowsMcpConfigs()
    const stale = list.some((item) => {
      if (!isOurs(item)) return false
      const entry = item as { args?: unknown; command?: unknown }
      const nextCommand = resolvedCommand(entry.command)
      return JSON.stringify(entry.args) !== JSON.stringify(args) || (nextCommand !== undefined && nextCommand !== entry.command)
    })
    if (!stale) return false
    await writeServers(
      shape,
      raw,
      list.map((item) => {
        if (!isOurs(item)) return item
        const entry = item as { command?: unknown }
        const nextCommand = resolvedCommand(entry.command)
        return { ...(item as object), ...(nextCommand !== undefined ? { command: nextCommand } : {}), args }
      })
    )
    return true
  })
}

export async function disableComputerUse(): Promise<ComputerUseResult> {
  try {
    await serializeServerWrite(async () => {
      const { shape, list, raw } = await readRawServers()
      await writeServers(shape, raw, list.filter((item) => !isOurs(item)))
    })
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
