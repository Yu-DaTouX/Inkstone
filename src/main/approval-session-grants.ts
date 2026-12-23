import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { isBroadAllowRoot } from './guard-roots'
import { approvalBindsCommand, approvalGrantsFolders, approvalSessionGrantable, OUTSIDE_WRITE_REASON, type ApprovalOwner, type ApprovalRequest } from '../shared/approval'
import { sameOwner } from './approval-ledger'

interface SessionGrants {
  keys: Set<string>
  folders: Set<string>
}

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
  return ''
}

export function sessionGrantKey(request: GrantFields): string | null {
  if (!approvalSessionGrantable(request)) return null
  const dirs = [...(request.rememberDirs ?? [])].sort().join('\n')
  return `${request.kind}\u0000${request.tool}\u0000${dirs}\u0000${operationClass(request)}`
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

  grant(scope: string | undefined, request: ApprovalRequest): boolean {
    const key = sessionGrantKey(request)
    if (!scope || !key) return false
    const existing = this.scopes.get(scope)
    if (existing && !sameOwner(existing.owner, request.owner)) this.scopes.delete(scope)
    const entry = this.scopes.get(scope) ?? { ...(request.owner ? { owner: request.owner } : {}), sessions: new Map<string, SessionGrants>() }
    const slot = sessionSlot(request)
    const grants = entry.sessions.get(slot) ?? { keys: new Set<string>(), folders: new Set<string>() }
    grants.keys.add(key)
    if (approvalGrantsFolders(request)) for (const dir of request.rememberDirs ?? []) grants.folders.add(folderKey(grantedFolder(dir)))
    entry.sessions.set(slot, grants)
    this.scopes.set(scope, entry)
    return true
  }

  allows(scope: string | undefined, request: GrantFields & Pick<ApprovalRequest, 'owner'>): boolean {
    const key = sessionGrantKey(request)
    const entry = scope ? this.scopes.get(scope) : undefined
    if (!entry || !key) return false
    if (!sameOwner(entry.owner, request.owner)) return false
    const grants = entry.sessions.get(sessionSlot(request))
    if (!grants) return false
    return grants.keys.has(key) || (approvalGrantsFolders(request) && (request.rememberDirs ?? []).every((dir) => covered(grants.folders, dir)))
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
