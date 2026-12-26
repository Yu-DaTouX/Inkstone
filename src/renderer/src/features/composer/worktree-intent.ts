import { create } from 'zustand'
import { ANTIGRAVITY_PROVIDER } from '../../../../shared/antigravity'
import type { ExpectedRuntimeOwner, SessionState } from '../../../../shared/ipc'
import { pick } from '../../../../shared/ui-lang'
import { composerDraftForView, composerDraftKey, composerSubmitIdentity, sameComposerView, type ComposerSubmitIdentity } from '../../state/composer-recovery'
import { sessionSettingKey, sessionSettingsPending, sessionSettingsSettled } from '../../state/session-setting-changes'
import { expectedRuntimeFor } from '../../state/slices/runtime'
import { useStore } from '../../state/store'
import type { SubmittingMessage } from '../../state/submitting-messages'
import { beginWorktreeLaunch, endWorktreeLaunch, settleWorktreeLaunch } from '../../state/worktree-setups'
import { loadDraft, restoreDraft, saveDraft } from './draft-store'

const useIntent = create<{ runId: string | null; starting: Record<string, number> }>(() => ({ runId: null, starting: {} }))
type WorktreeView = { runId?: string; sessionId?: string }
type InheritedSelection = { modelId: string; mode?: string; effort?: string }
type CapabilityResult = { ok: boolean; error?: string }
const pendingSelections = new Map<string, { view: WorktreeView; selection: InheritedSelection }>()

export function useWorktreeIntended(runId: string | undefined): boolean {
  return useIntent((s) => !!runId && s.runId === runId)
}

export function useWorktreeStarting(runId: string | undefined): boolean {
  return useIntent((s) => !!runId && (s.starting[runId] ?? 0) > 0)
}

export function isWorktreeStarting(runId: string | undefined): boolean {
  return !!runId && (useIntent.getState().starting[runId] ?? 0) > 0
}

function markStarting(runId: string, delta: 1 | -1): void {
  useIntent.setState((s) => {
    const next = (s.starting[runId] ?? 0) + delta
    const starting = { ...s.starting }
    if (next > 0) starting[runId] = next
    else delete starting[runId]
    return { starting }
  })
}

export function setWorktreeIntent(runId: string | null): void {
  useIntent.setState({ runId })
}

export async function inheritAntigravitySelection(selection: InheritedSelection, ports: {
  current: () => boolean
  snapshot: () => SessionState | null
  select: (modelId: string) => Promise<CapabilityResult>
  setMode: (mode: string) => Promise<CapabilityResult>
  setThinking: (effort: string) => Promise<CapabilityResult>
}): Promise<CapabilityResult> {
  const matchesModel = (state: SessionState | null) => state?.model?.provider === ANTIGRAVITY_PROVIDER && state.model.id === selection.modelId
  const changed = { ok: false, error: pick('工作树会话已变化。', 'The worktree session changed.') }
  const step = (result: CapabilityResult): CapabilityResult | null =>
    !result.ok ? { ok: false, error: result.error ?? pick('设置未被接受。', 'The setting was not accepted.') } : ports.current() ? null : changed
  if (!ports.current()) return changed
  if (!matchesModel(ports.snapshot())) {
    const failed = step(await ports.select(selection.modelId))
    if (failed) return failed
  }
  if (selection.mode && ports.snapshot()?.antigravity?.mode !== selection.mode) {
    const failed = step(await ports.setMode(selection.mode))
    if (failed) return failed
  }
  if (selection.effort && ports.snapshot()?.antigravity?.thinking?.current !== selection.effort) {
    const failed = step(await ports.setThinking(selection.effort))
    if (failed) return failed
  }
  const final = ports.snapshot()
  if (!ports.current()) return changed
  if (!final) return { ok: true }
  return matchesModel(final) &&
    (!selection.mode || final.antigravity?.mode === selection.mode) &&
    (!selection.effort || final.antigravity?.thinking?.current === selection.effort)
    ? { ok: true }
    : { ok: false, error: pick('新会话没有确认 Antigravity 模型、权限档或思考档。', 'The new session did not confirm the Antigravity model, permission mode, or effort.') }
}

export type WorktreeOutcome =
  | { kind: 'none' }
  | { kind: 'failed'; restored?: boolean }
  | { kind: 'created'; identity: ComposerSubmitIdentity; expected: ExpectedRuntimeOwner; shown: () => boolean; origin: ComposerSubmitIdentity; originRunId: string | null; handoff: () => void }

export interface WorktreeLaunchInput {
  text: string
  images?: { data: string; mimeType: string }[]
  onStart: () => void
}

