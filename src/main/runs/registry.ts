import {
  compareRuns,
  createRunState,
  formatChildCode,
  isImmediatePhase,
  isTerminalPhase,
  reduceRun,
  snapshotOf,
  type RunKind,
  type RunModel,
  type RunPhase,
  type RunOrigin,
  type RunSignal,
  type RunSnapshot,
  type RunState
} from '../../shared/runs'
import { runSignalFromDangerConfirmation, runSignalFromPiExit, runSignalFromUiRequest, runSignalFromUiResolved, signalsFromPiEvent } from './pi-events'
import type { SessionCodeStore } from './session-codes'

export interface RunContext extends RunOrigin {
  sessionId: string
  sessionPath?: string
  projectId?: string
  title?: string
  model?: RunModel
  kind?: RunKind
  code?: string
  runId?: string
  parentRunId?: string
  parentSessionId?: string
  parentTaskId?: string
  scopeId?: string
}

export interface RunChange {
  runs: RunSnapshot[]
  immediate: boolean
  removed?: string[]
}

export interface RunError {
  code: 'code-unavailable' | string
  message: string
  sessionId?: string
  runId?: string
}

export interface RunRegistryOptions {
  now?: () => number
  newRunId?: () => string
  codes?: SessionCodeStore
  onChange?: (change: RunChange) => void
  onError?: (error: RunError) => void
  finishedKeepMs?: number
  finishedKeepMax?: number
}

interface RunEntry {
  state: RunState
  endedAt?: number
}

const FINISHED_KEEP_MS = 10 * 60_000
const FINISHED_KEEP_MAX = 200
const RECENT_SESSIONS = 512
const RECENT_TASKS_PER_SESSION = 32

let globalRunSeq = 0

function openingPhase(signal: RunSignal, now: number): RunPhase {
  if (signal.type === 'queued') return { kind: 'queued', since: now, reason: signal.reason, ...(signal.at !== undefined ? { at: signal.at } : {}) }
  return { kind: 'running', since: now, activity: 'waiting-model' }
}

function isOpeningSignal(signal: RunSignal): boolean {
  return signal.type === 'agent-start' || signal.type === 'queued'
}

export class RunRegistry {
  private readonly runs = new Map<string, RunEntry>()
  private readonly active = new Map<string, string>()
  private readonly childCounts = new Map<string, number>()
  // Snapshot eviction must not make a replayed start look new. Keep IDs only.
  private readonly evicted = new Map<string, { generation: number; tasks: Map<string, string> }>()
  private readonly listeners = new Set<(change: RunChange) => void>()
  private disposed = false

  constructor(private readonly options: RunRegistryOptions = {}) {}

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  private nextRunId(): string {
    if (this.options.newRunId) return this.options.newRunId()
    globalRunSeq += 1
    return `run-${Date.now().toString(36)}-${globalRunSeq.toString(36)}`
  }

  private reportError(error: RunError): void {
    this.options.onError?.(error)
  }

  private resolveCode(ctx: RunContext): string | undefined {
    if (ctx.code) return ctx.code
    if (ctx.kind === 'subagent') {
      const parent = ctx.parentRunId ? this.runs.get(ctx.parentRunId) : undefined
      const scope = parent?.state.sessionId ?? ctx.parentSessionId ?? ctx.parentRunId
      if (!scope) return undefined
      const parentCode = parent?.state.code ?? (ctx.parentSessionId ? this.options.codes?.codeFor(ctx.parentSessionId) : undefined)
      if (!parentCode) return undefined
      const n = (this.childCounts.get(scope) ?? 0) + 1
      this.childCounts.set(scope, n)
      return formatChildCode(parentCode, n)
    }
    return this.options.codes?.codeFor(ctx.scopeId ?? ctx.sessionId)
  }

