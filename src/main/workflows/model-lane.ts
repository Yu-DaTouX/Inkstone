import { pick } from '../../shared/ui-lang'
import { isRateLimitError, isQuotaWaitError } from '../../shared/quota-resume'
import { isTransientModelError } from '../../shared/model-errors'
import { MODEL_CELL_CODE, WORKFLOW_LIMITS, emptyModelStats, readableModelText, type WorkflowModelCall, type WorkflowModelCellStatus, type WorkflowModelFailure, type WorkflowModelLatest, type WorkflowModelPhaseStat, type WorkflowModelStats } from '../../shared/workflows'
import { redactSecretText } from '../../shared/redact-diagnostic'
import type { ModelCallRequest, ModelCallResult } from '../model-call'
import type { JournalEntry, JournalWriter, ModelReplay } from './journal'
import { modelPromptHash, type WorkflowModelOptions } from './model-options'
import type { AgentReply } from './sandbox'
import { extractJson, schemaInstruction, validateJson } from './schema'

export interface WorkflowQuotaDecision {
  ready: boolean
  resetAt?: number
  nextCheckAt: number
}

export interface WorkflowModelHost {
  call(req: ModelCallRequest): Promise<ModelCallResult>
  quota?(model: string): Promise<WorkflowQuotaDecision | null>
}

export interface WorkflowModelLaneOptions {
  host?: WorkflowModelHost
  replay: ModelReplay
  journal: JournalWriter
  attempt: number
  concurrency: number
  defaultModel?: string
  backoffMs?: number
  signal: AbortSignal
  now(): number
  phase(): string | undefined
  blocked(): boolean
  reply(seq: number, reply: AgentReply): void
  onChange(): void
}

type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped'

interface ModelJob {
  index: number
  seq: number
  prompt: string
  options: WorkflowModelOptions
  hash: string
  model: string
  phase?: string
  status: JobStatus
}

export const MODEL_QUOTA_WAIT_LIMIT_MS = 30 * 60_000
const MODEL_QUOTA_BOUNCES = 3
const MAX_BACKOFF_MS = 60_000
const STOP_GRACE_MS = 5000

function costOf(usage: unknown): number {
  const cost = (usage as { cost?: unknown } | null | undefined)?.cost
  return typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? cost : 0
}

function tokensOf(usage: unknown): number {
  const total = (usage as { totalTokens?: unknown } | null | undefined)?.totalTokens
  return typeof total === 'number' && Number.isFinite(total) && total > 0 ? total : 0
}

function cutChars(text: string, max: number): string {
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text
}

