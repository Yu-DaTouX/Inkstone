import type { Attachment, ExpectedRuntimeOwner, QueueItem, QueueState } from '../../../../shared/ipc'
import { stripIpcErrorPrefix } from '../../../../shared/ipc-error'
import { uiText } from '../../i18n/ui-text'
import type { QueueOp } from '../../features/composer/queue-plan'
import { markStopRequested } from '../../features/session/stop-intent'
import { requestStopConfirm, runStopFlow } from '../../features/session/stop-with-background'
import { composerSubmitIdentity, recoveryRuntimeFor, sameComposerView, type ComposerSubmitIdentity } from '../composer-recovery'
import { awaitsUserMessage, SUBMISSION_HANDOFF_MS, type SubmittingMessage } from '../submitting-messages'
import { terminalJobsForView, useTerminalJobs } from '../terminal-jobs'
import { viewIdentityOf } from '../view-identity'
import type { Store } from '../store'
import { applyQueueRecovery } from './queue-recovery'
import { EMPTY_QUEUE, hasComposerIdentity, nav, sessionActionTarget, submitRuntimeFor } from './runtime'
import { piCall, pushNotice, type SliceContext } from './shared'

export type SendOwner = {
  identity: ComposerSubmitIdentity
  expected: ExpectedRuntimeOwner
  attachments: Attachment[]
}

export type PendingSend = {
  id: string
  sessionId: string | null
  ownerKey?: string
  navSeq?: number
  attachments?: Attachment[]
  text: string
  images?: { data: string; mimeType: string }[]
}

export function blankViewKey(s: { activeRunnerId?: string | null }): string {
  return s.activeRunnerId ? `run:${s.activeRunnerId}` : ''
}

export function pendingSendsForView(
  s: Pick<Store, 'pendingSends' | 'peekedSessionId' | 'peekedPath' | 'session'> & { activeRunnerId?: string | null }
): PendingSend[] {
  const identity = viewIdentityOf(s)
  if (identity.sessionId) return s.pendingSends.filter((item) => item.sessionId === identity.sessionId)
  if (identity.peeked) return []
  const key = blankViewKey(s)
  return s.pendingSends.filter((item) => item.sessionId === null && (item.ownerKey ?? '') === key)
}

async function imageFingerprint(base64: string): Promise<string | null> {
  try {
    const at = globalThis.atob
    if (typeof at !== 'function') return null
    const bin = at(String(base64 ?? ''))
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 32)
  } catch {
    return null
  }
}

async function collectSourceIds(attachments: Attachment[], sessionId: string): Promise<string[]> {
  const files: string[] = []
  const prints: Promise<string | null>[] = []
  for (const a of attachments) {
    if (a.kind === 'file') {
      if (a.path && !a.isDirectory) files.push(a.path)
      continue
    }
    if (!a.data) continue
    prints.push(imageFingerprint(a.data))
  }
  const out: string[] = []
  for (const fp of await Promise.all(prints)) if (fp) out.push(`image:${fp}`)
  if (files.length) {
    try {
      const refs = await window.yan.sources.verifyFiles({
        sessionId,
        entries: files.map((path) => ({ path }))
      })
      for (const r of refs) if (r?.sourceId) out.push(r.sourceId)
    } catch {
    }
  }
  return [...new Set(out)]
}

type QueueEditArg = QueueState | QueueOp

type QueueEditResult = { ok: boolean; error?: string; dropped?: QueueItem[] }

function queueEditRequest(arg: QueueEditArg, expected: ExpectedRuntimeOwner): Promise<QueueEditResult> {
  return (window.yan.queueEdit as unknown as (arg: QueueEditArg, expected: ExpectedRuntimeOwner) => Promise<QueueEditResult>)(arg, expected)
}

export type SendSlice = Pick<Store, 'queue' | 'pendingSends' | 'pendingSourceLinks' | 'submittingMessages' | 'send' | 'holdSend' | 'releaseSend' | 'discardSend' | 'restoreSend' | 'steerQueued' | 'removeQueued' | 'recoverComposerInput' | 'applyQueueOrder' | 'applyQueueOp' | 'abort' | 'abortTurn' | 'runBash' | 'abortBash'>

