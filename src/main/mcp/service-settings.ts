import { asRecord as object } from '../../shared/json-object'
import { defaultNativeConfigReader as readText } from './app-native-witness'
import { pick } from '../../shared/ui-lang'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { McpSettingsMutation, McpSettingsResult, McpSettingsService, McpSettingsSnapshot } from '../../shared/mcp-settings'
import { atomicWrite, nativeMcpTextFingerprint } from './config-write'
import { mcpServersFile, parseMcpServersDocument } from './config'
import { serializedWrite } from './write-queue'
import {
  normalizePiExposure,
  validatePiMcpConfig,
  validatePiMcpOverride,
  WINDOWS_MCP_SERVER_ID,
  type PiMcpExposure,
  type PiMcpProjectOverride,
  type PiMcpServerConfig
} from '../../shared/mcp-native'
import { isInstalledMinecraftService } from '../minecraft-plugin'

type ObjectValue = Record<string, unknown>
type Document = { path: string; text: string | null; value: ObjectValue; servers: ObjectValue }

export interface McpSettingsHost {
  agentDir: string
  hostFile?: string
  minecraftPluginDir?: string
  context: string
  project: McpSettingsSnapshot['project']
  projectTrusted: boolean
  projects: readonly { id: string; cwd: string }[]
  busy: boolean
  isBusy?(): boolean
  nativeConfigChanged: boolean | null
  assertContext?(): void
}

async function readNative(path: string): Promise<Document> {
  const text = await readText(path)
  const value = text === null ? {} : object(JSON.parse(text))
  if (!value || value.mcpServers !== undefined && !object(value.mcpServers)) throw new Error(pick(`MCP 配置格式有误：${path}`, `Invalid MCP config format: ${path}`))
  return { path, text, value, servers: object(value.mcpServers) ?? {} }
}

function override(value: unknown): boolean {
  const entry = object(value)
  return !!entry && Object.keys(entry).every((key) => ['enabled', 'exposure', 'toolExposure'].includes(key))
}

function endpoint(entry: ObjectValue): string {
  if (typeof entry.url !== 'string') return typeof entry.command === 'string' ? entry.command : ''
  try { return new URL(entry.url).origin } catch { return '' }
}

function extractToolExposure(raw: unknown): Record<string, PiMcpExposure> | undefined {
  const rec = object(raw)
  if (!rec) return undefined
  const out: Record<string, PiMcpExposure> = {}
  for (const [k, v] of Object.entries(rec)) {
    const norm = normalizePiExposure(v)
    if (norm) out[k] = norm
  }
  return Object.keys(out).length ? out : undefined
}

function toProjectOverride(patch: ObjectValue | null): PiMcpProjectOverride | undefined {
  if (!patch || !override(patch)) return undefined
  const out: PiMcpProjectOverride = {}
  if (typeof patch.enabled === 'boolean') out.enabled = patch.enabled
  const exp = normalizePiExposure(patch.exposure)
  if (exp) out.exposure = exp
  const toolExp = extractToolExposure(patch.toolExposure)
  if (toolExp) out.toolExposure = toolExp
  return Object.keys(out).length ? out : undefined
}

function nativeService(name: string, entry: ObjectValue, doc: Document, scope: 'global' | 'project'): McpSettingsService {
  const exposure = normalizePiExposure(entry.exposure) ?? 'codemode'
  const toolExp = extractToolExposure(entry.toolExposure)
  const headers = object(entry.headers)
  return {
    key: `native:${scope}:${name}`, name, title: name, backend: 'native', owner: 'pi', scope,
    enabled: entry.enabled !== false, inherited: false, overridden: false,
    transport: typeof entry.url === 'string' ? 'http' : 'stdio', source: doc.path, connection: endpoint(entry),
    config: structuredClone(entry) as PiMcpServerConfig,
    exposure,
    ...(toolExp ? { toolExposureCount: Object.keys(toolExp).length } : {}),
    ...(object(entry.oauth) ? { hasOAuth: true } : {}),
    ...(headers && Object.keys(headers).length > 0 ? { hasHeaders: true } : {})
  }
}

