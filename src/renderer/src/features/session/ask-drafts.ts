import { create } from 'zustand'
import type { FormValue } from '../../../../shared/question-answers'

// 问答卡表单和审批卡「说明理由」里填了一半的内容，按请求 id 存在组件外：
// 切会话、关右栏、卡片重新挂载都还在，答完、跳过、到点或被别处处理后清掉。
export interface FormDraft {
  values: Record<string, FormValue>
  other: Record<string, string>
  plain: string[]
  page?: number
  chat?: { text: string; restore: () => void }
}

export interface FeedbackDraft {
  open: boolean
  text: string
}

interface AskDraftState {
  forms: Record<string, FormDraft>
  feedback: Record<string, FeedbackDraft>
  saveForm: (id: string, draft: FormDraft) => void
  saveFeedback: (id: string, draft: FeedbackDraft) => void
  drop: (id: string) => void
}

// 没被清掉的（比如会话被删）只留最近这么多条
const KEEP = 50

function keepRecent<T>(table: Record<string, T>, id: string, value: T): Record<string, T> {
  const next = { ...table }
  delete next[id]
  next[id] = value
  const ids = Object.keys(next)
  for (const old of ids.slice(0, Math.max(0, ids.length - KEEP))) delete next[old]
  return next
}

function without<T>(table: Record<string, T>, id: string): Record<string, T> {
  if (!(id in table)) return table
  const next = { ...table }
  delete next[id]
  return next
}

export const useAskDrafts = create<AskDraftState>((set, get) => ({
  forms: {},
  feedback: {},
  saveForm: (id, draft) => set({ forms: keepRecent(get().forms, id, draft) }),
  saveFeedback: (id, draft) => set({ feedback: keepRecent(get().feedback, id, draft) }),
  drop: (id) => {
    const { forms, feedback } = get()
    const nextForms = without(forms, id)
    const nextFeedback = without(feedback, id)
    if (nextForms !== forms || nextFeedback !== feedback) set({ forms: nextForms, feedback: nextFeedback })
  }
}))

export function dropAskDraft(id: string): void {
  const { forms, drop } = useAskDrafts.getState()
  drop(id)
  forms[id]?.chat?.restore()
}
