import { pick } from '../shared/ui-lang'
import type { AgentController } from './agent'
import type { RunnerStatus, RuntimeEnvelope, SessionScope, SessionSelection } from '../shared/ipc'
import type { UiAnswerResult } from './ui-requests'
import type { McpNativeBootWitness } from './mcp/app-native-witness'
import type { McpServerStatus } from '../shared/mcp'
import type { RunnerMcpSyncOptions } from './mcp/runner-connections'
import { executionBusy, runEnvelope, runStatus } from '../core/run-state'
import { RuntimeRef } from '../shared/runs'
import { freemem } from 'node:os'
import { existsSync } from 'node:fs'
import { canReclaimIdle, idleReclaimAfterMs, IDLE_RECLAIM_AFTER_MS, IDLE_RECLAIM_SCAN_MS, IDLE_SUMMARY_HOLD_MS } from './runner-reclaim'
import {
  admissionClaimedBy,
  guardSameCwdExecute,
  sameCwdAdmissionError,
  sameCwdBusyError,
  type ExecuteAdmissionClaim,
  type ExecuteAdmissionPort,
  type ExecuteGuardResult
} from './session-send-guard'
import { workspacePathsOverlap } from './workspace-mutation'
import { normalizeLayoutPath as canonicalCwd } from '../shared/session-path'

export const RUNNER_LIMIT = 5
// 并发运行仍允许最多 RUNNER_LIMIT 个；但跨目录切会话时最多保留 1 个后台空闲热备，避免养出一堆常驻 pi 进程
export const IDLE_RUNNER_KEEP_LIMIT = 1

let lastGeneration = 0
function nextGeneration(): number {
  lastGeneration += 1
  return lastGeneration
}

function agentAlive(agent: AgentController): boolean {
  const state = agent.getConn().state
  return state !== 'exited' && state !== 'error'
}

function readNativeWitness(agent: AgentController): McpNativeBootWitness | null {
  const maybe = (agent as AgentController & { nativeBootWitness?: () => McpNativeBootWitness | null }).nativeBootWitness
  if (typeof maybe !== 'function') return null
  try {
    return maybe.call(agent) ?? null
  } catch {
    return null
  }
}

function readLegacyMcpServices(agent: AgentController): Array<{ serverId: string; status: McpServerStatus }> | null {
  const maybe = (agent as AgentController & {
    getLegacyMcpHolderSnapshot?: () => { services?: unknown }
  }).getLegacyMcpHolderSnapshot
  if (typeof maybe !== 'function') return null
  try {
    const snapshot = maybe.call(agent)
    if (!snapshot || !Array.isArray(snapshot.services)) return null
    return snapshot.services.filter(
      (entry): entry is { serverId: string; status: McpServerStatus } =>
        Boolean(entry && typeof (entry as { serverId?: unknown }).serverId === 'string')
    )
  } catch {
    return null
  }
}

interface StoppingRunner {
  id: string
  cwd: string
  sessionId?: string
  sessionFile?: string
  done: Promise<void>
  error?: Error
  finish: () => void
}

const STOP_WAIT_MS = 20_000

interface Runner {
  id: string
  agent: AgentController
  cwd: string
  projectId?: string
  generation: number
  createdAt: number
  lastActiveAt: number
  hidden?: boolean
}

export interface McpHolderSnapshot {
  runnerId: string
  generation: number
  projectId: string | null
  cwd: string
  processRunning: boolean
  conn: 'starting' | 'ready' | 'exited' | 'error'
  busy: boolean
  nativeWitness: McpNativeBootWitness | null
  legacyMcpServices: Array<{ serverId: string; status: McpServerStatus }> | null
}

export interface SelectTarget {
  sessionFile?: string
  sessionId?: string
  projectId?: string
  scope?: SessionScope
  activate?: boolean
  preview?: boolean
  hidden?: boolean
  cwd: string
}

export interface SelectResult {
  ok: boolean
  id?: string
  runId?: string
  sessionId?: string
  generation?: number
  via?: 'hit' | 'reuse' | 'new'
  deferred?: boolean
  deferredReason?: 'stopping' | 'limit' | 'pending-work' | 'preview'
  selection?: SessionSelection
  error?: string
}

export interface RefreshOutcome {
  restarted: string[]
  deferred: string[]
  failed: Array<{ id: string; error: string }>
}

const STALE_REFRESH_ATTEMPTS = 3

export class RunnerRegistry {
  private staleRefresh = new Map<string, { generation: number; attempts: number }>()
  private staleFlushing = false
  private runners = new Map<string, Runner>()
  private stopping = new Set<StoppingRunner>()
  private activeId: string | null = null
  private seq = 0
  private selectTail: Promise<void> = Promise.resolve()
  private restartOperations = new Map<string, Promise<SelectResult>>()
  private reclaimOperation?: Promise<string | null>
  private reclaimTimer?: ReturnType<typeof setInterval>
  private disposed = false
  private admissionCounter = 0
  private admissions = new Map<string, ExecuteAdmissionClaim>()
  private launchSignatures = new WeakMap<AgentController, string>()
  private mutating = new Map<string, number>()
  private selectSeq = 0
  private runningSelectSeq: number | undefined
  private activationFloor = 0

  private spawnAgent(id: string, cwd: string, generation: number): AgentController {
    const signature = this.opts.launchSignature?.()
    const agent = this.opts.createAgent(id, cwd, generation)
    if (signature !== undefined) this.launchSignatures.set(agent, signature)
    return agent
  }

  private launchedWithStaleResources(agent: AgentController): boolean {
    const current = this.opts.launchSignature?.()
    return current !== undefined && this.launchSignatures.get(agent) !== current
  }

  private admissionKey(runner: Runner): string {
    return `${canonicalCwd(runner.cwd)}#${runner.id}`
  }

  blocksConcurrentRun(_cwd: string, _exceptRunId?: string): boolean {
    return false
  }

  private pruneAdmissions(): void {
    for (const [key, claim] of this.admissions) {
      const runner = this.runners.get(claim.runId)
      if (!runner || runner.generation !== claim.generation || this.admissionKey(runner) !== key) {
        this.admissions.delete(key)
      }
    }
  }

