import type { Attachment, RuntimeEnvelope } from '../../../../shared/ipc'
import { uiText } from '../../i18n/ui-text'
import { loadDraft, restoreDraft } from '../../features/composer/draft-store'
import { composerDraftKey, planComposerRecovery } from '../composer-recovery'
import { mergeQueueAttachments, planQueueRecovery, type QueueImageRef } from '../queue-images'
import { viewingSessionId } from '../push-routing'
import {
  sessionRuntimeKey,
  updateSessionRuntimeAt,
  type SessionRuntimeDataPatch,
  type SessionRuntimeMap
} from '../session-runtime'
import type { Store } from '../store'
import { pushNotice } from './shared'

export const MAX_ATTACHMENTS = 20

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024

const QUEUE_ATTACHMENT_LIMITS = { maxCount: MAX_ATTACHMENTS, maxImageBytes: MAX_IMAGE_BYTES }

export function draftSeedRuntime(state: Store, key: string): RuntimeEnvelope {
  const cached = state.sessionRuntimes[key]
  if (cached) return cached.runtime
  const runner = state.runners.find(
    (item) =>
      item.sessionId === key ||
      `run:${item.runId ?? item.id}` === key ||
      (item.sessionFile ? `file:${item.sessionFile.replace(/\\/g, '/').toLowerCase()}` === key : false)
  )
  return {
    sessionId: key.startsWith('file:') ? '' : key,
    runId: runner?.runId ?? runner?.id ?? key,
    projectId: runner?.projectId,
    generation: runner?.generation ?? 0
  }
}

export function writeDraftAttachments(
  state: Store,
  key: string,
  attachments: Attachment[]
): SessionRuntimeMap {
  if (!key) return state.sessionRuntimes
  return updateSessionRuntimeAt(state.sessionRuntimes, key, { draftAttachments: attachments }, draftSeedRuntime(state, key))
}

export function restoreComposerAttachments(state: Store, attachments: Attachment[]): Partial<Store> {
  const key = composerDraftKey(state)
  return { attachments, ...(key ? { sessionRuntimes: writeDraftAttachments(state, key, attachments) } : {}) }
}

export function applyQueueRecovery(
  current: Store,
  input: {
    sessionId?: string
    text: string
    images?: QueueImageRef[]
    attachments?: Attachment[]
    idPrefix: string
    notice?: string
    sameSession?: boolean
    draftRuntime?: RuntimeEnvelope
    draftKey?: string
  }
): Partial<Store> {
  const sameSession = input.sameSession ?? current.session?.sessionId === input.sessionId
  let recovery: { queueRestore: string | null; attachments: Attachment[]; cacheAttachments?: Attachment[] }
  let restoredCount: number
  let droppedCount: number
  if (input.attachments) {
    const plan = planComposerRecovery({
      sameView: sameSession,
      text: input.text,
      attachments: input.attachments,
      existing: current.attachments,
      limits: QUEUE_ATTACHMENT_LIMITS
    })
    recovery = plan
    restoredCount = plan.restoredAttachments
    droppedCount = plan.droppedAttachments
  } else {
    const plan = planQueueRecovery({
      sameSession,
      text: input.text,
      images: input.images,
      existing: current.attachments,
      limits: QUEUE_ATTACHMENT_LIMITS,
      idPrefix: input.idPrefix
    })
    recovery = plan
    restoredCount = plan.restoredImages
    droppedCount = plan.droppedImages
  }

  const crossKey = sameSession
    ? ''
    : input.draftKey || (input.draftRuntime ? sessionRuntimeKey(input.draftRuntime) : input.sessionId || '')
  let crossRuntimes: SessionRuntimeMap | undefined
  if (crossKey) {
    const cached = current.sessionRuntimes[crossKey]
    const seed = cached?.runtime ?? input.draftRuntime ?? draftSeedRuntime(current, crossKey)
    const dataPatch: SessionRuntimeDataPatch = {}
    if (recovery.queueRestore) {
      dataPatch.draft = [recovery.queueRestore, cached?.draft].filter(Boolean).join('\n')
    }
    if (recovery.cacheAttachments?.length) {
      const merged = mergeQueueAttachments(cached?.draftAttachments ?? [], recovery.cacheAttachments, QUEUE_ATTACHMENT_LIMITS)
      dataPatch.draftAttachments = merged.attachments
      droppedCount += merged.skipped
    }
    if (Object.keys(dataPatch).length) {
      crossRuntimes = updateSessionRuntimeAt(current.sessionRuntimes, crossKey, dataPatch, seed)
    }
  }

  let notices = current.notices
  if (droppedCount > 0) {
    notices = input.attachments
      ? pushNotice(notices, 'error', uiText('state.recover.attachmentsDropped', { count: droppedCount }))
      : pushNotice(notices, 'error', uiText('state.recover.imagesDropped', { count: droppedCount }))
  } else if (sameSession && input.notice && (recovery.queueRestore || restoredCount > 0)) {
    notices = pushNotice(notices, 'info', input.notice)
  }

  if (sameSession) {
    const patch: Partial<Store> = {}
    if (recovery.queueRestore) {
      patch.queueRestore = current.queueRestore ? `${recovery.queueRestore}\n${current.queueRestore}` : recovery.queueRestore
    }
    if (recovery.attachments !== current.attachments) {
      patch.attachments = recovery.attachments
      const key = composerDraftKey(current)
      if (key) patch.sessionRuntimes = writeDraftAttachments(current, key, recovery.attachments)
    }
    if (notices !== current.notices) patch.notices = notices
    return patch
  }

  const patch: Partial<Store> = {}
  if (crossRuntimes) patch.sessionRuntimes = crossRuntimes
  if (notices !== current.notices) patch.notices = notices
  return patch
}

