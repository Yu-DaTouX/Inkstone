import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  checkToolArguments,
  classifyMcpResult,
  mcpImageParts,
  mcpToolCapabilityId,
  schemaRevisionOf,
  type McpResultTextOptions,
  type McpToolDescriptor
} from '../../shared/mcp'
import type { McpConnectionManager, McpRequestOptions } from './connection-manager'
import { WINDOWS_MCP_SERVER_ID } from '../../shared/mcp-native'
import { pruneWindowsSnapshot } from './windows-mcp-tree'
import { COMPUTER_USE_SERVER_ID } from '../computer-use'

const externalAttr = (value: string): string => value.replace(/[\s"<>&]+/g, ' ').trim().slice(0, 300)

export function wrapExternalMcpText(text: string, serverId: string, toolName: string): string {
  if (!text.trim()) return text
  const body = text.replace(/<(\/?)external-content/gi, '&lt;$1external-content')
  return `<external-content source="${externalAttr(`mcp:${serverId}/${toolName}`)}">\n${body}\n</external-content>`
}

export class McpToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly data?: unknown
  ) {
    super(message)
    this.name = 'McpToolError'
  }
}

export interface McpToolDescription {
  id: string
  serverId: string
  toolName: string
  description?: string
  inputSchema: unknown
  schemaRevision: string
  selfReportedReadOnly: boolean
  annotations?: unknown
}

export interface McpCallOutcome {
  id: string
  serverId: string
  toolName: string
  toolError: boolean
  text: string
  bytes: number
  resultFile?: string
  images?: string[]
}

const DEFAULT_MAX_INLINE_BYTES = 32 * 1024

export function safeResultSlug(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'tool'
}

export async function describeMcpTool(
  manager: McpConnectionManager,
  serverId: string,
  toolName: string,
  signal?: AbortSignal
): Promise<McpToolDescription> {
  signal?.throwIfAborted()
  const tools = await manager.listToolsCached(serverId, { signal })
  signal?.throwIfAborted()
  const tool = tools.find((t) => t.name === toolName)
  if (!tool) {
    throw new McpToolError('tool_not_found', `MCP 服务 ${serverId} 上没有这个工具：${toolName}`, {
      available: tools.map((t: McpToolDescriptor) => t.name)
    })
  }
  return {
    id: mcpToolCapabilityId(serverId, toolName),
    serverId,
    toolName,
    ...(tool.description ? { description: tool.description } : {}),
    inputSchema: tool.inputSchema ?? null,
    schemaRevision: schemaRevisionOf(tool.inputSchema),
    selfReportedReadOnly: Boolean(tool.annotations?.readOnlyHint),
    ...(tool.annotations ? { annotations: tool.annotations } : {})
  }
}

export interface McpCallOptions extends Pick<McpRequestOptions, 'signal' | 'connection' | 'windowsHandoff' | 'foregroundApproved' | 'cuaExpectApp'> {
  resultsDir: string
  maxInlineBytes?: number
  expectedRevision?: string
}

async function pruneResultFiles(dir: string): Promise<void> {
  const names = await readdir(dir).catch(() => [])
  const files = await Promise.all(names.map(async (name) => {
    const path = join(dir, name)
    try { const info = await stat(path); return info.isFile() ? { path, mtime: info.mtimeMs } : null }
    catch { return null }
  }))
  const sorted = files.filter((file): file is { path: string; mtime: number } => file !== null).sort((a, b) => b.mtime - a.mtime)
  const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000
  await Promise.all(sorted.filter((file, index) => index >= 200 || file.mtime < cutoff).map((file) => unlink(file.path).catch(() => undefined)))
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif'
}

export function imageExtensionOf(mimeType: string): string {
  return IMAGE_EXTENSIONS[mimeType.trim().toLowerCase().split(';')[0]] ?? 'bin'
}

function imageSavedText(mimeType: string, file: string, snapshotAdvice: boolean): string {
  const base = `[Image ${mimeType || 'unknown type'} saved to: ${file}. Models that accept images can open it with the read tool; text-only models cannot see it, so use the text returned by that tool or call again for the information you need.]`
  return snapshotAdvice ? `${base}[${COMPUTER_USE_SERVER_ID} can use Snapshot (use_vision=false) to read the UI tree.]` : base
}

async function offersSnapshotTool(manager: McpConnectionManager, serverId: string, signal?: AbortSignal): Promise<boolean> {
  if (serverId !== COMPUTER_USE_SERVER_ID) return false
  try {
    const tools = await manager.listToolsCached(serverId, { signal })
    return tools.some((tool) => tool.name === 'Snapshot')
  } catch {
    return false
  }
}

function imageFailedText(mimeType: string, reason: string): string {
  return `[Image ${mimeType || 'unknown type'} could not be saved: ${reason}]`
}

