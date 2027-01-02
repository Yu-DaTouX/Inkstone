import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { findGitRoot, hasGitCommit, outputBytesText } from './subagent-isolation'
import { outputsTreeBytes, subagentOutputsPolicy } from './subagent-prune'
import { SubagentController, type SubagentRun, type SubagentOptions, type SubagentApprovalOrigin, type SubagentDangerAnswer, type SubagentExtensionSkip, type SubagentQuotaWatch } from './subagents'
import type { ModelReviewReceiptInput } from './approval-log'
import { dangerGuardPrefs, getSettings } from './settings'
import { noteTurnEnd } from './checkpoints'
import { CapabilityCommandError, type CapabilityCommandResult } from './capability-server'
import type { SubagentCommandContext, SubagentCommandHost } from './agent'
import type { ModelLabelResolution } from './subagents/model-label'
import type { SubagentPatch } from '../shared/ipc'
import type { PreservedOutputs } from './subagent-isolation'
import { forkContextError, sideQuestionForkSource, type SubagentForkSource } from './subagent-fork'
import { pick } from '../shared/ui-lang'
import { fastModeEnv } from '../shared/fast-mode'
import { memoryConfirmedParam } from './subagent-memory'
import { normalizeSubagentId } from '../shared/subagent-id'
import { writtenPaths } from '../shared/subagent-brief'
import { THINKING_LEVELS } from '../shared/thinking-levels'
import { markSubagentResultRead } from './subagent-notify'
import { DEFAULT_AUTO_COMPACT_TOKENS } from '../shared/context-limits'
import { withSubagentImageLegend } from '../shared/subagent-images'
import { isSessionImageRef, NO_IMAGE_INPUT_CODE, noImageInputError, parseSubagentImageRefs, resolveSubagentImages, type SubagentImage } from './subagent-images'
import type { UIMessage } from '../shared/ui-message'

const PROGRESS_NOTES = 3
const PROGRESS_NOTE_CHARS = 200

function recentNotes(run: SubagentRun): string[] {
  const notes: string[] = []
  for (let i = run.transcript.length - 1; i >= 0 && notes.length < PROGRESS_NOTES; i -= 1) {
    const msg = run.transcript[i]
    const text = msg.role === 'assistant' ? msg.text.replace(/\s+/g, ' ').trim() : ''
    if (text) notes.unshift(text.length > PROGRESS_NOTE_CHARS ? `${text.slice(0, PROGRESS_NOTE_CHARS)}…` : text)
  }
  return notes
}

function finalMessage(run: SubagentRun): string {
  for (let i = run.transcript.length - 1; i >= 0; i -= 1) {
    const msg = run.transcript[i]
    if (msg.role === 'assistant' && msg.text.trim()) return msg.text.trim()
  }
  return ''
}

export function compactSubagentRun(run: SubagentRun): Record<string, unknown> {
  const { transcript, diff, images: _images, ...rest } = run
  const changedFiles = [...new Set([...(run.isolation === 'worktree' ? diff?.paths ?? [] : []), ...writtenPaths(transcript)])]
  return {
    ...rest,
    finalMessage: finalMessage(run),
    changedFiles,
    ...(run.userMessages?.length ? { userMessages: run.userMessages } : {}),
    ...(run.isolation === 'worktree' && diff ? { diff } : {}),
    transcriptMessages: transcript.length
  }
}

function patchPathInside(path: string): boolean {
  const normalized = path.replace(/\\/g, '/')
  return !!normalized && !normalized.startsWith('/') && !/^[A-Za-z]:/.test(normalized) && !normalized.split('/').includes('..')
}

const SUMMARY_TASK_CHARS = 80
const SUMMARY_OUTPUT_PATHS = 10

function listPaths(paths: readonly string[]): string[] {
  return paths.length > SUMMARY_OUTPUT_PATHS ? [...paths.slice(0, SUMMARY_OUTPUT_PATHS), `… +${paths.length - SUMMARY_OUTPUT_PATHS}`] : [...paths]
}

export function subagentOutputsSummary(run: Pick<SubagentRun, 'savedOutputsPath' | 'pendingOutputs'> | undefined, outputs?: PreservedOutputs, dropped = false): Record<string, unknown> {
  if (outputs && !outputs.ok) return { savedOutputsError: pick(`被 .gitignore 忽略的产物没能另存：${outputs.error}`, `Outputs ignored by .gitignore could not be saved: ${outputs.error}`) }
  const path = outputs?.path ?? run?.savedOutputsPath
  const skipped = {
    ...(outputs?.moved?.length ? { savedOutputsMoved: listPaths(outputs.moved), savedOutputsMovedNote: pick('这些路径下超出 200MB 另存上限的文件已整体搬到 savedOutputs（没有拷贝）', 'Files under these paths beyond the 200MB save limit were moved (not copied) to savedOutputs') } : {}),
    ...(outputs?.skipped?.length ? { savedOutputsSkipped: listPaths(outputs.skipped), savedOutputsSkippedNote: dropped ? pick('这些路径下没另存的文件已按 --drop-outputs 确认随工作树删除', 'Unsaved files under these paths were deleted with the worktree as confirmed by --drop-outputs') : pick('这些路径下的文件超出另存上限又没能搬走，工作树已保留；先把这些路径和大小告诉用户，用户明确同意丢弃后才用 discard --drop-outputs', 'Files under these paths exceeded the save limit and could not be moved; the worktree was kept. Tell the user these paths and sizes first; use discard --drop-outputs only after the user explicitly agrees to drop them') } : {})
  }
  if (path) return { savedOutputs: path, ...(outputs?.files.length ? { savedOutputsFiles: listPaths(outputs.files) } : {}), ...skipped, ...(existsSync(path) ? {} : { savedOutputsPruned: pick('另存目录已按保留期或总量上限清理，记录和补丁仍在', 'The saved-outputs folder was removed by the retention period or total size limit; the record and patch are kept') }) }
  if (run?.pendingOutputs) return { ignoredOutputs: listPaths(run.pendingOutputs.files), ignoredOutputsSaveTo: run.pendingOutputs.path, ignoredOutputsNote: pick('合并或放弃时按原相对路径另存到 ignoredOutputsSaveTo', 'Saved with their relative paths to ignoredOutputsSaveTo on merge or discard') }
  if (outputs) return { savedOutputs: pick('无：工作树里没有需要另存的被忽略产物', 'none: the worktree had no ignored outputs to save'), ...skipped }
  return {}
}

