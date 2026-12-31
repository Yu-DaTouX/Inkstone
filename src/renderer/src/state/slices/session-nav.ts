import type { PeekResult, SessionState, UIMessage } from '../../../../shared/ipc'
import { uiText } from '../../i18n/ui-text'
import { composerDraftKey, composerSubmitIdentity, sameComposerView, type ComposerSubmitIdentity } from '../composer-recovery'
import { beginSessionSwitch as markSessionSwitch, endSessionSwitch as unmarkSessionSwitch } from '../session-activation'
import { mergePeekedHistory, restorePreviewText } from '../session-message-merge'
import { migratePathDraft } from '../session-runtime'
import { sameSessionFile } from '../view-identity'
import { attachMessageImages, loadMessageImages } from '../message-images'
import { stripImageLegend } from '../../features/composer/image-refs'
import { rememberWorktreeSetup } from '../worktree-setups'
import { discardPendingMessagePatches, type Store } from '../store'
import { registerMemoryTrimmer, runMemoryTrim } from '../../lib/memory-trim'
import {
  EMPTY_QUEUE,
  findNewSessionSnapshot,
  findRuntimeSnapshot,
  findSnapshotByPath,
  hasComposerIdentity,
  nav,
  projectSnapshotKeepingHistory,
  sameSessionPath,
  sessionActionTarget,
  snapshotForView,
  switchToRuntimeSnapshot
} from './runtime'
import { piCall, pushNotice, type SliceContext } from './shared'

function markSwitchTiming(stage: 'start' | 'peeked' | 'painted' | 'selected'): void {
  const name = `yan:switch-${stage}`
  performance.clearMarks(name)
  performance.mark(name)
}

function beginSessionSwitch(gate: number): () => void {
  discardPendingMessagePatches()
  let resolve!: () => void
  const done = new Promise<void>((r) => { resolve = r })
  nav.switchInFlight = { gate, done }
  markSessionSwitch(gate)
  return () => {
    if (nav.switchInFlight?.gate === gate) nav.switchInFlight = null
    unmarkSessionSwitch(gate)
    resolve()
  }
}

function beginNewSession(): () => void {
  let resolve!: () => void
  const done = new Promise<void>((r) => { resolve = r })
  nav.newInFlight = done
  return () => {
    if (nav.newInFlight === done) nav.newInFlight = null
    resolve()
  }
}

export type SessionNavSlice = Pick<Store, 'compactCommand' | 'peekedPath' | 'peekedSessionId' | 'peekNote' | 'switchLoading' | 'pendingActivation' | 'newSession' | 'switchSession' | 'ensureActivated' | 'fork' | 'clone' | 'exportHtml' | 'compact' | 'stop'>

