import { pick } from '../shared/ui-lang'
import { ensureCuaDriver } from './mcp/cua-install'
import { defaultNativeConfigReader } from './mcp/app-native-witness'
import { atomicWrite, nativeMcpTextFingerprint } from './mcp/config-write'
import { computerServerEntry, mcpServersFile } from './mcp/config'
import { serializedWrite } from './mcp/write-queue'
import { permissionModeLoosens } from '../shared/approval'
import type { McpServerConfig } from '../shared/mcp'
import { WINDOWS_MCP_SERVER_ID } from '../shared/mcp-native'
import { INTERACTIVE_RESOURCE, sharedResources } from './interactive-resources'

export const COMPUTER_USE_SERVER_ID = WINDOWS_MCP_SERVER_ID

export interface ComputerUseStatus {
  supported: boolean
  enabled: boolean
  interactionUncertain: boolean
}

export interface ComputerUseResult {
  ok: boolean
  cancelled?: boolean
  error?: string
  log?: string
  needsManual?: boolean
}

type ServerDocument = { file: string; fingerprint: string; list: unknown[]; raw: unknown }

async function readRawServers(): Promise<ServerDocument> {
  const file = mcpServersFile()
  const text = await defaultNativeConfigReader(file)
  const fingerprint = nativeMcpTextFingerprint(text)
  const raw: unknown = text === null ? [] : JSON.parse(text)
  if (Array.isArray(raw)) return { file, fingerprint, list: raw, raw }
  if (raw && typeof raw === 'object' && Array.isArray((raw as { servers?: unknown }).servers)) {
    return { file, fingerprint, list: (raw as { servers: unknown[] }).servers, raw }
  }
  throw new Error(
    pick(`MCP 配置不是数组或 { servers: [...] }：${file}`, `MCP config is not an array or { servers: [...] }: ${file}`)
  )
}

async function writeServers({ file, raw, fingerprint }: ServerDocument, list: unknown[]): Promise<void> {
  const next = Array.isArray(raw) ? list : { ...(raw as object), servers: list }
  await atomicWrite(file, JSON.stringify(next, null, 2), fingerprint)
}

const serializeServerWrite = serializedWrite

const isOurs = (item: unknown): item is McpServerConfig =>
  !!item && typeof item === 'object' && (item as { id?: unknown }).id === COMPUTER_USE_SERVER_ID

export async function computerUseStatus(): Promise<ComputerUseStatus> {
  const supported = process.platform === 'win32' && process.arch === 'x64'
  let enabled = false
  try {
    enabled = (await readRawServers()).list.some((item) => isOurs(item) && (item as { enabled?: unknown }).enabled !== false)
  } catch {}
  return {
    supported,
    enabled,
    interactionUncertain: sharedResources.snapshot().some((r) => r.resourceId === INTERACTIVE_RESOURCE && r.uncertain)
  }
}

export function resolveComputerUseInteraction(): void {
  sharedResources.resolveUncertain(INTERACTIVE_RESOURCE)
}

export function computerUseModeTightens(before: unknown, next: unknown): boolean {
  return permissionModeLoosens(next, before)
}

export function computerUseStopSync(reason: 'disabled' | 'tightened'): { immediate: true; cancelInFlight: string } {
  return {
    immediate: true,
    cancelInFlight:
      reason === 'disabled'
        ? pick(
            '电脑操作已被关闭，进行中的电脑操作已中止',
            'Computer use was turned off; the computer action in progress was aborted'
          )
        : pick(
            '权限模式已调低，进行中的电脑操作已中止；之后的电脑操作按新权限重新连接',
            'The permission mode was tightened; the computer action in progress was aborted, and later actions reconnect under the new permissions'
          )
  }
}

// 记录最新一次开关意图代次，防止驱动下载等耗时异步完成后反向覆写
let desiredGeneration = 0

export async function enableComputerUse(_mode?: unknown): Promise<ComputerUseResult> {
  const generation = ++desiredGeneration
  try {
    await ensureCuaDriver()
    if (generation !== desiredGeneration) return { ok: false, cancelled: true }
    let applied = false
    await serializeServerWrite(async () => {
      if (generation !== desiredGeneration) return
      const doc = await readRawServers()
      await writeServers(doc, [
        ...doc.list.filter((item) => !isOurs(item)),
        { ...computerServerEntry(doc.list.find(isOurs)), enabled: true }
      ])
      applied = true
    })
    return applied ? { ok: true } : { ok: false, cancelled: true }
  } catch (e) {
    if (generation !== desiredGeneration) return { ok: false, cancelled: true }
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export async function refreshComputerUseEntry(_mode?: unknown): Promise<boolean> {
  return serializeServerWrite(async () => {
    const doc = await readRawServers()
    const next = doc.list.map((item) => (isOurs(item) ? computerServerEntry(item) : item))
    if (JSON.stringify(next) === JSON.stringify(doc.list)) return false
    await writeServers(doc, next)
    return true
  })
}

export async function disableComputerUse(): Promise<ComputerUseResult> {
  const generation = ++desiredGeneration
  try {
    let applied = false
    await serializeServerWrite(async () => {
      if (generation !== desiredGeneration) return
      const doc = await readRawServers()
      await writeServers(doc, doc.list.filter((item) => !isOurs(item)))
      applied = true
    })
    return applied ? { ok: true } : { ok: false, cancelled: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