const NONE: WorktreeOutcome = { kind: 'none' }
const FAILED: WorktreeOutcome = { kind: 'failed' }

async function ownerOf(runId: string, generation?: number): Promise<ExpectedRuntimeOwner | null> {
  await useStore.getState().syncRunners()
  const owner = expectedRuntimeFor(useStore.getState(), { draftKey: '', runId })
  if (!owner || owner.runId !== runId || owner.generation === undefined) return null
  return generation === undefined || owner.generation === generation ? owner : null
}

function runtimeSession(runId: string): SessionState | null {
  const s = useStore.getState()
  if (!s.peekedPath && !s.peekedSessionId && s.activeRunnerId === runId && s.session) return s.session
  return Object.values(s.sessionRuntimes).find((entry) => entry.runtime.runId === runId)?.session ?? null
}

function runtimeAlive(owner: ExpectedRuntimeOwner): boolean {
  return useStore.getState().runners.some((item) => (item.runId ?? item.id) === owner.runId && (item.generation === undefined || item.generation === owner.generation))
}

async function applySelection(owner: ExpectedRuntimeOwner, selection: InheritedSelection, shown: () => boolean): Promise<boolean> {
  const report = (error?: string) => {
    useStore.getState().notify('error', [shown()
      ? pick('工作树已创建，但未能继承 Antigravity 设置。草稿已保留，再次发送会重试继承。', 'Worktree created, but Antigravity settings could not be inherited. Your draft was kept; sending again retries setup.')
      : pick('工作树会话没能完成 Antigravity 设置，消息没有发出，草稿留在原会话。', 'The worktree session could not finish Antigravity setup. The message was not sent; your draft stays in the original session.'),
    error].filter(Boolean).join(' '))
    return false
  }
  const call = (action: (expected: ExpectedRuntimeOwner) => Promise<CapabilityResult>) => action({ runId: owner.runId, generation: owner.generation })
  try {
    const result = await inheritAntigravitySelection(selection, {
      current: () => runtimeAlive(owner),
      snapshot: () => runtimeSession(owner.runId),
      select: (id) => call((expected) => window.yan.setModel(ANTIGRAVITY_PROVIDER, id, expected)),
      setMode: (mode) => call((expected) => window.yan.antigravity.setMode(mode, expected)),
      setThinking: (effort) => call((expected) => window.yan.setThinking(effort, expected))
    })
    return result.ok || report(result.error)
  } catch (error) {
    return report(error instanceof Error ? error.message : String(error))
  }
}

