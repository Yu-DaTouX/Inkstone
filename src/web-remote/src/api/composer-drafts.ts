import type { RemoteImageInput } from '@shared/remote-protocol'

export interface Draft {
  text: string
  images: RemoteImageInput[]
  converting?: boolean
  sending?: boolean
  warning?: string
  expectedImages?: string
}

export const emptyDraft: Draft = { text: '', images: [] }

export function draftKey(sessionId: string | null, questionId?: string): string {
  return JSON.stringify([sessionId, questionId])
}

export function changeDraft(drafts: ReadonlyMap<string, Draft>, key: string, update: (draft: Draft) => Draft): Map<string, Draft> {
  const next = new Map(drafts)
  const draft = update(next.get(key) ?? emptyDraft)
  if (!draft.text && !draft.images.length && !draft.sending && !draft.converting && !draft.warning) next.delete(key)
  else next.set(key, draft)
  return next
}

// 空白页首发会先创建会话。发送失败时，原文和附件也要保留在新会话。
export function moveDraft(drafts: ReadonlyMap<string, Draft>, from: string, to: string): Map<string, Draft> {
  const next = new Map(drafts)
  const draft = next.get(from)
  next.delete(from)
  if (draft) next.set(to, draft)
  return next
}

export function finishSend(current: Draft, sent: Draft, accepted: boolean): Draft {
  if (!accepted) return { ...current, sending: false }
  return {
    ...current,
    warning: current.text === sent.text ? undefined : current.warning,
    expectedImages: current.text === sent.text ? undefined : current.expectedImages,
    sending: false,
    text: current.text === sent.text ? '' : current.text,
    images: current.images.filter(image => !sent.images.includes(image))
  }
}