export function createSendSlice({ set, get }: SliceContext): SendSlice {
  const releasingSends = new Set<PendingSend>()
  const discardSources = (sid: string | undefined, texts: string[]): void => {
    if (!sid || !texts.length || !get().pendingSourceLinks.length) return
    const removed = new Set(texts.map(text => text.trim()))
    set({ pendingSourceLinks: get().pendingSourceLinks.filter(link => link.sessionId !== sid || !removed.has(link.text)) })
  }
  const abortRuntime = async (identity: ComposerSubmitIdentity, stillHere: () => boolean, peer?: ExpectedRuntimeOwner): Promise<void> => {
    const { sessionId } = identity
    markStopRequested(sessionId)
    try {
      const expected = peer ?? await submitRuntimeFor(get, identity)
      if (expected === null || !stillHere()) return
      const cleared = await window.yan.abort(expected)
      if (cleared.error) set({ notices: pushNotice(get().notices, 'error', cleared.error) })
      const back = [...cleared.steering, ...cleared.followUp].filter(Boolean)
      const items = [...(cleared.items?.steering ?? []), ...(cleared.items?.followUp ?? [])]
      discardSources(sessionId, items.length ? items.map(item => item.text) : back)
      const current = get()
      const texts = items.length ? items.map((item) => item.text ?? '').filter((text) => text) : back
      if (texts.length || items.some((item) => item.images?.length)) {
        set(applyQueueRecovery(current, {
          sessionId,
          sameSession: peer ? sameComposerView(current, identity) : undefined,
          text: texts.join('\n'),
          images: items.flatMap((item) => item.images ?? []),
          idPrefix: 'queue-image',
          notice: uiText('state.queue.restored', { count: texts.length })
        }))
      }
    } catch (error) {
      set({ notices: pushNotice(get().notices, 'error', error instanceof Error && error.message ? stripIpcErrorPrefix(error.message) : uiText('state.error.unknownError')) })
    }
  }
  const settleQueueEdit = async (sessionId: string | undefined, res: QueueEditResult): Promise<boolean> => {
    if (res.ok) return true
    const dropped = res.dropped ?? []
    if (dropped.length) {
      discardSources(sessionId, dropped.map(item => item.text))
      const current = get()
      set(applyQueueRecovery(current, {
        sessionId,
        text: dropped.map((item) => item.text ?? '').filter((text) => text).join('\n'),
        images: dropped.flatMap((item) => item.images ?? []),
        idPrefix: 'queue-image',
        notice: uiText('state.queue.editFailedRestored')
      }))
    }
    set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.queueEditFailed')) })
    return false
  }
  return {
  queue: EMPTY_QUEUE,
  pendingSends: [],
  pendingSourceLinks: [],
  submittingMessages: [],
  send: async (text, images, mode, owner, heldAttachments) => {
    const target = owner?.identity ?? composerSubmitIdentity(get())
    const attachments = owner?.attachments ?? heldAttachments ?? get().attachments
    const submission: SubmittingMessage = {
      identity: target,
      message: { id: `submitting-${crypto.randomUUID()}`, role: 'user', text, images, timestamp: Date.now(), sourceCwd: get().session?.cwd },
      previousIds: get().messages.map((message) => message.id)
    }
    set({ submittingMessages: [...get().submittingMessages, submission] })
    const dropSubmission = (): void => set({ submittingMessages: get().submittingMessages.filter((item) => item.message.id !== submission.message.id) })
    let handOff = false
    let sentAfter = submission.previousIds
    try {
      const guardView = !owner && hasComposerIdentity(target)
      const earlySessionId = !owner && attachments.length && !get().pendingActivation ? get().session?.sessionId : undefined
      const earlySourceIds = earlySessionId ? collectSourceIds(attachments, earlySessionId) : null
      if (!owner && !(await get().ensureActivated(target))) return false
      if (guardView && !sameComposerView(get(), target)) return false
      const sessionId = owner ? owner.expected.sessionId : get().session?.sessionId
      const sourceIds = !sessionId
        ? []
        : earlySourceIds && sessionId === earlySessionId
          ? await earlySourceIds
          : await collectSourceIds(attachments, sessionId)
      if (guardView && !sameComposerView(get(), target)) return false
      const expected = owner
        ? { ...owner.expected, ...(target.taskId ? { taskId: target.taskId } : {}) }
        : await submitRuntimeFor(get, target)
      if (guardView && !sameComposerView(get(), target)) return false
      if (sourceIds.length && sessionId && expected !== null) {
        set({ pendingSourceLinks: [...get().pendingSourceLinks, { sessionId, text: text.trim(), sourceIds }] })
      }
      // 从预览直接发送会先激活会话并重载消息，提交时记下的 id 可能已经作废
      sentAfter = (owner ? get().sessionRuntimes[owner.expected.sessionId ?? '']?.messages ?? [] : get().messages).map((message) => message.id)
      const live = owner ? null : get().session
      const startsTurn = awaitsUserMessage(text, mode, !!live?.isAgentRunning || !!live?.isStreaming)
      const res = expected === null
        ? { ok: false, error: uiText('state.error.sessionNotActivated') }
        : await piCall(() => window.yan.send(text, images, mode, expected))
      if (!res.ok) {
        if (sourceIds.length) {
          set({ pendingSourceLinks: get().pendingSourceLinks.filter((x) => x.sourceIds !== sourceIds) })
        }
        set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.sendFailed')) })
        return false
      }
      handOff = startsTurn
      return true
    } finally {
      // 回执先于正式消息推送到达，此刻撤下占位会让列表短几帧，贴底跟着来回弹
      if (handOff) {
        set({ submittingMessages: get().submittingMessages.map((item) => item.message.id === submission.message.id ? { ...item, accepted: true, previousIds: sentAfter } : item) })
        setTimeout(dropSubmission, SUBMISSION_HANDOFF_MS)
      } else dropSubmission()
    }
  },
  holdSend: (text, images) => {
    const list = get().pendingSends
    const sessionId = viewIdentityOf(get()).sessionId
    set({
      pendingSends: [
        ...list,
        {
          id: `ps-${Date.now().toString(36)}-${list.length}`,
          sessionId,
          ...(sessionId ? {} : { ownerKey: blankViewKey(get()), navSeq: nav.seq }),
          text,
          images,
          attachments: [...get().attachments]
        }
      ]
    })
  },
  releaseSend: async (id, mode) => {
    const item = pendingSendsForView(get()).find((p) => p.id === id)
    if (!item) return
    if (releasingSends.has(item)) return
    releasingSends.add(item)
    try {
      const ok = await get().send(item.text, item.images, mode, undefined, item.attachments ?? [])
      if (ok) set({ pendingSends: get().pendingSends.filter((p) => p !== item) })
    } finally {
      releasingSends.delete(item)
    }
  },
  discardSend: (id) => {
    set({ pendingSends: get().pendingSends.filter((p) => p.id !== id) })
  },
  restoreSend: (id) => {
    const item = pendingSendsForView(get()).find((p) => p.id === id)
    if (!item || releasingSends.has(item)) return
    const sessionId = get().session?.sessionId
    const current = get()
    set({
      pendingSends: current.pendingSends.filter((p) => p.id !== id),
      ...applyQueueRecovery(current, {
        sessionId,
        text: item.text,
        images: item.images,
        idPrefix: 'pending-image'
      })
    })
  },
  steerQueued: async (queueId) => {
    const target = await sessionActionTarget(get)
    if (!target) {
      set({ notices: pushNotice(get().notices, 'error', uiText('state.error.sessionNotActivated')) })
      return
    }
    const res = await piCall(() => window.yan.steerQueued(queueId, target.expected))
    if (!res.ok) {
      set({
        notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.steerFailed'))
      })
    }
  },
  removeQueued: async (queueId) => {
    const sessionId = get().session?.sessionId
    const target = await sessionActionTarget(get)
    if (!target) {
      set({ notices: pushNotice(get().notices, 'error', uiText('state.error.sessionNotActivated')) })
      return
    }
    const res = await piCall(() => window.yan.removeQueued(queueId, target.expected))
    if (!res.ok) {
      set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.removeQueuedFailed')) })
      return
    }
    discardSources(target.expected.sessionId ?? sessionId, [res.text ?? ''])
    const current = get()
    set(applyQueueRecovery(current, {
      sessionId: target.expected.sessionId ?? sessionId,
      text: res.text ?? '',
      images: res.images,
      idPrefix: 'queue-image',
      notice: uiText('state.queue.withdrawn')
    }))
  },
  recoverComposerInput: (input) => {
    const current = get()
    const sameView = sameComposerView(current, input.identity)
    const draftRuntime = sameView ? undefined : recoveryRuntimeFor(current, input.identity) ?? undefined
    const draftKey = sameView ? undefined : draftRuntime ? undefined : input.identity.draftKey
    set(applyQueueRecovery(current, {
      sessionId: input.identity.sessionId,
      text: input.text,
      attachments: input.attachments,
      idPrefix: input.idPrefix ?? 'composer-recover',
      notice: input.notice,
      sameSession: sameView,
      draftRuntime,
      draftKey
    }))
  },
  applyQueueOrder: async (next) => {
    const sessionId = get().session?.sessionId
    const target = await sessionActionTarget(get)
    const previous = get().queue
    const sid = target?.expected.sessionId ?? sessionId
    const ok = await settleQueueEdit(sid, target
      ? await piCall(() => window.yan.queueEdit(next, target.expected))
      : { ok: false, error: uiText('state.error.sessionNotActivated') })
    if (ok) {
      const kept = new Map([...next.steering, ...next.followUp].map(item => [item.id, item.text]))
      discardSources(sid, [...previous.steering, ...previous.followUp].filter(item => kept.get(item.id) !== item.text).map(item => item.text))
    }
  },
  applyQueueOp: async (op) => {
    const { session, queue: previous } = get()
    const sessionId = session?.sessionId
    const identity = composerSubmitIdentity(get())
    const target = await sessionActionTarget(get)
    if (!target || (identity.runId && (identity.runId !== target.expected.runId || identity.generation !== target.expected.generation))) {
      return settleQueueEdit(sessionId, { ok: false, error: uiText('state.error.sessionNotActivated') })
    }
    const taskId = identity.taskId ?? session?.taskId
    if (op.op === 'clear') op = { ...op, expected: { queue: previous, taskId } }
    const sid = target.expected.sessionId ?? sessionId
    const ok = await settleQueueEdit(sid, await piCall(() => queueEditRequest(op, { ...target.expected, taskId })))
    if (ok && op.op !== 'move') {
      const removed = [...previous.steering, ...previous.followUp].filter(item => op.op === 'clear' ||
        (item.id === op.id && (op.op === 'remove' || item.text !== op.text)))
      discardSources(sid, removed.map(item => item.text))
    }
    return ok
  },
  abort: async (peerSessionId) => {
    const before = get()
    const peer = peerSessionId === undefined ? undefined : before.sessionRuntimes[peerSessionId]
    // 非焦点会话必须绑定运行实例，绝不走无参数停止当前会话的分支。
    if (peerSessionId !== undefined && (!peer?.runtime.runId || peer.runtime.sessionId !== peerSessionId)) return
    const view = peer ? { peekedSessionId: peer.runtime.sessionId, peekedPath: peer.session?.sessionFile ?? null, session: null, runners: before.runners } : before
    const identity = composerSubmitIdentity(view)
    const gate = nav.gate
    const stillHere = () => {
      if (!peer) return gate === nav.gate && sameComposerView(get(), identity)
      const current = get().sessionRuntimes[peer.runtime.sessionId]
      const owner = current?.runtime
      return !!(current?.session?.isAgentRunning || current?.session?.isStreaming) &&
        owner?.runId === peer.runtime.runId && owner.generation === peer.runtime.generation && owner.taskId === peer.runtime.taskId
    }
    await runStopFlow({
      jobs: async () => {
        await useTerminalJobs.getState().load().catch(() => undefined)
        return terminalJobsForView(useTerminalJobs.getState().jobs, view)
      },
      confirm: (summary) => stillHere() ? requestStopConfirm(summary) : Promise.resolve('cancel'),
      abortTurn: async () => {
        if (!stillHere()) return
        if (peer) await abortRuntime(identity, stillHere, peer.runtime)
        else await get().abortTurn(identity)
      },
      stopJob: async (id) => {
        if (stillHere()) await window.yan.terminal.stopJob(id)
      }
    })
  },
  abortTurn: async (identity: ComposerSubmitIdentity = composerSubmitIdentity(get())) => {
    const stillHere = () => {
      const current = composerSubmitIdentity(get())
      return sameComposerView(get(), identity) &&
        identity.taskId === current.taskId &&
        (!identity.runId || (identity.runId === current.runId && identity.generation === current.generation))
    }
    if (!stillHere()) return
    await abortRuntime(identity, stillHere)
  },
  runBash: async (command, options) => {
    const target = composerSubmitIdentity(get())
    const guardView = hasComposerIdentity(target)
    if (!(await get().ensureActivated(target))) return { ok: false, error: uiText('state.error.sessionNotActivated') }
    if (guardView && !sameComposerView(get(), target)) return { ok: false, error: uiText('state.error.sessionSwitchedCommandSkipped') }
    const expected = await submitRuntimeFor(get, target)
    if (guardView && !sameComposerView(get(), target)) return { ok: false, error: uiText('state.error.sessionSwitchedCommandSkipped') }
    const res = expected === null
      ? { ok: false, error: uiText('state.error.sessionNotActivated') }
      : await piCall(() => window.yan.runBash(command, options, expected))
    if (!res.ok) {
      set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.commandFailed')) })
    }
    return res
  },
  abortBash: async () => {
    const target = await sessionActionTarget(get)
    if (!target) return
    await window.yan.abortBash(target.expected)
    if (!target.current()) return
  },
  }
}
