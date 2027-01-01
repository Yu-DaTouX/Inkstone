import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type ReactElement, type ReactNode } from 'react'
import type { RemoteImageInput, RemoteModel, RemoteSpeed, RemoteQueue, RemoteQueueOp } from '@shared/remote-protocol'
import { changeDraft, draftKey, emptyDraft, finishSend, moveDraft, recoverDraft, rejectedWarning, settlePendingDraft, unsentDrafts, type Draft, type RecoveredSend } from '../api/composer-drafts'
import type { SavedDraft } from '../api/reading-cache'
import { attachmentDigest, type SendIntent } from '../api/send-outbox'
import { useOverlayBack } from '../useOverlayBack'
import type { ReplyPair } from '@shared/prompt-suggestion'
import type { SuggestionInk } from '@shared/suggestion-ink'
import { ModelPicker } from './ModelPicker'
import { SuggestedReplies } from './Suggestions'
import { ArrowUpRight, CheckIcon, CornerUpRight, Plus, Trash2, X } from '@icons'
import { Btn } from './DesktopUi'

// 有提问在等时，输入框改成回答框：和桌面端一样，自由回答走主输入框
export interface ComposerAnswerTarget {
  id: string
  placeholder: string
  /** 不写字也能提交：卡片里已选、已填或选填 */
  ready?: boolean
  /** 这一页之前写过的字，翻回来时放回输入框 */
  seed?: string
  /** 换了新值就清空输入框：单选点了选项，之前写的字不再算数 */
  clearToken?: string
  label?: string
  onSubmit: (text: string) => Promise<boolean>
}

interface ComposerProps {
  recoverSend?: (sessionId: string) => Promise<RecoveredSend | undefined>
  confirmSend?: (intent: SendIntent) => Promise<string | { consume: () => void }>
  savedDraft?: (sessionId: string | null) => string | SavedDraft | undefined
  onSaveDraft?: (sessionId: string | null, value?: string | SavedDraft) => boolean
  sessionId: string | null
  disabled: boolean
  running: boolean
  models: readonly RemoteModel[]
  favorites: readonly Pick<RemoteModel, 'provider' | 'id'>[]
  currentModel: RemoteModel | null
  speed: RemoteSpeed | null
  onSelectSpeed: (speed: RemoteSpeed['value']) => Promise<void>
  changing: boolean
  thinkingLevel: string
  thinkingLevels: readonly string[]
  queue: RemoteQueue | null
  /** 输入框上方的一行 */
  notice?: ReactNode
  strip?: ReactNode
  /** 输入框卡片顶上的待办行；有审批或提问在等时让位给它们 */
  plan?: ReactNode
  dock?: ReactNode
  answer?: ComposerAnswerTarget | null
  /** 猜的下一句，空输入框里显示成灰字 */
  suggestion?: string
  pair?: ReplyPair & { ink: SuggestionInk }
  onSend: (text: string, images: RemoteImageInput[], mode: 'steer' | 'followUp' | undefined, onCreated: (id: string) => void) => Promise<boolean | SendIntent>
  onAbort?: () => Promise<void>
  onSelectModel: (model: RemoteModel) => Promise<void>
  onSelectThinking: (level: string) => Promise<void>
  onQueueOp: (op: RemoteQueueOp) => Promise<void>
}

async function fileToRemoteImage(file: File): Promise<RemoteImageInput | null> {
  const mimeType = file.type === 'image/png' || file.type === 'image/webp' ? file.type : 'image/jpeg'
  if (file.size <= 1.8 * 1024 * 1024 && (file.type === 'image/jpeg' || file.type === 'image/png' || file.type === 'image/webp')) {
    const buf = await file.arrayBuffer()
    const bytes = new Uint8Array(buf)
    let bin = ''
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
    return { mimeType, data: btoa(bin) }
  }
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85)
  const base64 = dataUrl.split(',')[1]
  return base64 ? { mimeType: 'image/jpeg', data: base64 } : null
}

interface Choice {
  value: string
  label: string
  detail?: string
  disabled?: boolean
}

