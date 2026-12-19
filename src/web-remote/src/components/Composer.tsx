import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactElement, type ReactNode } from 'react'
import type { RemoteImageInput, RemoteModel, RemoteSpeed, RemoteQueue, RemoteQueueOp } from '@shared/remote-protocol'
import { changeDraft, draftKey, emptyDraft, finishSend, moveDraft, type Draft } from '../api/composer-drafts'
import { useOverlayBack } from '../useOverlayBack'
import { SearchIcon, CheckIcon, ZapIcon, CornerUpRight, PaperclipIcon, Trash2, X } from '@icons'
import { Btn } from './DesktopUi'

// 有提问在等时，输入框改成回答框：和桌面端一样，自由回答走主输入框
export interface ComposerAnswerTarget {
  id: string
  placeholder: string
  onSubmit: (text: string) => Promise<boolean>
}

interface ComposerProps {
  sessionId: string | null
  disabled: boolean
  running: boolean
  models: readonly RemoteModel[]
  currentModel: RemoteModel | null
  speed: RemoteSpeed | null
  onSelectSpeed: (speed: RemoteSpeed['value']) => Promise<void>
  changing: boolean
  thinkingLevel: string
  thinkingLevels: readonly string[]
  queue: RemoteQueue | null
  dock?: ReactNode
  answer?: ComposerAnswerTarget | null
  onSend: (text: string, images: RemoteImageInput[], mode: 'steer' | 'followUp' | undefined, onCreated: (id: string) => void) => Promise<boolean>
  onAbort: () => Promise<void>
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

// 和桌面端 EffortSlider 的 levelFallbackLabel 一致：medium → Medium，xhigh → XHigh
function levelLabel(level: string): string {
  return level === 'xhigh' ? 'XHigh' : level.charAt(0).toUpperCase() + level.slice(1)
}

interface Choice {
  value: string
  label: string
  provider?: string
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
  const [query, setQuery] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const searchable = options.some(option => option.provider)
  const selected = options.find(option => option.value === value)
  const close = (): void => { setOpen(false); setQuery('') }
  useOverlayBack([{ open, close }])
  useEffect(() => {
    if (!open) return
    const el = dialog.current!
    el.showModal()
    el.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'center' })
    return () => el.close()
  }, [open])

  const groups = new Map<string, Choice[]>()
  if (open) {
    const normalize = (text: string) => text.toLowerCase().replace(/[\s._/-]+/g, '')
    const terms = query.trim().split(/\s+/).map(normalize)
    for (const option of options) {
      const key = option.provider ?? ''
      const text = normalize([key, option.label, option.detail].join(' '))
      if (!terms.every(term => text.includes(term))) continue
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(option)
    }
  }
  return (
    <>
      <button type="button" className={`ui-bare-btn t3-ctl t3-ctl--sm ${className}`} aria-label={title}
        aria-description={[selected?.provider, selected?.label].filter(Boolean).join(' ')}
        aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen(true)}>
        {children}
      </button>
      {open && (
        <dialog ref={dialog} className="rw-picker" data-searchable={searchable || undefined} aria-label={title} onCancel={close}
          onClick={e => { if (e.target === e.currentTarget) close() }}>
          <div className="rw-picker-body">
            <header><strong>{title}</strong><button type="button" aria-label="关闭" onClick={close}><X size={18} /></button></header>
            {note && <p>{note}</p>}
            {searchable && (
              <label className="rw-picker-search">
                <SearchIcon size={16} />
                <input type="search" aria-label="搜索供应商或模型" placeholder="搜索供应商或模型" value={query}
                  onChange={e => setQuery(e.target.value)} />
              </label>
            )}
            <div className="rw-picker-list">
              {[...groups].map(([provider, items]) => (
                <section key={provider} aria-label={provider || undefined}>
                  {provider && <h3>{provider}</h3>}
                  {items.map(item => (
                    <button type="button" key={item.value} aria-pressed={item.value === value}
                      disabled={disabled || item.disabled} onClick={() => {
                        close()
                        if (item.value !== value) onChange(item.value)
                      }}>
                      <span>{item.label}{item.detail && item.detail !== item.label && <small>{item.detail}</small>}</span>
                      {item.value === value && <CheckIcon size={16} />}
                    </button>
                  ))}
                </section>
              ))}
              {!groups.size && <p role="status">没有匹配的模型，请换个关键词</p>}
            </div>
          </div>
        </dialog>
      )}
    </>
  )
}