export interface QueueReclaim {
  text: string
  images: QueueImageRef[]
  idPrefix: string
  notice: string
}

const HELD_RECLAIM_KEY = 'yan.heldQueueReclaims.v1'
const HELD_RECLAIM_BUDGET = 1_000_000
// 会话列表只加载最近一批，不能据此判断会话已删；只按数量淘汰最早的
const HELD_RECLAIM_LIMIT = 100

function loadHeldQueueReclaims(): Map<string, QueueReclaim> {
  const map = new Map<string, QueueReclaim>()
  if (typeof localStorage === 'undefined') return map
  try {
    const raw = JSON.parse(localStorage.getItem(HELD_RECLAIM_KEY) ?? 'null')
    if (raw && typeof raw === 'object') {
      for (const [id, value] of Object.entries(raw as Record<string, QueueReclaim>)) {
        if (id && value && typeof value.text === 'string' && Array.isArray(value.images)) map.set(id, value)
      }
    }
  } catch {
  }
  return map
}

// 排队收回发生在后台会话时只暂存在内存，退出前先落盘，下次打开该会话时再回填
function persistHeldQueueReclaims(): void {
  if (typeof localStorage === 'undefined') return
  try {
    if (heldQueueReclaims.size === 0) {
      localStorage.removeItem(HELD_RECLAIM_KEY)
      return
    }
    const entries = [...heldQueueReclaims.entries()].slice(-HELD_RECLAIM_LIMIT)
    const saved: Record<string, QueueReclaim> = Object.fromEntries(entries.map(([id, value]) => [id, { ...value, images: [] }]))
    let remaining = HELD_RECLAIM_BUDGET - JSON.stringify(saved).length
    // 同一会话整组保留，避免图号错位；优先让更多会话能完整恢复。
    const groups = entries.flatMap(([id, { images }]) => {
      if (!images.length || images.some((image) => image.data.length > remaining)) return []
      return [{ id, images, cost: JSON.stringify(images).length - 2 }]
    })
    for (const { id, images, cost } of groups.sort((a, b) => a.cost - b.cost)) {
      if (cost > remaining) break
      saved[id].images = images
      remaining -= cost
    }
    localStorage.setItem(HELD_RECLAIM_KEY, JSON.stringify(saved))
  } catch {
  }
}

export const heldQueueReclaims = loadHeldQueueReclaims()

export function holdQueueReclaim(sessionId: string, recovery: QueueReclaim): void {
  const held = heldQueueReclaims.get(sessionId)
  heldQueueReclaims.set(
    sessionId,
    held
      ? { ...recovery, text: [held.text, recovery.text].filter(Boolean).join('\n'), images: [...held.images, ...recovery.images] }
      : recovery
  )
  persistHeldQueueReclaims()
}

export function takeHeldQueueReclaim(state: Store): Partial<Store> | null {
  const viewing = viewingSessionId(state)
  if (!viewing) return null
  const held = heldQueueReclaims.get(viewing)
  if (!held) return null
  heldQueueReclaims.delete(viewing)
  persistHeldQueueReclaims()
  const key = composerDraftKey(state)
  const base = key ? restoreDraft(state.sessionRuntimes[key], loadDraft(key)).attachments : state.attachments
  return applyQueueRecovery({ ...state, attachments: base }, { ...held, sessionId: viewing, sameSession: true, notice: undefined })
}