  admitExecute(id: string): { ok: true; token: number } | { ok: false; error: string } {
    const runner = this.runners.get(id)
    if (!runner) return { ok: false, error: pick('运行实例不存在', 'Runtime not found') }
    this.pruneAdmissions()
    const key = this.admissionKey(runner)
    const existing = this.admissions.get(key)
    if (existing) {
      if (admissionClaimedBy(existing, id, runner.generation)) return { ok: true, token: existing.token }
      return { ok: false, error: sameCwdAdmissionError() }
    }
    if (this.blocksConcurrentRun(runner.cwd, id)) return { ok: false, error: sameCwdBusyError() }
    const token = ++this.admissionCounter
    this.admissions.set(key, { token, runId: id, generation: runner.generation, cwd: runner.cwd })
    return { ok: true, token }
  }

  confirmExecute(id: string, token: number): boolean {
    const runner = this.runners.get(id)
    if (!runner) return false
    this.pruneAdmissions()
    const claim = this.admissions.get(this.admissionKey(runner))
    if (claim) return claim.token === token && admissionClaimedBy(claim, id, runner.generation)
    return this.busy(runner) && !this.blocksConcurrentRun(runner.cwd, id)
  }

  releaseExecute(id: string, token: number): void {
    for (const [key, claim] of this.admissions) {
      if (claim.token === token && claim.runId === id) {
        this.admissions.delete(key)
        return
      }
    }
  }

  executionPort(id: string): ExecuteAdmissionPort {
    return {
      claim: () => this.admitExecute(id),
      confirm: (token) => this.confirmExecute(id, token),
      release: (token) => this.releaseExecute(id, token)
    }
  }

  resolveExpectedRunner(expected: { sessionId?: string; runId?: string; generation?: number } | null | undefined): string | null {
    if (!expected) return null
    let runner = expected.runId ? this.runners.get(expected.runId) : undefined
    if (!runner && expected.sessionId && !expected.sessionId.startsWith('pending:')) {
      runner = this.findBySessionId(expected.sessionId)
    }
    if (!runner && expected.sessionId?.startsWith('pending:')) {
      runner = this.runners.get(expected.sessionId.slice('pending:'.length))
    }
    if (!runner) return null
    if (!RuntimeRef.matches({ generation: runner.generation }, { generation: expected.generation }, 'expected')) return null
    return runner.id
  }

  constructor(
    private opts: {
      limit?: number
      now?: () => number
      freeMemory?: () => number
      isSessionVisible?: (state: ReturnType<AgentController['getState']>) => boolean
      /** 分屏里另一格的会话要留着自己的实例，不能被同目录的会话借走 */
      staysOnScreen?: (state: ReturnType<AgentController['getState']>, target: SelectTarget, active: boolean) => boolean
      isParentProtected?: (sessionId: string | undefined, runId: string) => boolean
      // 人不在电脑前、也没连着手机：电脑可能很快睡眠，要赶在那之前备好摘要
      isUserAway?: () => boolean
      hasRunningSubagents?: (sessionId: string) => boolean
      onReclaimed?: (entry: { id: string; sessionId?: string; idleMs: number; remaining: number }) => void
      createAgent: (id: string, cwd: string, generation?: number) => AgentController
      launchSignature?: () => string
      prepareNewSession?: (agent: AgentController) => Promise<{ ok: boolean; error?: string }>
      afterReload?: (agent: AgentController, before: { unsaved: boolean; model?: { provider: string; id: string }; thinkingLevel?: string }) => Promise<void>
      onChanged?: () => void
      onSwitchRolledBack?: (id: string) => void
      onRefreshed?: (id: string) => void
      onRefreshFailed?: (id: string, error: string) => void
      isolationOf?: (cwd: string) => { state: 'waiting' | 'ready'; branch: string } | undefined
      stopWaitMs?: number
    }
  ) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  // 复用闲置实例时代次先于会话切换更新；切换完成前宿主读到的仍是旧会话，不应作为新代次的快照发布。
  private readonly switching = new Set<string>()

  isSwitching(id: string): boolean {
    return this.switching.has(id)
  }

  noteActivity(id: string): void {
    const runner = this.runners.get(id)
    if (runner) runner.lastActiveAt = this.now()
  }

  noteVisibleActivity(): void {
    for (const runner of this.runners.values()) {
      if (this.opts.isSessionVisible?.(runner.agent.getState()) ?? true) this.noteActivity(runner.id)
    }
  }

  private activateRunner(id: string, latest = false): void {
    if (!latest && this.runningSelectSeq !== undefined && this.runningSelectSeq < this.activationFloor) return
    if (this.activeId && this.activeId !== id) this.noteActivity(this.activeId)
    this.activeId = id
  }

  startIdleReclaim(): void {
    if (this.disposed || this.reclaimTimer) return
    this.reclaimTimer = setInterval(() => {
      void this.refreshStale().catch((error) => console.error('[runner-refresh]', error))
      void this.reclaimIdle().catch((error) => console.error('[runner-reclaim]', error))
      this.prepareWhileAway()
    }, IDLE_RECLAIM_SCAN_MS)
    this.reclaimTimer.unref?.()
  }

  // 人离开时可能有别的程序在接连发消息：连着两次扫描都空闲才备，免得每轮都备一次
  private awayIdle = new Set<string>()

  prepareWhileAway(): void {
    const idle = this.opts.isUserAway?.() === true
      ? [...this.runners.values()].filter((runner) => this.awaitingIdleSummary(runner) && !this.busy(runner))
      : []
    for (const runner of idle) if (this.awayIdle.has(runner.id)) void runner.agent.prepareIdleCompaction()
    this.awayIdle = new Set(idle.map((runner) => runner.id))
  }

  private awaitingIdleSummary(runner: Runner): boolean {
    return runner.agent.idleCompactionPending?.() === true
  }

  hasPendingIdleSummary(): boolean {
    return [...this.runners.values()].some((runner) => this.awaitingIdleSummary(runner))
  }