export function shownModelError(text: string): string {
  return cutChars(redactSecretText(text), WORKFLOW_LIMITS.modelErrorChars)
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(done, Math.max(10, ms))
    function done(): void {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function kindOf(error: unknown): string | undefined {
  const kind = (error as { kind?: unknown } | null)?.kind
  return typeof kind === 'string' ? kind : undefined
}

function resetText(at: number | undefined): string {
  if (at === undefined) return pick('查不到重置时间', 'the reset time is unknown')
  const when = (lang: string): string => new Date(at).toLocaleString(lang, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  return pick(`约 ${when('zh-CN')} 才重置`, `it resets around ${when('en-US')}`)
}

export class WorkflowModelLane {
  private readonly queue: ModelJob[] = []
  private readonly inflight = new Map<ModelJob, Promise<void>>()
  private readonly counts: WorkflowModelStats = emptyModelStats()
  private readonly holds = new Map<string, number>()
  private readonly quotaChecks = new Map<string, Promise<WorkflowQuotaDecision | null>>()
  private readonly phases = new Map<string, WorkflowModelPhaseStat>()
  private waiting = 0
  private readonly calls: Omit<WorkflowModelCall, 'index'>[] = []
  private readonly cells: string[] = []
  private readonly failures: WorkflowModelFailure[] = []
  private latest: WorkflowModelLatest | undefined
  private cost = 0
  private since: number | undefined

  constructor(private readonly opts: WorkflowModelLaneOptions) {}

  stats(): WorkflowModelStats {
    const { total, done, cached, failed, stopped, running, queued } = this.counts
    const phases = [...this.phases.values()].map((stat) => ({ ...stat }))
    return {
      total, done, cached, failed, stopped, running, queued,
      ...(this.waiting > 0 ? { waitingQuota: true } : {}),
      ...(phases.length ? { phases } : {}),
      ...(this.cells.length ? { cells: this.cells.join('') } : {}),
      ...(this.cost > 0 ? { cost: this.cost } : {}),
      ...(this.since !== undefined ? { since: this.since } : {}),
      ...(this.latest ? { latest: { ...this.latest } } : {}),
      ...(this.failures.length ? { failures: this.failures.map((item) => ({ ...item })) } : {})
    }
  }

  call(index: number): WorkflowModelCall | null {
    const call = Number.isInteger(index) ? this.calls[index] : undefined
    return call ? { index, ...call } : null
  }

  callTable(): WorkflowModelCall[] {
    return this.calls.map((call, index) => ({ index, ...call }))
  }

  private mark(index: number, status: WorkflowModelCellStatus): void {
    const call = this.calls[index]
    if (!call) return
    call.status = status
    this.cells[index] = MODEL_CELL_CODE[status]
    const now = this.opts.now()
    if (status === 'running') call.startedAt = now
    else if (status !== 'queued') call.endedAt = now
  }

  private phaseStat(title: string | undefined): WorkflowModelPhaseStat {
    const key = title ?? ''
    let stat = this.phases.get(key)
    if (!stat) {
      stat = { title: key, total: 0, done: 0, failed: 0, stopped: 0, running: 0, queued: 0 }
      this.phases.set(key, stat)
    }
    return stat
  }

  private move(job: Pick<ModelJob, 'phase'>, from: 'queued' | 'running' | null, to: 'queued' | 'running' | 'done' | 'failed' | 'stopped'): void {
    const stat = this.phaseStat(job.phase)
    if (from) stat[from] -= 1
    else stat.total += 1
    stat[to] += 1
  }

  add(seq: number, prompt: string, options: WorkflowModelOptions): void {
    const hash = modelPromptHash(prompt, options)
    const phase = this.opts.phase()
    this.counts.total += 1
    const index = this.calls.length
    const model = options.model ?? this.opts.defaultModel ?? ''
    this.calls.push({ ...(options.label ? { label: options.label } : {}), ...(phase ? { phase } : {}), ...(model ? { model } : {}), status: 'queued' })
    this.cells.push(MODEL_CELL_CODE.queued)
    if (this.since === undefined) this.since = this.opts.now()
    const hit = this.opts.replay.take(seq, hash)
    if (hit) {
      const call = this.calls[index]!
      if (hit.model) call.model = hit.model
      call.preview = readableModelText(hit.result, WORKFLOW_LIMITS.modelPreviewChars)
      this.mark(index, 'cached')
      this.counts.cached += 1
      this.move({ phase }, null, 'done')
      void this.opts.journal.append({ ...hit, kind: 'model', seq, attempt: this.opts.attempt, at: this.opts.now(), cached: true, index, ...(options.label ? { label: options.label } : {}), ...(phase ? { phase } : {}) }).then((saved) => {
        if (saved) this.opts.reply(seq, { ok: true, json: JSON.stringify(hit.result ?? null) })
      })
      this.opts.onChange()
      return
    }
    const job: ModelJob = { index, seq, prompt, options, hash, model, ...(phase ? { phase } : {}), status: 'queued' }
    this.counts.queued += 1
    this.move(job, null, 'queued')
    if (!this.opts.host) {
      void this.settle(job, 'failed', { error: pick('这个运行没有接上直接模型调用', 'This run has no direct model call host') })
      return
    }
    if (!model) {
      void this.settle(job, 'failed', { error: pick('没有可用的模型：发起工作流的会话没有当前模型，给 model() 传 model 选项（例如 provider/model-id）', 'No model available: the session that started the workflow had no current model; pass the model option to model() (for example provider/model-id)') })
      return
    }
    this.queue.push(job)
    this.opts.onChange()
    this.pump()
  }

  setConcurrency(limit: number): void {
    this.opts.concurrency = limit
    this.pump()
  }

  pump(): void {
    while (!this.opts.blocked() && !this.opts.signal.aborted && this.queue.length && this.inflight.size < this.opts.concurrency) {
      const job = this.queue.shift()!
      job.status = 'running'
      this.mark(job.index, 'running')
      this.counts.queued -= 1
      this.counts.running += 1
      this.move(job, 'queued', 'running')
      const run = this.execute(job)
        .catch((error: unknown) => this.settle(job, 'failed', { error: redactSecretText(messageOf(error)) }))
        .finally(() => {
          this.inflight.delete(job)
          this.pump()
        })
      this.inflight.set(job, run)
    }
    this.opts.onChange()
  }

  async stop(): Promise<boolean> {
    for (const job of this.queue.splice(0)) {
      job.status = 'stopped'
      this.mark(job.index, 'stopped')
      this.counts.queued -= 1
      this.counts.stopped += 1
      this.move(job, 'queued', 'stopped')
    }
    const live = [...this.inflight.entries()]
    let timer: ReturnType<typeof setTimeout> | undefined
    const stopped = await Promise.race([
      Promise.allSettled(live.map(([, run]) => run)).then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), STOP_GRACE_MS)
      })
    ])
    clearTimeout(timer)
    await Promise.all(live.map(([job]) => this.settle(job, 'stopped', { error: pick('已停止', 'Stopped') })))
    return stopped
  }

  private entry(job: ModelJob, extra: Partial<JournalEntry> & Pick<JournalEntry, 'status'>): JournalEntry {
    return {
      kind: 'model',
      seq: job.seq,
      index: job.index,
      hash: job.hash,
      attempt: this.opts.attempt,
      at: this.opts.now(),
      model: job.model,
      ...(job.options.label ? { label: job.options.label } : {}),
      ...(job.phase ? { phase: job.phase } : {}),
      ...extra
    }
  }

  private started(job: ModelJob): JournalEntry {
    // URL 凭据的终止符可能在裁切点之后；先脱敏，避免把匹配所需的后半段切掉。
    const prompt = redactSecretText(job.prompt)
    const chars = [...prompt]
    const clipped = chars.length > WORKFLOW_LIMITS.modelPromptChars
    return this.entry(job, {
      status: 'running',
      prompt: clipped ? chars.slice(0, WORKFLOW_LIMITS.modelPromptChars).join('') : prompt,
      ...(clipped ? { promptClipped: true } : {}),
      ...(job.options.system ? { system: cutChars(redactSecretText(job.options.system), WORKFLOW_LIMITS.modelPromptChars) } : {})
    })
  }

  private async settle(job: ModelJob, status: 'done' | 'failed' | 'stopped', detail: { result?: unknown; error?: string; usage?: unknown; stopReason?: string; model?: string }): Promise<void> {
    if (job.status === 'done' || job.status === 'failed' || job.status === 'stopped') return
    if (job.status === 'running') this.counts.running -= 1
    else this.counts.queued -= 1
    this.move(job, job.status === 'running' ? 'running' : 'queued', status)
    job.status = status
    this.counts[status] += 1
    this.mark(job.index, status)
    const spent = costOf(detail.usage)
    this.cost += spent
    const call = this.calls[job.index]
    const shown = detail.error ? shownModelError(detail.error) : undefined
    if (call) {
      if (shown) call.error = shown
      if (detail.model) call.model = detail.model
      if (spent) call.cost = (call.cost ?? 0) + spent
      const tokens = tokensOf(detail.usage)
      if (tokens) call.tokens = (call.tokens ?? 0) + tokens
      if (status === 'done') call.preview = readableModelText(detail.result, WORKFLOW_LIMITS.modelPreviewChars)
    }
    if (status === 'done') this.latest = { index: job.index, ...(job.options.label ? { label: job.options.label } : {}), text: readableModelText(detail.result, WORKFLOW_LIMITS.modelLatestChars), at: this.opts.now() }
    else if (status === 'failed' && this.failures.length < WORKFLOW_LIMITS.modelFailuresShown) this.failures.push({ index: job.index, ...(job.options.label ? { label: job.options.label } : {}), error: shown ?? '' })
    const where = job.options.label ? `"${job.options.label}"` : `#${job.seq}`
    const error = detail.error ? (status === 'failed' ? pick(`model() 调用 ${where} 失败：${detail.error}`, `model() call ${where} failed: ${detail.error}`) : detail.error) : undefined
    if (!await this.opts.journal.append(this.entry(job, {
      status,
      ...(status === 'done' ? { result: detail.result ?? null } : {}),
      ...(error ? { error: shownModelError(error) } : {}),
      ...(detail.usage ? { usage: detail.usage } : {}),
      ...(detail.stopReason ? { stopReason: detail.stopReason } : {}),
      ...(detail.model ? { model: detail.model } : {})
    }))) return
    if (status === 'done') this.opts.reply(job.seq, { ok: true, json: JSON.stringify(detail.result ?? null) })
    else if (status === 'stopped') this.opts.reply(job.seq, { ok: false, stopped: true, error: error ?? pick('已停止', 'Stopped') })
    else this.opts.reply(job.seq, { ok: false, error: error ?? pick('model() 调用失败', 'model() call failed') })
    this.opts.onChange()
  }

  private async holdFor(model: string): Promise<void> {
    for (;;) {
      const until = this.holds.get(model) ?? 0
      const now = this.opts.now()
      if (until <= now || this.opts.signal.aborted) return
      await pause(until - now, this.opts.signal)
    }
  }

  // 限流往往一批格子同时撞上，合并成一次查询，免得把额度接口也打到限流。
  private checkQuota(model: string): Promise<WorkflowQuotaDecision | null> {
    const running = this.quotaChecks.get(model)
    if (running) return running
    const host = this.opts.host!
    if (!host.quota) return Promise.resolve(null)
    const check = host.quota(model).catch(() => null).finally(() => this.quotaChecks.delete(model))
    this.quotaChecks.set(model, check)
    return check
  }

  private async waitQuota(model: string): Promise<{ ready: true } | { ready: false; reason: string }> {
    for (;;) {
      if (this.opts.signal.aborted) return { ready: false, reason: pick('已停止', 'Stopped') }
      const decision = await this.checkQuota(model)
      if (this.opts.signal.aborted) return { ready: false, reason: pick('已停止', 'Stopped') }
      if (!decision) return { ready: false, reason: pick('查不到这个模型的额度信息，没有排队等待', 'no quota information for this model, so it did not wait') }
      if (decision.ready) return { ready: true }
      const reset = decision.resetAt
      if (reset === undefined || reset - this.opts.now() > MODEL_QUOTA_WAIT_LIMIT_MS) {
        const detail = resetText(reset) + (reset === undefined ? '' : pick('，超过 30 分钟', ', more than 30 minutes away'))
        return { ready: false, reason: pick(`额度${detail}，没有排队等待；额度恢复或换号后用 yan workflow resume 续跑，或给 model() 换模型`, `quota: ${detail}, so it did not wait; resume with yan workflow resume after the quota resets or after switching accounts, or give model() another model`) }
      }
      const until = Math.max(this.opts.now() + 10, decision.nextCheckAt)
      this.holds.set(model, Math.max(this.holds.get(model) ?? 0, until))
      this.waiting += 1
      this.opts.onChange()
      try {
        await pause(until - this.opts.now(), this.opts.signal)
      } finally {
        this.waiting -= 1
        this.opts.onChange()
      }
    }
  }

  private async execute(job: ModelJob): Promise<void> {
    const signal = this.opts.signal
    const host = this.opts.host!
    const retries = job.options.retries ?? WORKFLOW_LIMITS.defaultModelRetries
    const timeoutMs = (job.options.timeoutMinutes ?? WORKFLOW_LIMITS.defaultModelTimeoutMinutes) * 60_000
    const schema = job.options.schema
    const prompt = schema ? `${job.prompt}${schemaInstruction(schema, job.prompt)}` : job.prompt
    const base = this.opts.backoffMs ?? 2000
    let tries = 0
    let bounces = 0
    for (;;) {
      await this.holdFor(job.model)
      if (signal.aborted) return this.settle(job, 'stopped', { error: pick('已停止', 'Stopped') })
      if (!await this.opts.journal.append(this.started(job)) || signal.aborted) return
      let result: ModelCallResult
      try {
        result = await host.call({
          model: job.model,
          prompt,
          ...(job.options.system ? { system: job.options.system } : {}),
          ...(job.options.thinking ? { thinking: job.options.thinking } : {}),
          timeoutMs,
          signal
        })
      } catch (error) {
        if (signal.aborted || kindOf(error) === 'cancelled') return this.settle(job, 'stopped', { error: pick('已停止', 'Stopped') })
        const message = messageOf(error)
        const shown = redactSecretText(message)
        const rate = isRateLimitError(message)
        // Anthropic 额度用尽和瞬时限流是同一句 429，窗口确实满了才按额度排队，否则照旧退避重试。
        if (isQuotaWaitError(message) || (rate && (await this.checkQuota(job.model))?.ready === false)) {
          const waited = bounces < MODEL_QUOTA_BOUNCES ? await this.waitQuota(job.model) : { ready: false as const, reason: pick(`等额度后又撞上额度上限 ${MODEL_QUOTA_BOUNCES} 次`, `hit the quota limit again ${MODEL_QUOTA_BOUNCES} times after waiting`) }
          if (signal.aborted) return this.settle(job, 'stopped', { error: pick('已停止', 'Stopped') })
          if (waited.ready) {
            bounces += 1
            continue
          }
          return this.settle(job, 'failed', { error: pick(`${shown}（${waited.reason}）`, `${shown} (${waited.reason})`) })
        }
        if (signal.aborted) return this.settle(job, 'stopped', { error: pick('已停止', 'Stopped') })
        if (tries < retries && (kindOf(error) === 'timeout' || rate || isTransientModelError(message))) {
          tries += 1
          await pause(Math.min(MAX_BACKOFF_MS, base * 2 ** (tries - 1) * (rate ? 5 : 1)), signal)
          continue
        }
        return this.settle(job, 'failed', { error: shown })
      }
      if (signal.aborted) return this.settle(job, 'stopped', { error: pick('已停止', 'Stopped') })
      const meta = { ...(result.usage ? { usage: result.usage } : {}), ...(result.stopReason ? { stopReason: result.stopReason } : {}), ...(result.model ? { model: result.model } : {}) }
      if (!schema) return this.settle(job, 'done', { result: result.text, ...meta })
      const extracted = extractJson(result.text)
      const errors = extracted.ok ? validateJson(extracted.value, schema) : [extracted.error]
      if (extracted.ok && !errors.length) return this.settle(job, 'done', { result: extracted.value, ...meta })
      return this.settle(job, 'failed', { error: pick(`输出没有通过 JSON schema 校验：${errors.join('；')}`, `Output did not pass JSON schema validation: ${errors.join('; ')}`), ...meta })
    }
  }
}
