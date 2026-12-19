import { pick } from '../shared/ui-lang'
import { ANTIGRAVITY_PROVIDER } from '../shared/antigravity'
import { createHash } from 'node:crypto'
import { closeSync, openSync, readSync } from 'node:fs'
import { resolve } from 'node:path'
import type { SubagentForkSource } from './subagent-fork'
import type { PreparedWorkspace } from './subagent-isolation'

export interface ResumeLaunch {
  appendSystemPrompt?: string
  extensions?: string[]
  readOnlyExtension?: string
}

export interface PersistedForkLaunch {
  cwd: string
  piBin?: string
  args: string[]
  env: Record<string, string>
  parentSessionFile?: string
  model: string
  thinkingLevel?: string
  contextTokens?: number
  contextWindow?: number
  sideQuestion?: boolean
}

export interface ResumeMeta {
  launch?: ResumeLaunch
  launchDigest?: string
  forkLaunch?: PersistedForkLaunch
  parentSessionFile?: string
  userMessages?: string[]
  workspace?: PreparedWorkspace
  antigravitySessionId?: string
}

export interface Resumability {
  ok: boolean
  reason?: string
}

export interface ResumabilityInput {
  model?: string
  status: string
  isolation: string
  review?: string
  fork?: boolean
  launchFailed?: boolean
  live: boolean
  worktreeAlive: boolean
  mergedCleanupPending?: boolean
  forkLaunchSaved: boolean
  antigravitySessionSaved?: boolean
}

export function launchDigest(launch: ResumeLaunch): string {
  const canonical = JSON.stringify([launch.appendSystemPrompt ?? '', launch.extensions ?? [], launch.readOnlyExtension ?? ''])
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16)
}

export function resolveResumeLaunch(
  stored: { launch?: ResumeLaunch; digest?: string } | undefined,
  current: ResumeLaunch,
  exists: (path: string) => boolean
): { launch: ResumeLaunch; kept: boolean; prefixChanged: boolean } {
  if (!stored?.launch || !stored.digest) return { launch: current, kept: false, prefixChanged: false }
  if (launchDigest(current) === stored.digest) return { launch: current, kept: false, prefixChanged: false }
  const paths = [...(stored.launch.extensions ?? []), ...(stored.launch.readOnlyExtension ? [stored.launch.readOnlyExtension] : [])]
  if (paths.every(exists)) return { launch: stored.launch, kept: true, prefixChanged: false }
  return { launch: current, kept: false, prefixChanged: true }
}

export function subagentResumability(input: ResumabilityInput): Resumability {
  if (input.status === 'running' || input.status === 'starting') return { ok: false, reason: pick('子 Agent仍在运行', 'Subagent is still running') }
  if (input.model?.startsWith(`${ANTIGRAVITY_PROVIDER}/`) && !input.antigravitySessionSaved) return { ok: false, reason: pick('Antigravity 子代理已结束；请新派任务并带上上次结论。', 'Start a new Antigravity subagent and include the previous result.') }
  if (input.launchFailed) return { ok: false, reason: pick('这个子 Agent没有成功启动过', 'This subagent never started successfully') }
  if (input.isolation === 'worktree' && input.review === 'merged' && input.mergedCleanupPending) {
    return { ok: false, reason: pick('补丁已合并，但原工作树还没清理干净；先 merge 一次重试清理，再续接', 'The patch is merged but the old worktree is not fully cleaned up; run merge once to retry the cleanup, then resume') }
  }
  if (input.isolation === 'worktree' && !input.worktreeAlive && input.review !== 'merged') {
    return { ok: false, reason: pick('worktree 已放弃或归档清理，原工作树不在了；需要继续时重新派一个，并附上它的结论（已合并的可以续接，会从项目当前状态新建工作树）', 'The worktree was discarded or archived and is gone; start a new subagent and include its conclusion (merged ones can resume in a fresh worktree from the current project state)') }
  }
  if (input.fork && !input.live && !input.forkLaunchSaved) {
    return { ok: false, reason: pick('这个 fork 子 Agent没有保存来源信息，重启后不能续接', 'This fork subagent has no saved source and cannot resume after restart') }
  }
  return { ok: true }
}

const SECRET_ENV = /(TOKEN|SECRET|PASSWORD|API_?KEY|CREDENTIAL|AUTH)/i
const PERSISTED_ENV = /^(YAN_|PI_)/

export function persistableForkLaunch(source: SubagentForkSource): PersistedForkLaunch {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(source.env ?? {})) {
    if (typeof value !== 'string' || !PERSISTED_ENV.test(key) || SECRET_ENV.test(key) || key === 'YAN_CLI_URL') continue
    env[key] = value
  }
  const parentSessionFile = source.parentSessionFile ?? source.sessionFile
  return {
    cwd: source.cwd,
    ...(source.piBin ? { piBin: source.piBin } : {}),
    args: [...source.args],
    env,
    ...(parentSessionFile ? { parentSessionFile } : {}),
    model: source.model,
    ...(source.thinkingLevel ? { thinkingLevel: source.thinkingLevel } : {}),
    ...(source.contextTokens !== undefined ? { contextTokens: source.contextTokens } : {}),
    ...(source.contextWindow !== undefined ? { contextWindow: source.contextWindow } : {}),
    ...(source.sideQuestion ? { sideQuestion: true } : {})
  }
}

export function restoreForkSource(saved: PersistedForkLaunch, sessionFile: string): SubagentForkSource {
  return { ...saved, sessionFile }
}

export function readSessionHeader(sessionFile: string): Record<string, unknown> | undefined {
  let fd: number | undefined
  try {
    fd = openSync(sessionFile, 'r')
    const buf = Buffer.alloc(64 * 1024)
    const n = readSync(fd, buf, 0, buf.length, 0)
    const header = JSON.parse(buf.subarray(0, n).toString('utf8').split('\n', 1)[0]) as Record<string, unknown> | null
    return header && typeof header === 'object' && header.type === 'session' ? header : undefined
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function sessionHeaderCwd(sessionFile: string): string | undefined {
  const cwd = readSessionHeader(sessionFile)?.cwd
  return typeof cwd === 'string' && cwd ? cwd : undefined
}

// pi 用 --session 打开会话时以会话头的 cwd 作运行目录（1.8.0 起该目录不存在就直接退出）；
// 续接换了工作目录（合并后新建工作树、只读切 worktree）时须改用 --fork 把会话复制到新目录，原会话文件不动。
export function sessionNeedsRelocation(sessionFile: string, cwd: string): boolean {
  const stored = sessionHeaderCwd(sessionFile)
  if (!stored) return false
  const a = resolve(stored), b = resolve(cwd)
  return process.platform === 'win32' ? a.toLowerCase() !== b.toLowerCase() : a !== b
}

export interface PruneItem {
  id: string
  lastActiveAt: number
  rank: number
  terminal: boolean
  reviewed: boolean
  live: boolean
}

export function planSubagentPrune(items: readonly PruneItem[], opts: { now: number; maxAgeMs: number; keep: number }): string[] {
  return items
    .filter((item) => !item.live && item.terminal && item.reviewed)
    .filter((item) => item.rank >= opts.keep && opts.now - item.lastActiveAt > opts.maxAgeMs)
    .map((item) => item.id)
}