  reclaimIdle(): Promise<string | null> {
    if (this.reclaimOperation) return this.reclaimOperation
    const operation = this.serialize(async () => {
      if (this.disposed) return null
      const now = this.now()
      const afterMs = idleReclaimAfterMs((this.opts.freeMemory ?? freemem)())
      for (const runner of [...this.runners.values()].sort((a, b) => a.lastActiveAt - b.lastActiveAt)) {
        const state = runner.agent.getState()
        const queue = runner.agent.queueSnapshot()
        const facts = {
          active: runner.id === this.activeId,
          hidden: runner.hidden === true,
          busy: this.busy(runner) || this.awaitingTerminal(runner) || this.operationInFlight(runner),
          busyCwd: this.hasBusyCwd(runner.cwd, runner.id),
          ready: runner.agent.getConn().state === 'ready',
          dead: !agentAlive(runner.agent),
          saved: !!state?.sessionFile,
          queued: queue.steering.length > 0 || queue.followUp.length > 0,
          visible: this.opts.isSessionVisible?.(state) ?? true,
          parentProtected: this.opts.isParentProtected?.(state?.sessionId, runner.id) ?? false,
          restarting: this.restartOperations.has(runner.id),
          lastActiveAt: runner.lastActiveAt
        }
        if (facts.active || facts.busy || facts.busyCwd || facts.queued || facts.visible || facts.parentProtected || facts.restarting || (!facts.ready && !facts.dead)) {
          runner.lastActiveAt = now
        }
        if (!canReclaimIdle(facts, now, afterMs)) continue
        const idleMs = now - runner.lastActiveAt
        if (this.awaitingIdleSummary(runner)) {
          if (afterMs < IDLE_RECLAIM_AFTER_MS || idleMs >= IDLE_SUMMARY_HOLD_MS) void runner.agent.prepareIdleCompaction()
          continue
        }
        if (await this.stopOne(runner.id, false, true)) {
          this.opts.onReclaimed?.({ id: runner.id, sessionId: state?.sessionId, idleMs, remaining: this.size })
          return runner.id
        }
      }
      return null
    })
    this.reclaimOperation = operation
    void operation.finally(() => {
      if (this.reclaimOperation === operation) this.reclaimOperation = undefined
    }).catch(() => undefined)
    return operation
  }

  async reclaimAllIdle(): Promise<string[]> {
    const reclaimed: string[] = []
    for (let i = 0; i < this.limit; i += 1) {
      const id = await this.reclaimIdle()
      if (!id) break
      reclaimed.push(id)
    }
    return reclaimed
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.selectTail.then(work, work)
    this.selectTail = next.then(() => undefined, () => undefined)
    return next
  }

  get limit(): number {
    return this.opts.limit ?? RUNNER_LIMIT
  }

  get activeRunnerId(): string | null {
    return this.activeId
  }

  active(): AgentController | null {
    if (!this.activeId) return null
    return this.runners.get(this.activeId)?.agent ?? null
  }

  activeRunner(): { id: string; cwd: string } | null {
    if (!this.activeId) return null
    const r = this.runners.get(this.activeId)
    return r ? { id: r.id, cwd: r.cwd } : null
  }

  extendHostUi(id: string, extraMs?: unknown): { ok: boolean; timeout?: number; deadline?: number; error?: string } {
    for (const runner of this.runners.values()) {
      const result = runner.agent.extendHostUi(id, extraMs)
      if (result.ok) return result
    }
    return { ok: false, error: 'question_not_pending' }
  }

  respondUi(res: Parameters<AgentController['respondUi']>[0]): void {
    void this.respondUiResult(res).catch(() => undefined)
  }

  async respondUiResult(res: Parameters<AgentController['respondUi']>[0], by?: 'desktop' | 'remote'): Promise<UiAnswerResult | undefined> {
    for (const runner of this.runners.values()) {
      if (runner.agent.pendingUiRequests().some((item) => item.id === res.id)) return await runner.agent.respondUiResult(res, by ?? 'desktop')
    }
    return { ok: false, code: 'not_pending' }
  }

  startHostUiTimer(id: string): { ok: boolean; timeout?: number; deadline?: number; error?: string } {
    for (const runner of this.runners.values()) {
      const result = runner.agent.startHostUiTimer(id)
      if (result.ok) return result
    }
    return { ok: false, error: 'question_not_pending' }
  }

  agentOf(id: string): AgentController | null {
    return this.runners.get(id)?.agent ?? null
  }

  agents(): AgentController[] {
    return [...this.runners.values()].map((runner) => runner.agent)
  }

  async reloadMcpServers(options?: RunnerMcpSyncOptions): Promise<void> {
    await Promise.all([...this.runners.values()].map((runner) => runner.agent.reloadMcpServers(options)))
  }

  agentForSession(sessionId: string): AgentController | null {
    return this.findBySessionId(sessionId)?.agent ?? null
  }

  runtimeOf(id: string): RuntimeEnvelope | null {
    const runner = this.runners.get(id)
    if (!runner) return null
    return runEnvelope(runner, runner.agent.getState())
  }

  hasExecutionAdmission(cwd: string): boolean {
    this.pruneAdmissions()
    const key = canonicalCwd(cwd)
    return [...this.admissions.values()].some((claim) => canonicalCwd(claim.cwd) === key)
  }

  private busy(runner: Runner): boolean {
    return executionBusy(
      runner.agent.getState(),
      () => runner.agent.hasRunningBash(),
      () => runner.agent.getPendingUiCount()
    )
  }

  private awaitingTerminal(runner: Runner): boolean {
    return runner.agent.hasPendingTerminalWork?.() ?? false
  }

  private awaitingSubagents(runner: Runner): boolean {
    const sessionId = runner.agent.getState()?.sessionId
    return !!sessionId && (this.opts.hasRunningSubagents?.(sessionId) ?? false)
  }

  private findBySessionFile(sessionFile: string): Runner | undefined {
    const key = canonicalCwd(sessionFile)
    for (const r of this.runners.values()) {
      const file = r.agent.getState()?.sessionFile
      if (file && canonicalCwd(file) === key) return r
    }
    return undefined
  }

  private findStoppingBySessionFile(sessionFile: string): StoppingRunner | undefined {
    const key = canonicalCwd(sessionFile)
    for (const entry of this.stopping) {
      if (entry.sessionFile && canonicalCwd(entry.sessionFile) === key) return entry
    }
    return undefined
  }

  private beginStop(runner: Runner): StoppingRunner {
    const state = runner.agent.getState()
    let finish: () => void = () => undefined
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    const entry: StoppingRunner = {
      id: runner.id,
      cwd: runner.cwd,
      sessionId: state?.sessionId,
      sessionFile: state?.sessionFile,
      done,
      finish
    }
    this.stopping.add(entry)
    return entry
  }

