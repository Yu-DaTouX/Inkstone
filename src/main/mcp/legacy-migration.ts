import { readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { atomicWrite, nativeMcpTextFingerprint } from './config-write'
import { parseMcpServersDocument } from './config'
import { serializedWrite } from './write-queue'
import { WINDOWS_MCP_SERVER_ID, nativeMcpServerName } from '../../shared/mcp-native'

type ObjectValue = Record<string, unknown>

export interface LegacyMcpMigrationOptions {
  hostFile: string
  agentDir: string
  projects: readonly { id: string; cwd: string }[]
  isProjectTrusted(cwd: string): Promise<boolean>
  now?: () => Date
}

export interface LegacyMcpMigrationResult {
  moved: Array<{ name: string; path: string }>
  dropped: string[]
  kept: Array<{ name: string; reason: string }>
  backups: string[]
}

interface NativeDoc {
  path: string
  text: string | null
  root: ObjectValue
  servers: ObjectValue
}

const object = (value: unknown): ObjectValue | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : null

async function readText(path: string): Promise<string | null> {
  try { return await readFile(path, 'utf8') }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
}

function stamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
}

function nativeEntry(raw: ObjectValue, normalized: ObjectValue): ObjectValue {
  const base: ObjectValue = normalized.transport === 'http'
    ? { url: normalized.url, ...(object(raw.headers) ? { headers: raw.headers } : {}) }
    : {
        command: normalized.command,
        ...(Array.isArray(normalized.args) && normalized.args.length ? { args: normalized.args } : {}),
        ...(object(normalized.env) ? { env: normalized.env } : {}),
        ...(typeof raw.cwd === 'string' && raw.cwd.trim() ? { cwd: raw.cwd } : {})
      }
  return normalized.enabled === false ? { ...base, enabled: false } : base
}

export function migrateLegacyMcpServers(options: LegacyMcpMigrationOptions): Promise<LegacyMcpMigrationResult> {
  return serializedWrite(() => migrate(options))
}

