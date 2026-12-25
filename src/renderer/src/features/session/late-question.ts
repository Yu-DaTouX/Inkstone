import { create } from 'zustand'
import type { ExtensionUiRequest } from '../../../../shared/ipc'

// 提问卡到点没人答：Agent 已按自己的判断继续，这里留一张折叠的补答卡，回答会作为一条新消息发出。
export interface LateQuestion {
  id: string
  sessionId: string
  title: string
  /** confirm 题的选项由卡片按当前语言补成「是 / 否」 */
  confirm: boolean
  options: string[]
  /** 选项之外还要自己写（输入、长文、表单）：点「回答」把题目放进输入框 */
  freeform: boolean
  at: number
}

interface LateQuestionState {
  items: LateQuestion[]
  note: (request: ExtensionUiRequest, sessionId: string | null | undefined) => void
  drop: (id: string) => void
}

const ANSWERABLE = new Set(['select', 'confirm', 'input', 'editor'])

export function lateQuestionOf(request: ExtensionUiRequest, sessionId: string, at = Date.now()): LateQuestion | null {
  // 审批、密文、pi 内部确认都不补答：超时的含义不同，也不该把内容写进对话
  if (request.purpose === 'approval' || request.sensitive || request.nativeConfirmation) return null
  if (!ANSWERABLE.has(request.method) && !request.form?.length) return null
  const title = (request.title ?? request.message ?? '').replace(/\s+/g, ' ').trim()
  if (!title) return null
  const confirm = request.method === 'confirm' && !request.form?.length
  const only = request.form?.length === 1 && request.form[0].kind === 'choice' ? request.form[0].options : undefined
  const options = only ? only.map((option) => option.label) : request.form?.length || confirm ? [] : (request.options ?? []).slice(0, 9)
  return { id: request.id, sessionId, title, confirm, options, freeform: !confirm && !options.length, at }
}

export const useLateQuestions = create<LateQuestionState>((set, get) => ({
  items: [],
  note: (request, sessionId) => {
    if (!sessionId) return
    const item = lateQuestionOf(request, sessionId)
    if (!item || get().items.some((entry) => entry.id === item.id)) return
    // 每个会话只留最近一张，旧的补答已经没意义
    set({ items: [...get().items.filter((entry) => entry.sessionId !== sessionId), item] })
  },
  drop: (id) => set({ items: get().items.filter((entry) => entry.id !== id) })
}))

export function lateAnswerText(lang: string, title: string, answer: string): string {
  const short = title.length > 60 ? `${title.slice(0, 60)}…` : title
  return lang === 'en-US' ? `Late answer to "${short}": ${answer}` : `补答「${short}」：${answer}`
}
