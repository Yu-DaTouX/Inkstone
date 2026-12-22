import { useEffect, useMemo, useState } from 'react'
import { useRunsV3 } from '../../../state/runs-v3'
import { displayedSessionOf } from '../../../state/split-view'
import { useStore } from '../../../state/store'
import { useTerminalJobs } from '../../../state/terminal-jobs'
import { isLiveTerminalJob, type TerminalJob } from '../../../../../shared/terminal-jobs'
import type { RunSnapshot } from '../../../../../shared/runs'
import type { RunnerStatus, SessionSummary, SubagentRun } from '../../../../../shared/ipc'
import type { SubmittingMessage } from '../../../state/submitting-messages'
import { memoByReference } from '../../lib/memoByReference'
import { scopedKeyOf } from './types'
import { buildSidebarSections, type SidebarSections } from './sections'

let clockMounts = 0
let clockNow = 0

export function sidebarClockNow(): number {
  return clockMounts > 0 && clockNow > 0 ? clockNow : Date.now()
}

export function useMinuteClock(): number {
  const [now, setNow] = useState(() => {
    clockNow = Date.now()
    return clockNow
  })
  useEffect(() => {
    clockMounts += 1
    const id = window.setInterval(() => {
      clockNow = Date.now()
      setNow(clockNow)
    }, 60_000)
    return () => {
      window.clearInterval(id)
      clockMounts -= 1
    }
  }, [])
  return now
}

const runSignatures = new WeakMap<RunSnapshot, string>()

function sidebarRunSignature(run: RunSnapshot): string {
  const cached = runSignatures.get(run)
  if (cached !== undefined) return cached
  const phase = run.phase
  const parts: unknown[] = [run.runId, run.sessionId, run.sessionPath ?? '', run.startedAt, phase.kind, run.model?.provider ?? '', run.model?.id ?? '', run.model?.label ?? '']
  if (phase.kind === 'needs-you') parts.push(phase.request.type)
  if (phase.kind === 'done' || phase.kind === 'failed' || phase.kind === 'stopped') parts.push(phase.at)
  if (phase.kind === 'done' || phase.kind === 'failed') parts.push(phase.seen)
  if (phase.kind === 'failed') parts.push(phase.errorKind ?? '', phase.message)
  const signature = JSON.stringify(parts)
  runSignatures.set(run, signature)
  return signature
}

let sidebarRunsSignature = ''
let sidebarRunsValue: readonly RunSnapshot[] = []

export function selectSidebarRuns(runs: readonly RunSnapshot[]): readonly RunSnapshot[] {
  if (runs === sidebarRunsValue) return runs
  const signature = runs.map(sidebarRunSignature).join('\n')
  if (signature !== sidebarRunsSignature) {
    sidebarRunsSignature = signature
    sidebarRunsValue = runs
  }
  return sidebarRunsValue
}

export function useSidebarRuns(): readonly RunSnapshot[] {
  return useRunsV3((s) => selectSidebarRuns(s.runs))
}

export const liveSubagentSignature = memoByReference((runs: readonly SubagentRun[]): string => {
  const since = new Map<string, number>()
  for (const run of runs) {
    if (!run.parentSessionId || (run.status !== 'starting' && run.status !== 'running')) continue
    const previous = since.get(run.parentSessionId)
    if (previous === undefined || run.startedAt < previous) since.set(run.parentSessionId, run.startedAt)
  }
  return [...since].sort(([a], [b]) => a.localeCompare(b)).map(([id, at]) => `${id}\t${at}`).join('\n')
})

export const liveJobSignature = memoByReference((jobs: readonly TerminalJob[]): string => {
  const since = new Map<string, number>()
  for (const job of jobs) {
    if (!isLiveTerminalJob(job)) continue
    for (const owner of job.owners) {
      const key = owner.replace(/\\/g, '/').toLowerCase()
      const previous = since.get(key)
      if (key && (previous === undefined || job.startedAt < previous)) since.set(key, job.startedAt)
    }
  }
  return [...since].sort(([a], [b]) => a.localeCompare(b)).map(([id, at]) => `${id}\t${at}`).join('\n')
})