async function load(host: McpSettingsHost) {
  const global = await readNative(join(host.agentDir, 'mcp.json'))
  const project = host.project ? await readNative(join(host.project.cwd, '.pi', 'mcp.json')) : null
  const hostPath = host.hostFile ?? mcpServersFile()
  const hostText = await readText(hostPath)
  const loaded = parseMcpServersDocument(hostText ?? '[]', hostPath)
  if (loaded.error) throw new Error(loaded.error)
  const revision = nativeMcpTextFingerprint(JSON.stringify([global.text, project?.text ?? null, hostText]))
  return { global, project, hostPath, hostText, loaded, revision }
}

export async function listMcpServiceSettings(host: McpSettingsHost): Promise<McpSettingsSnapshot> {
  return serviceSnapshot(host, await load(host))
}

function serviceSnapshot(host: McpSettingsHost, data: Awaited<ReturnType<typeof load>>): McpSettingsSnapshot {
  const global: McpSettingsService[] = []
  const projectServices: McpSettingsService[] = []
  const errors: string[] = []
  for (const [name, raw] of Object.entries(data.global.servers)) {
    const entry = object(raw)
    if (!entry) { errors.push(pick(`服务 ${name} 的配置格式有误`, `Invalid config format for service ${name}`)); continue }
    const base = nativeService(name, entry, data.global, 'global')
    if (host.minecraftPluginDir && isInstalledMinecraftService(name, entry, host.minecraftPluginDir)) base.pluginManaged = true
    global.push(base)
    if (host.project) {
      const patch = object(data.project?.servers[name])
      if (!patch || override(patch)) {
        const projOverride = host.projectTrusted ? toProjectOverride(patch) : undefined
        const effectiveExposure = projOverride?.exposure ?? base.exposure ?? 'codemode'
        const mergedToolExp = {
          ...(extractToolExposure(entry.toolExposure) ?? {}),
          ...(projOverride?.toolExposure ?? {})
        }
        const mergedToolCount = Object.keys(mergedToolExp).length
        projectServices.push({
          ...base,
          enabled: host.projectTrusted && patch?.enabled !== undefined ? patch.enabled !== false : base.enabled,
          inherited: true,
          overridden: Boolean(projOverride),
          ...(projOverride ? { projectOverride: projOverride } : {}),
          exposure: effectiveExposure,
          ...(mergedToolCount ? { toolExposureCount: mergedToolCount } : {})
        })
      }
    }
  }
  if (data.project) for (const [name, raw] of Object.entries(data.project.servers)) {
    if (override(raw)) {
      if (!object(data.global.servers[name])) errors.push(pick(`项目里的 ${name} 只有覆盖设置，缺少全局服务定义`, `${name} in the project only has overrides and no global service definition`))
      continue
    }
    const entry = object(raw)
    if (entry) projectServices.push(nativeService(name, entry, data.project, 'project'))
    else errors.push(pick(`项目服务 ${name} 的配置格式有误`, `Invalid config format for project service ${name}`))
  }
  for (const config of data.loaded.servers) {
    if (config.projectScope && config.projectScope !== host.project?.id) continue
    const name = config.id
    const nativeGlobal = global.find((item) => item.name === name)
    const nativeProject = projectServices.find((item) => item.name === name)
    const service: McpSettingsService = {
      key: `host:${config.id}`, name: config.id, title: config.title ?? config.id, backend: 'host', owner: 'inkstone',
      scope: config.projectScope ? 'project' : 'global', enabled: config.enabled !== false,
      inherited: false, overridden: false, transport: config.transport, source: data.hostPath,
      connection: endpoint(config as unknown as ObjectValue), special: config.id === WINDOWS_MCP_SERVER_ID
    }
    const matching = config.projectScope ? nativeProject : nativeGlobal
    if (!service.special && !matching) errors.push(pick(`服务 ${name} 还在砚的旧配置（${data.hostPath}）里，没能自动搬到 pi 原生：多半是名称含 pi 不接受的字符、所属项目已不在，或 pi 的 mcp.json 写不进去。处理后重启砚会再试一次`, `Service ${name} is still in Inkstone's legacy config (${data.hostPath}) and could not be moved to pi native, usually because its name has characters pi does not accept, its project is gone, or pi's mcp.json could not be written. Fix it and restart Inkstone to retry`))
    if (matching) {
      if (config.enabled !== false) { matching.conflict = true; errors.push(pick(`服务 ${name} 同时出现在 pi 与砚的配置里，请在配置文件中删除其中一份`, `Service ${name} is configured in both pi and Inkstone. Remove one of them from its config file`)) }
      continue
    }
    if (!config.projectScope) global.push(service)
    if (host.project && (!config.projectScope || config.projectScope === host.project.id)) {
      const enabled = config.projectEnabled?.[host.project.id]
      projectServices.push({ ...service, enabled: typeof enabled === 'boolean' ? enabled : service.enabled, inherited: !config.projectScope, overridden: !config.projectScope && typeof enabled === 'boolean' })
    }
  }
  if (!global.some((service) => service.special)) {
    global.push({ key: 'host:windows-mcp', name: WINDOWS_MCP_SERVER_ID, title: 'windows-mcp', backend: 'host', owner: 'inkstone', scope: 'global', enabled: false, inherited: false, overridden: false, transport: 'stdio', source: data.hostPath, connection: '', special: true })
    if (host.project) projectServices.push({ ...global[global.length - 1], inherited: true })
  }
  if (host.project && !host.projectTrusted && Object.keys(data.project?.servers ?? {}).length) errors.push(pick('项目尚未受信任，项目配置暂不生效', 'Project is not trusted. Project config is not in effect'))
  return { context: host.context, revision: data.revision, project: host.project, projectTrusted: host.projectTrusted, global, projectServices, errors, busy: host.busy, nativeConfigChanged: host.nativeConfigChanged }
}

