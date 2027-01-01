import type { CallToolResult, Tool } from '@modelcontextprotocol/server'
import type { RemoteSessionDiff } from '../../shared/remote-protocol'
import type { RemoteServerHandlers } from '../remote-server'

type Reader = Pick<RemoteServerHandlers, 'snapshot' | 'sessions' | 'search' | 'history' | 'diff'>
interface Session { id: string; projectId?: string; title?: string; updatedAt?: number; archivedAt?: number }
interface Runner { sessionId: string; projectId?: string; running?: boolean; waiting?: boolean; compacting?: boolean; failed?: boolean }
interface Snapshot { projects?: { id: string; name: string }[]; agent?: { runners?: Runner[] } }
interface History {
  session?: Session
  messages: { role: string; text?: string; timestamp?: number; hostNotice?: boolean }[]
  nextBefore?: string
  plan?: { stale?: boolean; todos: { text: string; done: boolean }[] }
}

function read(name: string, description: string, properties: NonNullable<Tool['inputSchema']['properties']> = {}): Tool {
  return {
    name: `inkstone_${name}`, description,
    inputSchema: { type: 'object', properties, required: 'session_id' in properties ? ['session_id'] : [], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
  }
}

// 不从本机工具表按 readOnlyHint 生成，连同名工具也只接受这里的参数。
const id = { type: 'string', minLength: 1, maxLength: 200 }
const limit = { type: 'integer', minimum: 1, maximum: 50 }
export const webTools = [
  read('overview', 'List shared projects and recent sessions.'),
  read('sessions', 'List shared sessions or search their titles and message text.', { project_id: id, query: id, limit, offset: { type: 'integer', minimum: 0, maximum: 10000 } }),
  read('history', 'Read a page of shared session messages. Pass next_before as before.', { session_id: id, before: { type: 'string', maxLength: 2000 }, limit }),
  read('progress', 'Read the current state, plan and latest messages of a shared session.', { session_id: id }),
  read('changes', 'Read working changes of a shared session, excluding sensitive files.', { session_id: id })
]

function result(data: object, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], ...(isError ? { isError } : {}) }
}
const missing = () => result({ error: 'Session not found' }, true)
const invalid = () => result({ error: 'Unknown tool or invalid arguments' }, true)
const view = (s: Session) => ({ session_id: s.id, project_id: s.projectId, title: s.title?.slice(0, 300), updated_at: s.updatedAt, archived: !!s.archivedAt })
const state = (runner?: Runner) => runner?.compacting ? 'compacting' : runner?.waiting ? 'waiting' : runner?.running ? 'running' : runner?.failed ? 'failed' : 'idle'

export async function readTool(host: Reader, allowed: ReadonlySet<string>, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const schema = webTools.find(tool => tool.name === name)?.inputSchema
  if (!schema || !args || typeof args !== 'object' || Array.isArray(args) || schema.required?.some(key => !Object.hasOwn(args, key))) return invalid()
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties ?? {}, key)) return invalid()
    const field = schema.properties![key] as { type: string; maximum: number; minimum: number; maxLength: number }
    if (field.type === 'integer' ? typeof value !== 'number' || !Number.isInteger(value) || value < field.minimum || value > field.maximum
      : typeof value !== 'string' || !value.trim() || value.length > field.maxLength) return invalid()
  }
  try {
    const [snapshot, list] = await Promise.all([host.snapshot(true) as Promise<Snapshot>, host.sessions?.(Number.MAX_SAFE_INTEGER, true)])
    if (!list?.ok) return missing()
    const projects = (snapshot.projects ?? []).filter(p => allowed.has(p.id)).map(p => ({ project_id: p.id, name: p.name }))
    const ids = new Set(projects.map(p => p.project_id))
    const sessions = (list.data as { sessions: Session[] }).sessions.filter(s => s.projectId && ids.has(s.projectId))
    const runners = new Map(snapshot.agent?.runners?.map(r => [r.sessionId, r]))
    const status = (s: Session) => {
      const runner = runners.get(s.id)
      return state(runner?.projectId && runner.projectId !== s.projectId ? undefined : runner)
    }
    if (name === 'inkstone_overview') return result({ projects, recent_sessions: sessions.slice(0, 10).map(s => ({ ...view(s), state: status(s) })) })
    const count = Number(args.limit ?? 20)
    if (name === 'inkstone_sessions') {
      const query = String(args.query ?? '').toLowerCase()
      const offset = Number(args.offset ?? 0)
      const candidates = sessions.filter(s => !args.project_id || args.project_id === s.projectId)
      const found = candidates.length && query ? await host.search?.(query, 50) : undefined
      const hits = found?.ok ? (found.data as { hits: { sessionId: string; snippet: string }[] }).hits : []
      const snippets = new Map(hits.map(h => [h.sessionId, h.snippet]))
      const matches = candidates.filter(s => !query || s.title?.toLowerCase().includes(query) || snippets.has(s.id))
      return result({ total: matches.length, sessions: matches.slice(offset, offset + count).map(s => ({ ...view(s), snippet: snippets.get(s.id)?.slice(0, 200) })) })
    }
    const session = sessions.find(s => s.id === args.session_id)
    if (!session?.projectId) return missing()
    if (name === 'inkstone_changes') {
      const response = await host.diff?.(session.id, session.projectId)
      if (!response?.ok) return missing()
      const diff = response.data as RemoteSessionDiff
      let left = 30_000
      const files = diff.files.filter(file => file.omitted !== 'sensitive').map(({ path, status, added, removed, patch }) => {
        const text = patch?.slice(0, Math.max(0, left))
        left -= patch?.length ?? 0
        return { path, status, added, removed, patch: text }
      })
      return result({ branch: diff.branch, files, truncated: !!diff.truncated || left < 0 })
    }
    const progress = name === 'inkstone_progress'
    const response = await host.history(session.id, progress ? 4 : count, args.before as string | undefined)
    if (!response.ok) return missing()
    const page = response.data as History
    if (page.session?.id !== session.id || page.session.projectId !== session.projectId) return missing()
    const max = Math.min(6000, Math.floor(30_000 / Math.max(1, page.messages.length)))
    const messages = page.messages.filter(m => !m.hostNotice).map(m => ({ role: m.role, text: m.text?.slice(0, max), at: m.timestamp, truncated: (m.text?.length ?? 0) > max }))
    const plan = page.plan?.stale ? undefined : page.plan?.todos.slice(0, 20).map(t => ({ text: t.text.slice(0, 300), done: t.done }))
    return result({ ...view(session), messages, ...(progress ? { state: status(session), plan } : { next_before: page.nextBefore }) })
  } catch {
    return result({ error: 'Read unavailable' }, true)
  }
}