function subagentsSinceOf(signature: string): ReadonlyMap<string, number> {
  const since = new Map<string, number>()
  for (const line of signature ? signature.split('\n') : []) {
    const [id, at] = line.split('\t')
    since.set(id, Number(at))
  }
  return since
}

export function backgroundSinceOf(sessions: readonly SessionSummary[], subagentSignature: string, jobSignature: string): ReadonlyMap<string, number> {
  const since = new Map(subagentsSinceOf(subagentSignature))
  const jobs = subagentsSinceOf(jobSignature)
  if (jobs.size === 0) return since
  for (const session of sessions) {
    const at = [session.id, session.path].map((key) => (key ? jobs.get(key.replace(/\\/g, '/').toLowerCase()) : undefined)).find((value) => value !== undefined)
    if (at === undefined) continue
    const previous = since.get(session.id)
    if (previous === undefined || at < previous) since.set(session.id, at)
  }
  return since
}

const firstUserLine = memoByReference((messages: ReadonlyArray<{ role: string; text?: string }>): string => {
  const text = messages.find((message) => message.role === 'user' && message.text?.trim())?.text ?? ''
  return text.trim().split('\n', 1)[0].slice(0, 80)
})

const unlistedMemory = new Map<string, { name: string; cwd: string }>()

type RunnerOwner = Pick<RunnerStatus, 'sessionId' | 'sessionFile' | 'projectId' | 'isolationBranch' | 'cwd'>

const runnerOwnerSignature = memoByReference((runners: readonly RunnerStatus[]): string =>
  JSON.stringify(runners.map(({ sessionId, sessionFile, projectId, isolationBranch, cwd }) => ({ sessionId, sessionFile, projectId, isolationBranch, cwd })))
)

/** 消息已提交、运行还没开始（建工作树、等 pi 接收）时，先给左栏一条运行中的占位。 */
export function submittingRuns(submissions: readonly SubmittingMessage[], sessions: readonly SessionSummary[], runs: readonly RunSnapshot[], owners: readonly RunnerOwner[]): RunSnapshot[] {
  if (submissions.length === 0) return []
  const known = new Set(sessions.map((session) => session.id))
  for (const run of runs) if (run.phase.kind !== 'done' && run.phase.kind !== 'failed' && run.phase.kind !== 'stopped') known.add(run.sessionId)
  const out: RunSnapshot[] = []
  for (const { identity, message } of submissions) {
    const owner = owners.find((item) => !!item.sessionId && item.sessionId === (identity.sessionId ?? identity.draftKey))
    const sessionId = identity.sessionId ?? owner?.sessionId
    const sessionPath = identity.path ?? owner?.sessionFile
    const startedAt = message.timestamp
    if (!sessionId || !sessionPath || known.has(sessionId) || runs.some((run) => run.sessionId === sessionId && run.startedAt >= startedAt)) continue
    known.add(sessionId)
    out.push({
      runId: message.id,
      code: '',
      kind: 'session',
      sessionId,
      sessionPath,
      title: (message.text ?? '').trim().split('\n', 1)[0].slice(0, 80),
      startedAt,
      phase: { kind: 'running', since: startedAt, activity: 'waiting-model' },
      counts: { tools: 0, edits: 0, errors: 0 }
    })
  }
  return out
}

