import { randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type { SubagentRun } from '../../shared/ipc'
import {
  WORKFLOW_LIMITS,
  MODEL_CELL_CODE,
  interruptedModelStats,
  isLiveWorkflow,
  normalizeWorkflowId,
  readableModelText,
  workflowAnchor,
  workflowIdOfAnchor,
  workflowPhaseStats,
  workflowTotals,
  type WorkflowModelCall,
  type WorkflowModelCellStatus,
  type WorkflowModelIo,
  type WorkflowRunView,
  type WorkflowStatus
} from '../../shared/workflows'
import { pick } from '../../shared/ui-lang'
import { atomicWriteFile } from '../atomic-write'
import { CapabilityCommandError, type CapabilityCommandResult } from '../capability-server'
import type { NoticeTarget } from '../subagent-notify'
import { findPromptEntry, initializeJournal, loadReplayJournal, readModelTraces, type JournalEntry } from './journal'
import { shownModelError, type WorkflowModelHost } from './model-lane'
import { buildWorkflowNotice, createWorkflowNotifier, type WorkflowNotifier, type WorkflowWorktree } from './notice'
import { WorkflowRunner, type WorkflowOutcome } from './runner'
import { checkWorkflowScript } from './script'
import { SlotGate } from './slots'
import { memoryConfirmedParam } from '../subagent-memory'

export interface WorkflowContext {
  model?: string
  cwd: string
  parentSessionId?: string
  parentRunId?: string
  parentGeneration?: number
  parentMessageId?: string
  projectId?: string
  imagesBefore?: number
}

export interface WorkflowServiceDeps {
  root: string
  workerPath: string
  subagentCommand(command: string, params: Record<string, unknown>, context: WorkflowContext): Promise<{ data?: unknown; summary: Record<string, unknown> }>
  getSubagent(id: string): Promise<SubagentRun | undefined>
  runningSubagents(): number
  memoryRoom?(): number
  modelHost?: WorkflowModelHost
  findTarget(run: WorkflowRunView): NoticeTarget | null
  push(view: WorkflowRunView): void
  now?(): number
  waitPollMs?: number
  slotPollMs?: number
  noticePollMs?: number
  pushDelayMs?: number
}

interface WorkflowRecord {
  view: WorkflowRunView
  context: WorkflowContext
  argsJson?: string
  notified?: boolean
  journalChecked?: boolean
  legacyJournalUncertain?: boolean
  memoryConfirmed?: boolean
}

interface LaunchTicket {
  cancelled: boolean
  done: Promise<void>
}

interface FinishWaiter {
  after: number
  resolve(run: SubagentRun | null): void
}

const RECORD_FILE = 'run.json'
const SCRIPT_FILE = 'script.js'
const JOURNAL_FILE = 'journal.jsonl'
const RESULT_FILE = 'result.json'
const FINISHED_CALLS_KEPT = 8
const MAX_ARGS_CHARS = 200_000
const MAX_LISTED = 200
const SUMMARY_RESULT_CHARS = 400
const TERMINAL = new Set(['done', 'error', 'cancelled'])

const INTERRUPTED_ERROR = '应用退出时工作流还在运行；没有自动续跑，需要时用 yan workflow resume 续跑'

function sessionKey(context: WorkflowContext): string {
  const raw = context.parentSessionId || (context.parentRunId ? `pending:${context.parentRunId}` : 'detached')
  return raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'detached'
}

function isRecord(value: unknown): value is WorkflowRecord {
  const box = value as WorkflowRecord | null
  return !!box && typeof box === 'object' && !!box.view && typeof box.view.id === 'string' && !!normalizeWorkflowId(box.view.id) && !!box.context && typeof box.context.cwd === 'string'
}

function intParam(value: unknown, name: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(number) || number < min || number > max) throw new CapabilityCommandError('workflow_param_invalid', `${name} 必须是 ${min}–${max} 的整数`)
  return number
}

function modelConcurrencyOf(params: Record<string, unknown>): number | undefined {
  return intParam(params.modelConcurrency ?? params['model-concurrency'], 'model-concurrency', 1, WORKFLOW_LIMITS.maxModelConcurrency)
}