  private createEntry(ctx: RunContext, phase: RunPhase | undefined, now: number): RunEntry | null {
    const code = this.resolveCode(ctx)
    if (!code) {
      this.reportError({
        code: 'code-unavailable',
        message: '会话编号尚未分配，运行不会登记（请先调用 SessionCodeStore.assign）',
        sessionId: ctx.sessionId
      })
      return null
    }
    const runId = ctx.runId ?? this.nextRunId()
    const state = createRunState(
      {
        runId,
        runnerId: ctx.runnerId,
        generation: ctx.generation,
        taskId: ctx.taskId,
        code,
        kind: ctx.kind ?? 'session',
        sessionId: ctx.sessionId,
        ...(ctx.sessionPath ? { sessionPath: ctx.sessionPath } : {}),
        ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
        ...(ctx.parentRunId ? { parentRunId: ctx.parentRunId } : {}),
        ...(ctx.title ? { title: ctx.title } : {}),
        ...(ctx.model ? { model: ctx.model } : {}),
        ...(phase ? { phase } : {})
      },
      now
    )
    const entry: RunEntry = { state }
    this.runs.set(runId, entry)
    if (!isTerminalPhase(state.phase)) this.active.set(ctx.sessionId, runId)
    return entry
  }

  private ensureEntry(ctx: RunContext, phase: RunPhase | undefined, now: number): RunEntry | null {
    if (ctx.runId) {
      const explicit = this.runs.get(ctx.runId)
      if (explicit) return explicit
    }
    const activeId = this.active.get(ctx.sessionId)
    if (activeId) {
      const active = this.runs.get(activeId)
      if (active && !isTerminalPhase(active.state.phase)) return active
      this.active.delete(ctx.sessionId)
    }
    return this.createEntry(ctx, phase, now)
  }

  open(ctx: RunContext, phase?: RunPhase): RunSnapshot | null {
    if (this.disposed) return null
    const now = this.now()
    const runId = ctx.runId ?? this.nextRunId()
    const sameRun = ctx.runId ? this.runs.get(ctx.runId) : undefined
    if (sameRun && (!this.matchesOrigin(sameRun, ctx) || isTerminalPhase(sameRun.state.phase))) return null
    if (sameRun) {
      const metaChanged = this.applyMeta(sameRun, ctx, now)
      if (phase) {
        this.setPhase(sameRun, phase)
        return snapshotOf(sameRun.state)
      }
      if (metaChanged) {
        const snapshot = snapshotOf(sameRun.state)
        this.emit([snapshot], isImmediatePhase(sameRun.state.phase))
        return snapshot
      }
      return snapshotOf(sameRun.state)
    }
    if (this.retired(ctx)) return null
    const activeId = this.active.get(ctx.sessionId)
    if (activeId && activeId !== runId) {
      const active = this.runs.get(activeId)
      if (active && !isTerminalPhase(active.state.phase)) this.apply(active, { type: 'stopped', by: 'host' }, now)
    }
    const entry = this.createEntry({ ...ctx, runId }, phase, now)
    if (!entry) return null
    const snapshot = snapshotOf(entry.state)
    this.emit([snapshot], isImmediatePhase(entry.state.phase))
    return snapshot
  }

  observe(ctx: RunContext, signal: RunSignal): RunSnapshot | null {
    if (this.disposed) return null
    const now = this.now()
    let entry: RunEntry | undefined

    if (ctx.runId) {
      entry = this.runs.get(ctx.runId)
      if (!entry) return null
      if (isTerminalPhase(entry.state.phase)) return null
      if (!this.matchesOrigin(entry, ctx)) return null
    } else {
      const activeId = this.active.get(ctx.sessionId)
      const active = activeId ? this.runs.get(activeId) : undefined
      if (active && isTerminalPhase(active.state.phase)) {
        this.active.delete(ctx.sessionId)
        entry = undefined
      } else {
        entry = active
      }
      if (entry && !this.matchesOrigin(entry, ctx)) {
        if (signal.type !== 'agent-start' || !ctx.taskId || this.retired(ctx)) return null
        this.apply(entry, { type: 'stopped', by: 'host' }, now)
        entry = undefined
      }
      if (!entry) {
        if (!isOpeningSignal(signal) || this.retired(ctx)) return null
        entry = this.ensureEntry(ctx, openingPhase(signal, now), now) ?? undefined
        if (!entry) return null
      }
    }

    if (ctx.taskId && !entry.state.taskId) {
      if (signal.type !== 'agent-start' || this.retired(ctx)) return null
      entry.state = { ...entry.state, taskId: ctx.taskId, runnerId: ctx.runnerId ?? entry.state.runnerId }
    }
    if (ctx.generation !== undefined && entry.state.generation !== ctx.generation) {
      entry.state = { ...entry.state, generation: ctx.generation }
    }
    const metaChanged = this.applyMeta(entry, ctx, now)
    const changed = this.apply(entry, signal, now)
    if (changed) return changed
    if (metaChanged) {
      const snapshot = snapshotOf(entry.state)
      this.emit([snapshot], isImmediatePhase(entry.state.phase))
      return snapshot
    }
    return null
  }

