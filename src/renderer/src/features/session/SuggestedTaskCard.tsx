import { useMemo, useState, type JSX } from 'react'
import { Badge, Button, showToast } from '../../ui'
import { Card, CardActions, CardHead, CardTitle } from '../../ui/Card'
import type { UIToolCall } from '../../../../shared/ui-message'
import { inheritSteps, suggestedTasks, type InheritStep, type SuggestedTask } from '../../../../shared/session-suggest'
import type { ExpectedRuntimeOwner, SessionState } from '../../../../shared/ipc'
import { useStore } from '../../state/store'
import { Markdown } from './Markdown'
import { useSessionText } from './text'
import './suggested-task.css'

type Outcome = { state: 'started'; sessionId?: string } | { state: 'here' }

const STORE_PREFIX = 'yan.suggestedTask.'

function readOutcome(key: string): Outcome | null {
  try {
    const raw = localStorage.getItem(STORE_PREFIX + key)
    const value = raw ? JSON.parse(raw) as Outcome : null
    return value?.state === 'started' || value?.state === 'here' ? value : null
  } catch {
    return null
  }
}

function saveOutcome(key: string, outcome: Outcome): void {
  try {
    localStorage.setItem(STORE_PREFIX + key, JSON.stringify(outcome))
  } catch {
  }
}

type Origin = { cwd?: string; projectId?: string; steps: InheritStep[] }

function sourceState(sessionId: string | null): SessionState | null {
  if (!sessionId) return null
  const state = useStore.getState()
  if (state.session?.sessionId === sessionId) return state.session
  return state.sessionRuntimes[sessionId]?.session ?? null
}

function originOf(sessionId: string | null, cwd: string | undefined): Origin {
  const state = useStore.getState()
  const runner = sessionId ? state.runners.find((item) => item.sessionId === sessionId) : undefined
  const projectId = runner?.projectId ?? (cwd ? state.settings?.projects.find((project) => project.cwd.toLowerCase() === cwd.toLowerCase())?.id : undefined)
  const home = runner?.isolationBranch
    ? (projectId ? state.settings?.projects.find((project) => project.id === projectId)?.cwd : state.settings?.cwd)
    : runner?.cwd ?? cwd
  return { ...(home ? { cwd: home } : {}), ...(projectId ? { projectId } : {}), steps: inheritSteps(sourceState(sessionId)) }
}

async function isGitFolder(cwd: string | undefined): Promise<boolean> {
  if (!cwd) return false
  try {
    return (await window.yan.git.worktrees(cwd)).ok
  } catch {
    return false
  }
}

async function applyStep(step: InheritStep, expected: ExpectedRuntimeOwner): Promise<{ ok: boolean; error?: string }> {
  if (step.kind === 'model') return window.yan.setModel(step.provider, step.modelId, expected)
  if (step.kind === 'mode') return window.yan.antigravity.setMode(step.mode, expected)
  if (step.kind === 'thinking') return window.yan.setThinking(step.level, expected)
  return window.yan.setUltracode(step.on, expected)
}

async function startInNewSession(task: string, origin: Origin, failed: string): Promise<string | undefined> {
  const worktree = await isGitFolder(origin.cwd)
  const created = await window.yan.newSession({ cwd: origin.cwd, projectId: origin.projectId, scope: origin.projectId ? 'project' : 'global', activate: false, ...(worktree ? { worktree: true } : {}) })
  const runId = created.runId ?? created.id
  if (!created.ok || !runId) throw new Error(created.error ?? '')
  const expected = { runId, sessionId: created.sessionId, projectId: origin.projectId, generation: created.generation }
  for (const step of origin.steps) {
    const applied = await applyStep(step, { runId, generation: created.generation })
    if (!applied.ok) {
      void useStore.getState().syncRunners()
      void useStore.getState().refreshSessions()
      throw new Error([failed, applied.error].filter(Boolean).join(' '))
    }
  }
  const sent = await window.yan.send(task, undefined, undefined, expected)
  if (!sent.ok) throw new Error(sent.error ?? '')
  void useStore.getState().syncRunners()
  void useStore.getState().refreshSessions()
  return created.sessionId
}