function nativeText(doc: Document): string {
  return `${JSON.stringify({ ...doc.value, mcpServers: doc.servers }, null, 2)}\n`
}

async function writeDocuments(host: McpSettingsHost, docs: Document[]): Promise<void> {
  const written: { doc: Document; text: string }[] = []
  try {
    for (const doc of docs) {
      host.assertContext?.()
      const text = nativeText(doc)
      await atomicWrite(doc.path, text, nativeMcpTextFingerprint(doc.text))
      written.push({ doc, text })
    }
  } catch (error) {
    const failures: string[] = []
    for (const { doc, text } of written.reverse()) {
      try {
        if (doc.text !== null) await atomicWrite(doc.path, doc.text, nativeMcpTextFingerprint(text))
        else if (await readText(doc.path) === text) await unlink(doc.path)
        else throw new Error(pick('文件已被其他操作修改', 'The file was modified by another operation'))
      } catch { failures.push(doc.path) }
    }
    if (failures.length) throw new Error(pick(`保存未完成，部分回退失败，请检查：${failures.join('、')}`, `Save incomplete. Some rollbacks failed. Check: ${failures.join(', ')}`))
    throw error
  }
}

async function ensureNoOtherOverrides(host: McpSettingsHost, name: string): Promise<void> {
  for (const project of host.projects) {
    if (project.id === host.project?.id) continue
    const doc = await readNative(join(project.cwd, '.pi', 'mcp.json'))
    if (doc.servers[name] && override(doc.servers[name])) throw new Error(pick(`其他项目仍覆盖 ${name}，请先在对应项目恢复全局设置再修改范围或删除`, `Other projects still override ${name}. Restore global settings there before changing scope or deleting`))
  }
}

function validateConfig(raw: unknown): ObjectValue {
  const checked = validatePiMcpConfig(raw)
  if (!checked.ok) throw new Error(checked.error)
  return checked.config as unknown as ObjectValue
}