  observePi(ctx: RunContext, evt: Record<string, unknown>): RunSnapshot[] {
    const out: RunSnapshot[] = []
    for (const signal of signalsFromPiEvent(evt, this.now())) {
      const snapshot = this.observe(ctx, signal)
      if (snapshot) out.push(snapshot)
    }
    return out
  }

  observeUiRequest(ctx: RunContext, req: Record<string, unknown>): RunSnapshot | null {
    const signal = runSignalFromUiRequest(req)
    return signal ? this.observe(ctx, signal) : null
  }

  observeUiResolved(ctx: RunContext, id: string): RunSnapshot | null {
    return this.observe(ctx, runSignalFromUiResolved(id))
  }

  observeDangerConfirmation(ctx: RunContext, request: { id: string; summary?: string }): RunSnapshot | null {
    return this.observe(ctx, runSignalFromDangerConfirmation(request))
  }

  observePiExit(ctx: RunContext, code?: number | null, signal?: string | null): RunSnapshot | null {
    return this.observe(ctx, runSignalFromPiExit(code, signal))
  }

  markLoopAbort(ctx: RunContext, detail?: string): RunSnapshot | null {
    return this.observe(ctx, { type: 'loop-abort', ...(detail ? { detail } : {}) })
  }

  stop(ctx: RunContext, by: 'user' | 'host' = 'user'): RunSnapshot | null {
    return this.observe(ctx, { type: 'stopped', by })
  }

  markSeen(runId: string): RunSnapshot | null {
    const entry = this.runs.get(runId)
    if (!entry) return null
    return this.apply(entry, { type: 'seen' }, this.now())
  }

  refreshResumable(sessionId: string, resumable: boolean): RunSnapshot | null {
    if (this.disposed) return null
    let latest: RunEntry | undefined
    for (const entry of this.runs.values()) if (entry.state.sessionId === sessionId) latest = entry
    const phase = latest?.state.phase
    if (!latest || phase?.kind !== 'stopped' || phase.reason !== 'interrupted' || (phase.resumable !== false) === resumable) return null
    latest.state = { ...latest.state, phase: { ...phase, resumable }, revision: latest.state.revision + 1 }
    const snapshot = snapshotOf(latest.state)
    this.emit([snapshot], false)
    return snapshot
  }

  runningStates(): RunState[] {
    return [...this.runs.values()]
      .map((entry) => entry.state)
      .filter((state) => !isTerminalPhase(state.phase))
  }

  list(): RunSnapshot[] {
    return [...this.runs.values()].map((entry) => snapshotOf(entry.state)).sort(compareRuns)
  }

  get(runId: string): RunSnapshot | undefined {
    const entry = this.runs.get(runId)
    return entry ? snapshotOf(entry.state) : undefined
  }

  parentRunIdFor(sessionId: string, taskId?: string): string | undefined {
    if (!taskId) return this.activeRunIdFor(sessionId)
    for (const { state } of this.runs.values()) {
      if (state.sessionId === sessionId && state.taskId === taskId) return state.runId
    }
    return this.evicted.get(sessionId)?.tasks.get(taskId)
  }

  activeRunIdFor(sessionId: string): string | undefined {
    const id = this.active.get(sessionId)
    if (!id) return undefined
    const entry = this.runs.get(id)
    return entry && !isTerminalPhase(entry.state.phase) ? id : undefined
  }

  size(): number {
    return this.runs.size
  }