export async function materializeWorktreeIntent(launch?: WorktreeLaunchInput): Promise<WorktreeOutcome> {
  const initial = useStore.getState()
  const settingKey = sessionSettingKey(initial)
  if (sessionSettingsPending(settingKey)) {
    await sessionSettingsSettled(settingKey)
    const current = useStore.getState()
    if (initial.peekedPath || current.peekedPath) {
      if (!sameComposerView(current, composerSubmitIdentity(initial))) return FAILED
    }
    const activated = initial.peekedPath && initial.pendingActivation && !current.pendingActivation
    if (!activated && current.activeRunnerId !== initial.activeRunnerId) return FAILED
  }
  const before = useStore.getState()
  const active = before.activeRunnerId
  const pending = active && pendingSelections.get(active)
  if (active && pending && isCreatedWorktreeView(pending.view)) {
    const owner = await ownerOf(active)
    if (!owner || !(await applySelection(owner, pending.selection, () => isCreatedWorktreeView(pending.view)))) return FAILED
    pendingSelections.delete(active)
    return NONE
  }
  const wanted = useIntent.getState().runId
  if (!wanted || active !== wanted || before.peekedPath || before.peekedSessionId) return NONE
  const runner = before.runners.find((item) => (item.runId ?? item.id) === active)
  if (!runner) return NONE
  setWorktreeIntent(null)
  const fresh = before.messages.length === 0 && !before.session?.messageCount && !before.session?.isStreaming && !before.session?.isAgentRunning
  if (!fresh || runner.isolationBranch) return NONE
  const origin = composerSubmitIdentity(before)
  const key = origin.draftKey
  const draft = restoreDraft(before.sessionRuntimes[key], loadDraft(key)).text
  const attachments = before.attachments
  const model = before.session?.model
  const giveUp = (): WorktreeOutcome => {
    if (!useIntent.getState().runId) setWorktreeIntent(active)
    return FAILED
  }
  const tracked: string[] = [active]
  markStarting(active, 1)
  // 建工作树要几秒：先把这条消息挂成提交中气泡并显示分步进度，发出后交还给 send 自己的气泡。
  const launchId = launch ? crypto.randomUUID() : undefined
  let bubble: SubmittingMessage | undefined
  const replaceBubble = (next: SubmittingMessage | undefined): void => {
    const prev = bubble
    bubble = next
    useStore.setState((s) => ({ submittingMessages: [...s.submittingMessages.filter((item) => item !== prev), ...(next ? [next] : [])] }))
  }
  const dropLaunch = (): void => {
    if (bubble) replaceBubble(undefined)
    if (launchId) endWorktreeLaunch(launchId)
  }
  let handedOff = false
  try {
    if (launch && launchId) {
      replaceBubble({
        identity: origin,
        message: { id: `submitting-${launchId}`, role: 'user', text: launch.text, images: launch.images, timestamp: Date.now(), sourceCwd: before.session?.cwd },
        previousIds: before.messages.map((message) => message.id)
      })
      beginWorktreeLaunch(launchId, bubble!.message.id)
      launch.onStart()
    }
    const created = await before.newSession({ cwd: runner.cwd, projectId: runner.projectId, scope: runner.projectId ? 'project' : 'global', worktree: true, ...(launchId ? { setupId: launchId } : {}) })
    if (!created.ok || !created.runId) return giveUp()
    const runId = created.runId
    if (launchId && created.sessionId) {
      settleWorktreeLaunch(launchId, created.sessionId)
      if (bubble) replaceBubble({ ...bubble, identity: { draftKey: created.sessionId, sessionId: created.sessionId, runId } })
    }
    if (runId !== active) {
      tracked.push(runId)
      markStarting(runId, 1)
    }
    const shown = () => isCreatedWorktreeView(created)
    const first = await ownerOf(runId)
    if (!first) return giveUp()
    let nextKey = ''
    if (model?.provider === ANTIGRAVITY_PROVIDER) {
      const selection = { modelId: model.id, mode: before.session?.antigravity?.mode, effort: before.session?.antigravity?.thinking?.current }
      const live = new Set(useStore.getState().runners.map((item) => item.runId ?? item.id))
      for (const id of pendingSelections.keys()) if (!live.has(id) && id !== useStore.getState().activeRunnerId) pendingSelections.delete(id)
      pendingSelections.set(runId, { view: created, selection })
      if (shown()) {
        nextKey = composerDraftKey(useStore.getState())
        if (nextKey && nextKey !== key) {
          saveDraft(nextKey, { text: draft, attachments })
          useStore.getState().setSessionDraft(draft, nextKey)
        }
        if (attachments.length) useStore.setState({ attachments })
      }
      if (!(await applySelection(first, selection, shown))) {
        if (shown()) {
          const current = useStore.getState()
          const currentKey = composerDraftKey(current)
          const edited = composerDraftForView(current, currentKey).text
          if (draft && (!edited || edited === draft)) useStore.setState({ editorInject: { text: draft, mode: 'replace' } })
          if (attachments.length && !current.attachments.length) useStore.setState({ attachments })
          return { kind: 'failed', restored: true }
        }
        pendingSelections.delete(runId)
        if (nextKey && nextKey !== key) {
          saveDraft(nextKey, { text: '', attachments: [] })
          useStore.getState().setSessionDraft('', nextKey)
        }
        return giveUp()
      }
      pendingSelections.delete(runId)
    }
    const expected = await ownerOf(runId, first.generation)
    if (!expected) return giveUp()
    saveDraft(key, { text: '', attachments: [] })
    if (key) useStore.getState().setSessionDraft('', key)
    if (shown()) {
      if (attachments.length && model?.provider !== ANTIGRAVITY_PROVIDER) useStore.setState({ attachments })
    } else if (nextKey && nextKey !== key) {
      saveDraft(nextKey, { text: '', attachments: [] })
      useStore.getState().setSessionDraft('', nextKey)
    }
    const draftKey = expected.sessionId || `run:${runId}`
    handedOff = true
    return {
      kind: 'created',
      identity: { draftKey, sessionId: expected.sessionId, runId, generation: expected.generation },
      expected,
      shown,
      origin,
      originRunId: active,
      handoff: dropLaunch
    }
  } finally {
    if (!handedOff) dropLaunch()
    for (const id of tracked) markStarting(id, -1)
  }
}

export function isCreatedWorktreeView(created: { runId?: string; sessionId?: string }): boolean {
  const s = useStore.getState()
  return !s.peekedPath && !s.peekedSessionId && !!created.runId && s.activeRunnerId === created.runId &&
    (!s.session?.sessionId || !created.sessionId || s.session.sessionId === created.sessionId)
}