export async function savedOutputsUsage(path: string | undefined): Promise<Record<string, unknown>> {
  if (!path || !existsSync(path)) return {}
  const policy = subagentOutputsPolicy()
  return {
    savedOutputsSize: outputBytesText(await outputsTreeBytes(path)),
    savedOutputsRetention: pick(`另存目录从最近一次另存起保留 ${policy.keepDays} 天，所有子代理合计上限 ${outputBytesText(policy.maxBytes)}，超出按最旧先删；只删另存目录，不动记录与补丁`, `Saved-outputs folders are kept ${policy.keepDays} days from their last save, with a ${outputBytesText(policy.maxBytes)} total limit across subagents, oldest removed first; only the saved-outputs folders are removed, not records or patches`)
  }
}

function fastModeParam(params: Record<string, unknown>): boolean | undefined {
  const { fastMode } = params
  if (fastMode !== undefined && typeof fastMode !== 'boolean') {
    throw new CapabilityCommandError('subagent_fast_invalid', pick('fastMode 只能是布尔值 true 或 false', 'fastMode must be a boolean (true or false)'))
  }
  return fastMode
}

interface AttachedImages { images: SubagentImage[]; labels: string[]; from?: string }

const attachedSummary = (attached: AttachedImages | undefined): Record<string, unknown> =>
  attached ? { images: attached.labels, ...(attached.from ? { imagesFrom: attached.from } : {}) } : {}

function startSummary(run: SubagentRun, note?: string, attached?: AttachedImages): { data: SubagentRun; summary: Record<string, unknown> } {
  return {
    data: run,
    summary: {
      kind: 'subagent',
      action: 'start',
      ...(note ? { note } : {}),
      id: run.id,
      status: run.status,
      model: run.model,
      fastMode: run.fastMode,
      isolation: run.isolation,
      ...(run.fork ? { fork: true } : {}),
      ...(run.brief?.title ? { title: run.brief.title } : {}),
      ...attachedSummary(attached),
      task: typeof run.task === 'string' && run.task.length > SUMMARY_TASK_CHARS ? `${run.task.slice(0, SUMMARY_TASK_CHARS)}…` : run.task,
      ...(run.thinkingLevel ? { thinkingLevel: run.thinkingLevel } : {}),
      latestActivity: run.latestActivity,
      deliverables: run.brief?.deliverables.length ?? 0,
      sources: run.brief?.sources.length ?? 0
    }
  }
}

export interface SubagentModelChoice {
  label: string
  name?: string
  reasoning?: boolean
  images?: boolean
  contextWindow?: number
}

export interface SubagentServiceDeps {
  codemodeExtension?(): string | undefined
  preambleExtension?(): string | undefined
  providerExtensions?(): string[]
  guardExtension?(): string | undefined
  shellExtension?(): string | undefined
  guideExtension?(): string | undefined
  readOnlyExtension?(): string | undefined
  sideQuestionExtension?(): string | undefined
  runReadOnlyCommand?(command: string, params: Record<string, unknown>, cwd: string, signal?: AbortSignal, ownerId?: string): Promise<CapabilityCommandResult>
  previewHtml?(htmlPath: string, root: string, options?: { at?: number[] }): Promise<unknown>
  exportVideo?: SubagentOptions['exportVideo']
  exportImage?: SubagentOptions['exportImage']
  approveAntigravity?: SubagentOptions['approveAntigravity']
  resolveModelApi?(label: string, origin: { sessionId?: string; runId?: string }): Promise<string | undefined>
  allocateModel?(parent?: string): Promise<string | undefined>
  resolveModelLabel?(requested: string, context: SubagentCommandContext): Promise<ModelLabelResolution>
  listModels?(context: SubagentCommandContext): Promise<SubagentModelChoice[]>
  sessionMessages?(context: SubagentCommandContext): readonly UIMessage[] | undefined
  confirmDanger?(
    params: Record<string, unknown>,
    cwd: string,
    origin?: SubagentApprovalOrigin,
    signal?: AbortSignal
  ): Promise<boolean | SubagentDangerAnswer>
  recordDangerReview?(review: ModelReviewReceiptInput, origin?: SubagentApprovalOrigin): void
  forkSource?(context: SubagentCommandContext): SubagentForkSource | string
  extensionSkip?(context: SubagentCommandContext): SubagentExtensionSkip | null
  quotaWatch?: SubagentQuotaWatch
  onChange(run: SubagentRun, patch?: SubagentPatch): void
  onPatch?(payload: SubagentPatch): void
  onRemove(id: string): void
  onFinished?(run: SubagentRun, activation: number): void
  onRecovered?(run: SubagentRun): void
  onOvertime?(run: SubagentRun, minutes: number): void
  onEvent?(runId: string, evt: Record<string, unknown>, run: SubagentRun): void
}

