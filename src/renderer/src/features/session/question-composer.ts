import { useSyncExternalStore } from 'react'
import type { ExtensionUiRequest } from '../../../../shared/ipc'
import type { QuestionFieldKind } from '../../../../shared/question-form'
import { composerDraftKey } from '../../state/composer-recovery'
import { useStore } from '../../state/store'

let activeId: string | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const formAnswers = new Map<string, (text: string) => boolean>()
/** 表单当前这一页：主输入框据此换提示和按钮 */
export interface ComposerFormPage {
  kind: QuestionFieldKind | null
  picks: number
  /** 不写字也能往下走：已选、已填或选填 */
  ready: boolean
  last: boolean
}
const NO_PAGE: ComposerFormPage = { kind: null, picks: 0, ready: false, last: true }
const formPages = new Map<string, ComposerFormPage>()
const pageListeners = new Set<() => void>()
interface TextPort { read: () => string; clear: () => void; write: (text: string) => void }
let textPort: TextPort | null = null

export function answersInComposer(req: Pick<ExtensionUiRequest, 'method' | 'form' | 'sensitive' | 'purpose'>): boolean {
  if (req.form?.length) return req.purpose !== 'approval'
  if (req.sensitive === true || req.purpose === 'approval') return false
  return req.method === 'select' || req.method === 'input'
}

export function setComposerFormAnswer(id: string, answer: (text: string) => boolean): () => void {
  formAnswers.set(id, answer)
  return () => {
    if (formAnswers.get(id) === answer) formAnswers.delete(id)
  }
}

export function setComposerFormPage(id: string, page: ComposerFormPage): () => void {
  formPages.set(id, page)
  for (const listener of pageListeners) listener()
  return () => {
    if (formPages.get(id) !== page) return
    formPages.delete(id)
    for (const listener of pageListeners) listener()
  }
}

export function useComposerFormPage(): ComposerFormPage {
  const id = useSyncExternalStore(subscribe, () => activeId)
  return useSyncExternalStore(
    (listener) => {
      pageListeners.add(listener)
      return () => pageListeners.delete(listener)
    },
    () => (id ? formPages.get(id) ?? NO_PAGE : NO_PAGE)
  )
}

const textListeners = new Set<(hasText: boolean) => void>()

export function noteComposerText(hasText: boolean): void {
  for (const listener of textListeners) listener(hasText)
}

export function onComposerText(listener: (hasText: boolean) => void): () => void {
  textListeners.add(listener)
  return () => textListeners.delete(listener)
}

export function focusComposerEditor(): boolean {
  const editor = document.querySelector<HTMLElement>('[data-testid="composer-input"]')
  if (!editor) return false
  editor.focus({ preventScroll: true })
  return document.activeElement === editor || editor.contains(document.activeElement)
}

export function answerComposerForm(id: string, text: string): boolean {
  return formAnswers.get(id)?.(text) ?? false
}

export function setComposerTextPort(port: TextPort): () => void {
  textPort = port
  return () => {
    if (textPort === port) textPort = null
  }
}

export function readComposerText(): string {
  return textPort?.read() ?? ''
}

export function clearComposerText(): void {
  textPort?.clear()
}

export function writeComposerText(text: string): void {
  textPort?.write(text)
}

const stowed = new Set<string>()

/** 提问出现前就写在输入框里的聊天草稿不是答案：先收起来，这个问题了结后放回原会话的输入框 */
export function stowChatDraft(id: string, text: string): void {
  if (stowed.has(id)) return
  stowed.add(id)
  const home = composerDraftKey(useStore.getState())
  const off = useStore.subscribe((state) => {
    if (state.uiRequests.some((item) => item.id === id) || composerDraftKey(state) !== home || composerQuestion()) return
    off()
    stowed.delete(id)
    // 等输入框按当前会话放好自己的草稿，再决定要不要补
    requestAnimationFrame(() => {
      if (composerDraftKey(useStore.getState()) === home && !readComposerText().trim()) writeComposerText(text)
    })
  })
}

export function setComposerQuestion(id: string | null): void {
  if (activeId === id) return
  activeId = id
  for (const listener of listeners) listener()
}

export function releaseComposerQuestion(id: string): void {
  if (activeId === id) setComposerQuestion(null)
}

export function composerQuestion(): ExtensionUiRequest | null {
  if (!activeId) return null
  const req = useStore.getState().uiRequests.find((item) => item.id === activeId)
  return req && answersInComposer(req) ? req : null
}

export function useComposerQuestionTitle(): string | null {
  const id = useSyncExternalStore(subscribe, () => activeId)
  return useStore((s) => {
    if (!id) return null
    const req = s.uiRequests.find((item) => item.id === id)
    return req && answersInComposer(req) ? (req.title ?? '') : null
  })
}
