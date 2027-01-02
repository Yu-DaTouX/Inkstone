import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'
import { pick } from '../shared/ui-lang'
import { atomicWriteFileSync } from './atomic-write'
import { inspectLinuxHost } from './linux-host'
import { YAN_DIR } from './paths'
import { remoteTargets } from './remote-targets'

export interface RemoteProject {
  alias: string
  id: string
  root: string
  revision: string
  /** What the user wrote when it differs from the real path, e.g. ~/app or a symbolic link */
  typed?: string
}

const mention = /(?:^|[^\w@\\/.])@(inkstone-[a-z0-9-]{1,40}|ssh:[a-z0-9][a-z0-9._-]{0,127})(?=$|[\s，。；：:]|[\/])/gi
const directory = /^(?:在\s*|目录[：:]?\s*|项目[：:]?\s*)?(?:"([^"]+)"|'([^']+)'|`([^`]+)`|“([^”]+)”|((?:[a-z]:[\\/]|\/|~(?=[\/\s，。；、！？]|$))[^\s，。；、！？]*))/i
const protectedPart = /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.git|\.inkstone|\.pi|\.codex|\.env(?:\..*)?|auth\.json|credentials?(?:\..*)?|tokens?(?:\..*)?|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|pfx|p12|key))$/i

function checkPath(path: string, windows: boolean) {
  const rest = windows ? path.replace(/^[a-z]:[\\/]/i, '') : path
  if (!path || path.length > 2048 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(path) ||
    (windows ? /[:*?"<>|]/.test(rest) : /\\/.test(rest)) || rest.split(/[\\/]/).some(part =>
      part === '..' || protectedPart.test(part) || (windows && part !== '.' && (/[. ]$/.test(part) || /^(?:aux|con|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(part))))) {
    throw new Error('Invalid or protected remote project path')
  }
}

export function projectFile(project: RemoteProject, value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected a remote file path')
  const windows = !project.alias.startsWith('ssh:')
  const paths = windows ? win32 : posix
  const path = value.replace(/^@(?=[a-z]:[\\/]|\/)/i, '')
  checkPath(path, windows)
  if (windows ? /^[\\/]/.test(path) : /^[a-z]:/i.test(path)) throw new Error('Path does not match the remote platform')
  const relative = paths.relative(project.root, paths.resolve(project.root, path))
  if (!relative || paths.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + paths.sep)) throw new Error('File outside the bound remote project')
  return relative.split(paths.sep).join('/')
}

// Only the user-facing send paths call this parser. Never infer a binding from
// tool output, summaries, restored history or an agent-generated continuation.
export function projectDirective(text: string) {
  const matches = [...text.matchAll(mention)]
  if (/^\s*@(?:本机|local)(?=\s|$|[，。；：])/i.test(text) && !matches.length) return null
  if (!matches.length) return undefined
  if (matches.length !== 1) throw new Error(pick('一次只能绑定一台远程电脑。', 'Specify only one remote project per message.'))
  const match = matches[0]
  const alias = match[1].replace(/^ssh:/i, 'ssh:').replace(/^inkstone-.*/i, s => s.toLowerCase())
  const tail = text.slice(match.index! + match[0].length).replace(/^[\s，：:]+/, '')
  const candidate = directory.exec(tail)?.slice(1).find(Boolean)
  const windows = !alias.startsWith('ssh:')
  if (!candidate || !(windows ? /^(?:[a-z]:[\\/]|\/)/i : /^(?:[a-z]:[\\/]|\/|~(?:\/|$))/i).test(candidate)) return { alias, root: '' }
  return { alias, root: projectRoot(candidate, windows) }
}

function projectRoot(candidate: string, windows: boolean) {
  if (!windows && /^~(?:\/|$)/.test(candidate)) {
    checkPath(candidate, false)
    return posix.join(candidate, '.').replace(/(.)\/$/, '$1')
  }
  return absoluteProjectRoot(candidate, windows)
}

export function absoluteProjectRoot(candidate: string, windows: boolean) {
  if (windows ? !/^[a-z]:[\\/]/i.test(candidate) : !/^\/(?!\/)/.test(candidate)) throw new Error('Expected a Windows drive path or an absolute Linux path for the selected host')
  checkPath(candidate, windows)
  const paths = windows ? win32 : posix
  const root = paths.resolve(candidate)
  if (root === paths.parse(root).root) throw new Error('Choose a project directory, not the filesystem root')
  return root
}

function bindingFile(session: string) {
  return join(YAN_DIR, 'remote-projects', createHash('sha256').update(session).digest('hex') + '.json')
}

export function projectForSession(session: string): RemoteProject | null {
  let raw: string
  try { raw = readFileSync(bindingFile(session), 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  const project = JSON.parse(raw)
  if (project === null) return null
  if (!project?.id || typeof project.alias !== 'string' || !project.revision || typeof project.root !== 'string' ||
    (project.root && projectRoot(project.root, !project.alias.startsWith('ssh:')) !== project.root)) throw new Error('Invalid remote project binding')
  return project
}

interface MessageHost {
  getState(): { sessionId?: string; isStreaming?: boolean; isAgentRunning?: boolean; isCompacting?: boolean; pendingMessageCount?: number } | null | undefined
  noteUserMessage(text: string): () => void
  remoteProjectReady(): boolean
}

const changing = new Set<string>()
type Sent = { ok: boolean; error?: string }

export async function sendProjectMessage(agent: MessageHost, text: string, send: () => Promise<Sent>, queued = false): Promise<Sent> {
  const state = agent.getState()
  const session = state?.sessionId
  let rollback: (() => void) | undefined
  let locked = false
  let accepted = false
  try {
    const directive = projectDirective(text)
    if (session && changing.has(session)) throw new Error('Remote project change in progress')
    const previous = session ? projectForSession(session) : null
    if (directive !== null && (directive || previous) && (!session || !agent.remoteProjectReady())) {
      throw new Error(pick('当前会话的远程工具尚未就绪，未在本机执行。', 'Remote project tools unavailable. No local fallback.'))
    }
    const switchRequested = directive === null
      ? !!previous
      : directive && (previous?.alias !== directive.alias || (directive.root && directive.root !== previous.root && directive.root !== previous.typed))
    if (session && switchRequested) {
      if (queued || state?.isStreaming || state?.isAgentRunning || state?.isCompacting || state?.pendingMessageCount) throw new Error(pick('请等当前任务结束再切换远程项目。', 'Wait for the current task to finish before switching projects.'))
      changing.add(session)
      locked = true
      let next: RemoteProject | null = null
      if (directive) {
        const targets = (await remoteTargets()).filter(item => item.alias === directive.alias)
        if (targets.length !== 1 || (!targets[0].online && !targets[0].linuxHost)) throw new Error(pick('远程电脑不存在或未连接，未切换项目。', 'Remote computer missing or offline. Project unchanged.'))
        next = { ...directive, id: targets[0].id, revision: randomUUID() }
        if (targets[0].linuxHost) {
          const { root } = await inspectLinuxHost(targets[0].linuxHost, directive.root || undefined)
          if (root) next = { ...next, root: projectRoot(root, false), ...(root === directive.root ? {} : { typed: directive.root }) }
        }
      }
      const current = agent.getState()
      if (current?.sessionId !== session || current.isAgentRunning || current.isStreaming || (next && !agent.remoteProjectReady())) throw new Error('Session changed')
      atomicWriteFileSync(bindingFile(session), JSON.stringify(next))
      rollback = () => atomicWriteFileSync(bindingFile(session), JSON.stringify(previous))
    }
    const undo = agent.noteUserMessage(text)
    try {
      const result = await send()
      accepted = result.ok
      return result
    } finally {
      if (!accepted) undo()
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    if (locked && session) changing.delete(session)
    if (!accepted) rollback?.()
  }
}