const AUTO_WORKTREE_NOTE = 'Another subagent is already writing in this folder, so this one runs in its own worktree. It starts from HEAD without uncommitted changes; review and merge its patch when it finishes. Pass --isolation none to share the folder instead.'
const SHARED_WRITER_NOTE = 'Another subagent is already writing in this folder, which cannot use a worktree (not a Git project, or no commits yet), so they share it; keep their files separate.'

export function parseIsolation(value: unknown): 'worktree' | undefined {
  if (value === undefined || value === null || value === false || value === '') return undefined
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (text === 'worktree') return 'worktree'
  if (text === 'none' || text === 'shared' || text === 'cwd' || text === 'shared-cwd') return undefined
  throw new CapabilityCommandError('subagent_isolation_invalid', `isolation 只能是 worktree（需要 Git）；不要隔离时省略这个参数。收到：${typeof value === 'string' ? value : JSON.stringify(value)}`)
}

export class SubagentService {
  private controller: SubagentController | null = null
  private loading?: Promise<SubagentController>
  private readonly startingWriters = new Map<string, number>()
  private watched: readonly string[] = []

  private async startDefaultWriter<T>(ctrl: SubagentController, cwd: string, start: (isolation: 'worktree' | 'shared-cwd') => Promise<T>): Promise<{ result: T; note?: string }> {
    const root = resolve(cwd)
    const claimed = this.startingWriters.get(root) ?? 0
    this.startingWriters.set(root, claimed + 1)
    try {
      if (claimed === 0 && !ctrl.hasActiveWriter(root)) return { result: await start('shared-cwd') }
      const repo = await findGitRoot(root)
      if (repo && await hasGitCommit(repo)) return { result: await start('worktree'), note: AUTO_WORKTREE_NOTE }
      return { result: await start('shared-cwd'), note: SHARED_WRITER_NOTE }
    } finally {
      const left = (this.startingWriters.get(root) ?? 1) - 1
      if (left > 0) this.startingWriters.set(root, left)
      else this.startingWriters.delete(root)
    }
  }

  constructor(private readonly deps: SubagentServiceDeps) {}

  current(): SubagentController | null {
    return this.controller
  }

  watch(ids: readonly string[]): void {
    this.watched = [...ids]
    this.controller?.watch(this.watched)
  }

  async get(): Promise<SubagentController> {
    if (this.loading) return this.loading
    if (this.controller) return this.controller
    this.loading = this.createController()
    try { return await this.loading } finally { this.loading = undefined }
  }

  private async createController(): Promise<SubagentController> {
    const s = await getSettings()
    this.controller = new SubagentController({
      cwd: s.cwd,
      piBin: s.piBin,
      pruneHistory: async () => (await getSettings()).subagentHistoryPrune !== false,
      autoCompactTokens: async () => (await getSettings()).autoCompactTokens ?? DEFAULT_AUTO_COMPACT_TOKENS,
      providerProtocolEnv: async () => {
        const current = await getSettings()
        return {
          PI_PROVIDER_FAST_MODE: fastModeEnv(false),
          PI_PROVIDER_THINKING_DISPLAY: current.thinkingDisplay === 'updates' ? 'updates' : 'summarized',
          PI_PROVIDER_NATIVE_WEB_SEARCH: current.nativeWebSearch === true ? '1' : '0'
        }
      },
      extensions: [this.deps.preambleExtension?.(), this.deps.codemodeExtension?.(), this.deps.shellExtension?.(), this.deps.guardExtension?.(), this.deps.guideExtension?.(), ...(this.deps.providerExtensions?.() ?? [])].filter((path): path is string => !!path),
      ...(this.deps.readOnlyExtension?.() && this.deps.runReadOnlyCommand ? { readOnlyExtension: this.deps.readOnlyExtension(), runReadOnlyCommand: this.deps.runReadOnlyCommand } : {}),
      ...(this.deps.previewHtml ? { previewHtml: this.deps.previewHtml } : {}),
      ...(this.deps.exportVideo ? { exportVideo: this.deps.exportVideo } : {}),
      ...(this.deps.exportImage ? { exportImage: this.deps.exportImage } : {}),
      confirmDanger: (params, cwd, origin, signal) => this.deps.confirmDanger?.(params, cwd, origin, signal) ?? Promise.resolve(false),
      dangerPrefs: () => dangerGuardPrefs(),
      recordDangerReview: (review, origin) => this.deps.recordDangerReview?.(review, origin),
      approveAntigravity: this.deps.approveAntigravity,
      ...(this.deps.resolveModelApi ? { resolveModelApi: (label, origin) => this.deps.resolveModelApi!(label, origin) } : {}),
      ...(this.deps.quotaWatch ? { quotaWatch: this.deps.quotaWatch } : {}),
      onChange: (run, patch) => this.deps.onChange(run, patch),
      onWorkEnd: (cwd, sessionId) => void getSettings().then((settings) => settings.checkpointsEnabled !== false && noteTurnEnd(cwd, sessionId)).catch(() => undefined),
      ...(this.deps.onPatch ? { onPatch: (payload) => this.deps.onPatch?.(payload) } : {}),
      onRemove: (id) => this.deps.onRemove(id),
      onFinished: (run, activation) => this.deps.onFinished?.(run, activation),
      onRecovered: (run) => this.deps.onRecovered?.(run),
      onOvertime: (run, minutes) => this.deps.onOvertime?.(run, minutes),
      ...(this.deps.onEvent ? { onEvent: (runId, evt, run) => this.deps.onEvent?.(runId, evt, run) } : {})
    })
    this.controller.watch(this.watched)
    await this.controller.loadHistory()
    return this.controller
  }