function TextSelect({ className, title, onChange, value, children, options, disabled, note }: {
  className: string
  title: string
  value: string
  onChange: (value: string) => void
  children: ReactNode
  options: Choice[]
  disabled?: boolean
  note?: string
}): ReactElement {
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const selected = options.find(option => option.value === value)
  const close = (): void => setOpen(false)
  useOverlayBack([{ open, close }])
  useEffect(() => {
    if (!open) return
    const el = dialog.current!
    el.showModal()
    el.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'center' })
    return () => el.close()
  }, [open])

  return (
    <>
      <button type="button" className={`ui-bare-btn t3-ctl t3-ctl--sm ${className}`} aria-label={title}
        aria-description={selected?.label}
        aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen(true)}>
        {children}
      </button>
      {open && (
        <dialog ref={dialog} className="rw-picker" aria-label={title} onCancel={close}
          onClick={e => { if (e.target === e.currentTarget) close() }}>
          <div className="rw-picker-body">
            <header><strong>{title}</strong><button type="button" aria-label="关闭" onClick={close}><X size={18} /></button></header>
            {note && <p>{note}</p>}
            <div className="rw-picker-list">
              {options.map(item => (
                <button type="button" key={item.value} aria-pressed={item.value === value}
                  disabled={disabled || item.disabled} onClick={() => {
                    close()
                    if (item.value !== value) onChange(item.value)
                  }}>
                  <span>{item.label}{item.detail && <small>{item.detail}</small>}</span>
                  {item.value === value && <CheckIcon size={16} />}
                </button>
              ))}
            </div>
          </div>
        </dialog>
      )}
    </>
  )
}

// textarea 不暴露光标坐标。只在收缩时镜像排版，保留光标后的文字以还原软换行。
function keepCaretVisible(input: HTMLTextAreaElement, oldWidth: number, oldHeight: number): void {
  if (document.activeElement !== input || !input.value || !oldWidth) return
  const style = getComputedStyle(input)
  const line = parseFloat(style.lineHeight)
  const index = input.selectionDirection === 'backward' ? input.selectionStart : input.selectionEnd
  const mirror = document.createElement('div')
  Object.assign(mirror.style, {
    position: 'fixed', visibility: 'hidden', top: '0', left: '0', boxSizing: 'border-box',
    font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
    padding: style.padding, whiteSpace: style.whiteSpace, overflowWrap: style.overflowWrap,
    wordBreak: style.wordBreak, tabSize: style.tabSize
  })
  const text = document.createTextNode(input.value + '\u200b')
  mirror.append(text)
  document.body.append(mirror)
  const caret = document.createRange()
  caret.setStart(text, index)
  caret.setEnd(text, index + 1)
  const row = (width: number): number => {
    mirror.style.width = `${width}px`
    return Math.round((caret.getBoundingClientRect().top - mirror.getBoundingClientRect().top) / line) * line
  }
  const previous = row(oldWidth)
  const top = oldWidth === input.clientWidth ? previous : row(input.clientWidth)
  mirror.remove()
  const scroll = input.scrollTop
  if (previous < scroll - 1 || previous + line > scroll + oldHeight + 1) return
  if (top < scroll) input.scrollTop = top
  else if (top + line > scroll + input.clientHeight) input.scrollTop = top + line - input.clientHeight
}