export function withUnlistedRuns(sessions: readonly SessionSummary[], runs: readonly RunSnapshot[], current?: { sessionId: string; name: string; cwd?: string }, owners: readonly RunnerOwner[] = []): readonly SessionSummary[] {
  const ids = new Set(sessions.map((session) => session.id))
  const paths = new Set(sessions.map((session) => session.path))
  for (const id of ids) unlistedMemory.delete(id)
  const pending: SessionSummary[] = []
  for (const run of runs) {
    const live = run.phase.kind === 'running' || run.phase.kind === 'needs-you' || run.phase.kind === 'stalled' || run.phase.kind === 'queued'
    if (run.kind !== 'session' || !run.sessionPath || !live || ids.has(run.sessionId) || paths.has(run.sessionPath)) continue
    ids.add(run.sessionId)
    paths.add(run.sessionPath)
    if (current?.sessionId === run.sessionId) unlistedMemory.set(run.sessionId, { name: current.name, cwd: current.cwd ?? '' })
    const owner = owners.find((item) => item.sessionId === run.sessionId)
    const projectId = run.projectId ?? owner?.projectId
    const known = unlistedMemory.get(run.sessionId)
    pending.push({
      id: run.sessionId,
      path: run.sessionPath,
      cwd: known?.cwd || owner?.cwd || '',
      title: run.title || known?.name || '',
      named: false,
      createdAt: run.startedAt,
      updatedAt: run.startedAt,
      lastActivityAt: run.startedAt,
      messageCount: 0,
      ...(projectId ? { projectId } : {}),
      ...(owner?.isolationBranch ? { worktreeBranch: owner.isolationBranch } : {})
    })
  }
  return pending.length === 0 ? sessions : [...sessions, ...pending]
}

const SUBMITTING_HOLD_MS = 1000

// 提交结束到运行快照推到界面有约 0.1 秒空档；多留一会，免得这一行退场又进场。
function useHeldSubmissions(): readonly SubmittingMessage[] {
  const submissions = useStore((s) => s.submittingMessages)
  const [held, setHeld] = useState(submissions)
  useEffect(() => {
    const id = window.setTimeout(() => setHeld(submissions), submissions.length ? 0 : SUBMITTING_HOLD_MS)
    return () => window.clearTimeout(id)
  }, [submissions])
  return submissions.length ? submissions : held
}

export function useSidebarSections(): SidebarSections {
  const sessions = useStore((s) => s.sessions)
  const titles = useStore((s) => s.titles)
  const manualTitles = useStore((s) => s.manualTitles)
  const projects = useStore((s) => s.settings?.projects)
  const projectNames = useStore((s) => s.settings?.projectNames)
  const startedRuns = useSidebarRuns()
  const submissions = useHeldSubmissions()
  const ownerSignature = useStore((s) => runnerOwnerSignature(s.runners))
  const currentId = useStore((s) => s.session?.sessionId)
  const currentName = useStore((s) => s.session?.sessionName || firstUserLine(s.messages))
  const currentCwd = useStore((s) => s.session?.cwd)
  const subagentSignature = useStore((s) => liveSubagentSignature(s.subagents))
  const jobSignature = useTerminalJobs((s) => liveJobSignature(s.jobs))
  const now = useMinuteClock()
  useEffect(() => {
    void useTerminalJobs.getState().load()
  }, [])
  return useMemo(() => {
    const owners = JSON.parse(ownerSignature) as RunnerOwner[]
    const submitting = submittingRuns(submissions, sessions, startedRuns, owners)
    // 真正的运行快照没有标题；记下提交时的首行，接手后标题不会变空。
    for (const run of submitting) unlistedMemory.set(run.sessionId, { name: run.title, cwd: '' })
    const runs = submitting.length ? [...startedRuns, ...submitting] : startedRuns
    const listed = withUnlistedRuns(sessions, runs, currentId && currentName ? { sessionId: currentId, name: currentName, cwd: currentCwd } : undefined, owners)
    return buildSidebarSections({
      sessions: listed,
      runs,
      projects: projects ?? [],
      projectNames: projectNames ?? {},
      titles,
      manualTitles,
      now,
      subagentsSince: backgroundSinceOf(listed, subagentSignature, jobSignature)
    })
  }, [sessions, startedRuns, submissions, ownerSignature, currentId, currentName, currentCwd, projects, projectNames, titles, manualTitles, now, subagentSignature, jobSignature])
}

/** 未激活的会话只以预览打开，session 会一直是空的，要先看预览的会话。 */
export function activeThreadKeyOf(view: Parameters<typeof displayedSessionOf>[0]): string | null {
  const sessionId = displayedSessionOf(view)?.sessionId
  return sessionId ? scopedKeyOf(sessionId) : null
}

export function useActiveThreadKey(): string | null {
  return useStore(activeThreadKeyOf)
}