  // 只读：派之前查可用模型与 --model 会命中哪个，用的是和 start 同一套匹配
  private async models(params: Record<string, unknown>, context: SubagentCommandContext): Promise<{ data?: unknown; summary: Record<string, unknown> }> {
    const models = await this.deps.listModels?.(context).catch(() => []) ?? []
    const query = typeof params.query === 'string' ? params.query.trim().slice(0, 200) : ''
    const resolved = query && this.deps.resolveModelLabel ? await this.deps.resolveModelLabel(query, context) : undefined
    const needle = query.toLowerCase()
    const shown = needle ? models.filter((model) => `${model.label} ${model.name ?? ''}`.toLowerCase().includes(needle) || (resolved?.ok && resolved.label === model.label)) : models
    const line = (model: SubagentModelChoice): string => [model.label, model.name && model.name !== model.label.split('/').pop() ? model.name : '', model.reasoning === false ? pick('不支持思考档', 'no thinking levels') : '', model.images === false ? pick('看不了图片', 'no image input') : ''].filter(Boolean).join(' · ')
    return {
      data: { query: query || undefined, resolved, sessionModel: context.model, models: shown },
      summary: {
        kind: 'subagent',
        action: 'models',
        count: shown.length,
        total: models.length,
        sessionModel: context.model,
        ...(query ? { query, match: resolved?.ok ? resolved.label || null : null, ...(resolved && !resolved.ok ? { error: resolved.error } : {}) } : {}),
        models: shown.slice(0, 60).map(line),
        note: pick(
          '只读查询，没有派出子代理。start --model 照抄 match 或列表里的完整名称；不传 --model 时跟随当前会话模型。不传 --thinking 时 DeepSeek V4.1 Flash 用 high，其余用 pi 的 defaultThinkingLevel。',
          'Read-only lookup; no subagent was started. Copy match or a full name from the list into start --model; without --model the session model is used. Without --thinking, DeepSeek V4.1 Flash uses high and others use pi defaultThinkingLevel.'
        )
      }
    }
  }

  private async attachedImages(params: Record<string, unknown>, model: string | undefined, context: SubagentCommandContext, fork = false): Promise<AttachedImages | undefined> {
    const refs = parseSubagentImageRefs(params.images)
    if (!refs.length) return undefined
    if (fork && refs.some(isSessionImageRef)) {
      throw new CapabilityCommandError('subagent_fork_images', pick('fork 子代理已经带着当前对话里的图，不用再传 图1 这类编号；要补别的图片就写文件路径', 'Forked subagents already have the images in this conversation. Omit img1-style references; use file paths for other images.'))
    }
    const sight = model ? (await this.deps.listModels?.(context).catch(() => []) ?? []).find((item) => item.label === model)?.images : undefined
    if (sight === false) {
      throw new CapabilityCommandError(NO_IMAGE_INPUT_CODE, noImageInputError(model))
    }
    return resolveSubagentImages(refs, {
      cwd: context.cwd,
      messages: this.deps.sessionMessages?.(context),
      ...(context.imagesBefore !== undefined ? { before: context.imagesBefore } : {})
    })
  }

  private async startFork(
    ctrl: SubagentController,
    task: string,
    requested: string | undefined,
    readOnly: boolean,
    isolation: unknown,
    briefInput: unknown,
    context: SubagentCommandContext,
    memoryConfirmed: boolean,
    params: Record<string, unknown>
  ): Promise<{ data?: unknown; summary: Record<string, unknown> }> {
    if (readOnly || isolation === 'worktree') {
      throw new CapabilityCommandError('subagent_fork_isolation', 'fork 子代理只在当前目录运行，不能和 --read-only 或 --isolation worktree 一起用；需要只读或隔离时改派普通子代理')
    }
    const source = this.deps.forkSource?.(context) ?? 'fork 子代理不可用：找不到来源会话'
    if (typeof source === 'string') throw new CapabilityCommandError('subagent_fork_unavailable', source)
    if (requested && requested !== source.model) {
      const resolved = this.deps.resolveModelLabel ? await this.deps.resolveModelLabel(requested, context) : undefined
      if (!resolved?.ok || resolved.label !== source.model) {
        throw new CapabilityCommandError('subagent_fork_model', `fork 子代理沿用当前会话的模型 ${source.model}，不能改用 ${requested}；需要别的模型时改派普通子代理`)
      }
    }
    const tooLarge = forkContextError(source)
    if (tooLarge) throw new CapabilityCommandError('subagent_fork_context', tooLarge)
    const attached = await this.attachedImages(params, source.model, context, true)
    const result = await ctrl.start(withSubagentImageLegend(task, attached?.labels ?? []), source.model, 'shared-cwd', briefInput, source, { ...context, memoryConfirmed, ...(attached ? { images: attached.images } : {}) })
    if (!result.ok || !result.run) throw new CapabilityCommandError(result.code ?? 'subagent_start_failed', result.error ?? '子代理启动失败')
    return startSummary(result.run, undefined, attached)
  }