export async function saveResultImages(
  raw: unknown,
  serverId: string,
  toolName: string,
  resultsDir: string,
  snapshotAdvice: boolean
): Promise<{ options?: McpResultTextOptions; files: string[] }> {
  const parts = mcpImageParts(raw)
  if (parts.length === 0) return { files: [] }
  const replacements = new Map<number, string>()
  const files: string[] = []
  let prepared: string | null = null
  try {
    await mkdir(resultsDir, { recursive: true })
    await pruneResultFiles(resultsDir)
  } catch (error) {
    prepared = error instanceof Error ? error.message : String(error)
  }
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  for (const part of parts) {
    if (prepared !== null) {
      replacements.set(part.index, imageFailedText(part.mimeType, prepared))
      continue
    }
    try {
      const buffer = Buffer.from(part.data, 'base64')
      if (buffer.byteLength === 0) throw new Error('图片数据为空')
      const name = `${safeResultSlug(serverId)}-${safeResultSlug(toolName)}-${stamp}-${part.index}.${imageExtensionOf(part.mimeType)}`
      const file = join(resultsDir, name)
      await writeFile(file, buffer)
      files.push(file)
      replacements.set(part.index, imageSavedText(part.mimeType, file, snapshotAdvice))
    } catch (error) {
      replacements.set(part.index, imageFailedText(part.mimeType, error instanceof Error ? error.message : String(error)))
    }
  }
  return {
    files,
    options: { image: (part) => replacements.get(part.index) ?? imageFailedText(part.mimeType, '未处理') }
  }
}

export async function callMcpTool(
  manager: McpConnectionManager,
  serverId: string,
  toolName: string,
  args: Record<string, unknown>,
  options: McpCallOptions
): Promise<McpCallOutcome> {
  const described = await describeMcpTool(manager, serverId, toolName, options.signal)

  if (options.expectedRevision && options.expectedRevision !== described.schemaRevision) {
    throw new McpToolError(
      'schema-changed',
      `工具 ${serverId}/${toolName} 的参数定义已变化（当前 ${described.schemaRevision}，你给的是 ${options.expectedRevision}）—— 请按新的 inputSchema 重新构造参数再试`,
      { inputSchema: described.inputSchema, schemaRevision: described.schemaRevision }
    )
  }

  const check = checkToolArguments(described.inputSchema, args)
  if (!check.ok) {
    throw new McpToolError(
      'invalid_arguments',
      `参数不符合 ${serverId}/${toolName} 的 inputSchema：` +
        [...check.missing.map((k) => `缺少必填 ${k}`), ...check.typeErrors].join('；'),
      { missing: check.missing, typeErrors: check.typeErrors, schemaRevision: described.schemaRevision }
    )
  }

  options.signal?.throwIfAborted()
  const raw = await manager.callTool(serverId, toolName, args, {
    signal: options.signal, connection: options.connection, windowsHandoff: options.windowsHandoff,
    foregroundApproved: options.foregroundApproved, cuaExpectApp: options.cuaExpectApp, longRunning: true
  })
  const snapshotAdvice = await offersSnapshotTool(manager, serverId, options.signal)
  const saved = await saveResultImages(raw, serverId, toolName, options.resultsDir, snapshotAdvice)
  const classified = classifyMcpResult(raw, saved.options)
  const toolError = classified.toolError
  const text = wrapExternalMcpText(serverId === WINDOWS_MCP_SERVER_ID && toolName === 'Snapshot' && !toolError ? pruneWindowsSnapshot(classified.text) : classified.text, serverId, toolName)
  const bytes = Buffer.byteLength(text, 'utf8')
  const images = saved.files.length > 0 ? { images: saved.files } : {}

  const limit = options.maxInlineBytes ?? DEFAULT_MAX_INLINE_BYTES
  if (bytes <= limit) {
    return { id: described.id, serverId, toolName, toolError, text, bytes, ...images }
  }

  try {
    await mkdir(options.resultsDir, { recursive: true })
    await pruneResultFiles(options.resultsDir)
    const name = `${safeResultSlug(serverId)}-${safeResultSlug(toolName)}-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`
    const file = join(options.resultsDir, name)
    await writeFile(file, text, 'utf8')
    return {
      id: described.id,
      serverId,
      toolName,
      toolError,
      text: `Result too large (${bytes} bytes); saved to ${file}. Read only the parts you need.`,
      bytes,
      resultFile: file,
      ...images
    }
  } catch (error) {
    const preview = Buffer.from(text, 'utf8').subarray(0, limit).toString('utf8')
    return {
      id: described.id,
      serverId,
      toolName,
      toolError,
      text: `（结果共 ${bytes} 字节；落盘失败，以下为前 ${Buffer.byteLength(preview, 'utf8')} 字节截断内容：${error instanceof Error ? error.message : String(error)}）\n${preview}`,
      bytes,
      ...images
    }
  }
}
