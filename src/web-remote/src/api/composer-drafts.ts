import type { RemoteImageInput } from '@shared/remote-protocol'
import type { SavedDraft } from './reading-cache'
import type { SendIntent } from './send-outbox'

export interface Draft {
  pending?: SendIntent
  text: string
  images: RemoteImageInput[]
  converting?: boolean
  sending?: boolean
  warning?: string
  expectedImages?: string
  lostImages?: boolean
  onAccepted?: (save?: (sessionId: string | null, value?: string | SavedDraft) => boolean) => void
}

export const emptyDraft: Draft = { text: '', images: [] }

export function draftKey(sessionId: string | null, questionId?: string): string {
  return JSON.stringify([sessionId, questionId])
}

export function changeDraft(drafts: ReadonlyMap<string, Draft>, key: string, update: (draft: Draft) => Draft): Map<string, Draft> {
  const next = new Map(drafts)
  const draft = update(next.get(key) ?? emptyDraft)
  if (!draft.text && !draft.images.length && !draft.sending && !draft.converting && !draft.warning && !draft.lostImages) next.delete(key)
  else next.set(key, draft)
  return next
}

/** 要存到本机的文字，按会话分。已经开始发送的归发件箱管；回答提问的内容可能是密钥，不存 */
export function unsentTexts(drafts: ReadonlyMap<string, Draft>): Map<string | null, string> {
  const texts = new Map<string | null, string>()
  for (const [key, draft] of drafts) {
    const [sessionId, questionId] = JSON.parse(key) as [string | null, string | null]
    if (questionId === null && draft.text.trim() && (!draft.sending || sessionId === null)) texts.set(sessionId, draft.text)
  }
  return texts
}

export function unsentDrafts(drafts: ReadonlyMap<string, Draft>): Map<string | null, string | SavedDraft> {
  const saved = new Map<string | null, string | SavedDraft>()
  for (const [key, draft] of drafts) {
    const [sessionId, questionId] = JSON.parse(key) as [string | null, string | null]
    if (questionId !== null || (draft.sending && sessionId !== null)) continue
    if (draft.lostImages) saved.set(sessionId, { text: draft.text, lostImages: true })
    else if (draft.text.trim()) saved.set(sessionId, draft.text)
  }
  return saved
}

// 空白页首发会先创建会话。发送失败时，原文和附件也要保留在新会话。
export function moveDraft(drafts: ReadonlyMap<string, Draft>, from: string, to: string): Map<string, Draft> {
  const next = new Map(drafts)
  const draft = next.get(from)
  next.delete(from)
  if (draft) next.set(to, draft)
  return next
}

export type RecoveredSend = SendIntent & { rejected?: boolean; consume?: () => void }

export function rejectedWarning(missingImages: boolean): string {
  return missingImages
    ? '上次发送未成功，原图片已丢失，可重新选图或只发文字'
    : '上次发送未成功，请检查后重试'
}

export function recoverDraft(entry: RecoveredSend): Draft {
  if (entry.rejected) {
    const lostImages = !!entry.attachments || undefined
    return { text: entry.text, images: [], lostImages, warning: rejectedWarning(!!lostImages) }
  }
  return {
    text: entry.text,
    images: [],
    expectedImages: entry.attachments,
    pending: entry,
    warning: '上次发送未确认，请核对会话后再发送'
  }
}

export function settlePendingDraft(current: Draft, state: string, missingImages: boolean): Draft {
  if (state === 'accepted') return emptyDraft
  if (state === 'rejected') {
    const lostImages = missingImages || undefined
    return { ...current, pending: undefined, expectedImages: undefined, lostImages, warning: rejectedWarning(missingImages) }
  }
  return current
}

export function finishSend(current: Draft, sent: Draft, accepted: boolean | SendIntent): Draft {
  if (accepted !== true) {
    if (accepted && current.text === sent.text && current.images === sent.images) {
      return { ...current, sending: false, pending: accepted, warning: '上次发送未确认，请核对会话后再发送' }
    }
    return { ...current, sending: false }
  }
  return {
    ...current,
    pending: undefined,
    warning: current.text === sent.text ? undefined : current.warning,
    expectedImages: current.text === sent.text ? undefined : current.expectedImages,
    lostImages: current.text === sent.text ? undefined : current.lostImages,
    sending: false,
    text: current.text === sent.text ? '' : current.text,
    images: current.images.filter(image => !sent.images.includes(image))
  }
}