  async askSideQuestion(question: string, context: SubagentCommandContext): Promise<{ ok: boolean; error?: string; run?: SubagentRun }> {
    const text = question.trim()
    if (!text) return { ok: false, error: pick('在 /btw 后写上问题', 'Write a question after /btw') }
    if (text.length > 12_000) return { ok: false, error: pick('问题不能超过 12000 个字符', 'The question cannot exceed 12000 characters') }
    const extension = this.deps.sideQuestionExtension?.()
    if (!extension) return { ok: false, error: pick('旁路快问暂不可用', 'Side questions are unavailable') }
    const source = this.deps.forkSource?.(context) ?? pick('找不到当前会话，不能旁路快问', 'No current session for a side question')
    if (typeof source === 'string') return { ok: false, error: source }
    const ctrl = await this.get()
    ctrl.setContext(context)
    return ctrl.start(text, source.model, 'shared-cwd', { title: pick('旁路快问', 'Side question') }, sideQuestionForkSource(source, extension), context)
  }

  readonly capabilityHost: SubagentCommandHost = {
    run: (command, params, context, signal) => this.run(command, params, context, signal)
  }

  private async run(...[command, params, context, signal]: Parameters<SubagentCommandHost['run']>): ReturnType<SubagentCommandHost['run']> {
    if (command === 'subagent.models') return this.models(params, context)
    const ctrl = await this.get()
    ctrl.setContext(context)

    if (command === 'subagent.start') {
      const task = typeof params.task === 'string' ? params.task.trim() : ''
      if (!task) {
        throw new CapabilityCommandError(
          'subagent_task_required',
          'subagent start 需要 task'
        )
      }
      const requested = typeof params.model === 'string' && params.model.trim() && params.model.length <= 200 ? params.model.trim() : undefined
      const readOnlyArgs = [params.readOnly, params['read-only']].filter((value) => value !== undefined)
      if (readOnlyArgs.some((value) => value !== true && value !== false && value !== 'true' && value !== 'false')) {
        throw new CapabilityCommandError('subagent_read_only_invalid', 'read-only 只能是 true 或 false')
      }
      const readOnly = readOnlyArgs.some((value) => value === true || value === 'true')
      const title = typeof params.title === 'string' ? params.title.replace(/\s+/g, ' ').trim().slice(0, 200) || undefined : undefined
      const briefInput = title && (!params.brief || typeof params.brief === 'object') ? { ...(params.brief as Record<string, unknown> | undefined), title } : params.brief
      const thinkingParam = params.thinkingLevel ?? params.thinking
      const thinkingLevel = typeof thinkingParam === 'string' && thinkingParam.trim() ? thinkingParam.trim().toLowerCase() : undefined
      if (thinkingParam !== undefined && (!thinkingLevel || !THINKING_LEVELS.includes(thinkingLevel))) {
        throw new CapabilityCommandError('subagent_thinking_invalid', pick(`thinking 只能是 ${THINKING_LEVELS.join(' / ')}`, `thinking must be one of ${THINKING_LEVELS.join(' / ')}`))
      }
      const fastMode = fastModeParam(params)
      if (params.fork === true && fastMode !== undefined) {
        throw new CapabilityCommandError('subagent_fork_fast', pick('fork 子代理沿用当前会话的快速模式，不能再传 --fast 或 --no-fast', 'Forked subagents inherit the current session’s fast mode. Omit --fast and --no-fast.'))
      }
      if (params.fork === true && thinkingLevel) {
        throw new CapabilityCommandError('subagent_fork_thinking', 'fork 子代理沿用当前会话的思考档，不能再传 --thinking；需要别的档位时改派普通子代理')
      }
      const isolation = parseIsolation(params.isolation)
      const memoryConfirmed = memoryConfirmedParam(params)
      if (params.fork === true) return this.startFork(ctrl, task, requested, readOnly, isolation, briefInput, context, memoryConfirmed, params)
      let model = requested
      if (this.deps.resolveModelLabel) {
        const resolved = await this.deps.resolveModelLabel(requested ?? '', context)
        if (!resolved.ok) throw new CapabilityCommandError('subagent_model_ambiguous', resolved.error)
        model = resolved.label || undefined
      }
      if (signal?.aborted) throw new CapabilityCommandError('cancelled', pick('父会话已停止，未派发子代理', 'The parent session stopped; no subagent was started'))
      if (context.fromAntigravity && model?.startsWith('antigravity/')) throw new CapabilityCommandError('subagent_model_invalid', pick('Antigravity 只可从此入口派发 Pi 子代理', 'Antigravity can only delegate to Pi subagents through this entry point'))
      const extensionSkip = this.deps.extensionSkip?.(context) ?? null
      const attached = await this.attachedImages(params, model ?? (context.fromAntigravity ? undefined : context.model), context)
      const taskText = withSubagentImageLegend(task, attached?.labels ?? [])
      const startContext = { ...context, ...(attached ? { images: attached.images } : {}), ...(fastMode !== undefined ? { fastMode } : {}), ...(context.fromAntigravity && signal ? { launchSignal: signal } : {}), ...(model ? { modelPinned: true } : {}), ...(thinkingLevel ? { thinkingLevel } : {}), ...(extensionSkip ? { extensionSkip } : {}), ...(memoryConfirmed ? { memoryConfirmed } : {}), ...(params.mcp === true || params.mcp === 'true' ? { mcp: true } : {}) }
      if (!requested && !context.fromAntigravity) model = await this.deps.allocateModel?.(context.model) ?? model
      if (signal?.aborted) throw new CapabilityCommandError('cancelled', pick('父会话已停止，未派发子代理', 'The parent session stopped; no subagent was started'))
      const autoIsolate = !readOnly && !isolation && (params.isolation === undefined || params.isolation === null || params.isolation === '')
      const started = autoIsolate
        ? await this.startDefaultWriter(ctrl, context.cwd, (choice) => ctrl.start(taskText, model ?? (context.fromAntigravity ? undefined : context.model), choice, briefInput, undefined, startContext))
        : { result: await ctrl.start(taskText, model ?? (context.fromAntigravity ? undefined : context.model), readOnly ? 'controlled-cwd' : isolation === 'worktree' ? 'worktree' : 'shared-cwd', briefInput, undefined, startContext) }
      const result = started.result
      if (!result.ok || !result.run) {
        throw new CapabilityCommandError(
          result.code ?? 'subagent_start_failed',
          result.error ?? '子代理启动失败'
        )
      }
      return startSummary(result.run, 'note' in started ? started.note : undefined, attached)
    }

    if (command === 'subagent.list') {
      const runs = ctrl.list().filter((run) => !!context.parentSessionId && run.parentSessionId === context.parentSessionId && ctrl.parentOwns(run.id, context.parentSessionId))
      const active = runs.filter((run) => run.status === 'running' || run.status === 'starting')
      const withTranscript = params.transcript === true || params.transcript === 'true'
      return {
        data: withTranscript ? runs : runs.map(({ transcript, ...rest }) => ({ ...rest, transcriptMessages: transcript?.length ?? 0 })),
        summary: {
          kind: 'subagent',
          action: 'list',
          count: runs.length,
          active: active.length,
          memory: ctrl.memoryRoom(),
          runs: runs.map((run) => ({
            id: run.id,
            status: run.status,
            fastMode: run.fastMode,
            latestActivity: run.latestActivity,
            ...(run.userMessages?.length ? { userMessages: run.userMessages } : {})
          }))
        }
      }
    }

    const id = normalizeSubagentId(params.id)
    if (!id) {
      throw new CapabilityCommandError(
        'subagent_id_required',
        '该子代理动作需要合法的 id（例如 sub-a1b2c3d4）'
      )
    }

    if (command === 'subagent.get' || command === 'subagent.stop' || command === 'subagent.merge' || command === 'subagent.discard' || command === 'subagent.set_model') {
      if (!ctrl.parentOwns(id, context.parentSessionId)) {
        throw new CapabilityCommandError('subagent_not_found', `找不到当前会话的子代理：${id}`)
      }
    }

    if (command === 'subagent.get') {
      const run = await ctrl.getFull(id)
      if (!run || run.parentSessionId !== context.parentSessionId) {
        throw new CapabilityCommandError(
          'subagent_not_found',
          `找不到子代理：${id}`
        )
      }
      const withTranscript = params.transcript === true || params.transcript === 'true'
      if (run.status !== 'running' && run.status !== 'starting') markSubagentResultRead(id, run.endedAt)
      const compact = compactSubagentRun(run)
      const live = run.status === 'running' || run.status === 'starting'
      return {
        data: withTranscript ? { ...run, finalMessage: compact.finalMessage } : compact,
        summary: {
          kind: 'subagent',
          action: 'get',
          id: run.id,
          status: run.status,
          fastMode: run.fastMode,
          latestActivity: run.latestActivity,
          ...(run.quotaWait ? { quotaWait: run.quotaWait } : {}),
          transcript: run.transcript.length,
          ...(run.userMessages?.length ? { userMessages: run.userMessages } : {}),
          toolCalls: run.toolCalls ?? 0,
          changedFiles: compact.changedFiles,
          ...(live ? { recentNotes: recentNotes(run) } : { finalMessage: String(compact.finalMessage ?? '').slice(0, 400) }),
          ...(!live && String(compact.finalMessage ?? '').length > 400 ? { finalMessageTruncated: true, finalMessageFull: `全文在 resultFile 的 finalMessage；也可用 yan subagent get --id ${run.id} --final 直接输出` } : {}),
          review: run.review,
          ...subagentOutputsSummary(run),
          ...(run.resumable ? { resumable: run.resumable.ok, ...(run.resumable.reason ? { resumeBlockedBy: run.resumable.reason } : {}) } : {})
        }
      }
    }

    if (command === 'subagent.send') {
      const message = typeof params.message === 'string' ? params.message.trim() : ''
      if (!message) {
        throw new CapabilityCommandError('subagent_message_required', 'subagent send 需要 message')
      }
      const rawMode = typeof params.mode === 'string' ? params.mode.trim().toLowerCase() : ''
      if (rawMode && rawMode !== 'steer' && rawMode !== 'follow-up' && rawMode !== 'followup') {
        throw new CapabilityCommandError('subagent_mode_invalid', 'mode 只能是 steer 或 follow-up')
      }
      const mode = rawMode === 'follow-up' || rawMode === 'followup' ? 'followUp' : 'steer'
      const requested = typeof params.model === 'string' && params.model.trim() && params.model.length <= 200 ? params.model.trim() : undefined
      if (params.model !== undefined && !requested) {
        throw new CapabilityCommandError('subagent_model_invalid', pick('model 参数无效', 'Invalid model argument'))
      }
      const thinkingParam = params.thinkingLevel ?? params.thinking
      const thinkingLevel = typeof thinkingParam === 'string' && thinkingParam.trim() ? thinkingParam.trim().toLowerCase() : undefined
      if (thinkingParam !== undefined && (!thinkingLevel || !THINKING_LEVELS.includes(thinkingLevel))) {
        throw new CapabilityCommandError('subagent_thinking_invalid', pick(`thinking 只能是 ${THINKING_LEVELS.join(' / ')}`, `thinking must be one of ${THINKING_LEVELS.join(' / ')}`))
      }
      let model = requested
      if (requested && this.deps.resolveModelLabel) {
        const resolved = await this.deps.resolveModelLabel(requested, context)
        if (!resolved.ok) throw new CapabilityCommandError('subagent_model_ambiguous', resolved.error)
        model = resolved.label || undefined
      }
      if (signal?.aborted) throw new CapabilityCommandError('cancelled', pick('父会话已停止，未续派子代理', 'The parent session stopped; subagent message was not sent'))
      if (context.fromAntigravity && model?.startsWith('antigravity/')) {
        throw new CapabilityCommandError('subagent_model_invalid', pick('Antigravity 只可从此入口操作 Pi 子代理模型', 'Antigravity can only select Pi models through this entry point'))
      }
      const writableArg = params.writable
      if (writableArg !== undefined && writableArg !== true && writableArg !== false && writableArg !== 'true' && writableArg !== 'false') {
        throw new CapabilityCommandError('subagent_writable_invalid', pick('writable 只能是 true 或 false', 'writable must be true or false'))
      }
      const writable = writableArg === true || writableArg === 'true'
      const isolationGiven = !(params.isolation === undefined || params.isolation === null || params.isolation === '')
      if (isolationGiven && !writable) {
        throw new CapabilityCommandError('subagent_isolation_invalid', pick('send 的 isolation 只在 --writable 时使用', 'isolation on send is only used with --writable'))
      }
      const fastMode = fastModeParam(params)
      const attached = params.images === undefined ? undefined : await this.attachedImages(params, model ?? ctrl.get(id)?.model, context)
      const text = withSubagentImageLegend(message, attached?.labels ?? [])
      const sendOptions = { ...(attached ? { images: attached.images } : {}), ...(fastMode !== undefined ? { fastMode } : {}), parentSessionId: context.parentSessionId, from: 'parent' as const, ...(model ? { model } : {}), ...(thinkingLevel ? { thinkingLevel } : {}), ...(memoryConfirmedParam(params) ? { memoryConfirmed: true } : {}), ...(params.mcp === true || params.mcp === 'true' ? { mcp: true } : {}) }
      const sendWith = (isolation?: 'worktree' | 'shared-cwd') => ctrl.send(id, text, mode, { ...sendOptions, ...(isolation ? { isolation } : {}) })
      const sent = !writable
        ? { result: await sendWith() }
        : isolationGiven
          ? { result: await sendWith(parseIsolation(params.isolation) === 'worktree' ? 'worktree' : 'shared-cwd') }
          : await this.startDefaultWriter(ctrl, ctrl.get(id)?.cwd ?? context.cwd, sendWith)
      const result = sent.result
      if (!result.ok || !result.run) {
        throw new CapabilityCommandError(result.code ?? 'subagent_send_failed', result.error ?? `追加信息失败：${id}`)
      }
      return {
        data: result.run,
        summary: {
          kind: 'subagent',
          action: 'send',
          id,
          ...(result.run.brief?.title ? { title: result.run.brief.title } : {}),
          ...attachedSummary(attached),
          mode: result.delivery === 'resumed' ? 'resume' : mode === 'followUp' ? 'follow-up' : 'steer',
          delivery: result.delivery,
          fastMode: result.run.fastMode,
          status: result.run.status,
          model: result.run.model,
          ...(result.run.thinkingLevel ? { thinkingLevel: result.run.thinkingLevel } : {}),
          ...(writable ? { isolation: result.run.isolation } : {}),
          ...(result.run.userMessages?.length ? { userMessages: result.run.userMessages } : {}),
          ...('note' in sent && sent.note ? { note: sent.note } : {}),
          latestActivity: result.run.latestActivity
        }
      }
    }

    if (command === 'subagent.set_model') {
      const requested = typeof params.model === 'string' && params.model.trim() && params.model.length <= 200 ? params.model.trim() : undefined
      if (params.model !== undefined && !requested) {
        throw new CapabilityCommandError('subagent_model_invalid', pick('model 参数无效', 'Invalid model argument'))
      }
      const thinkingParam = params.thinkingLevel ?? params.thinking
      const thinkingLevel = typeof thinkingParam === 'string' && thinkingParam.trim() ? thinkingParam.trim().toLowerCase() : undefined
      if (thinkingParam !== undefined && (!thinkingLevel || !THINKING_LEVELS.includes(thinkingLevel))) {
        throw new CapabilityCommandError('subagent_thinking_invalid', pick(`thinking 只能是 ${THINKING_LEVELS.join(' / ')}`, `thinking must be one of ${THINKING_LEVELS.join(' / ')}`))
      }
      if (!requested && !thinkingLevel) {
        throw new CapabilityCommandError('subagent_model_required', pick('subagent set_model 需要 model 或 thinkingLevel', 'subagent set_model needs model or thinkingLevel'))
      }
      let model = requested
      if (requested && this.deps.resolveModelLabel) {
        const resolved = await this.deps.resolveModelLabel(requested, context)
        if (!resolved.ok) throw new CapabilityCommandError('subagent_model_ambiguous', resolved.error)
        model = resolved.label || undefined
      }
      if (signal?.aborted) throw new CapabilityCommandError('cancelled', pick('父会话已停止，未切换子代理模型', 'The parent session stopped; subagent model was not changed'))
      if (context.fromAntigravity && model?.startsWith('antigravity/')) {
        throw new CapabilityCommandError('subagent_model_invalid', pick('Antigravity 只可从此入口操作 Pi 子代理模型', 'Antigravity can only select Pi models through this entry point'))
      }
      const result = await ctrl.setModel(id, { parentSessionId: context.parentSessionId, from: 'parent', ...(model ? { model } : {}), ...(thinkingLevel ? { thinkingLevel } : {}) })
      if (!result.ok || !result.run) {
        throw new CapabilityCommandError('subagent_set_model_failed', result.error ?? pick(`切换子代理模型失败：${id}`, `Failed to change subagent model: ${id}`))
      }
      return {
        data: result.run,
        summary: {
          kind: 'subagent',
          action: 'set-model',
          id,
          ...(result.run.brief?.title ? { title: result.run.brief.title } : {}),
          status: result.run.status,
          model: result.run.model,
          ...(result.run.thinkingLevel ? { thinkingLevel: result.run.thinkingLevel } : {}),
          applied: result.applied,
          latestActivity: result.run.latestActivity
        }
      }
    }

    if (command === 'subagent.merge' || command === 'subagent.discard') {
      const target = ctrl.get(id)
      if (target?.isolation !== 'worktree') {
        throw new CapabilityCommandError('subagent_not_worktree', '只有 worktree 子代理有待处置的改动')
      }
      const merging = command === 'subagent.merge'
      if (merging) {
        const escaping = (target.diff?.paths ?? []).find((path) => !patchPathInside(path))
        if (escaping) {
          throw new CapabilityCommandError('subagent_merge_outside_project', `补丁里有项目目录之外的路径，不合并：${escaping}`)
        }
      }
      const dropOutputs = [params['drop-outputs'], params.dropOutputs].some((value) => value === true || value === 'true')
      const result = merging ? await ctrl.merge(id) : await ctrl.discard(id, { dropOutputs })
      if (!result.ok) {
        if (merging && result.cleanupPending) throw new CapabilityCommandError('subagent_merge_cleanup_pending', result.error ?? `补丁已合并，工作树没能清理：${id}`)
        throw new CapabilityCommandError(
          merging ? 'subagent_merge_failed' : 'subagent_discard_failed',
          merging ? `${result.error ?? `合并失败：${id}`}。工作树已保留；可用 yan subagent send --id ${id} 让它基于最新代码解决冲突后再合并，或 yan subagent discard --id ${id} 放弃` : result.error ?? `放弃失败：${id}`
        )
      }
      const run = ctrl.get(id)
      // 主会话已经亲手合并或放弃了这个子代理的改动，等着发的完成通知没必要再把它叫起来
      markSubagentResultRead(id)
      const outputs = { ...subagentOutputsSummary(run, result.outputs, !merging && dropOutputs), ...(await savedOutputsUsage(run?.savedOutputsPath)) }
      return {
        data: run ? { ...run, ...(result.outputs ? { savedOutputs: result.outputs } : {}) } : run,
        summary: { kind: 'subagent', action: merging ? 'merge' : 'discard', id, review: run?.review, ...(result.warning ? { warning: result.warning } : {}), ...outputs }
      }
    }

    if (command === 'subagent.stop') {
      const result = await ctrl.stop(id)
      if (!result.ok) {
        throw new CapabilityCommandError(
          'subagent_stop_failed',
          result.error ?? `停止子代理失败：${id}`
        )
      }
      const run = ctrl.get(id)
      return {
        data: run,
        summary: {
          kind: 'subagent',
          action: 'stop',
          id,
          status: run?.status ?? 'stopped'
        }
      }
    }

    throw new CapabilityCommandError(
      'not_implemented',
      `命令已登记但尚未实现：${command}`
    )
  }
}