function openSession(sessionId: string): void {
  const state = useStore.getState()
  const path = state.runners.find((item) => item.sessionId === sessionId)?.sessionFile ?? state.sessions.find((item) => item.id === sessionId)?.path
  if (path) void state.switchSession(path)
}

export function SuggestedTaskCards({ tools, sessionId, cwd, readOnly }: { tools: readonly UIToolCall[]; sessionId: string | null; cwd?: string; readOnly: boolean }): JSX.Element | null {
  const suggestions = useMemo(() => suggestedTasks(tools), [tools])
  if (!suggestions.length) return null
  return <>{suggestions.map((item) => <SuggestedTaskCard key={item.toolCallId} item={item} sessionId={sessionId} cwd={cwd} readOnly={readOnly} />)}</>
}

function SuggestedTaskCard({ item, sessionId, cwd, readOnly }: { item: SuggestedTask; sessionId: string | null; cwd?: string; readOnly: boolean }): JSX.Element {
  const tt = useSessionText()
  const key = `${sessionId ?? 'pending'}:${item.toolCallId}`
  const [outcome, setOutcome] = useState<Outcome | null>(() => readOutcome(key))
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const settle = (next: Outcome): void => {
    saveOutcome(key, next)
    setOutcome(next)
  }
  const start = (): void => {
    setBusy(true)
    startInNewSession(item.task, originOf(sessionId, cwd), tt('suggestTaskInheritFailed')).then(
      (started) => settle({ state: 'started', ...(started ? { sessionId: started } : {}) }),
      (error: unknown) => showToast(error instanceof Error && error.message ? error.message : tt('suggestTaskStart'), { tone: 'danger' })
    ).finally(() => setBusy(false))
  }
  const here = (): void => {
    setBusy(true)
    void useStore.getState().send(item.task).then((ok) => { if (ok) settle({ state: 'here' }) }).finally(() => setBusy(false))
  }
  const status = outcome?.state === 'started' ? tt('suggestTaskStarted') : outcome?.state === 'here' ? tt('suggestTaskSentHere') : tt('suggestTaskLabel')
  return (
    <Card as="section" padding="none" receipt={!!outcome} className="v3-suggest-task" data-state={outcome?.state ?? 'open'} aria-label={item.title} data-testid="v3-suggest-task">
      <CardHead className="v3-suggest-task-head">
        <CardTitle className="v3-suggest-task-title">{item.title}</CardTitle>
        <Badge tone={outcome ? 'neutral' : 'ask'} className="v3-suggest-task-status">{status}</Badge>
        {!readOnly && outcome?.state === 'started' && outcome.sessionId ? (
          <Button variant="ghost" size="sm" className="v3-suggest-task-open" onPress={() => openSession(outcome.sessionId!)} data-testid="v3-suggest-task-open">{tt('suggestTaskOpen')}</Button>
        ) : null}
      </CardHead>
      {outcome ? null : (
        <div className="v3-para v3-suggest-task-body" data-expanded={expanded ? '' : undefined}>
          <Markdown text={item.task} sessionId={sessionId} messageId={`${item.toolCallId}:suggest`} />
        </div>
      )}
      {readOnly || outcome ? null : (
        <CardActions className="v3-suggest-task-actions" lead={
          <Button variant="ghost" size="sm" onPress={() => setExpanded((value) => !value)}>{tt(expanded ? 'outputLess' : 'suggestTaskDetails')}</Button>
        }>
          <Button variant="secondary" size="sm" isDisabled={busy} onPress={here} data-testid="v3-suggest-task-here">{tt('suggestTaskHere')}</Button>
          <Button variant="primary" size="sm" isDisabled={busy} onPress={start} data-testid="v3-suggest-task-start">{tt('suggestTaskStart')}</Button>
        </CardActions>
      )}
    </Card>
  )
}