export function changeMcpServiceSettings(host: McpSettingsHost, input: McpSettingsMutation): Promise<McpSettingsResult> {
  return serializedWrite(async () => {
    try {
      if (!object(input) || input.context !== host.context) throw new Error(pick('当前会话或项目已切换，请重新读取服务列表', 'The session or project changed. Reload the service list'))
      if (!['global', 'project'].includes(input.scope) || !['add', 'update', 'override', 'enable', 'disable', 'inherit', 'remove', 'move'].includes(input.action)) throw new Error(pick('不支持的 MCP 设置操作', 'Unsupported MCP settings operation'))
      const data = await load(host)
      if (input.revision !== data.revision) throw new Error(pick('服务配置已变化，请重新读取后再试', 'Service config changed. Reload and retry'))
      if (input.scope === 'project' && (!host.project || !data.project)) throw new Error(pick('请先选择一个项目', 'Select a project first'))
      if (input.scope === 'project' && !host.projectTrusted) throw new Error(pick('请先信任当前项目，再修改项目 MCP 配置', 'Trust the current project before changing its MCP config'))
      if (input.action === 'add') {
        const name = typeof input.name === 'string' ? input.name.trim() : ''
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(name) || ['__proto__', 'constructor', 'prototype', WINDOWS_MCP_SERVER_ID].includes(name)) throw new Error(pick('服务名称无效，只能包含字母、数字、下划线和连字符，电脑操作请在本机工具中配置', 'Invalid service name. Use letters, digits, underscores and hyphens only. Configure computer use in local tools'))
        const target = input.scope === 'global' ? data.global : data.project!
        if (data.global.servers[name] || data.project?.servers[name] || data.loaded.servers.some((server) => server.id === name)) throw new Error(pick('已有同名服务，请使用现有条目或更换名称', 'A service with this name exists. Use it or pick another name'))
        const config = validateConfig(input.config)
        target.servers[name] = config
        await writeDocuments(host, [target])
        return { ok: true, takesEffect: 'new-session' }
      }
      const snapshot = serviceSnapshot(host, data)
      const sourceScope = input.action === 'move' ? (input.scope === 'global' ? 'project' : 'global') : input.scope
      const service = (sourceScope === 'global' ? snapshot.global : snapshot.projectServices).find((item) => item.key === input.key)
      if (!service || service.conflict || service.special) throw new Error(pick('服务不可修改，请重新读取列表或前往本机工具配置', 'This service cannot be modified. Reload the list or use local tools'))
      if (service.pluginManaged && input.action !== 'inherit') throw new Error(pick('请在插件市场管理此插件', 'Manage this plugin in the Plugin Marketplace'))
      if (service.backend === 'host') {
        if (host.isBusy?.() ?? host.busy) throw new Error(pick('有任务正在运行，任务结束后可调整此服务', 'A task is running. Adjust this service after it finishes'))
        const document = data.loaded.document
        const list = Array.isArray(document) ? document : object(document)?.servers
        if (!Array.isArray(list)) throw new Error(pick('旧服务配置格式有误', 'Invalid legacy service config format'))
        const entry = list.find((item) => object(item)?.id === service.name) as ObjectValue | undefined
        if (!entry) throw new Error(pick('服务已不存在，请重新读取列表', 'Service no longer exists. Reload the list'))
        if (input.action === 'move') {
          if (input.scope === 'project') entry.projectScope = host.project!.id
          else delete entry.projectScope
        } else if (input.scope === 'project' && !entry.projectScope) {
          if (input.action === 'remove') throw new Error(pick('继承的服务请使用本项目关闭', 'For inherited services, disable them in this project'))
          const enabled = { ...(object(entry.projectEnabled) ?? {}) }
          if (input.action === 'inherit') delete enabled[host.project!.id]
          else enabled[host.project!.id] = input.action === 'enable'
          entry.projectEnabled = enabled
        } else if (input.action === 'remove') list.splice(list.indexOf(entry), 1)
        else if (input.action === 'enable' || input.action === 'disable') entry.enabled = input.action === 'enable'
        else throw new Error(pick('此服务不支持该操作', 'This service does not support this operation'))
        host.assertContext?.()
        if (host.isBusy?.() ?? host.busy) throw new Error(pick('有任务正在运行，任务结束后可调整此服务', 'A task is running. Adjust this service after it finishes'))
        await atomicWrite(data.hostPath, `${JSON.stringify(document, null, 2)}\n`, nativeMcpTextFingerprint(data.hostText))
        return { ok: true, takesEffect: 'next-call' }
      }
      const origin = service.scope === 'global' ? data.global : data.project!
      if (input.action === 'move') {
        if (!data.project || !host.project || !host.projectTrusted) throw new Error(pick('请先选择并信任当前项目', 'Select and trust the current project first'))
        const target = input.scope === 'global' ? data.global : data.project
        if (target.path === origin.path) throw new Error(pick('服务已经在这个范围内', 'The service is already in this scope'))
        if (target.servers[service.name] && !override(target.servers[service.name])) throw new Error(pick('目标范围已有同名服务，未覆盖', 'The target scope has a service with this name. Not overwritten'))
        if (service.scope === 'global') await ensureNoOtherOverrides(host, service.name)
        target.servers[service.name] = { ...object(origin.servers[service.name]), ...(object(target.servers[service.name]) ?? {}) }
        delete origin.servers[service.name]
        await writeDocuments(host, [target, origin])
      } else if (input.action === 'update') {
        if (input.scope === 'project' && service.scope === 'global') throw new Error(pick('继承自全局的服务请在全局修改连接配置，或仅做本项目覆写', 'Edit inherited services in Global scope, or use a project override'))
        const target = service.scope === 'global' ? data.global : data.project!
        const nextConfig = validateConfig(input.config)
        // 保留既有 enabled 开关（除非新配置显式指定）
        const prev = object(target.servers[service.name])
        if (nextConfig.enabled === undefined && prev?.enabled === false) nextConfig.enabled = false
        target.servers[service.name] = nextConfig
        await writeDocuments(host, [target])
      } else if (input.action === 'override') {
        if (input.scope !== 'project' || service.scope !== 'global' || !data.project) throw new Error(pick('项目轻量覆盖仅适用于当前项目中继承自全局的服务', 'Project override applies only to global services in project scope'))
        const checked = validatePiMcpOverride(input.patch)
        if (!checked.ok) throw new Error(checked.error)
        if (Object.keys(checked.patch).length === 0) {
          delete data.project.servers[service.name]
        } else {
          data.project.servers[service.name] = checked.patch as unknown as ObjectValue
        }
        await writeDocuments(host, [data.project])
      } else {
        const target = input.scope === 'global' ? data.global : data.project!
        if (input.scope === 'global' && service.scope !== 'global') throw new Error(pick('项目服务不能从全局入口修改', 'Project services cannot be changed from global'))
        if (input.action === 'inherit') {
          if (service.scope !== 'global' || target === data.global || !override(target.servers[service.name])) throw new Error(pick('没有可恢复的项目覆盖设置', 'No project overrides to restore'))
          const patch = { ...object(target.servers[service.name]) }
          delete patch.enabled
          if (Object.keys(patch).length) target.servers[service.name] = patch
          else delete target.servers[service.name]
        } else if (input.action === 'remove') {
          if (input.scope === 'project' && service.scope === 'global') throw new Error(pick('继承的服务请使用本项目关闭', 'For inherited services, disable them in this project'))
          if (service.scope === 'global') {
            await ensureNoOtherOverrides(host, service.name)
            if (data.project?.servers[service.name] && override(data.project.servers[service.name])) {
              delete data.project.servers[service.name]
              delete target.servers[service.name]
              await writeDocuments(host, [target, data.project])
              return { ok: true, takesEffect: 'new-session' }
            }
          }
          delete target.servers[service.name]
        } else target.servers[service.name] = { ...(object(target.servers[service.name]) ?? {}), enabled: input.action === 'enable' }
        await writeDocuments(host, [target])
      }
      return { ok: true, takesEffect: 'new-session' }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
}