export function Composer({
  sessionId,
  disabled,
  running,
  models,
  currentModel,
  changing,
  speed,
  onSelectSpeed,
  thinkingLevel,
  thinkingLevels,
  queue,
  dock,
  answer,
  onSend,
  onAbort,
  onSelectModel,
  onSelectThinking,
  onQueueOp
}: ComposerProps): ReactElement {
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>())
  const key = draftKey(sessionId, answer?.id)
  const draft = drafts.get(key) ?? emptyDraft
  const { text, images, sending, converting, warning } = draft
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
    // 横竖屏切换和拖动分栏时，软换行数会变。只响应宽度变化，避免高度回写触发循环。
    let width = input.clientWidth
    const observer = new ResizeObserver(() => {
      if (input.clientWidth === width) return
      width = input.clientWidth
      if (input.dataset.expanded) fitInput()
    })
    observer.observe(input)
    return () => observer.disconnect()
  }, [])

  // 点击问答卡时，浏览器在按下和点击之间触发失焦。等点击完成再收起，避免按钮从手指下移走。
  const collapseInput = (): void => {
    const input = textareaRef.current
    if (!input) return
    const collapse = (): void => {
      if (input.matches(':focus')) return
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
  const canSend = !disabled && !changing && !sending && !converting && hasContent

  const submit = async (): Promise<void> => {
    if (!canSend) return
    updateDraft(d => ({ ...d, sending: true }))
    let accepted = false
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
    updateDraft(d => ({ ...d, converting: true, warning: undefined }))
    const next: RemoteImageInput[] = []
    for (const file of files) {
      const converted = await fileToRemoteImage(file).catch(() => null)
      if (converted) next.push(converted)
    }
    updateDraft(d => ({
      ...d,
      converting: false,
      images: [...d.images, ...next].slice(0, 4),
      warning: next.length < files.length ? '部分图片无法读取，请重新选择' : undefined
    }))
  }

  const queuedItems = [
    ...(queue?.items?.steering ?? []).map((item) => ({ ...item, kind: 'steer' as const })),
    ...(queue?.items?.followUp ?? []).map((item) => ({ ...item, kind: 'followUp' as const }))
  ]

  const modelKey = (m: RemoteModel): string => `${m.provider}::${m.id}`
  const modelLabel = currentModel?.name || currentModel?.id || '模型'
  const placeholder = answer?.placeholder ?? (running ? (sendMode === 'steer' ? '插话，读到后接着做' : '排队，本轮结束后发送') : '问点什么')
  const showStop = running && !hasContent && !answer

  const queueDock = queuedItems.length ? (
    <div className="t3-banner-surface t3-banner t3-banner--fill rw-queue" data-composer-banner-surface="attached" aria-label={`待发队列 ${queuedItems.length} 条`}>
      {queuedItems.map((item) => (
        <div key={item.id} className="rw-queue-row">
          <span className="rw-queue-kind" data-kind={item.kind}>{item.kind === 'steer' ? '插话' : '排队'}</span>
          <span className="rw-queue-text">{item.text}</span>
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
      ))}
    </div>
  ) : null

  return (
    <div className="v3-composer rw-composer">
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
                                  onClick={() => updateDraft(d => ({ ...d, images: d.images.filter(item => item !== img) }))}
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
                              placeholder={placeholder}
                              value={text}
                              onChange={(e) => {
                                const value = e.target.value
                                updateDraft(d => ({ ...d, text: value, warning: undefined }))
                              }}
                              enterKeyHint="enter"
                              data-testid="remote-composer-input"
                            />
                          </label>
                        </div>
                      </div>
                      <div data-chat-composer-footer="true" className="t3-frame__footer">
                        <div className="t3-frame__leading">
                          <input ref={fileInputRef} className="t3-attachment-input" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => void onFiles(e)} />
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
                            <PaperclipIcon className="t3-attach-icon" size={16} />
                          </Btn>
                        </div>
                        <div data-chat-composer-actions="right" className="t3-frame__actions">
                          <div key={key} data-chat-composer-controls="footer" className="t3-frame__controls">
                            {models.length > 0 ? (
                              <TextSelect
                                className="t3-model-trigger t3-model-trigger--owned"
                                title="选择模型"
                                disabled={disabled || changing || sending}
                                value={currentModel ? modelKey(currentModel) : ''}
                                options={models.map((m) => ({ value: modelKey(m), label: m.name || m.id, provider: m.provider, detail: m.id }))}
                                onChange={(v) => {
                                  const found = models.find((m) => modelKey(m) === v)
                                  if (found) void onSelectModel(found)
                                }}
                              >
                                <span className="t3-model-trigger__row">
                                  <span className="t3-model-trigger__label">{modelLabel}</span>
                                </span>
                              </TextSelect>
                            ) : null}
                            {thinkingLevels.length > 1 ? (
                              <div className="t3-controls-bar__block t3-controls-bar__block--traits">
                                <TextSelect
                                  className="composer-effort-trigger t3-effort__trigger"
                                  title="思考档位"
                                  disabled={disabled || changing || sending}
                                  value={thinkingLevel}
                                  options={thinkingLevels.map((lvl) => ({ value: lvl, label: levelLabel(lvl) }))}
                                  onChange={(v) => void onSelectThinking(v)}
                                >
                                  <span className="composer-effort-slot">
                                    <span className="composer-effort-text">{levelLabel(thinkingLevel || thinkingLevels[0])}</span>
                                  </span>
                                </TextSelect>
                              </div>
                            ) : null}
                            {speed && (
                              <TextSelect
                                className="rw-speed"
                                title="快速模式"
                                disabled={disabled || changing || sending}
                                value={speed.value}
                                note="与电脑端共用，适用于所有支持的会话。加速可能消耗更多额度。"
                                options={[
                                  { value: 'standard', label: '标准' },
                                  { value: 'fast', label: '快速' },
                                  { value: 'ultrafast', label: '极速', disabled: !speed.ultrafastSupported, detail: speed.ultrafastSupported ? undefined : '当前不可用' }
                                ]}
                                onChange={v => void onSelectSpeed(v as RemoteSpeed['value'])}
                              >
                                <span data-speed={speed.value}><ZapIcon size={16} />{speed.value === 'ultrafast' ? '极速' : speed.value === 'fast' ? '快速' : '标准'}</span>
                              </TextSelect>
                            )}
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
                          ) : (
                            <span className="t3-send-slot">
                              <button
                                type="button"
                                className="t3-send"
                                aria-busy={!!(sending || converting || changing)}
                                disabled={!canSend}
                                aria-label={answer ? '发送回答' : running ? (sendMode === 'steer' ? '插话' : '排队') : '发送消息'}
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