  private async runStop(runner: Runner, entry: StoppingRunner, automatic = false): Promise<void> {
    try {
      await runner.agent.stop({ keepDescendants: automatic })
    } catch (error) {
      entry.error = error instanceof Error ? error : new Error(String(error))
      console.warn('[runners] stop failed', entry.id, entry.error)
    } finally {
      this.stopping.delete(entry)
      entry.finish()
    }
  }

  private stoppingFor(target: SelectTarget): StoppingRunner[] {
    const file = target.sessionFile ? canonicalCwd(target.sessionFile) : undefined
    return [...this.stopping].filter(
      (entry) =>
        (!!target.sessionId && entry.sessionId === target.sessionId) ||
        (!!file && !!entry.sessionFile && canonicalCwd(entry.sessionFile) === file)
    )
  }

  private async waitForStopping(target: SelectTarget): Promise<boolean> {
    const deadline = Date.now() + (this.opts.stopWaitMs ?? STOP_WAIT_MS)
    for (;;) {
      const pending = this.stoppingFor(target)
      if (pending.length === 0) return true
      const remaining = deadline - Date.now()
      if (remaining <= 0) return false
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), remaining)
      })
      try {
        const settled = await Promise.race([Promise.all(pending.map((entry) => entry.done)).then(() => true as const), timeout])
        if (!settled) return false
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
  }

  private findBySessionId(sessionId: string): Runner | undefined {
    for (const r of this.runners.values()) {
      if (r.agent.getState()?.sessionId === sessionId) return r
    }
    return undefined
  }

  private result(runner: Runner, via: SelectResult['via']): SelectResult {
    return {
      ok: true,
      id: runner.id,
      runId: runner.id,
      sessionId: runner.agent.getState()?.sessionId,
      generation: runner.generation,
      via
    }
  }

  async select(target: SelectTarget): Promise<SelectResult> {
    const seq = ++this.selectSeq
    const fast = this.selectReadyHit(target, seq)
    if (fast) return fast
    return this.serialize(async () => {
      this.runningSelectSeq = seq
      try {
        return await this.selectNow(target)
      } finally {
        this.runningSelectSeq = undefined
      }
    })
  }

  private selectReadyHit(target: SelectTarget, seq: number): SelectResult | null {
    if (this.disposed || (!target.sessionId && !target.sessionFile)) return null
    if (this.stoppingFor(target).length > 0) return null
    const hit = (target.sessionId && this.findBySessionId(target.sessionId)) ||
      (target.sessionFile ? this.findBySessionFile(target.sessionFile) : undefined)
    if (!hit || this.mutating.has(hit.id) || hit.agent.getConn().state !== 'ready') return null
    hit.lastActiveAt = this.now()
    if (target.activate !== false) {
      this.activationFloor = seq
      this.activateRunner(hit.id, true)
    }
    this.opts.onChanged?.()
    return this.result(hit, 'hit')
  }

  private async mutatingRunner<T>(id: string, work: () => Promise<T>): Promise<T> {
    this.mutating.set(id, (this.mutating.get(id) ?? 0) + 1)
    try {
      return await work()
    } finally {
      const left = (this.mutating.get(id) ?? 1) - 1
      if (left > 0) this.mutating.set(id, left)
      else this.mutating.delete(id)
    }
  }

  private hasAdmission(runnerId: string): boolean {
    this.pruneAdmissions()
    return [...this.admissions.values()].some((claim) => claim.runId === runnerId)
  }

  // 已点发送、还没交给 pi（在等本地模型加载、存代码快照），或正在压缩、分叉、回退：看状态还是空闲
  private operationInFlight(runner: Runner): boolean {
    return this.hasAdmission(runner.id) || (runner.agent.hasSessionOperationInFlight?.() ?? false)
  }

  private relaunch(idle: Runner, target: SelectTarget): Promise<SelectResult> {
    return this.mutatingRunner(idle.id, () => this.relaunchNow(idle, target))
  }

  private async bootAgentSession(
    agent: AgentController,
    sessionFile: string | undefined,
    opts: { createNew?: boolean; prepareNew?: boolean; queueFollows?: boolean; startError: string; switchError: string; prepareError?: string }
  ): Promise<string | undefined> {
    try {
      const started = await agent.start(sessionFile ? { sessionFile, ...(opts.queueFollows ? { queueFollows: true } : {}) } : undefined)
      if (!started.ok) return started.error ?? opts.startError
      const alreadyOpened = !!sessionFile && !!started.openedSessionFile &&
        canonicalCwd(started.openedSessionFile) === canonicalCwd(sessionFile)
      if (!alreadyOpened) {
        if (sessionFile) {
          const switched = await agent.switchSession(sessionFile)
          if (!switched.ok) return switched.error ?? opts.switchError
        } else if (opts.createNew) {
          const created = await agent.newSession()
          if (!created.ok) return created.error ?? opts.switchError
        }
      }
      if (!sessionFile && opts.prepareNew && this.opts.prepareNewSession) {
        const prepared = await this.opts.prepareNewSession(agent)
        if (!prepared.ok) return prepared.error ?? opts.prepareError ?? opts.switchError
      }
      return undefined
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  private async relaunchNow(idle: Runner, target: SelectTarget): Promise<SelectResult> {
    const previous = idle.agent
    const generation = nextGeneration()
    const replacement = this.spawnAgent(idle.id, target.cwd, generation)
    replacement.setRunnerGeneration(generation)
    let failure = await this.bootAgentSession(replacement, target.sessionFile, {
      createNew: true,
      prepareNew: true,
      queueFollows: true,
      startError: pick('替代运行实例启动失败', 'Replacement runtime failed to start'),
      switchError: pick('替代运行实例准备会话失败', 'Replacement runtime failed to prepare the session')
    })
    if (failure === undefined && (this.disposed || this.runners.get(idle.id) !== idle || idle.agent !== previous)) {
      failure = pick('运行实例在替换过程中被停止', 'Runtime was stopped during replacement')
    }
    if (failure !== undefined) {
      await replacement.stop({ keepDescendants: true }).catch(() => undefined)
      return { ok: false, error: failure }
    }
    // 启动替代进程的几秒里，原会话可能又收到消息跑了起来：不能把它关掉
    if (agentAlive(previous) && (this.runnerHasPendingWork(idle) || this.operationInFlight(idle))) {
      await replacement.stop({ keepDescendants: true }).catch(() => undefined)
      return { ok: false, deferred: true, deferredReason: 'pending-work', error: pick('原会话又开始工作，没有占用它的运行实例', 'The previous session started working again; its runtime was left alone') }
    }

    idle.agent = replacement!
    idle.cwd = target.cwd
    idle.generation = generation
    idle.projectId = target.projectId
    idle.lastActiveAt = this.now()
    if (target.activate !== false) this.activateRunner(idle.id)
    // 换上之前它的推送不会转给界面，存盘的排队消息这时才能退回输入框
    void replacement.reclaimSavedQueue?.().catch(() => undefined)
    try {
      await previous.stop({ keepDescendants: true })
    } catch {
    }
    // 崩溃的那个关闭时会把退回过的排队消息又存一遍，按新进程的队列重写
    await replacement.flushQueue?.().catch(() => undefined)
    this.opts.onChanged?.()
    return this.result(idle, 'reuse')
  }

  private async selectNow(target: SelectTarget): Promise<SelectResult> {
    if (this.stoppingFor(target).length > 0) {
      if (target.preview) return { ok: true, deferred: true, deferredReason: 'stopping', sessionId: target.sessionId }
      if (!(await this.waitForStopping(target))) {
        return { ok: false, error: pick('这条会话的运行实例仍在停止中，请稍后再试', 'This session’s runtime is still stopping; try again shortly') }
      }
    }

    if (target.sessionId || target.sessionFile) {
      const hit = (target.sessionId && this.findBySessionId(target.sessionId)) ||
        (target.sessionFile ? this.findBySessionFile(target.sessionFile) : undefined)
      if (hit && !agentAlive(hit.agent) && !this.busy(hit) && !this.hasAdmission(hit.id)) {
        const sessionFile = target.sessionFile ?? hit.agent.getState()?.sessionFile
        if (sessionFile) return this.relaunch(hit, { ...target, cwd: hit.cwd, sessionFile })
      }
      if (hit) {
        hit.lastActiveAt = this.now()
        if (target.activate !== false) this.activateRunner(hit.id)
        this.opts.onChanged?.()
        return this.result(hit, 'hit')
      }
    }

    this.pruneAdmissions()
    const idleCandidates = [...this.runners.values()]
      .filter(
        (runner) =>
          !target.hidden &&
          !runner.hidden &&
          !this.runnerHasPendingWork(runner) &&
          !this.operationInFlight(runner) &&
          !this.restartOperations.has(runner.id) &&
          !(this.opts.isParentProtected?.(runner.agent.getState()?.sessionId, runner.id) ?? false) &&
          (target.activate !== false || runner.id !== this.activeId)
      )
      .sort((a, b) => a.lastActiveAt - b.lastActiveAt)

    // 纯浏览历史未命中存活实例时只读预览，不为了“瞄一眼”新启或切走 pi 进程；真正交互时再激活
    if (target.preview) {
      if (this.runners.size >= this.limit && idleCandidates.length === 0) {
        return { ok: true, deferred: true, deferredReason: 'limit', sessionId: target.sessionId }
      }
      return { ok: true, deferred: true, deferredReason: 'preview', sessionId: target.sessionId }
    }

    const reusable = idleCandidates.filter((runner) => !(this.opts.staysOnScreen?.(runner.agent.getState(), target, runner.id === this.activeId) ?? false))
    // 换去别的会话后就备不了原会话的摘要了，没到上限时宁可新开
    const spare = reusable.filter((runner) => !this.awaitingIdleSummary(runner))
    const reusableBackgroundIdle = spare.find(
      (runner) => runner.id !== this.activeId && !(this.opts.isSessionVisible?.(runner.agent.getState()) ?? false)
    )
    const sameProject = (runner: Runner): boolean => canonicalCwd(runner.cwd) === canonicalCwd(target.cwd)
    const idle = spare.find(sameProject) ??
      (this.runners.size >= this.limit
        ? spare[0] ?? reusable.find(sameProject) ?? reusable[0] ?? idleCandidates[0]
        : this.runners.size >= Math.min(this.limit, IDLE_RUNNER_KEEP_LIMIT + 1)
          ? reusableBackgroundIdle
          : undefined)

    if (idle) {
      if (canonicalCwd(idle.cwd) !== canonicalCwd(target.cwd) || !agentAlive(idle.agent) || this.launchedWithStaleResources(idle.agent)) {
        const relaunched = await this.relaunch(idle, target)
        return relaunched.deferred ? this.selectNow(target) : relaunched
      }
      return this.mutatingRunner(idle.id, () => this.reuseIdle(idle, target))
    }

    return this.spawnRunner(target)
  }

  private async reuseIdle(idle: Runner, target: SelectTarget): Promise<SelectResult> {
    this.switching.add(idle.id)
    try {
      const oldProjectId = idle.projectId
      const oldSessionFile = idle.agent.getState()?.sessionFile
      const oldQueue = idle.agent.queueSnapshot?.() ?? { steering: [], followUp: [] }
      idle.generation = nextGeneration()
      idle.agent.setRunnerGeneration(idle.generation)
      idle.projectId = target.projectId
      this.opts.onChanged?.()

      let res: { ok: boolean; error?: string }
      try {
        res = target.sessionFile
          ? await idle.agent.switchSession(target.sessionFile)
          : await idle.agent.newSession()
        if (res.ok && !target.sessionFile && this.opts.prepareNewSession) res = await this.opts.prepareNewSession(idle.agent)
      } catch (error) {
        res = { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
      if (this.disposed || this.runners.get(idle.id) !== idle) {
        return { ok: false, error: pick('运行实例在切换会话过程中被停止', 'Runtime was stopped while switching sessions') }
      }
      if (!res.ok) {
        const currentFile = idle.agent.getState()?.sessionFile
        const stillOld = !!oldSessionFile && currentFile === oldSessionFile
        let restored = stillOld
        if (!stillOld && oldSessionFile) {
          try {
            restored = (await idle.agent.switchSession(oldSessionFile)).ok
          } catch (error) {
            console.warn('[runners] 回滚到原会话失败，请重新选择会话', error)
          }
        }
        if (restored && (oldQueue.steering.length || oldQueue.followUp.length) && typeof idle.agent.restoreQueueSnapshot === 'function') {
          try {
            const queued = await idle.agent.restoreQueueSnapshot(oldQueue)
            if (!queued.ok) res.error = queued.error ?? pick('未能恢复原会话的排队消息', 'Could not restore the original session queue')
          } catch (error) {
            res.error = error instanceof Error ? error.message : String(error)
          }
        }
        idle.projectId = oldProjectId
        if (!restored) {
          this.switching.delete(idle.id)
          await this.stopOne(idle.id, true)
          return { ok: false, error: pick('新会话没有准备好，原来的会话也没能恢复，已经停止这个运行实例；请重新选择会话', 'The new session was not ready and the previous session could not be restored; this runtime was stopped. Select a session again') }
        }
        this.switching.delete(idle.id)
        this.opts.onSwitchRolledBack?.(idle.id)
        this.opts.onChanged?.()
        return { ok: false, error: res.error }
      }
      idle.cwd = target.cwd
      idle.lastActiveAt = this.now()
      if (target.activate !== false) this.activateRunner(idle.id)
      this.switching.delete(idle.id)
      this.opts.onChanged?.()
      return this.result(idle, 'reuse')
    } finally {
      this.switching.delete(idle.id)
    }
  }

  private async spawnRunner(target: SelectTarget): Promise<SelectResult> {
    if (this.runners.size >= this.limit) {
      if (target.preview) return { ok: true, deferred: true, deferredReason: 'limit', sessionId: target.sessionId }
      return {
        ok: false,
        error:
          pick(
            `同时运行的会话已达上限（${this.limit} 个）。先等其中一个跑完，或停止它，再试 —— 不会为了腾位置停掉正在跑的会话。`,
            `Concurrent session limit reached (${this.limit}). Wait for one to finish or stop it; running sessions are never stopped to make room.`
          )
      }
    }

    if (this.disposed) return { ok: false, error: pick('运行实例正在重启，请稍后再打开这个会话', 'Runtime is restarting; try opening this session again shortly') }
    const id = `r${++this.seq}`
    const generation = nextGeneration()
    const agent = this.spawnAgent(id, target.cwd, generation)
    const runner: Runner = {
      id,
      agent,
      cwd: target.cwd,
      projectId: target.projectId,
      generation,
      createdAt: this.now(),
      hidden: target.hidden,
      lastActiveAt: this.now()
    }
    const previousActive = this.activeId
    this.runners.set(id, runner)
    if (target.activate !== false) this.activateRunner(id)
    return this.mutatingRunner(id, () => this.startNewRunner(id, runner, target, previousActive))
  }

  private async startNewRunner(id: string, runner: Runner, target: SelectTarget, previousActive: string | null): Promise<SelectResult> {
    const agent = runner.agent
    let failure = await this.bootAgentSession(agent, target.sessionFile, {
      prepareNew: true,
      startError: pick('实例启动失败', 'Runtime failed to start'),
      switchError: pick('切换会话失败', 'Failed to switch session'),
      prepareError: pick('新会话模型初始化失败', 'Failed to initialize the model for the new session')
    })
    if (failure === undefined && (this.disposed || this.runners.get(id) !== runner)) {
      failure = pick('运行实例在启动过程中被停止', 'Runtime was stopped during startup')
      if (this.runners.get(id) !== runner) {
        await agent.stop({ keepDescendants: true }).catch(() => undefined)
        return { ok: false, error: failure }
      }
    }
    if (failure !== undefined) {
      await this.discardNewRunner(id, runner, previousActive)
      return { ok: false, error: failure }
    }
    this.opts.onChanged?.()
    return this.result(runner, 'new')
  }

  private async discardNewRunner(id: string, runner: Runner, previousActive: string | null): Promise<void> {
    this.runners.delete(id)
    if (this.activeId === id) this.activeId = previousActive
    try {
      await runner.agent.stop({ keepDescendants: true })
    } catch {
    }
    this.opts.onChanged?.()
  }

  async startPrimary(cwd: string, sessionFile?: string, projectId?: string): Promise<SelectResult> {
    const existing = this.active()
    if (existing) {
      const id = this.activeId
      const runner = id ? this.runners.get(id) : undefined
      return runner ? this.result(runner, 'hit') : { ok: true, id: id ?? undefined, via: 'hit' }
    }
    return this.select({ cwd, sessionFile, projectId, scope: 'project' })
  }

  private refreshBlocked(runner: Runner): boolean {
    return this.operationInFlight(runner) || this.runnerHasPendingWork(runner) || this.hasBusyWorkspace(runner.cwd, runner.id) ||
      runner.agent.preparingIdleCompaction?.() === true
  }

  pendingRefreshIds(): string[] {
    return [...this.staleRefresh.keys()]
  }

  async refreshInstances(): Promise<RefreshOutcome> {
    const outcome: RefreshOutcome = { restarted: [], deferred: [], failed: [] }
    for (const runner of [...this.runners.values()]) {
      if (this.disposed) break
      if (this.runners.get(runner.id) !== runner) continue
      if (this.refreshBlocked(runner)) {
        this.markStale(runner)
        outcome.deferred.push(runner.id)
        continue
      }
      const result = await this.restartOne(runner.id, { refresh: true })
      if (result.ok) {
        this.staleRefresh.delete(runner.id)
        outcome.restarted.push(runner.id)
      } else if (result.deferred) {
        this.markStale(runner)
        outcome.deferred.push(runner.id)
      } else {
        outcome.failed.push({ id: runner.id, error: result.error ?? pick('未知原因', 'unknown reason') })
      }
    }
    return outcome
  }

  private markStale(runner: Runner): void {
    const existing = this.staleRefresh.get(runner.id)
    if (existing && existing.generation === runner.generation) return
    this.staleRefresh.set(runner.id, { generation: runner.generation, attempts: 0 })
  }

  noteStateChange(id: string): void {
    if (this.staleRefresh.has(id)) void this.refreshStale().catch((error) => console.error('[runner-refresh]', error))
  }

  async refreshStale(): Promise<void> {
    if (this.disposed || this.staleFlushing || this.staleRefresh.size === 0) return
    this.staleFlushing = true
    try {
      for (const [id, mark] of [...this.staleRefresh]) {
        const runner = this.runners.get(id)
        if (!runner || runner.generation !== mark.generation) {
          this.staleRefresh.delete(id)
          continue
        }
        if (this.refreshBlocked(runner)) continue
        const result = await this.restartOne(id, { refresh: true })
        if (result.ok) {
          this.staleRefresh.delete(id)
          this.opts.onRefreshed?.(id)
        } else if (!result.deferred) {
          mark.attempts += 1
          if (mark.attempts >= STALE_REFRESH_ATTEMPTS) {
            this.staleRefresh.delete(id)
            this.opts.onRefreshFailed?.(id, result.error ?? pick('未知原因', 'unknown reason'))
          }
        }
      }
    } finally {
      this.staleFlushing = false
    }
  }

  restartOne(id: string, opts: { refresh?: boolean } = {}): Promise<SelectResult> {
    const current = this.restartOperations.get(id)
    if (current) return current
    const operation = this.serialize(() => this.mutatingRunner(id, () => this.restartOneNow(id, opts)))
    this.restartOperations.set(id, operation)
    void operation.finally(() => {
      if (this.restartOperations.get(id) === operation) this.restartOperations.delete(id)
    }).catch(() => undefined)
    return operation
  }

  private async restartOneNow(id: string, opts: { refresh?: boolean } = {}): Promise<SelectResult> {
    const runner = this.runners.get(id)
    if (!runner) return { ok: false, error: pick(`运行实例不存在：${id}`, `Runtime not found: ${id}`) }
    if (opts.refresh) {
      if (this.refreshBlocked(runner)) return { ok: false, deferred: true, deferredReason: 'pending-work', error: pick('目标运行实例还有待办，等空闲后再刷新', 'Target runtime still has pending work; refresh after it is idle') }
      if (!runner.agent.getState()?.sessionFile) {
        return this.relaunch(runner, { cwd: runner.cwd, projectId: runner.projectId, activate: this.activeId === runner.id })
      }
    }
    if (this.busy(runner)) return { ok: false, error: pick('目标运行实例仍忙，拒绝重载', 'Target runtime is busy; reload refused') }
    if (this.hasBusyWorkspace(runner.cwd, id)) {
      return { ok: false, error: pick('工作目录重叠的其它运行实例还在工作，拒绝重载', 'Another runtime working in an overlapping folder; reload refused') }
    }
    const sessionFile = runner.agent.getState()?.sessionFile
    if (!sessionFile) return { ok: false, error: pick('目标会话尚无已保存的会话文件，无法安全重载', 'Target session has no saved file yet; cannot reload safely') }

    const previous = runner.agent
    const previousGeneration = runner.generation
    const queue = previous.queueSnapshot()
    const shown = previous.getState()
    const carry = { unsaved: !existsSync(sessionFile), model: shown?.model, thinkingLevel: shown?.thinkingLevel }
    const generation = nextGeneration()
    const replacement = this.spawnAgent(runner.id, runner.cwd, generation)
    runner.agent = replacement
    runner.generation = generation
    this.opts.onChanged?.()

    let failure = await this.bootAgentSession(replacement, sessionFile, {
      queueFollows: queue.steering.length > 0 || queue.followUp.length > 0,
      startError: pick('替代运行实例启动失败', 'Replacement runtime failed to start'),
      switchError: pick('替代运行实例载入原会话失败', 'Replacement runtime failed to load the original session')
    })
    if (!failure) {
      try {
        const restored = await replacement.restoreQueueSnapshot(queue)
        if (!restored.ok) failure = restored.error ?? pick('替代运行实例恢复排队消息失败', 'Replacement runtime failed to restore queued messages')
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error)
      }
    }

    const removed = this.disposed || this.runners.get(id) !== runner
    if (removed) {
      await replacement.stop({ keepDescendants: true }).catch(() => undefined)
      await previous.stop({ keepDescendants: true }).catch(() => undefined)
      this.opts.onChanged?.()
      return { ok: false, error: failure ?? pick('运行实例在重载过程中被停止', 'Runtime was stopped during reload') }
    }
    if (failure) {
      runner.agent = previous
      runner.generation = previousGeneration
      try {
        await replacement.stop({ keepDescendants: true })
      } catch {
      }
      this.opts.onChanged?.()
      return { ok: false, error: failure }
    }

    try {
      await this.opts.afterReload?.(replacement, carry)
    } catch (error) {
      console.warn('[runners] after reload', error)
    }
    try {
      await previous.stop({ keepDescendants: true })
    } catch {
    }
    runner.lastActiveAt = this.now()
    this.opts.onChanged?.()
    return this.result(runner, 'reuse')
  }

  idOf(agent: AgentController): string | null {
    for (const r of this.runners.values()) if (r.agent === agent) return r.id
    return null
  }

  runnerOf(agent: AgentController): { id: string; cwd: string } | null {
    for (const r of this.runners.values()) if (r.agent === agent) return { id: r.id, cwd: r.cwd }
    return null
  }

  async stopOne(id: string, preserveSelection = false, automatic = false): Promise<boolean> {
    const r = this.runners.get(id)
    if (!r) {
      for (const entry of [...this.stopping]) {
        if (entry.id === id) await entry.done
      }
      return false
    }
    const entry = this.beginStop(r)
    this.runners.delete(id)
    this.pruneAdmissions()
    if (this.activeId === id && !preserveSelection) this.activeId = null
    await this.runStop(r, entry, automatic)
    this.opts.onChanged?.()
    if (entry.error) throw entry.error
    return true
  }

  async stopBySessionFile(sessionFile: string): Promise<boolean> {
    const hit = this.findBySessionFile(sessionFile)
    if (!hit) {
      const pending = this.findStoppingBySessionFile(sessionFile)
      if (!pending) return false
      await pending.done
      if (pending.error) throw pending.error
      return true
    }
    return this.stopOne(hit.id)
  }

  async stopByCwd(cwd: string): Promise<number> {
    const normalized = canonicalCwd(cwd)
    const ids = [...this.runners.values()]
      .filter((r) => canonicalCwd(r.cwd) === normalized)
      .map((r) => r.id)
    for (const id of ids) await this.stopOne(id)
    await Promise.all([...this.stopping].filter((entry) => canonicalCwd(entry.cwd) === normalized).map((entry) => entry.done))
    return ids.length
  }

  async stopAll({ parallel = false }: { parallel?: boolean } = {}): Promise<void> {
    this.disposed = true
    this.staleRefresh.clear()
    if (this.reclaimTimer) clearInterval(this.reclaimTimer)
    this.reclaimTimer = undefined
    const all = [...this.runners.values()].map((runner) => ({ runner, entry: this.beginStop(runner) }))
    const earlier = [...this.stopping].filter((entry) => !all.some((item) => item.entry === entry))
    this.runners.clear()
    this.admissions.clear()
    this.activeId = null
    if (parallel) await Promise.all(all.map(({ runner, entry }) => this.runStop(runner, entry)))
    else for (const { runner, entry } of all) await this.runStop(runner, entry)
    await Promise.all(earlier.map((entry) => entry.done))
    this.opts.onChanged?.()
    const failed = [...earlier, ...all.map(({ entry }) => entry)].find(entry => entry.error)
    if (failed?.error) throw failed.error
  }

  needsQueueSaveCheck(): boolean {
    return [...this.runners.values()].some(({ agent }) => agent.needsQueueSaveCheck())
  }

  async flushQueuesBeforeExit(): Promise<void> {
    await Promise.all([...this.runners.values()].filter(({ agent }) => agent.needsQueueSaveCheck()).map(({ agent }) => agent.flushQueue()))
  }

  hasBusy(): boolean {
    return [...this.runners.values()].some((r) => this.busy(r))
  }

  hasBusyAnywhere(): boolean {
    return this.stopping.size > 0 || [...this.runners.values()].some((runner) => {
      const state = runner.agent.getState()
      return state?.isAgentRunning === true || state?.isStreaming === true || state?.isCompacting === true || (state?.pendingMessageCount ?? 0) > 0
    })
  }

  private runnerHasPendingWork(runner: Runner): boolean {
    if (this.busy(runner) || this.awaitingTerminal(runner) || this.awaitingSubagents(runner)) return true
    const queue = runner.agent.queueSnapshot()
    return queue.steering.length > 0 || queue.followUp.length > 0
  }

  sessionHasPendingWork(sessionId: string): boolean {
    return [...this.runners.values()].some((runner) => runner.agent.getState()?.sessionId === sessionId && this.runnerHasPendingWork(runner))
  }

  hasPendingWorkExcept(exceptRunId?: string): boolean {
    return [...this.runners.values()].some((runner) => runner.id !== exceptRunId && this.runnerHasPendingWork(runner))
  }

  hasBusyCwd(cwd: string, exceptRunId?: string): boolean {
    const key = canonicalCwd(cwd)
    return [...this.runners.values()].some(
      (runner) => runner.id !== exceptRunId && canonicalCwd(runner.cwd) === key && this.busy(runner)
    ) || [...this.stopping].some((entry) => entry.id !== exceptRunId && canonicalCwd(entry.cwd) === key)
  }

  hasBusyWorkspace(cwd: string, exceptRunId?: string): boolean {
    return [...this.runners.values()].some(
      (runner) => runner.id !== exceptRunId && this.busy(runner) && workspacePathsOverlap(runner.cwd, cwd)
    )
  }

  busyRoots(): string[] {
    this.pruneAdmissions()
    const roots = new Set<string>()
    for (const runner of this.runners.values()) {
      const queue = runner.agent.queueSnapshot()
      const writes = this.busy(runner) || this.awaitingTerminal(runner) || queue.steering.length > 0 || queue.followUp.length > 0
      if (writes) roots.add(runner.cwd)
    }
    for (const claim of this.admissions.values()) roots.add(claim.cwd)
    return [...roots]
  }

  guardExecute(id: string): ExecuteGuardResult {
    const runner = this.runners.get(id)
    if (!runner) return { ok: true }
    return guardSameCwdExecute(
      { runnerId: runner.id, cwd: runner.cwd, selfBusy: this.busy(runner) },
      (cwd, exceptRunId) => this.blocksConcurrentRun(cwd, exceptRunId)
    )
  }

  activationSnapshot(target: {
    runnerId: string
    cwd: string
    sessionFile: string
    projectId: string
  }): {
    id: string
    generation: number
    cwd: string
    sessionFile: string | null
    projectId: string | null
    ready: boolean
    busy: boolean
  } | null {
    const expectedCwd = canonicalCwd(target.cwd)
    const expectedSession = canonicalCwd(target.sessionFile)
    const matches = [...this.runners.values()].filter((runner) => {
      const state = runner.agent.getState()
      const projectId = runner.agent.capabilityProjectId ?? runner.projectId ?? null
      return canonicalCwd(runner.cwd) === expectedCwd &&
        canonicalCwd(state?.sessionFile ?? '') === expectedSession &&
        projectId === target.projectId
    })
    const runner = matches.find((item) => item.id === target.runnerId) ?? matches[0]
    if (!runner) return null
    const state = runner.agent.getState()
    return {
      id: runner.id,
      generation: runner.generation,
      cwd: runner.cwd,
      sessionFile: state?.sessionFile ?? null,
      projectId: runner.agent.capabilityProjectId ?? runner.projectId ?? null,
      ready: runner.agent.getConn().state === 'ready',
      busy: this.busy(runner)
    }
  }

  publishReplacement(sourceId: string, destinationId: string): boolean {
    const runner = this.runners.get(destinationId)
    if (!runner) return false
    runner.hidden = false
    const activate = this.activeId === sourceId
    runner.lastActiveAt = this.now()
    if (activate) this.activateRunner(destinationId)
    return activate
  }

  statuses(): RunnerStatus[] {
    return [...this.runners.values()].filter((r) => !r.hidden).map((r) => {
      const st = r.agent.getState()
      const conn = r.agent.getConn().state
      const isolation = this.opts.isolationOf?.(r.cwd)
      const extensionSkip = r.agent.extensionSkip?.() ?? null
      const status: RunnerStatus = runStatus({
        id: r.id,
        projectId: r.projectId,
        generation: r.generation,
        cwd: r.cwd,
        state: st,
        pendingUiCount: r.agent.getPendingUiCount(),
        conn,
        createdAt: r.createdAt,
        lastActiveAt: r.lastActiveAt,
        isActive: r.id === this.activeId,
        isolation
      })
      return extensionSkip ? { ...status, extensionSkip } : status
    })
  }

  mcpHolderSnapshots(): McpHolderSnapshot[] {
    return [...this.runners.values()].map((runner) => ({
      runnerId: runner.id,
      generation: runner.generation,
      projectId: runner.agent.capabilityProjectId ?? runner.projectId ?? null,
      cwd: runner.cwd,
      processRunning: runner.agent.running === true,
      conn: runner.agent.getConn().state,
      busy: this.busy(runner),
      nativeWitness: readNativeWitness(runner.agent),
      legacyMcpServices: readLegacyMcpServices(runner.agent)
    }))
  }

  get size(): number {
    return this.runners.size
  }
}