export function Composer({
  recoverSend,
  confirmSend,
  savedDraft,
  onSaveDraft,
  sessionId,
  disabled,
  running,
  models,
  favorites,
  currentModel,
  changing,
  speed,
  onSelectSpeed,
  thinkingLevel,
  thinkingLevels,
  queue,
  notice,
  strip,
  plan,
  dock,
  answer,
  suggestion,
  pair,
  onSend,
  onAbort,
  onSelectModel,
  onSelectThinking,
  onQueueOp
}: ComposerProps): ReactElement {
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>())
  const key = draftKey(sessionId, answer?.id)
  const draft = drafts.get(key) ?? emptyDraft
  const { text, images, sending, converting, expectedImages } = draft
  const missingImages = useMemo(() => !!expectedImages && attachmentDigest(images) !== expectedImages, [expectedImages, images])
  const warning = missingImages ? '上次发送未确认，请重新选择原图片，或修改草稿作为新消息发送' : draft.warning
  const tried = useRef(new Set<string>())
  const receive = (draft: Draft, consume?: () => void): Draft => ({
    ...draft,
    onAccepted: save => {
      tried.current.add(key)
      if (!consume || !save || (!draft.lostImages && !draft.text)) return
      const value: SavedDraft = { text: draft.text, ...(draft.lostImages ? { lostImages: true } : {}), rejected: true }
      if (!save(sessionId, value)) return
      kept.current.set(sessionId, JSON.stringify(value))
      consume()
    }
  })
  useEffect(() => {
    if (!recoverSend || !sessionId || answer || drafts.has(key) || tried.current.has(key)) return
    let active = true
    void recoverSend(sessionId).then(entry => {
      if (!active) return
      if (!entry) {
        tried.current.add(key)
        return
      }
      setDrafts(previous => previous.has(key) ? previous : changeDraft(previous, key, () =>
        receive(recoverDraft(entry), entry.consume)))
    })
    return () => { active = false }
  }, [recoverSend, sessionId, answer, key, drafts])
  const onAccepted = draft.onAccepted
  useEffect(() => {
    if (!onAccepted) return
    onAccepted(onSaveDraft)
    setDrafts(previous => {
      const current = previous.get(key)
      if (current?.onAccepted !== onAccepted) return previous
      return changeDraft(previous, key, d => ({ ...d, onAccepted: undefined }))
    })
  }, [onAccepted, onSaveDraft, key])
  const pending = draft.pending
  useEffect(() => {
    if (!pending || sending || !confirmSend) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async (delay: number): Promise<void> => {
      const receipt = await confirmSend(pending)
      const state = typeof receipt === 'string' ? receipt : 'rejected'
      if (!active) return
      // 重连可能早于电脑写回执；只补查状态，不重放发送。崩溃遗留的 pending 不能无限轮询。
      if (state === 'pending' && delay <= 16_000) timer = setTimeout(() => void check(delay * 2), delay)
      if (state !== 'accepted' && state !== 'rejected') return
      setDrafts(previous => {
        const current = previous.get(key)
        if (current?.pending !== pending || current.sending) return previous
        const lostImages = !!current.expectedImages && attachmentDigest(current.images) !== current.expectedImages
        return changeDraft(previous, key, d => {
          const settled = settlePendingDraft(d, state, lostImages)
          return typeof receipt === 'string' ? settled : receive(settled, receipt.consume)
        })
      })
    }
    void check(1000)
    return () => { active = false; clearTimeout(timer) }
  }, [pending, sending, confirmSend, key])
  const kept = useRef(new Map<string | null, string>())
  const answering = !!answer
  useEffect(() => {
    if (!onSaveDraft) return
    const items = unsentDrafts(drafts)
    // 删除不能等：切走再切回来时会把刚清空的又读出来
    for (const id of [...kept.current.keys()]) {
      if (items.has(id)) continue
      kept.current.delete(id)
      onSaveDraft(id)
    }
    const save = (): void => {
      const nextKept = new Map<string | null, string>()
      for (const [id, value] of items) {
        const sig = JSON.stringify(value)
        if (kept.current.get(id) === sig || onSaveDraft(id, value)) nextKept.set(id, sig)
      }
      kept.current = nextKept
    }
    const timer = setTimeout(save, 300)
    window.addEventListener('pagehide', save)
    document.addEventListener('visibilitychange', save)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pagehide', save)
      document.removeEventListener('visibilitychange', save)
    }
  }, [drafts, onSaveDraft])
  // 放在保存之后：读回来的那一轮 drafts 还没更新，反过来保存会当成已清空给删掉
  useEffect(() => {
    if (answering || kept.current.has(sessionId)) return
    const saved = savedDraft?.(sessionId)
    if (!saved) return
    const entry: SavedDraft = typeof saved === 'string' ? { text: saved } : saved
    if (!entry.text && !entry.lostImages) return
    kept.current.set(sessionId, JSON.stringify(entry.lostImages ? { text: entry.text, lostImages: true } : entry.text))
    setDrafts(previous => previous.has(key) ? previous : changeDraft(previous, key, d => ({
      ...d,
      text: entry.text,
      ...(entry.lostImages ? { lostImages: true, warning: rejectedWarning(true) } : {})
    })))
  }, [savedDraft, sessionId, answering, key])
  const seed = answer?.seed
  useEffect(() => {
    if (seed) setDrafts(previous => previous.has(key) ? previous : changeDraft(previous, key, d => ({ ...d, text: seed })))
    // 只在换到这一页时放回一次，之后由用户改
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  const clearToken = answer?.clearToken
  const clearedToken = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!clearToken || clearToken === clearedToken.current) return
    clearedToken.current = clearToken
    setDrafts(previous => previous.has(key) ? changeDraft(previous, key, d => ({ ...d, text: '' })) : previous)
  }, [clearToken, key])
  const [sendMode, setSendMode] = useState<'steer' | 'followUp'>('steer')
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  // 异步回执只修改发起操作的草稿，问答、会话之间不能共用输入内容。
  const updateDraft = (update: (draft: Draft) => Draft): void => {
    setDrafts(previous => changeDraft(previous, key, update))
  }

  const fitInput = (): void => {
    const input = textareaRef.current
    if (!input) return
    input.style.height = 'auto'
    if (input.dataset.expanded) input.style.height = `${input.scrollHeight}px`
    else input.scrollTop = 0
  }
  useLayoutEffect(fitInput, [text, key])
  useEffect(() => {
    const input = textareaRef.current
    if (!input) return
    let width = input.clientWidth
    let height = input.clientHeight
    const observer = new ResizeObserver(() => {
      if (input.clientWidth !== width && input.dataset.expanded) fitInput()
      if (input.clientHeight < height) keepCaretVisible(input, width, height)
      width = input.clientWidth
      height = input.clientHeight
    })
    observer.observe(input)
    return () => observer.disconnect()
  }, [])

  // 点击问答卡时，浏览器在按下和点击之间触发失焦。等点击完成再收起，避免按钮从手指下移走。
  const collapseInput = (): void => {
    const input = textareaRef.current
    if (!input) return
    const collapse = (): void => {
      // 不用 :focus：WebKit 在窗口暂时失去活动状态时不认它，输入框会在键盘还开着时收起
      if (document.activeElement === input) return
      // 模型面板、发送方式的弹层是从输入框里的按钮打开的：开着的时候收起，按钮会从弹层旁边移走。
      // 弹层随组件一起移除，等不到它的 close 事件，只能看它还在不在
      const root = rootRef.current
      if (root?.querySelector('dialog')) {
        const gone = new MutationObserver(() => {
          if (root.querySelector('dialog')) return
          gone.disconnect()
          collapse()
        })
        gone.observe(root, { childList: true, subtree: true })
        return
      }
      delete input.dataset.expanded
      fitInput()
    }
    const afterRelease = (): void => {
      window.removeEventListener('mouseup', afterRelease, true)
      window.removeEventListener('blur', afterRelease)
      requestAnimationFrame(collapse)
    }
    if (document.querySelector('button:active')) {
      window.addEventListener('mouseup', afterRelease, true)
      window.addEventListener('blur', afterRelease)
    } else {
      requestAnimationFrame(collapse)
    }
  }

  const hasContent = text.trim().length > 0 || images.length > 0
  const canSend = !disabled && !changing && !sending && !converting && !missingImages && (hasContent || !!answer?.ready)

  const fill = (value: string): void => {
    updateDraft(d => ({ ...d, text: value, warning: undefined }))
    const input = textareaRef.current
    if (!input) return
    input.focus({ preventScroll: true })
    requestAnimationFrame(() => input.setSelectionRange(value.length, value.length))
  }
  const idle = !disabled && !answer && !running && !hasContent && !sending && !missingImages
  const hint = idle && !pair ? suggestion : undefined
  const replyWith = async (value: string): Promise<void> => {
    if (!idle || changing) return
    const sent = { ...emptyDraft, text: value }
    setDrafts(previous => changeDraft(previous, key, () => ({ ...sent, sending: true })))
    let accepted: boolean | SendIntent = false
    try {
      accepted = await onSend(value, [], undefined, () => undefined)
    } finally {
      setDrafts(previous => changeDraft(previous, key, current => finishSend(current, sent, accepted)))
    }
  }

  const submit = async (): Promise<void> => {
    if (!canSend) return
    updateDraft(d => ({ ...d, sending: true }))
    let accepted: boolean | SendIntent = false
    let target = key
    try {
      accepted = answer ? await answer.onSubmit(text.trim()) : await onSend(text, images, running ? sendMode : undefined, id => {
        target = draftKey(id)
        setDrafts(previous => moveDraft(previous, key, target))
      })
    } finally {
      setDrafts(previous => changeDraft(previous, target, current => finishSend(current, draft, accepted)))
    }
  }

  const onFiles = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = Array.from(e.target.files ?? []).slice(0, Math.max(0, 4 - images.length))
    e.target.value = ''
    if (!files.length) return
    updateDraft(d => ({ ...d, converting: true }))
    const next: RemoteImageInput[] = []
    for (const file of files) {
      const converted = await fileToRemoteImage(file).catch(() => null)
      if (converted) next.push(converted)
    }
    updateDraft(d => ({
      ...d,
      converting: false,
      ...(next.length && d.images.length < 4 ? { pending: undefined, expectedImages: undefined, lostImages: undefined } : {}),
      images: [...d.images, ...next].slice(0, 4),
      warning: next.length < files.length ? '部分图片无法读取，请重新选择' : undefined
    }))
  }

  const queuedItems = queue?.items
    ? [
        ...queue.items.steering.map((item) => ({ ...item, kind: 'steer' as const })),
        ...queue.items.followUp.map((item) => ({ ...item, kind: 'followUp' as const }))
      ]
    : [
        ...(queue?.steering ?? []).map((text, index) => ({ id: `legacy-steer-${index}`, text, kind: 'steer' as const, digest: undefined, images: undefined })),
        ...(queue?.followUp ?? []).map((text, index) => ({ id: `legacy-followUp-${index}`, text, kind: 'followUp' as const, digest: undefined, images: undefined }))
      ]

  const placeholder = answer?.placeholder ?? (sessionId ? '接着说' : '交代一件事')
  // runners 尚未到达时 onAbort 为空，避免显示点击无反应的停止按钮
  const showStop = running && !!onAbort && !hasContent && !answer

  const queueDock = queuedItems.length ? (
    <div className="t3-banner-surface t3-banner t3-banner--fill rw-queue" data-composer-banner-surface="attached" aria-label={`待发队列 ${queuedItems.length} 条`}>
      {queuedItems.map((item) => {
        const label = item.images && item.images > 0 ? `图片 × ${item.images}${item.text ? `  ${item.text}` : ''}` : item.text
        return (
          <div key={item.id} className="rw-queue-row">
            <span className="rw-queue-kind" data-kind={item.kind}>{item.kind === 'steer' ? '插话' : '排队'}</span>
            <span className="rw-queue-text">{label}</span>
            {item.kind === 'followUp' && item.digest ? (
              <Btn variant="ghost" size="sm" icon aria-label="改成插话" title="改成插话" onClick={() => void onQueueOp({ op: 'steer', id: item.id, expect: item.digest! })}>
                <CornerUpRight size={14} />
              </Btn>
            ) : null}
            {item.digest ? (
              <Btn variant="ghost" size="sm" icon aria-label="删除" title="删除" onClick={() => void onQueueOp({ op: 'remove', id: item.id, expect: item.digest! })}>
                <Trash2 size={14} />
              </Btn>
            ) : null}
          </div>
        )
      })}
    </div>
  ) : null

  const rootRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const el = rootRef.current
    const host = el?.parentElement
    if (!el || !host) return undefined
    const sync = (): void => host.style.setProperty('--dock-h', `${Math.ceil(el.getBoundingClientRect().height)}px`)
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el, { box: 'border-box' })
    return () => observer.disconnect()
  }, [])

  return (
    <div className="v3-composer rw-composer" data-fresh={sessionId === null || undefined} ref={rootRef}>
      {notice}
      {strip}
      {pair && idle ? <SuggestedReplies pair={pair} ink={pair.ink} disabled={changing} onSend={value => void replyWith(value)} onEdit={fill} /> : null}
      <div className="composer-v3">
        <div data-slot="composer-shell" className="t3-composer-shell">
          <div data-slot="composer-host" className="t3-composer-host">
            <div className="t3-frame">
              <div data-chat-composer-form="true" className="t3-frame__form">
                <div data-slot="composer-banner-attachment" className="t3-banner-attachment t3-banner-dock">
                  <div className="t3-banner-column">
                    {dock}
                    {queueDock}
                  </div>
                </div>
                <div className="t3-frame__main">
                  <div data-chat-composer-main-surface="true" className="t3-composer-main" data-inline-resting-controls="true">
                    {plan}
                    <div data-chat-composer-surface="true" className="t3-frame__surface">
                      <div data-chat-composer-body="true" className="t3-frame__body">
                        {warning && <div role="alert" className="rw-draft-error">{warning}</div>}
                        {images.length > 0 && !answer ? (
                          <div className="rw-thumbs rw-composer-thumbs">
                            {images.map((img, i) => (
                              <span key={i} className="rw-thumb-wrap">
                                <img className="rw-thumb" src={`data:${img.mimeType};base64,${img.data}`} alt="" />
                                <button
                                  type="button"
                                  aria-label="移除图片"
                                  className="rw-thumb-remove"
                                  disabled={sending}
                                  onClick={() => updateDraft(d => ({ ...d, pending: undefined, expectedImages: undefined, images: d.images.filter(item => item !== img) }))}
                                >
                                  <X size={10} />
                                </button>
                              </span>
                            ))}
                          </div>
                        ) : null}
                        <div className="composer-v3__editor-row">
                          <label className="composer-v3__editor">
                            <textarea
                              ref={textareaRef}
                              className="composer-text"
                              rows={1}
                              onFocus={e => {
                                e.currentTarget.dataset.expanded = 'true'
                                fitInput()
                              }}
                              onBlur={collapseInput}
                              aria-label={answer ? '回答' : '给模型的消息'}
                              disabled={disabled}
                              placeholder={hint ?? placeholder}
                              data-hint={hint ? '' : undefined}
                              value={text}
                              onChange={(e) => {
                                const value = e.target.value
                                updateDraft(d => {
                                  const keepLost = Boolean(d.lostImages && (value.trim().length > 0 || d.images.length > 0))
                                  return {
                                    ...d,
                                    text: value,
                                    warning: keepLost ? rejectedWarning(true) : undefined,
                                    lostImages: keepLost || undefined,
                                    expectedImages: undefined,
                                    pending: undefined
                                  }
                                })
                              }}
                              enterKeyHint="enter"
                              data-testid="remote-composer-input"
                            />
                          </label>
                        </div>
                      </div>
                      <div data-chat-composer-footer="true" className="t3-frame__footer">
                        <div className="t3-frame__leading">
                          <input key={key} ref={fileInputRef} className="t3-attachment-input" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => void onFiles(e)} />
                          <Btn
                            data-t3-btn=""
                            variant="ghost"
                            icon
                            className="t3-attach-btn"
                            aria-label="添加图片（最多 4 张）"
                            title="添加图片（最多 4 张）"
                            disabled={disabled || sending || converting || images.length >= 4 || !!answer}
                            onClick={() => fileInputRef.current?.click()}
                          >
                            <Plus className="t3-attach-icon" size={20} />
                          </Btn>
                        </div>
                        <div data-chat-composer-actions="right" className="t3-frame__actions">
                          <div key={key} data-chat-composer-controls="footer" className="t3-frame__controls">
                            {models.length > 0 || thinkingLevels.length > 1 ? (
                              <ModelPicker models={models} currentModel={currentModel} favorites={favorites} disabled={disabled || !!sending} changing={changing}
                                speed={speed} thinkingLevel={thinkingLevel} thinkingLevels={thinkingLevels}
                                onSelectModel={onSelectModel} onSelectSpeed={onSelectSpeed} onSelectThinking={onSelectThinking} />
                            ) : null}
                            {running && !answer ? (
                              <TextSelect
                                className="composer-effort-trigger t3-effort__trigger rw-send-mode"
                                title="运行中发送方式"
                                value={sendMode}
                                options={[{ value: 'steer', label: '插话' }, { value: 'followUp', label: '排队' }]}
                                onChange={(v) => setSendMode(v === 'followUp' ? 'followUp' : 'steer')}
                              >
                                <span className="composer-effort-slot">
                                  <span className="composer-effort-text">{sendMode === 'steer' ? '插话' : '排队'}</span>
                                </span>
                              </TextSelect>
                            ) : null}
                          </div>
                          {showStop ? (
                            <button type="button" className="t3-stop" aria-label="停止" title="停止当前运行" onClick={() => void onAbort()}>
                              <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                                <rect x="2" y="2" width="8" height="8" rx="1.5" />
                              </svg>
                            </button>
                          ) : hint ? (
                            <span className="t3-send-slot">
                              <button type="button" className="t3-send rw-fill" aria-label={`填入建议：${hint}`} onClick={() => fill(hint)} data-testid="remote-suggestion-fill">
                                <ArrowUpRight size={18} />
                              </button>
                            </span>
                          ) : (
                            <span className="t3-send-slot">
                              <button
                                type="button"
                                className="t3-send"
                                aria-busy={!!(sending || converting || changing)}
                                disabled={!canSend}
                                aria-label={answer ? answer.label ?? '发送回答' : running ? (sendMode === 'steer' ? '插话' : '排队') : '发送消息'}
                                onClick={() => void submit()}
                                data-testid="remote-composer-send"
                              >
                                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                                  <path d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                                </svg>
                              </button>
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