function argsJsonOf(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  let parsed = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch (error) {
      throw new CapabilityCommandError('workflow_args_invalid', `--args 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const json = JSON.stringify(parsed)
  if (json === undefined) return undefined
  if (json.length > MAX_ARGS_CHARS) throw new CapabilityCommandError('workflow_args_too_large', `args 超过 ${MAX_ARGS_CHARS} 字符`)
  return json
}

function preview(value: unknown): { text: string; truncated: boolean } {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null) ?? 'null'
  return text.length > SUMMARY_RESULT_CHARS ? { text: `${text.slice(0, SUMMARY_RESULT_CHARS)}…`, truncated: true } : { text, truncated: false }
}

export class WorkflowService {
  private readonly records = new Map<string, WorkflowRecord>()
  private readonly runners = new Map<string, WorkflowRunner>()
  private readonly launches = new Map<string, LaunchTicket>()
  private readonly finishedCalls = new Map<string, (WorkflowModelCall | undefined)[]>()
  private readonly callLoads = new Map<string, Promise<(WorkflowModelCall | undefined)[] | null>>()
  private readonly waiters = new Map<string, Set<FinishWaiter>>()
  private readonly pushTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly persistQueue = new Map<string, Promise<void>>()
  private loading: Promise<void> | null = null
  readonly slots: SlotGate
  private readonly notifier: WorkflowNotifier<WorkflowRecord>
  private readonly now: () => number

  // 不持久化：进程重启后不能把旧结果插进后来发起的任务。
  private readonly parentTasks = new WeakMap<WorkflowRecord, string>()

  constructor(private readonly deps: WorkflowServiceDeps) {
    this.now = deps.now ?? Date.now
    // 工作流子代理按内存余量放行；保底名额让内存已紧但用户 --confirm-memory 的运行仍能推进
    this.slots = new SlotGate({
      capacity: () => Math.max(WORKFLOW_LIMITS.slotFloor, deps.runningSubagents() + (deps.memoryRoom?.() ?? 0)),
      running: () => deps.runningSubagents(),
      pollMs: deps.slotPollMs
    })
    const sessionOf = (record: WorkflowRecord): string => record.view.sessionId ?? `pending:${record.view.parentRunId}:${record.view.parentGeneration}`
    this.notifier = createWorkflowNotifier<WorkflowRecord>({
      keyOf: (record) => record.view.id,
      sessionOf,
      taskOf: (record) => this.parentTasks.get(record),
      hasRunningSibling: (record) => {
        const task = this.parentTasks.get(record)
        if (!task) return false
        for (const [id, runner] of this.runners) {
          const other = this.records.get(id)
          if (!runner.paused && other && other !== record && this.parentTasks.get(other) === task && sessionOf(other) === sessionOf(record)) return true
        }
        return false
      },
      find: (record) => deps.findTarget(this.viewOf(record)),
      build: (record) => this.noticeText(record),
      delivered: (record) => {
        if (record.notified === true) return
        record.notified = true
        void this.persist(record)
      },
      claim: async (record) => {
        record.notified = true
        await this.persist(record, true).catch(() => undefined)
      },
      release: (record) => {
        record.notified = false
        void this.persist(record)
      },
      pollMs: deps.noticePollMs
    })
  }

  owns(run: Pick<SubagentRun, 'parentMessageId'>): boolean {
    return workflowIdOfAnchor(run.parentMessageId) !== null
  }

  onSubagentChange(): void {
    this.slots.notify()
  }

  onSubagentFinished(run: SubagentRun): void {
    this.slots.notify()
    const waiters = this.waiters.get(run.id)
    if (!waiters) return
    for (const waiter of [...waiters]) {
      if ((run.endedAt ?? Number.POSITIVE_INFINITY) > waiter.after) waiter.resolve(run)
    }
  }

  async interruptAll(): Promise<void> {
    for (const ticket of this.launches.values()) ticket.cancelled = true
    await Promise.all([...this.runners.values()].map((runner) => runner.interrupt()))
  }

  retryNotices(): void {
    this.notifier.retry()
  }

  adoptSessions(statuses: Array<{ runId: string; generation: number; sessionId?: string }>): void {
    for (const status of statuses) {
      const sessionId = status.sessionId
      if (!sessionId || sessionId.startsWith('pending:')) continue
      for (const record of this.records.values()) {
        if (record.context.parentRunId !== status.runId || record.context.parentGeneration !== status.generation) continue
        if (record.context.parentSessionId !== `pending:${status.runId}`) continue
        record.context.parentSessionId = sessionId
        record.view.sessionId = sessionId
        void this.persist(record)
        this.schedulePush(record)
      }
    }
  }

  waitFinished(id: string, after: number, signal: AbortSignal): Promise<SubagentRun | null> {
    if (signal.aborted) return Promise.resolve(null)
    return new Promise((resolveWait) => {
      let seen = 0
      let settled = false
      const set = this.waiters.get(id) ?? new Set<FinishWaiter>()
      this.waiters.set(id, set)
      const timer = setInterval(() => {
        void this.deps.getSubagent(id).then((run) => {
          if (settled) return
          if (run && TERMINAL.has(run.status) && (run.endedAt ?? 0) > after) {
            seen += 1
            if (seen >= 2) waiter.resolve(run)
          } else seen = 0
        }).catch(() => undefined)
      }, this.deps.waitPollMs ?? 3000)
      const abort = () => waiter.resolve(null)
      const waiter: FinishWaiter = {
        after,
        resolve: (run) => {
          if (settled) return
          settled = true
          clearInterval(timer)
          signal.removeEventListener('abort', abort)
          set.delete(waiter)
          if (!set.size && this.waiters.get(id) === set) this.waiters.delete(id)
          resolveWait(run)
        }
      }
      set.add(waiter)
      signal.addEventListener('abort', abort, { once: true })
    })
  }

  async list(): Promise<WorkflowRunView[]> {
    await this.ensureLoaded()
    return [...this.records.values()]
      .sort((a, b) => a.view.startedAt - b.view.startedAt)
      .slice(-MAX_LISTED)
      .map((record) => this.viewOf(record))
  }

  async modelCall(id: string, index: number): Promise<WorkflowModelCall | null> {
    await this.ensureLoaded()
    const record = this.records.get(id)
    if (!record || !Number.isInteger(index) || index < 0) return null
    const runner = this.runners.get(id)
    if (runner && !runner.done) return runner.modelCall(index)
    const table = this.finishedCalls.get(id) ?? await this.loadCallTable(record)
    return table?.[index] ?? null
  }

  async modelCalls(id: string): Promise<WorkflowModelCall[]> {
    await this.ensureLoaded()
    const record = this.records.get(id)
    if (!record) return []
    const runner = this.runners.get(id)
    if (runner && !runner.done) return runner.modelCalls()
    const table = this.finishedCalls.get(id) ?? await this.loadCallTable(record)
    return (table ?? []).filter((call): call is WorkflowModelCall => !!call)
  }

  /** 单个 model() 调用的输入与完整输出：只在用户点开时读运行日志，不随运行视图推送 */
  async modelIo(id: string, index: number): Promise<WorkflowModelIo | null> {
    await this.ensureLoaded()
    const record = this.records.get(id)
    if (!record || !Number.isInteger(index) || index < 0) return null
    let text: string
    try {
      text = await readFile(join(record.view.dir, JOURNAL_FILE), 'utf8')
    } catch {
      return null
    }
    const trace = readModelTraces(text, record.view.attempt).get(index)
    if (!trace) return null
    const input = trace.started ?? (trace.last?.cached ? findPromptEntry(text, trace.last.hash) : undefined)
    const last = trace.last
    let result: string | undefined
    let resultJson = false
    if (last?.status === 'done') {
      if (typeof last.result === 'string') result = last.result
      else {
        resultJson = true
        try {
          result = JSON.stringify(last.result ?? null, null, 2)
        } catch {
          result = String(last.result)
        }
      }
      const chars = [...result]
      if (chars.length > WORKFLOW_LIMITS.modelResultChars) result = `${chars.slice(0, WORKFLOW_LIMITS.modelResultChars).join('')}…`
    }
    return {
      index,
      ...(input?.prompt ? { prompt: input.prompt } : {}),
      ...(input?.promptClipped ? { promptClipped: true } : {}),
      ...(input?.system ? { system: input.system } : {}),
      ...(result !== undefined ? { result } : {}),
      ...(resultJson ? { resultJson: true } : {})
    }
  }

  private keepCalls(id: string, table: (WorkflowModelCall | undefined)[]): void {
    this.finishedCalls.delete(id)
    this.finishedCalls.set(id, table)
    for (const key of this.finishedCalls.keys()) {
      if (this.finishedCalls.size <= FINISHED_CALLS_KEPT) break
      this.finishedCalls.delete(key)
    }
  }

  private loadCallTable(record: WorkflowRecord): Promise<(WorkflowModelCall | undefined)[] | null> {
    const id = record.view.id
    const pending = this.callLoads.get(id)
    if (pending) return pending
    const attempt = record.view.attempt
    const load = (async () => {
      let text: string
      try {
        text = await readFile(join(record.view.dir, JOURNAL_FILE), 'utf8')
      } catch {
        return null
      }
      const cells = record.view.models?.cells ?? ''
      const table: (WorkflowModelCall | undefined)[] = []
      for (const [at, trace] of readModelTraces(text, attempt)) {
        const entry = trace.last ?? trace.started
        if (!entry) continue
        const code = cells[at]
        const fromCell = (Object.entries(MODEL_CELL_CODE) as [WorkflowModelCellStatus, string][]).find(([, value]) => value === code)?.[0]
        const status: WorkflowModelCellStatus = fromCell ?? (entry.cached ? 'cached' : entry.status === 'running' ? 'stopped' : entry.status)
        const last = trace.last
        const model = last?.model || trace.started?.model
        table[at] = {
          index: at,
          ...(entry.label ? { label: entry.label } : {}),
          ...(entry.phase ? { phase: entry.phase } : {}),
          status,
          ...(model ? { model } : {}),
          ...(trace.started && !last?.cached ? { startedAt: trace.started.at } : {}),
          ...(last ? { endedAt: last.at } : {}),
          ...(trace.cost ? { cost: trace.cost } : {}),
          ...(trace.tokens ? { tokens: trace.tokens } : {}),
          ...(last?.status === 'done' ? { preview: readableModelText(last.result, WORKFLOW_LIMITS.modelPreviewChars) } : {}),
          ...(last?.error ? { error: shownModelError(last.error) } : {})
        }
      }
      const runner = this.runners.get(id)
      if ((runner && !runner.done) || record.view.attempt !== attempt) return null
      this.keepCalls(id, table)
      return table
    })().finally(() => this.callLoads.delete(id))
    this.callLoads.set(id, load)
    return load
  }

  async control(id: string, action: 'pause' | 'resume' | 'stop'): Promise<{ ok: boolean; error?: string; run?: WorkflowRunView }> {
    await this.ensureLoaded()
    const record = this.records.get(id)
    if (!record) return { ok: false, error: pick('找不到这个工作流', 'Workflow not found') }
    try {
      if (action === 'pause') this.pause(record)
      else if (action === 'stop') await this.stop(record)
      else {
        const runner = this.runners.get(id)
        if (!runner || runner.done || !runner.paused) return { ok: false, error: pick('只能继续已暂停的工作流；停止或中断的运行由主会话用 yan workflow resume 续跑', 'Only a paused workflow can continue here; the main session relaunches stopped or interrupted runs with yan workflow resume') }
        this.unpause(record)
      }
      return { ok: true, run: this.viewOf(record) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async run(command: string, params: Record<string, unknown>, context: WorkflowContext): Promise<CapabilityCommandResult> {
    await this.ensureLoaded()
    if (command === 'workflow.run') return this.commandRun(params, context)
    if (command === 'workflow.list') return this.commandList(context)
    const id = normalizeWorkflowId(params.id)
    if (!id) throw new CapabilityCommandError('workflow_id_required', '这个动作需要合法的工作流 id（例如 wf-1a2b3c4d）')
    const record = this.records.get(id)
    if (!record || !this.ownedBy(record, context)) throw new CapabilityCommandError('workflow_not_found', `找不到当前会话的工作流：${id}`)
    if (command === 'workflow.get') return this.commandGet(record)
    if (command === 'workflow.pause') {
      this.pause(record)
      return this.actionSummary('pause', record)
    }
    if (command === 'workflow.stop') {
      await this.stop(record)
      return this.actionSummary('stop', record)
    }
    if (command === 'workflow.resume') return this.commandResume(record, params, context)
    throw new CapabilityCommandError('not_implemented', `命令已登记但尚未实现：${command}`)
  }

  private ownedBy(record: WorkflowRecord, context: WorkflowContext): boolean {
    const session = record.context.parentSessionId
    if (session && !session.startsWith('pending:')) return session === context.parentSessionId
    return !!record.context.parentRunId && record.context.parentRunId === context.parentRunId &&
      record.context.parentGeneration !== undefined && record.context.parentGeneration === context.parentGeneration
  }

  private dirOf(record: Pick<WorkflowRecord, 'context'>, id: string): string {
    return join(this.deps.root, sessionKey(record.context), id)
  }

  private async commandRun(params: Record<string, unknown>, context: WorkflowContext): Promise<CapabilityCommandResult> {
    const file = typeof params.file === 'string' ? params.file.trim() : ''
    if (!file) throw new CapabilityCommandError('workflow_file_required', 'workflow run 需要 --file <脚本.js>')
    const source = await this.readScript(file, context.cwd)
    const checked = checkWorkflowScript(source)
    if (!checked.ok) throw new CapabilityCommandError('workflow_script_invalid', checked.error)
    const argsJson = argsJsonOf(params.args)
    const concurrency = intParam(params.concurrency, 'concurrency', 1, WORKFLOW_LIMITS.maxConcurrency) ?? WORKFLOW_LIMITS.defaultConcurrency
    const modelConcurrency = modelConcurrencyOf(params) ?? WORKFLOW_LIMITS.defaultModelConcurrency
    const id = `wf-${randomBytes(4).toString('hex')}`
    const recordContext: WorkflowContext = { ...context }
    const dir = this.dirOf({ context: recordContext }, id)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, SCRIPT_FILE), source, 'utf8')
    const journalStart = Buffer.alloc(0)
    const journalFile = join(dir, JOURNAL_FILE)
    await writeFile(journalFile, journalStart, { flag: 'wx' })
    await initializeJournal(journalFile, journalStart)
    const record: WorkflowRecord = {
      context: recordContext,
      journalChecked: true,
      ...(argsJson !== undefined ? { argsJson } : {}),
      ...(memoryConfirmedParam(params) ? { memoryConfirmed: true } : {}),
      view: {
        id,
        ...(context.parentSessionId ? { sessionId: context.parentSessionId } : {}),
        ...(context.parentRunId ? { parentRunId: context.parentRunId } : {}),
        ...(context.parentGeneration !== undefined ? { parentGeneration: context.parentGeneration } : {}),
        ...(context.parentMessageId ? { parentMessageId: context.parentMessageId } : {}),
        cwd: context.cwd,
        name: checked.meta.name,
        description: checked.meta.description,
        declaredPhases: checked.meta.phases ?? [],
        status: 'running',
        startedAt: this.now(),
        attempt: 1,
        concurrency,
        modelConcurrency,
        agents: [],
        logs: [],
        dir
      }
    }
    await this.persist(record, true)
    this.records.set(id, record)
    this.launch(record, checked.code, journalStart, new Map(), new Map())
    const view = this.viewOf(record)
    return {
      data: view,
      summary: {
        kind: 'workflow',
        action: 'run',
        id,
        name: view.name,
        status: view.status,
        phases: view.declaredPhases,
        concurrency,
        modelConcurrency,
        dir,
        note: '工作流在后台运行，成功或失败时宿主会通知你。不要 sleep 或轮询；继续做不依赖它的事，或结束本轮。'
      }
    }
  }

  private async readScript(file: string, cwd: string): Promise<string> {
    const path = isAbsolute(file) ? file : resolve(cwd, file)
    try {
      return await readFile(path, 'utf8')
    } catch (error) {
      throw new CapabilityCommandError('workflow_file_unreadable', `读不到脚本 ${path}：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private launch(record: WorkflowRecord, code: string, journalStart: Buffer, previous: Map<number, JournalEntry>, previousModels: Map<number, JournalEntry>): void {
    const id = record.view.id
    const parent = this.deps.findTarget(record.view)
    const task = parent?.userRunActive?.() && parent.getState?.()?.taskId
    if (task) this.parentTasks.set(record, task)
    else this.parentTasks.delete(record)
    const subagentContext = (): WorkflowContext => ({ ...record.context, parentMessageId: workflowAnchor(id), imagesBefore: record.view.startedAt })
    const runner = new WorkflowRunner({
      workerPath: this.deps.workerPath,
      code,
      ...(record.argsJson !== undefined ? { argsJson: record.argsJson } : {}),
      journalFile: join(record.view.dir, JOURNAL_FILE),
      journalStart,
      attempt: record.view.attempt,
      concurrency: record.view.concurrency,
      previous,
      previousModels,
      slots: this.slots,
      now: this.now,
      root: record.context.cwd,
      ...(record.context.model ? { defaultModel: record.context.model } : {}),
      modelConcurrency: record.view.modelConcurrency ?? WORKFLOW_LIMITS.defaultModelConcurrency,
      ...(this.deps.modelHost ? { modelHost: this.deps.modelHost } : {}),
      host: {
        start: async (params) => {
          const out = await this.deps.subagentCommand('subagent.start', record.memoryConfirmed ? { ...params, memoryConfirmed: true } : params, subagentContext())
          const run = out.data as Partial<SubagentRun> | undefined
          const started = typeof run?.id === 'string' ? run.id : typeof out.summary.id === 'string' ? out.summary.id : ''
          if (!started) throw new Error('子代理启动后没有返回 id')
          return started
        },
        send: async (subagentId, message) => {
          await this.deps.subagentCommand('subagent.send', { id: subagentId, message, mode: 'follow-up' }, subagentContext())
        },
        stop: async (subagentId) => {
          await this.deps.subagentCommand('subagent.stop', { id: subagentId }, subagentContext())
        },
        waitFinished: (subagentId, after, signal) => this.waitFinished(subagentId, after, signal)
      },
      onChange: () => this.schedulePush(record),
      onFinish: (outcome) => this.finish(record, runner, outcome)
    })
    this.runners.set(id, runner)
    runner.start()
    this.schedulePush(record)
  }

  private async finish(record: WorkflowRecord, runner: WorkflowRunner, outcome: WorkflowOutcome): Promise<void> {
    const id = record.view.id
    if (this.runners.get(id) !== runner) return
    const endedAt = this.now()
    let hasResult = false
    if (outcome.status !== 'stopped' && outcome.status !== 'interrupted') {
      try {
        const payload = outcome.status === 'done'
          ? { ok: true, result: JSON.parse(outcome.json) as unknown }
          : { ok: false, error: outcome.error, resumeError: outcome.resumeError }
        await this.writeResult(record, { ...payload, endedAt, attempt: record.view.attempt })
        hasResult = outcome.status === 'done'
      } catch (error) {
        const detail = pick(`写最终结果失败：${error instanceof Error ? error.message : String(error)}`, `Could not write the final result: ${error instanceof Error ? error.message : String(error)}`)
        outcome = outcome.status === 'failed'
          ? { ...outcome, error: `${outcome.error}；${detail}` }
          : { status: 'failed', error: detail }
      }
      record.notified = false
    }
    Object.assign(record.view, {
      agents: runner.agents.filter(Boolean).map((agent) => ({ ...agent })),
      logs: [...runner.logs],
      status: outcome.status,
      endedAt,
      hasResult,
      error: outcome.status === 'failed' ? outcome.error : outcome.status === 'interrupted' ? INTERRUPTED_ERROR : undefined,
      resumeError: outcome.status === 'failed' ? outcome.resumeError : undefined
    })
    if (runner.models.total) {
      record.view.models = runner.models
      this.keepCalls(id, runner.modelCalls())
    }
    await this.persist(record, true).catch((error: unknown) => {
      const detail = pick(`保存工作流终态失败：${error instanceof Error ? error.message : String(error)}`, `Could not save the final workflow state: ${error instanceof Error ? error.message : String(error)}`)
      record.view.status = 'failed'
      record.view.hasResult = false
      record.view.error = record.view.error ? `${record.view.error}；${detail}` : detail
      record.notified = false
    })
    this.runners.delete(id)
    this.schedulePush(record, true)
    if (record.notified === false) this.notifier.notify(record)
    else if (this.notifier.pending()) this.notifier.retry()
  }

  private viewOf(record: WorkflowRecord): WorkflowRunView {
    const runner = this.runners.get(record.view.id)
    if (!runner || runner.done) return { ...record.view, agents: record.view.agents.map((agent) => ({ ...agent })), logs: [...record.view.logs], ...(record.view.models ? { models: { ...record.view.models } } : {}) }
    const status: WorkflowStatus = runner.paused ? 'paused' : 'running'
    const models = runner.models
    return { ...record.view, status, agents: runner.agents.filter(Boolean).map((agent) => ({ ...agent })), logs: [...runner.logs], ...(models.total ? { models } : {}) }
  }

  private schedulePush(record: WorkflowRecord, now = false): void {
    const id = record.view.id
    const flush = (): void => {
      this.pushTimers.delete(id)
      const view = this.viewOf(record)
      if (isLiveWorkflow(view.status)) {
        record.view.agents = view.agents
        record.view.logs = view.logs
        if (view.models) record.view.models = view.models
        record.view.status = view.status
        void this.persist(record)
      }
      try {
        this.deps.push(view)
      } catch (error) {
        console.warn('[workflow] 推送运行状态失败', error)
      }
    }
    const pending = this.pushTimers.get(id)
    if (now) {
      if (pending) clearTimeout(pending)
      flush()
      return
    }
    if (pending) return
    const timer = setTimeout(flush, this.deps.pushDelayMs ?? 150)
    if (typeof timer === 'object' && timer && 'unref' in timer) timer.unref()
    this.pushTimers.set(id, timer)
  }

  private persist(record: WorkflowRecord, required = false): Promise<void> {
    const id = record.view.id
    const previous = this.persistQueue.get(id) ?? Promise.resolve()
    const next = previous.then(async () => {
      const file = join(record.view.dir, RECORD_FILE)
      const body = JSON.stringify(record, null, 2)
      await atomicWriteFile(file, body, required ? { durable: true, syncDir: true } : {})
    })
    const settled = next.catch((error: unknown) => console.warn(pick('[workflow] 保存运行状态失败', '[workflow] Could not save the workflow state'), error))
    this.persistQueue.set(id, settled)
    void settled.then(() => {
      if (this.persistQueue.get(id) === settled) this.persistQueue.delete(id)
    })
    return required ? next : settled
  }

  private ensureLoaded(): Promise<void> {
    if (!this.loading) this.loading = this.load()
    return this.loading
  }

  private async load(): Promise<void> {
    let sessions: string[] = []
    try {
      sessions = await readdir(this.deps.root)
    } catch {
      return
    }
    for (const session of sessions) {
      let ids: string[] = []
      try {
        ids = await readdir(join(this.deps.root, session))
      } catch {
        continue
      }
      for (const id of ids) {
        if (!normalizeWorkflowId(id) || this.records.has(id)) continue
        const dir = join(this.deps.root, session, id)
        try {
          const raw = JSON.parse(await readFile(join(dir, RECORD_FILE), 'utf8')) as unknown
          if (!isRecord(raw) || raw.view.id !== id) continue
          raw.view.dir = dir
          // runner 编号和代次在每次启动时重排，不能用来认领上次未绑定正式会话的记录。
          if (!raw.context.parentSessionId || raw.context.parentSessionId.startsWith('pending:')) {
            delete raw.context.parentGeneration
            delete raw.view.parentGeneration
          }
          if (isLiveWorkflow(raw.view.status)) {
            const saved = await this.readResult(raw)
            if (saved?.attempt === raw.view.attempt && saved.resumeError) {
              raw.view.status = 'failed'
              raw.view.error = saved.error ?? saved.resumeError
              raw.view.resumeError = saved.resumeError
              raw.view.hasResult = false
              raw.notified = false
            }
          }
          if (isLiveWorkflow(raw.view.status) && !this.runners.has(id)) {
            if (!raw.journalChecked && raw.view.models?.running) raw.legacyJournalUncertain = true
            raw.view.status = 'interrupted'
            raw.view.error = INTERRUPTED_ERROR
            raw.view.agents = raw.view.agents.map((agent) => (agent.status === 'running' || agent.status === 'queued' ? { ...agent, status: 'stopped' } : agent))
            if (raw.view.models) raw.view.models = interruptedModelStats(raw.view.models)
            this.records.set(id, raw)
            await this.persist(raw)
          } else this.records.set(id, raw)
        } catch {
        }
      }
    }
    // 逐条读盘时投递会让每次 await 都触发一次独立唤醒，先还原完整的待投集合。
    for (const record of this.records.values()) {
      if (record.notified === false && (record.view.status === 'done' || record.view.status === 'failed')) this.notifier.notify(record)
    }
  }

  private pause(record: WorkflowRecord): void {
    const runner = this.runners.get(record.view.id)
    if (!runner || runner.done) throw new CapabilityCommandError('workflow_not_running', `工作流 ${record.view.id} 没有在运行（状态：${record.view.status}）`)
    runner.pause()
    this.schedulePush(record, true)
  }

  private unpause(record: WorkflowRecord): void {
    const runner = this.runners.get(record.view.id)
    if (!runner || runner.done) throw new CapabilityCommandError('workflow_not_running', `工作流 ${record.view.id} 没有在运行`)
    runner.resume()
    this.schedulePush(record, true)
  }

  private async stop(record: WorkflowRecord): Promise<void> {
    const id = record.view.id
    const runner = this.runners.get(id)
    const pending = this.launches.get(id)
    if (pending) {
      pending.cancelled = true
      await pending.done
    }
    if (runner) {
      await runner.stop()
      return
    }
    if (!this.launches.has(id) && record.view.status === 'interrupted') {
      record.view.status = 'stopped'
      delete record.view.error
      await this.persist(record)
      this.schedulePush(record, true)
    }
  }

  private async commandResume(record: WorkflowRecord, params: Record<string, unknown>, context: WorkflowContext): Promise<CapabilityCommandResult> {
    const id = record.view.id
    if (this.launches.has(id)) throw new CapabilityCommandError('workflow_running', pick(`工作流 ${id} 正在准备续跑`, `Workflow ${id} is already preparing to resume`))
    const runner = this.runners.get(id)
    if (runner && !runner.done) {
      const concurrency = intParam(params.concurrency, 'concurrency', 1, WORKFLOW_LIMITS.maxConcurrency)
      const modelConcurrency = modelConcurrencyOf(params)
      const retune = concurrency !== undefined || modelConcurrency !== undefined
      const state = runner.paused ? '已暂停' : '正在运行'
      if ((typeof params.file === 'string' && params.file.trim()) || params.args !== undefined) throw new CapabilityCommandError('workflow_running', `工作流 ${record.view.id} ${state}，--file 和 --args 只能在它停止或结束后续跑时使用；只改并发可以直接带 --concurrency 或 --model-concurrency`)
      if (!runner.paused && !retune) throw new CapabilityCommandError('workflow_running', `工作流 ${record.view.id} 正在运行，不需要续跑；要改并发就带上 --concurrency 或 --model-concurrency`)
      if (retune) {
        if (concurrency) record.view.concurrency = concurrency
        if (modelConcurrency) record.view.modelConcurrency = modelConcurrency
        runner.setConcurrency({ concurrency, modelConcurrency })
      }
      if (runner.paused) this.unpause(record)
      else this.schedulePush(record, true)
      return this.actionSummary('resume', record)
    }
    let release!: () => void
    const ticket: LaunchTicket = { cancelled: false, done: new Promise<void>((resolve) => { release = resolve }) }
    this.launches.set(id, ticket)
    try {
      if (runner) await runner.stop()
      return await this.relaunch(record, params, context, ticket)
    } finally {
      this.launches.delete(id)
      release()
    }
  }

  private async relaunch(record: WorkflowRecord, params: Record<string, unknown>, context: WorkflowContext, ticket: LaunchTicket): Promise<CapabilityCommandResult> {
    const checkCancelled = (): void => {
      if (ticket.cancelled) throw new CapabilityCommandError('workflow_resume_cancelled', pick('工作流续跑已被停止', 'Workflow resume was stopped'))
    }
    checkCancelled()
    if (record.view.resumeError) throw new CapabilityCommandError('workflow_journal_unrecoverable', record.view.resumeError)
    const saved = await this.readResult(record)
    checkCancelled()
    if (saved?.attempt === record.view.attempt && saved.resumeError) {
      throw new CapabilityCommandError('workflow_journal_unrecoverable', saved.resumeError)
    }
    const stillRunning: string[] = []
    for (const agent of record.view.agents) {
      if (!agent.subagentId) continue
      const run = await this.deps.getSubagent(agent.subagentId).catch(() => undefined)
      if (run && (run.status === 'running' || run.status === 'starting') && workflowIdOfAnchor(run.parentMessageId) === record.view.id) stillRunning.push(agent.subagentId)
    }
    if (stillRunning.length) throw new CapabilityCommandError('workflow_agents_running', `上次运行的子代理还没退出（${stillRunning.slice(0, 5).join('、')}），等它们结束后再续跑`)
    const file = typeof params.file === 'string' ? params.file.trim() : ''
    const source = file ? await this.readScript(file, context.cwd) : await readFile(join(record.view.dir, SCRIPT_FILE), 'utf8').catch(() => '')
    if (!source) throw new CapabilityCommandError('workflow_script_missing', `运行目录里没有 ${SCRIPT_FILE}，不能续跑；改用 yan workflow run 重新开始`)
    const checked = checkWorkflowScript(source)
    if (!checked.ok) throw new CapabilityCommandError('workflow_script_invalid', checked.error)
    const argsJson = params.args !== undefined ? argsJsonOf(params.args) : record.argsJson
    const concurrency = intParam(params.concurrency, 'concurrency', 1, WORKFLOW_LIMITS.maxConcurrency)
    const modelConcurrency = modelConcurrencyOf(params)
    const journalFile = join(record.view.dir, JOURNAL_FILE)
    const journal = await this.readForResume(record, journalFile)
    checkCancelled()
    if (file) await atomicWriteFile(join(record.view.dir, SCRIPT_FILE), source)
    if (!record.journalChecked) {
      try {
        await initializeJournal(journalFile, journal.data)
        record.journalChecked = true
      } catch (error) {
        return this.markJournalUnreadable(record, error)
      }
    }
    checkCancelled()
    const previousView = { ...record.view }
    const previousArgs = record.argsJson
    const previousNotice = record.notified
    record.argsJson = argsJson
    record.view.name = checked.meta.name
    record.view.description = checked.meta.description
    record.view.declaredPhases = checked.meta.phases ?? []
    record.view.attempt += 1
    if (concurrency) record.view.concurrency = concurrency
    if (modelConcurrency) record.view.modelConcurrency = modelConcurrency
    record.view.status = 'running'
    record.view.agents = []
    record.view.logs = []
    delete record.view.models
    delete record.view.endedAt
    delete record.view.error
    delete record.view.hasResult
    delete record.notified
    try {
      await this.persist(record, true)
      checkCancelled()
    } catch (error) {
      record.view = previousView
      record.argsJson = previousArgs
      record.notified = previousNotice
      await this.persist(record)
      throw error
    }
    this.notifier.cancel(record.view.id)
    this.finishedCalls.delete(record.view.id)
    this.launch(record, checked.code, journal.data, journal.agents, journal.models)
    const reusable = [...journal.agents.values()].filter((entry) => entry.status === 'done').length
    const reusableModels = [...journal.models.values()].filter((entry) => entry.status === 'done').length
    return {
      data: this.viewOf(record),
      summary: {
        kind: 'workflow',
        action: 'resume',
        id: record.view.id,
        status: 'running',
        attempt: record.view.attempt,
        savedResults: reusable,
        ...(reusableModels ? { savedModelResults: reusableModels } : {}),
        note: '已续跑：agent() 从首个变化、失败或停止的调用起重跑；model() 逐项复用匹配的成功结果。成功或失败时宿主会通知你，不要 sleep 或轮询。'
      }
    }
  }

  private async readForResume(record: WorkflowRecord, file: string) {
    try {
      const journal = await loadReplayJournal(file, !!record.journalChecked)
      if (!record.journalChecked) {
        const attempt = record.view.attempt
        const agentSeqs = new Set<number>()
        let settledModels = 0
        for (const line of journal.lines) {
          const entry = line as Partial<JournalEntry>
          if (entry.attempt !== attempt || entry.status === undefined) continue
          if (entry.kind === 'model') {
            if (entry.status === 'done' || entry.status === 'failed') settledModels += 1
          } else if (entry.seq !== undefined) agentSeqs.add(entry.seq)
        }
        const models = record.view.models
        if (record.legacyJournalUncertain || record.view.agents.some((agent) =>
          (agent.subagentId || agent.status === 'done' || agent.status === 'cached' || agent.status === 'failed' || agent.status === 'running') && !agentSeqs.has(agent.seq)
        ) || (models && settledModels < models.done + models.cached + models.failed)) {
          throw new Error(pick('运行日志缺少上次调用记录', 'The run journal is missing the previous call records'))
        }
      }
      return journal
    } catch (error) {
      return this.markJournalUnreadable(record, error)
    }
  }

  private async markJournalUnreadable(record: WorkflowRecord, error: unknown): Promise<never> {
    this.notifier.cancel(record.view.id)
    const reason = pick(`工作流不可恢复：无法校验运行日志，禁止续跑以免重复执行（${error instanceof Error ? error.message : String(error)}）`, `Workflow cannot resume: the run journal could not be verified, and resuming could repeat calls (${error instanceof Error ? error.message : String(error)}).`)
    record.view.status = 'failed'
    record.view.endedAt ??= this.now()
    record.view.hasResult = false
    record.view.error = reason
    record.view.resumeError = reason
    record.notified = false
    await this.writeResult(record, { ok: false, error: reason, resumeError: reason, attempt: record.view.attempt, endedAt: record.view.endedAt })
      .catch((error: unknown) => console.warn(pick('[workflow] 保存恢复失败原因失败', '[workflow] Could not save the resume failure reason'), error))
    await this.persist(record, true).catch(() => undefined)
    this.schedulePush(record, true)
    this.notifier.notify(record)
    throw new CapabilityCommandError('workflow_journal_unrecoverable', reason)
  }

  private commandList(context: WorkflowContext): CapabilityCommandResult {
    const views = [...this.records.values()].filter((record) => this.ownedBy(record, context)).map((record) => this.viewOf(record)).sort((a, b) => a.startedAt - b.startedAt)
    return {
      data: views,
      summary: {
        kind: 'workflow',
        action: 'list',
        count: views.length,
        runs: views.map((view) => {
          const totals = workflowTotals(view)
          return { id: view.id, name: view.name, status: view.status, agents: totals.total, done: totals.done, failed: totals.failed, ...(view.models ? { models: view.models.total, modelsDone: view.models.done + view.models.cached, modelsFailed: view.models.failed + view.models.stopped } : {}) }
        })
      }
    }
  }

  private writeResult(record: WorkflowRecord, payload: object): Promise<void> {
    return atomicWriteFile(join(record.view.dir, RESULT_FILE), JSON.stringify(payload, null, 2), { durable: true, syncDir: true })
  }

  private async readResult(record: WorkflowRecord): Promise<{ ok?: boolean; result?: unknown; error?: string; resumeError?: string; attempt?: number } | null> {
    try {
      return JSON.parse(await readFile(join(record.view.dir, RESULT_FILE), 'utf8'))
    } catch {
      return null
    }
  }

  private async commandGet(record: WorkflowRecord): Promise<CapabilityCommandResult> {
    const view = this.viewOf(record)
    const totals = workflowTotals(view)
    const saved = view.status === 'done' && view.hasResult !== false ? await this.readResult(record) : null
    const shown = saved?.ok ? preview(saved.result) : null
    if (record.notified === false && (saved?.ok || view.status === 'failed')) this.consumeNotice(record)
    return {
      data: { ...view, ...(saved?.ok ? { result: saved.result } : {}) },
      summary: {
        kind: 'workflow',
        action: 'get',
        id: view.id,
        name: view.name,
        status: view.status,
        attempt: view.attempt,
        agents: totals.total,
        done: totals.done,
        running: totals.running,
        queued: totals.queued,
        failed: totals.failed,
        ...(view.models ? { models: view.models } : {}),
        phases: workflowPhaseStats(view).map((phase) => ({ title: phase.title || '—', done: phase.done, total: phase.total })),
        ...(view.logs.length ? { latestLog: view.logs[view.logs.length - 1] } : {}),
        ...(view.error ? { error: view.error } : {}),
        dir: view.dir,
        ...(shown ? { result: shown.text, ...(shown.truncated ? { resultTruncated: true, resultFull: `全文在 resultFile 的 result；也可用 yan workflow get --id ${view.id} --final 直接输出` } : {}) } : {})
      }
    }
  }

  /** 主会话自己用 workflow get 读到了终态与结果，就不再补发完成通知，免得模型被叫起来把同一结论再说一遍 */
  private consumeNotice(record: WorkflowRecord): void {
    this.notifier.cancel(record.view.id)
    record.notified = true
    void this.persist(record).catch(() => undefined)
  }

  private actionSummary(action: string, record: WorkflowRecord): CapabilityCommandResult {
    const view = this.viewOf(record)
    return { data: view, summary: { kind: 'workflow', action, id: view.id, status: view.status } }
  }

  private async noticeText(record: WorkflowRecord): Promise<string> {
    const view = this.viewOf(record)
    const saved = view.status === 'done' && view.hasResult !== false ? await this.readResult(record) : null
    const worktrees: WorkflowWorktree[] = []
    const seen = new Set<string>()
    for (const agent of view.agents) {
      if (!agent.subagentId || seen.has(agent.subagentId)) continue
      seen.add(agent.subagentId)
      const run = await this.deps.getSubagent(agent.subagentId).catch(() => undefined)
      if (run?.isolation === 'worktree') worktrees.push(run)
    }
    return buildWorkflowNotice({ run: view, result: saved?.result, worktrees })
  }
}