  subscribe(listener: (change: RunChange) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  dispose(): void {
    this.disposed = true
    this.evicted.clear()
    this.listeners.clear()
  }

  private matchesOrigin({ state }: RunEntry, ctx: RunContext): boolean {
    return state.sessionId === ctx.sessionId &&
      (!ctx.runnerId || !state.runnerId || state.runnerId === ctx.runnerId) &&
      (ctx.generation === undefined || state.generation === undefined || ctx.generation === state.generation ||
        (!state.taskId && !ctx.taskId && ctx.generation > state.generation)) &&
      (!ctx.taskId || !state.taskId || ctx.taskId === state.taskId)
  }

  private rememberEvicted({ sessionId, taskId, generation, runId }: RunState): void {
    if (!taskId && generation === undefined) return
    const previous = this.evicted.get(sessionId)
    const tasks = previous?.tasks ?? new Map<string, string>()
    if (taskId) {
      tasks.set(taskId, runId)
      if (tasks.size > RECENT_TASKS_PER_SESSION) tasks.delete(tasks.keys().next().value!)
    }
    this.evicted.delete(sessionId)
    this.evicted.set(sessionId, { tasks, generation: Math.max(previous?.generation ?? 0, generation ?? 0) })
    if (this.evicted.size > RECENT_SESSIONS) this.evicted.delete(this.evicted.keys().next().value!)
  }

  private retired(ctx: RunContext): boolean {
    const previous = this.evicted.get(ctx.sessionId)
    if (ctx.taskId && previous?.tasks.has(ctx.taskId)) return true
    if (ctx.generation !== undefined && previous?.generation !== undefined && ctx.generation < previous.generation) return true
    for (const { state } of this.runs.values()) {
      if (state.sessionId !== ctx.sessionId) continue
      if (ctx.taskId && state.taskId === ctx.taskId) return true
      if (ctx.generation !== undefined && state.generation !== undefined && ctx.generation < state.generation) return true
    }
    return false
  }

  private applyMeta(entry: RunEntry, ctx: RunContext, now: number): boolean {
    let changed = false
    if (ctx.title && ctx.title !== entry.state.title) {
      applySignalToEntry(entry, { type: 'title', title: ctx.title }, now)
      changed = true
    }
    const previous = entry.state.model
    if (ctx.model && ctx.model !== previous && (
      !previous || ctx.model.id !== previous.id || ctx.model.provider !== previous.provider ||
      ctx.model.label !== previous.label || ctx.model.thinking !== previous.thinking
    )) {
      applySignalToEntry(entry, { type: 'model', model: ctx.model }, now)
      changed = true
    }
    return changed
  }

  private setPhase(entry: RunEntry, phase: RunPhase): void {
    entry.state = { ...entry.state, phase, revision: entry.state.revision + 1 }
    this.emit([snapshotOf(entry.state)], isImmediatePhase(phase))
  }

  private apply(entry: RunEntry, signal: RunSignal, now: number): RunSnapshot | null {
    const before = entry.state
    const next = reduceRun(before, signal, now)
    if (next === before) return null
    entry.state = next
    const immediate = isImmediatePhase(next.phase)
    const becameTerminal = isTerminalPhase(next.phase) && !isTerminalPhase(before.phase)
    if (becameTerminal) this.finish(entry, now)
    this.emit([snapshotOf(next)], immediate)
    if (becameTerminal) this.pruneFinished(now)
    return snapshotOf(next)
  }

  private pruneFinished(now: number): void {
    const keepMs = this.options.finishedKeepMs ?? FINISHED_KEEP_MS
    const keepMax = this.options.finishedKeepMax ?? FINISHED_KEEP_MAX
    const finished = [...this.runs.values()]
      .filter((entry) => entry.endedAt !== undefined)
      .sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
    const removed: string[] = []
    for (const entry of finished) {
      const kept = finished.length - removed.length
      const evictable = now - (entry.endedAt ?? now) >= keepMs || kept > keepMax
      if (!evictable) continue
      this.rememberEvicted(entry.state)
      this.runs.delete(entry.state.runId)
      removed.push(entry.state.runId)
    }
    if (removed.length) this.emit([], false, removed)
  }

  private finish(entry: RunEntry, now: number): void {
    if (entry.endedAt !== undefined) return
    entry.endedAt = now
    this.active.delete(entry.state.sessionId)
  }

  private emit(snapshots: RunSnapshot[], immediate: boolean, removed: string[] = []): void {
    if (snapshots.length === 0 && removed.length === 0) return
    const change: RunChange = { runs: snapshots, immediate, ...(removed.length ? { removed } : {}) }
    this.options.onChange?.(change)
    for (const listener of [...this.listeners]) listener(change)
  }
}

function applySignalToEntry(entry: RunEntry, signal: RunSignal, now: number): void {
  const next = reduceRun(entry.state, signal, now)
  if (next !== entry.state) entry.state = next
}