export function createSessionNavSlice({ set, get }: SliceContext): SessionNavSlice {
  let rollbackView: Partial<Store> | undefined
  const PREVIEW_CACHE_MAX_BYTES = 8 * 1024 * 1024
  const previews = new Map<string, PeekResult>()
  registerMemoryTrimmer((reason) => { if (reason === 'idle') previews.clear() })
  const keepPreview = (path: string, peek: PeekResult | null): void => {
    previews.delete(path)
    if (!peek?.version || !peek.messages.length || peek.bytes > PREVIEW_CACHE_MAX_BYTES) return
    previews.set(path, peek)
    let bytes = [...previews.values()].reduce((sum, value) => sum + value.bytes, 0)
    while (previews.size > 2 || bytes > PREVIEW_CACHE_MAX_BYTES) {
      const oldest = previews.keys().next().value!
      bytes -= previews.get(oldest)!.bytes
      previews.delete(oldest)
    }
  }
  return {
  compactCommand: null,
  peekedPath: null,
  peekedSessionId: null,
  peekNote: null,
  switchLoading: false,
  pendingActivation: null,
  newSession: async (target) => {
    nav.seq += 1
    discardPendingMessagePatches()
    runMemoryTrim()
    const gate = ++nav.gate
    const finishNewSession = beginNewSession()
    try {
    if (get().switchLoading) set({ switchLoading: false })
    const res = await piCall(() => window.yan.newSession(target))
    if (res.ok && res.worktree && res.sessionId) rememberWorktreeSetup(res.sessionId, res.worktree)
    if (gate !== nav.gate) {
      return res.ok
        ? { ok: true, sessionId: res.sessionId ?? undefined, runId: res.runId ?? res.id }
        : { ok: false, error: res.error }
    }
    if (!res.ok) {
      set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.newSessionFailed')) })
      return { ok: false, error: res.error }
    }
    const before = get()
    const arrived = findNewSessionSnapshot(
      before.sessionRuntimes,
      res.sessionId ?? undefined,
      res.runId ?? res.id,
      res.generation
    )
    nav.newView = res.sessionId && !arrived?.session ? { gate, sessionId: res.sessionId } : null
    set({
      ...(res.id || res.runId ? { activeRunnerId: res.runId ?? res.id } : {}),
      ...(arrived
        ? switchToRuntimeSnapshot(arrived)
        : {
            messages: [],
            session: null,
            todos: [],
            todoHistory: [],
            uiRequests: [],
            statuses: {},
            widgets: {},
            widgetPlacements: {},
            stats: null
          }),
      queue: arrived?.queue ?? EMPTY_QUEUE,
      pendingActivation: null,
      peekedPath: null,
      peekedSessionId: null,
      peekNote: null
    })
    void get().syncRunners()
    void get().reloadModels()
    void get().reloadCommands()
    await get().refreshSessions()
    return { ok: true, sessionId: res.sessionId ?? undefined, runId: res.runId ?? res.id }
    } finally {
      finishNewSession()
    }
  },
  switchSession: async (path) => {
    nav.seq += 1
    runMemoryTrim('switch')
    const continuing = nav.switchInFlight?.gate === nav.gate
    const gate = ++nav.gate
    const finishSwitch = beginSessionSwitch(gate)
    try {
    const findSummary = () => get().sessions.find((x) => x.path === path) ?? get().sessions.find((x) => sameSessionPath(x.path, path))
    let sum = findSummary()
    const cachedSnapshot = (sum?.id ? get().sessionRuntimes[sum.id] : undefined) ??
      findSnapshotByPath(get().sessionRuntimes, path)
    const cachedMessages = cachedSnapshot?.messages
    const left = get()
    const leftView = (rollbackView = (continuing ? rollbackView : undefined) ?? {
      peekedPath: left.peekedPath,
      peekedSessionId: left.peekedSessionId,
      peekNote: left.peekNote,
      messages: left.messages,
      session: left.session,
      stats: left.stats,
      queue: left.queue,
      todos: left.todos,
      todoHistory: left.todoHistory,
      uiRequests: left.uiRequests,
      statuses: left.statuses,
      widgets: left.widgets,
      widgetPlacements: left.widgetPlacements,
      pendingActivation: left.pendingActivation
    })
    set({
      peekedPath: path,
      peekedSessionId: sum?.id ?? cachedSnapshot?.runtime.sessionId ?? null,
      peekNote: null,
      switchLoading: !cachedMessages?.length,
      messages: cachedMessages ?? [],
      session: cachedSnapshot?.session ?? null,
      stats: cachedSnapshot?.stats ?? null,
      queue: cachedSnapshot?.queue ?? EMPTY_QUEUE,
      todos: cachedSnapshot?.todos ?? [],
      todoHistory: cachedSnapshot?.todoHistory ?? [],
      uiRequests: cachedSnapshot?.uiRequests ?? [],
      statuses: cachedSnapshot?.statuses ?? {},
      widgets: cachedSnapshot?.widgets ?? {},
      widgetPlacements: cachedSnapshot?.widgetPlacements ?? {}
    })

    markSwitchTiming('start')
    let recoveredId: string | undefined
    try {
      const cachedPeek = previews.get(path)
      const options = { trackSync: !cachedMessages?.length, ifVersion: cachedPeek?.version ?? null }
      let reply = await window.yan.peekSession(path, { ...options, shareTextBlocks: true })
      if (gate !== nav.gate) return
      if (reply && 'sharedText' in reply) {
        try { reply = restorePreviewText(reply) }
        catch { reply = await window.yan.peekSession(path, options) }
        if (gate !== nav.gate) return
      }
      const peek = reply && 'unchanged' in reply ? cachedPeek ?? null : reply
      keepPreview(path, peek)
      markSwitchTiming('peeked')
      if (peek) {
        const stableId = peek.sessionId ?? sum?.id
        const before = get()
        const migrated = migratePathDraft(before.sessionRuntimes, path, stableId)
        if (peek.damaged) {
          recoveredId = peek.sessionId
          // 先以磁盘恢复结果替换旧快照；只有 pi 无法认出文件头时才停止激活。
          set({
            messages: peek.messages,
            session: null,
            peekedPath: path,
            peekedSessionId: stableId ?? null,
            peekNote: { damaged: peek.damaged, truncated: peek.truncated, total: peek.total },
            pendingActivation: null,
            switchLoading: false,
            ...(migrated !== before.sessionRuntimes ? { sessionRuntimes: migrated } : {})
          })
          if (peek.damaged === 'header') return
        } else if (peek.messages.length) {
          set({
            messages: mergePeekedHistory(peek.messages, before.messages),
            peekedPath: path,
            peekedSessionId: stableId ?? null,
            peekNote: peek.truncated > 0 ? { truncated: peek.truncated, total: peek.total } : null,
            switchLoading: false,
            ...(migrated !== before.sessionRuntimes ? { sessionRuntimes: migrated } : {})
          })
        } else if (migrated !== before.sessionRuntimes) {
          set({ sessionRuntimes: migrated })
        }
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (gate === nav.gate) markSwitchTiming('painted')
        }))
      }
    } catch {
      if (gate !== nav.gate) return
    }
    if (get().switchLoading) set({ switchLoading: false })

    if (!sum && !cachedSnapshot?.session?.cwd) {
      await get().refreshSessions().catch(() => undefined)
      if (gate !== nav.gate) return
      sum = findSummary()
    }
    const cwd = sum?.cwd || cachedSnapshot?.session?.cwd || get().session?.cwd || get().settings?.cwd || ''
    const settings = get().settings
    const projectId = sum?.scope === 'global'
      ? undefined
      : (sum?.projectId ?? settings?.projects.find((project) => project.cwd.toLowerCase() === cwd.toLowerCase())?.id)
    const scope = sum?.scope ?? (projectId ? 'project' : 'global')
    const targetId = recoveredId ?? sum?.id
    const res = await piCall(() =>
      window.yan.selectSession({ sessionFile: sum?.path ?? path, sessionId: targetId, projectId, scope, cwd, preview: true })
    )
    if (gate !== nav.gate) return
    markSwitchTiming('selected')
    if (!res.ok) {
      const leftId = leftView.peekedSessionId ?? leftView.session?.sessionId
      const leftCache = leftId ? get().sessionRuntimes[leftId] : undefined
      set({
        ...leftView,
        ...(leftCache?.messages?.length ? { messages: leftCache.messages } : {}),
        ...(leftCache?.session ? { session: leftCache.session } : {}),
        ...(leftCache?.queue ? { queue: leftCache.queue } : {}),
        notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.switchFailed'))
      })
      return
    }
    if (res.sessionId && !get().peekedSessionId && get().peekedPath) {
      set({ peekedSessionId: res.sessionId })
    }
    if (res.deferred) {
      set({
        pendingActivation: { sessionFile: sum?.path ?? path, sessionId: res.sessionId ?? targetId, projectId, scope, cwd, ...(res.selection ? { selection: res.selection } : {}) },
        peekedPath: path,
        peekedSessionId: res.sessionId ?? targetId ?? null,
        ...(res.deferredReason !== 'stopping' ? {} : {
          notices: pushNotice(
            get().notices,
            'info',
            uiText('state.session.readOnlyNotice')
          )
        })
      })
      void get().syncRunners()
      return
    }
    const runId = res.runId ?? res.id
    const snapshot = findRuntimeSnapshot(
      get().sessionRuntimes,
      res.sessionId ?? targetId,
      runId
    )
    const usable = snapshotForView(get(), snapshot)
    set({
      ...(usable ? projectSnapshotKeepingHistory(get(), usable) : {}),
      queue: usable?.queue ?? EMPTY_QUEUE,
      ...(runId ? { activeRunnerId: runId } : {}),
      pendingActivation: null
    })
    void get().syncRunners()
    void get().reloadModels()
    void get().reloadCommands()
    } finally {
      if (nav.switchInFlight?.gate === gate) rollbackView = undefined
      if (gate === nav.gate && get().switchLoading) set({ switchLoading: false })
      finishSwitch()
    }
  },
  ensureActivated: async (expected: ComposerSubmitIdentity = composerSubmitIdentity(get())): Promise<boolean> => {
    const gate = nav.gate
    for (let i = 0; i < 8 && nav.switchInFlight; i += 1) {
      await nav.switchInFlight.done
    }
    if (nav.switchInFlight || get().peekNote?.damaged === 'header') return false
    if (gate !== nav.gate || (hasComposerIdentity(expected) && !sameComposerView(get(), expected))) return false
    const pending = get().pendingActivation
    if (!pending) return true
    const { selection: _, ...activation } = pending
    const res = await piCall(() => window.yan.selectSession(activation))
    if (gate !== nav.gate || get().pendingActivation !== pending) return false
    if (hasComposerIdentity(expected) && !sameComposerView(get(), expected)) return false
    if (!res.ok || res.deferred) {
      set({
        notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.switchFailedMessageNotSent'))
      })
      return false
    }
    const activated = get()
    set({
      pendingActivation: null,
      ...(res.runId ?? res.id ? { activeRunnerId: res.runId ?? res.id } : {}),
      ...(res.sessionId && !activated.peekedSessionId && sameSessionFile(activated.peekedPath, pending.sessionFile)
        ? { peekedSessionId: res.sessionId }
        : {})
    })
    const activatedCache = get().sessionRuntimes
    const migrated = migratePathDraft(activatedCache, pending.sessionFile, res.sessionId)
    if (migrated !== activatedCache) set({ sessionRuntimes: migrated })
    void get().syncRunners()
    void get().reloadModels()
    void get().reloadCommands()
    return true
  },
  fork: async (entryId, images = []) => {
    nav.seq += 1
    ++nav.gate
    if (get().switchLoading) set({ switchLoading: false })
    const target = await sessionActionTarget(get)
    if (!target) return false
    const sourceRunner = get().activeRunnerId
    const res = await piCall(() => window.yan.fork(entryId, target.expected))
    if (!res.ok) {
      set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.forkFailed')) })
      return false
    }
    let branchState: SessionState | null
    let branchMessages: UIMessage[]
    try { [branchState, branchMessages] = await Promise.all([window.yan.getState(), window.yan.getMessages()]) }
    catch (error) {
      set({ notices: pushNotice(get().notices, 'warning', uiText('state.fork.createdNotActivated', { error: String(error) })) })
      await get().refreshSessions()
      return true
    }
    if (get().activeRunnerId !== sourceRunner || !target.current()) {
      set({ notices: pushNotice(get().notices, 'warning', uiText('state.fork.createdSessionChanged')) })
      await get().refreshSessions()
      return true
    }
    if (branchState) set({ session: branchState, messages: branchMessages, pendingActivation: null, peekedPath: null, peekedSessionId: null, peekNote: null })
    set({
      queue: EMPTY_QUEUE,
      notices: pushNotice(
        get().notices,
        'info',
        res.text
          ? uiText('state.fork.beforeMessage', { text: res.text.slice(0, 30) })
          : uiText('state.fork.done')
      )
    })
    let text = res.text ?? ''
    if (images.length) {
      const key = composerDraftKey(get())
      const loaded = await loadMessageImages(images)
      const current = get()
      if (!branchState || branchState.sessionId !== current.session?.sessionId || current.activeRunnerId !== sourceRunner ||
          !key || key !== composerDraftKey(current)) {
        await get().refreshSessions()
        return true
      }
      // 先换成新会话的草稿，免得把旧会话没发出的图片带过来
      get().hydrateComposerDraft(key)
      text = attachMessageImages(loaded, stripImageLegend(text))
    }
    if (text) get().injectComposerText(text)
    await get().refreshSessions()
    return true
  },
  clone: async () => {
    nav.seq += 1
    ++nav.gate
    if (get().switchLoading) set({ switchLoading: false })
    const target = await sessionActionTarget(get)
    const res = target
      ? await piCall(() => window.yan.clone(target.expected))
      : { ok: false, error: uiText('state.error.sessionNotActivated') }
    if (!res.ok) {
      set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.cloneFailed')) })
      return
    }
    await get().refreshSessions()
    if (res.path && target?.current()) await get().switchSession(res.path)
  },
  exportHtml: async (outputPath) => {
    const target = await sessionActionTarget(get)
    if (!target) return { ok: false, error: uiText('state.error.sessionNotActivated') }
    const res = await piCall(() => window.yan.exportHtml(outputPath, target.expected))
    if (res.ok && target.current()) get().notify('info', uiText('state.export.done', { path: res.path ?? '' }))
    return res
  },
  compact: async (customInstructions) => {
    const target = await sessionActionTarget(get)
    if (!target) return { ok: false, error: uiText('state.error.sessionNotActivated') }
    const sessionId = get().session?.sessionId
    if (sessionId) set({ compactCommand: { sessionId, text: customInstructions ? `/compact ${customInstructions}` : '/compact' } })
    return piCall(() => window.yan.compact(customInstructions, target.expected))
  },
  stop: async () => {
    try {
      await window.yan.abort()
    } catch {
      set({ notices: pushNotice(get().notices, 'error', uiText('state.error.commandFailed')) })
    }
  },
  }
}
