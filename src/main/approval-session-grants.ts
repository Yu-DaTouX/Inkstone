import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { isBroadAllowRoot } from './guard-roots'
import { approvalBindsCommand, approvalGrantsFolders, approvalPersistableForSession, approvalSessionGrantable, OUTSIDE_WRITE_REASON, type ApprovalOwner, type ApprovalRequest, type SessionGrantInfo } from '../shared/approval'
import { sameOwner } from './approval-ledger'

interface SessionGrants {
  keys: Set<string>
  folders: Set<string>
}

interface PersistedSessionEntry {
  keys: string[]
  folders: string[]
  updatedAt: number
}

interface PersistedGrantsFile {
  version: 1
  sessions: Record<string, PersistedSessionEntry>
}

const PERSIST_MAX_SESSIONS = 120
const PERSIST_TTL_MS = 30 * 24 * 60 * 60 * 1000

interface ScopeGrants {
  owner?: ApprovalOwner
  sessions: Map<string, SessionGrants>
}

type GrantFields = Pick<ApprovalRequest, 'kind' | 'tool' | 'rememberDirs'> & Partial<Pick<ApprovalRequest, 'reasons' | 'danger' | 'title' | 'sessionId' | 'detail' | 'cwd' | 'sessionGrant'>>

function commandIdentity(request: GrantFields): string {
  if (!approvalBindsCommand(request)) return ''
  return createHash('sha256').update(`${(request.detail ?? '').trim()}\u0000${(request.cwd ?? '').trim()}`).digest('hex')
}

function operationClass(request: GrantFields): string {
  if (request.kind === 'consent') return `${request.title ?? ''}\u0000${request.danger ?? ''}`
  if (request.kind === 'danger' || request.kind === 'delete' || request.kind === 'outside') {
    const reasons = (request.reasons ?? []).filter((reason) => request.kind !== 'outside' || !reason.startsWith(OUTSIDE_WRITE_REASON))
    const writes = approvalGrantsFolders(request) ? 'write' : ''
    return `${request.title ?? ''}\u0000${writes}\u0000${[...reasons].sort().join('\n')}\u0000${request.danger ?? ''}\u0000${commandIdentity(request)}`
  }
  if (request.kind === 'message') return '给其他会话发消息'
  return ''
}

export function sessionGrantKey(request: GrantFields): string | null {
  if (!approvalSessionGrantable(request)) return null
  const dirs = [...(request.rememberDirs ?? [])].sort().join('\n')
  return `${request.kind}\u0000${request.tool}\u0000${dirs}\u0000${operationClass(request)}`
}

function grantInfo(key: string): SessionGrantInfo {
  const [, tool = '', dirs = '', title = '', , reasons = ''] = key.split('\u0000')
  return { tool, what: (dirs || reasons || title).replaceAll('\n', '、') }
}

const folderKey = (dir: string): string => process.platform === 'win32' ? resolve(dir).toLowerCase() : resolve(dir)

// 写进某个 git 仓库就按整个仓库算；仓库根太宽（如把家目录当仓库）时只认那个文件夹
function grantedFolder(dir: string): string {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return isBroadAllowRoot(at) ? dir : at
    if (dirname(at) === at) return dir
  }
}

function covered(folders: ReadonlySet<string>, dir: string): boolean {
  const target = folderKey(dir)
  return [...folders].some((folder) => target === folder || target.startsWith(folder.endsWith(sep) ? folder : folder + sep))
}

function sessionSlot(request: Pick<GrantFields, 'sessionId'>): string {
  return request.sessionId ?? ''
}

export class ApprovalSessionGrants {
  private readonly scopes = new Map<string, ScopeGrants>()
  private readonly persisted = new Map<string, { keys: Set<string>; folders: Set<string>; updatedAt: number }>()
  private readonly persistFile?: string
  private readonly now: () => number

  constructor(options: { persistFile?: string; now?: () => number } = {}) {
    this.persistFile = options.persistFile
    this.now = options.now ?? Date.now
    if (this.persistFile) this.loadPersisted()
  }

  private loadPersisted(): void {
    if (!this.persistFile || !existsSync(this.persistFile)) return
    try {
      const raw = JSON.parse(readFileSync(this.persistFile, 'utf8')) as Partial<PersistedGrantsFile>
      if (raw?.version !== 1 || !raw.sessions || typeof raw.sessions !== 'object') return
      const cutoff = this.now() - PERSIST_TTL_MS
      for (const [sid, entry] of Object.entries(raw.sessions)) {
        if (!sid.trim() || !entry || typeof entry.updatedAt !== 'number' || entry.updatedAt < cutoff) continue
        const keys = Array.isArray(entry.keys) ? entry.keys.filter((v): v is string => typeof v === 'string' && v.length > 0) : []
        const folders = Array.isArray(entry.folders) ? entry.folders.filter((v): v is string => typeof v === 'string' && v.length > 0) : []
        if (!keys.length && !folders.length) continue
        this.persisted.set(sid, { keys: new Set(keys), folders: new Set(folders), updatedAt: entry.updatedAt })
      }
    } catch {
      // 损坏的持久化授权文件直接忽略，退回安全重问
    }
  }