async function migrate(options: LegacyMcpMigrationOptions): Promise<LegacyMcpMigrationResult> {
  const result: LegacyMcpMigrationResult = { moved: [], dropped: [], kept: [], backups: [] }
  const hostText = await readText(options.hostFile)
  if (hostText === null) return result
  let document: unknown
  try { document = JSON.parse(hostText) } catch { return { ...result, kept: [{ name: '*', reason: 'invalid-json' }] } }
  const list = Array.isArray(document) ? document : object(document)?.servers
  if (!Array.isArray(list)) return { ...result, kept: [{ name: '*', reason: 'invalid-shape' }] }
  const normalized = new Map(parseMcpServersDocument(hostText, options.hostFile).servers.map((server) => [server.id, server as unknown as ObjectValue]))
  const suffix = `${stamp((options.now ?? (() => new Date()))())}-${randomUUID().slice(0, 8)}`
  const docs = new Map<string, NativeDoc | null>()
  const nativeDoc = async (path: string): Promise<NativeDoc | null> => {
    if (docs.has(path)) return docs.get(path) ?? null
    let doc: NativeDoc | null = null
    try {
      const text = await readText(path)
      const root = text === null ? {} : object(JSON.parse(text))
      const servers = root ? (root.mcpServers === undefined ? {} : object(root.mcpServers)) : null
      if (root && servers) doc = { path, text, root, servers }
    } catch {
      doc = null
    }
    docs.set(path, doc)
    return doc
  }
  const projectPath = (cwd: string): string => join(cwd, '.pi', 'mcp.json')
  const backedUp = new Set<string>()
  const writeEntry = async (doc: NativeDoc, name: string, entry: ObjectValue): Promise<boolean> => {
    const servers = { ...doc.servers, [name]: entry }
    const text = `${JSON.stringify({ ...doc.root, mcpServers: servers }, null, 2)}\n`
    try {
      if (doc.text !== null && !backedUp.has(doc.path)) {
        const backup = `${doc.path}.bak-inkstone-${suffix}`
        await writeFile(backup, doc.text, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
        result.backups.push(backup)
      }
      backedUp.add(doc.path)
      await atomicWrite(doc.path, text, nativeMcpTextFingerprint(doc.text))
      doc.text = text
      doc.servers = servers
      return true
    } catch {
      return false
    }
  }
  const removed = new Set<string>()
  const trusted = new Map<string, Promise<boolean>>()
  server: for (const entry of list) {
    const raw = object(entry)
    const id = typeof raw?.id === 'string' ? raw.id.trim() : ''
    if (!raw || !id || id === WINDOWS_MCP_SERVER_ID) continue
    const config = normalized.get(id)
    if (!config) { result.kept.push({ name: id, reason: 'invalid-entry' }); continue }
    if (typeof raw.authRef === 'string' && raw.authRef.trim()) { result.kept.push({ name: id, reason: 'auth-ref' }); continue }
    const named = nativeMcpServerName(id)
    if (!named.ok) { result.kept.push({ name: id, reason: 'invalid-name' }); continue }
    const scope = typeof config.projectScope === 'string' ? config.projectScope : ''
    const project = scope ? options.projects.find((item) => item.id === scope) : undefined
    if (scope && !project) { result.kept.push({ name: id, reason: 'project-missing' }); continue }
    const doc = await nativeDoc(project ? projectPath(project.cwd) : join(options.agentDir, 'mcp.json'))
    if (!doc) { result.kept.push({ name: id, reason: 'native-config-invalid' }); continue }
    const migrated = nativeEntry(raw, config)
    const current = doc.servers[named.name]
    const overrides = Object.entries(!scope ? object(config.projectEnabled) ?? {} : {}).filter(([, enabled]) => enabled !== (config.enabled !== false))
    if (current !== undefined && JSON.stringify(current) !== JSON.stringify(migrated) && !(object(current) && config.enabled === false && !overrides.length)) {
      result.kept.push({ name: id, reason: 'name-conflict' })
      continue
    }
    const projectWrites: Array<{ doc: NativeDoc; entry: ObjectValue }> = []
    for (const [projectId, enabled] of overrides) {
      const target = options.projects.find((item) => item.id === projectId)
      if (!target) continue
      const overrideDoc = await nativeDoc(projectPath(target.cwd))
      if (!overrideDoc) { result.kept.push({ name: id, reason: 'project-config-invalid' }); continue server }
      if (enabled === false) {
        const check = trusted.get(target.cwd) ?? options.isProjectTrusted(target.cwd).catch(() => false)
        trusted.set(target.cwd, check)
        if (!await check) { result.kept.push({ name: id, reason: 'project-untrusted' }); continue server }
      }
      const rawOverride = overrideDoc.servers[named.name]
      const patch = rawOverride === undefined ? {} : object(rawOverride)
      if (!patch || Object.keys(patch).some((key) => !['enabled', 'exposure', 'toolExposure'].includes(key)) || (patch.enabled !== undefined && patch.enabled !== enabled)) {
        result.kept.push({ name: id, reason: 'project-override-conflict' })
        continue server
      }
      if (patch.enabled !== enabled) projectWrites.push({ doc: overrideDoc, entry: { ...patch, enabled } })
    }
    for (const project of projectWrites) {
      if (!await writeEntry(project.doc, named.name, project.entry)) {
        result.kept.push({ name: id, reason: 'project-write-failed' })
        continue server
      }
    }
    if (current === undefined) {
      if (!await writeEntry(doc, named.name, migrated)) { result.kept.push({ name: id, reason: 'native-write-failed' }); continue }
      result.moved.push({ name: id, path: doc.path })
    } else result.dropped.push(id)
    removed.add(id)
  }
  if (!removed.size) return result
  const backup = `${options.hostFile}.bak-inkstone-${suffix}`
  await writeFile(backup, hostText, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  result.backups.push(backup)
  await removeHostEntries(options.hostFile, removed)
  return result
}

const HOST_WRITE_ATTEMPTS = 5

async function removeHostEntries(hostFile: string, ids: ReadonlySet<string>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const text = await readText(hostFile)
    if (text === null) return
    const document: unknown = JSON.parse(text)
    const list = Array.isArray(document) ? document : object(document)?.servers
    if (!Array.isArray(list)) return
    const remaining = list.filter((entry) => !ids.has(typeof object(entry)?.id === 'string' ? String(object(entry)!.id).trim() : ''))
    if (remaining.length === list.length) return
    const next = Array.isArray(document) ? remaining : { ...object(document), servers: remaining }
    try {
      await atomicWrite(hostFile, `${JSON.stringify(next, null, 2)}\n`, nativeMcpTextFingerprint(text))
      return
    } catch (error) {
      if (attempt >= HOST_WRITE_ATTEMPTS) throw error
      await new Promise((done) => setTimeout(done, 50 * attempt))
    }
  }
}
