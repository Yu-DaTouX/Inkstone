import { copyFile, readFile, writeFile } from 'node:fs/promises'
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
  changed: boolean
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
  const suffix = stamp((options.now ?? (() => new Date()))())
  const docs = new Map<string, NativeDoc | null>()
  const nativeDoc = async (path: string): Promise<NativeDoc | null> => {
    if (docs.has(path)) return docs.get(path) ?? null
    let doc: NativeDoc | null = null
    try {
      const text = await readText(path)
      const root = text === null ? {} : object(JSON.parse(text))
      const servers = root ? (root.mcpServers === undefined ? {} : object(root.mcpServers)) : null
      if (root && servers) doc = { path, text, root, servers, changed: false }
    } catch {
      doc = null
    }
    docs.set(path, doc)
    return doc
  }
  const projectPath = (cwd: string): string => join(cwd, '.pi', 'mcp.json')
  const plans: Array<{ name: string; doc: NativeDoc; drop: boolean }> = []

  for (const entry of list) {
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
    if (object(doc.servers[named.name])) {
      if (config.enabled === false || JSON.stringify(doc.servers[named.name]) === JSON.stringify(migrated)) plans.push({ name: id, doc, drop: true })
      else result.kept.push({ name: id, reason: 'name-conflict' })
      continue
    }
    doc.servers[named.name] = migrated
    doc.changed = true
    plans.push({ name: id, doc, drop: false })
    const overrides = !scope ? object(config.projectEnabled) : null
    for (const [projectId, enabled] of Object.entries(overrides ?? {})) {
      const target = options.projects.find((item) => item.id === projectId)
      if (!target || typeof enabled !== 'boolean' || enabled === (config.enabled !== false)) continue
      const overrideDoc = await nativeDoc(projectPath(target.cwd))
      if (!overrideDoc || overrideDoc.servers[named.name] !== undefined) continue
      overrideDoc.servers[named.name] = { enabled }
      overrideDoc.changed = true
    }
  }

  const written = new Set<NativeDoc>()
  for (const doc of docs.values()) {
    if (!doc?.changed) continue
    try {
      if (doc.text !== null) {
        const backup = `${doc.path}.bak-inkstone-${suffix}`
        await copyFile(doc.path, backup)
        result.backups.push(backup)
      }
      await atomicWrite(doc.path, `${JSON.stringify({ ...doc.root, mcpServers: doc.servers }, null, 2)}\n`, nativeMcpTextFingerprint(doc.text))
      written.add(doc)
    } catch {
      continue
    }
  }

  const removed = new Set<string>()
  for (const plan of plans) {
    if (plan.drop) { removed.add(plan.name); result.dropped.push(plan.name); continue }
    if (written.has(plan.doc)) { removed.add(plan.name); result.moved.push({ name: plan.name, path: plan.doc.path }) }
    else result.kept.push({ name: plan.name, reason: 'native-write-failed' })
  }
  if (!removed.size) return result
  const backup = `${options.hostFile}.bak-inkstone-${suffix}`
  await writeFile(backup, hostText, 'utf8')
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