  private savePersisted(): boolean {
    if (!this.persistFile) return true
    const cutoff = this.now() - PERSIST_TTL_MS
    const rows = [...this.persisted.entries()]
      .filter(([, value]) => value.updatedAt >= cutoff && (value.keys.size > 0 || value.folders.size > 0))
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, PERSIST_MAX_SESSIONS)
    const sessions: Record<string, PersistedSessionEntry> = {}
    for (const [sid, value] of rows) {
      sessions[sid] = { keys: [...value.keys], folders: [...value.folders], updatedAt: value.updatedAt }
    }
    const payload: PersistedGrantsFile = { version: 1, sessions }
    try {
      mkdirSync(dirname(this.persistFile), { recursive: true })
      const tmp = `${this.persistFile}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 })
      renameSync(tmp, this.persistFile)
      return true
    } catch {
      // 写盘失败不影响当次内存授权
      return false
    }
  }

  grant(scope: string | undefined, request: ApprovalRequest): boolean {
    const key = sessionGrantKey(request)
    if (!scope || !key) return false
    const existing = this.scopes.get(scope)
    if (existing && !sameOwner(existing.owner, request.owner)) this.scopes.delete(scope)
    const entry = this.scopes.get(scope) ?? { ...(request.owner ? { owner: request.owner } : {}), sessions: new Map<string, SessionGrants>() }
    const slot = sessionSlot(request)
    const grants = entry.sessions.get(slot) ?? { keys: new Set<string>(), folders: new Set<string>() }
    grants.keys.add(key)
    const addedFolders: string[] = []
    if (approvalGrantsFolders(request)) {
      for (const dir of request.rememberDirs ?? []) {
        const normalized = folderKey(grantedFolder(dir))
        grants.folders.add(normalized)
        addedFolders.push(normalized)
      }
    }
    entry.sessions.set(slot, grants)
    this.scopes.set(scope, entry)

    if (this.persistFile && approvalPersistableForSession(request) && request.sessionId) {
      const sid = request.sessionId.trim()
      const saved = this.persisted.get(sid) ?? { keys: new Set<string>(), folders: new Set<string>(), updatedAt: this.now() }
      saved.keys.add(key)
      for (const folder of addedFolders) saved.folders.add(folder)
      saved.updatedAt = this.now()
      this.persisted.set(sid, saved)
      this.savePersisted()
    }
    return true
  }

  allows(scope: string | undefined, request: GrantFields & Pick<ApprovalRequest, 'owner' | 'subagentId'>): boolean {
    const key = sessionGrantKey(request)
    if (!key) return false
    const entry = scope ? this.scopes.get(scope) : undefined
    if (entry && sameOwner(entry.owner, request.owner)) {
      const grants = entry.sessions.get(sessionSlot(request))
      if (grants && (grants.keys.has(key) || (approvalGrantsFolders(request) && (request.rememberDirs ?? []).every((dir) => covered(grants.folders, dir))))) {
        return true
      }
    }
    if (this.persistFile && approvalPersistableForSession(request) && request.sessionId) {
      const saved = this.persisted.get(request.sessionId.trim())
      if (saved && saved.updatedAt >= this.now() - PERSIST_TTL_MS) {
        if (saved.keys.has(key) || (approvalGrantsFolders(request) && (request.rememberDirs ?? []).every((dir) => covered(saved.folders, dir)))) {
          return true
        }
      }
    }
    return false
  }

  listSession(sessionId: string): SessionGrantInfo[] {
    const sid = sessionId.trim()
    if (!sid) return []
    const saved = this.persisted.get(sid)
    const keys = new Set(saved && saved.updatedAt >= this.now() - PERSIST_TTL_MS ? saved.keys : [])
    for (const { sessions } of this.scopes.values()) for (const key of sessions.get(sid)?.keys ?? []) keys.add(key)
    return [...keys].map(grantInfo)
  }

  revokeSession(sessionId: string): boolean {
    const sid = sessionId.trim()
    if (!sid) return false
    let revoked = false
    for (const { sessions } of this.scopes.values()) if (sessions.delete(sid)) revoked = true
    const saved = this.persisted.get(sid)
    if (!saved) return revoked
    this.persisted.delete(sid)
    if (this.savePersisted()) return true
    // 没写进盘，重启后还会放行：留着这份记录，让界面如实显示没撤掉
    this.persisted.set(sid, saved)
    return false
  }

  clear(scope: string, owner?: ApprovalOwner): void {
    const entry = this.scopes.get(scope)
    if (entry && owner && entry.owner && !sameOwner(entry.owner, owner)) return
    this.scopes.delete(scope)
  }

  clearOtherOwners(scope: string, owner: ApprovalOwner): void {
    const entry = this.scopes.get(scope)
    if (entry && !sameOwner(entry.owner, owner)) this.scopes.delete(scope)
  }
}
