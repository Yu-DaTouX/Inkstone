import { useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import type { RemoteImageInput, RemoteModel, RemoteQueue, RemoteQueueOp } from '@shared/remote-protocol'
import { CornerUpRight, PaperclipIcon, Trash2, X } from '@icons'
import { Btn } from './DesktopUi'

// 有提问在等时，输入框改成回答框：和桌面端一样，自由回答走主输入框
export interface ComposerAnswerTarget {
  placeholder: string
  onSubmit: (text: string) => Promise<void>
}

interface ComposerProps {
  disabled: boolean
  running: boolean
  models: readonly RemoteModel[]
  currentModel: RemoteModel | null
  thinkingLevel: string
  thinkingLevels: readonly string[]
  queue: RemoteQueue | null
  dock?: ReactNode
  answer?: ComposerAnswerTarget | null
  onSend: (text: string, images: RemoteImageInput[], mode?: 'steer' | 'followUp') => Promise<boolean>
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

// 外观是桌面端的纯文字控件；点开是系统原生选择器，手机上滚轮选更顺手
// 和桌面端 EffortSlider 的 levelFallbackLabel 一致：medium → Medium，xhigh → XHigh
function levelLabel(level: string): string {
  return level === 'xhigh' ? 'XHigh' : level.charAt(0).toUpperCase() + level.slice(1)
}

function TextSelect({
  className,
  title,
  onChange,
  value,
  children,
  options
}: {
  className: string
  title: string
  value: string
  onChange: (value: string) => void
  children: ReactNode
  options: Array<{ value: string; label: string }>
}): ReactElement {
  return (
    <span className="rw-ctl-wrap">
      <span className={`ui-bare-btn t3-ctl t3-ctl--sm ${className}`} aria-hidden="true">
        {children}
      </span>
      <select className="rw-native-select" aria-label={title} title={title} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  )
}

export function Composer({
  disabled,
  running,
  models,
  currentModel,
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
  const [text, setText] = useState('')
  const [images, setImages] = useState<RemoteImageInput[]>([])
  const [sendMode, setSendMode] = useState<'steer' | 'followUp'>('steer')
  const [sending, setSending] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const hasContent = text.trim().length > 0 || (!answer && images.length > 0)
  const canSend = !disabled && !sending && hasContent

  const resetInput = (): void => {
    setText('')
    setImages([])
    if (textareaRef.current) textareaRef.current.style.height = ''
  }

  const submit = async (): Promise<void> => {
    if (!canSend) return
    setSending(true)
    try {
      if (answer) await answer.onSubmit(text.trim())
      else if (!await onSend(text, images, running ? sendMode : undefined)) return
      resetInput()
    } finally {
      setSending(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void submit()
    }
  }

  const onFiles = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = Array.from(e.target.files ?? []).slice(0, Math.max(0, 4 - images.length))
    e.target.value = ''
    const next: RemoteImageInput[] = []
    for (const file of files) {
      const converted = await fileToRemoteImage(file).catch(() => null)
      if (converted) next.push(converted)
    }
    if (next.length) setImages((prev) => [...prev, ...next].slice(0, 4))
  }

  const queuedItems = [
    ...(queue?.items?.steering ?? []).map((item) => ({ ...item, kind: 'steer' as const })),
    ...(queue?.items?.followUp ?? []).map((item) => ({ ...item, kind: 'followUp' as const }))
  ]

  const modelKey = (m: RemoteModel): string => `${m.provider}::${m.id}`
  const modelLabel = currentModel?.name || currentModel?.id || '模型'
  const placeholder = answer?.placeholder ?? (running ? (sendMode === 'steer' ? '插话，Agent 读到后接着做' : '排队，这一轮结束后再发') : '问点什么')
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
                        {images.length > 0 && !answer ? (
                          <div className="rw-thumbs rw-composer-thumbs">
                            {images.map((img, i) => (
                              <span key={i} className="rw-thumb-wrap">
                                <img className="rw-thumb" src={`data:${img.mimeType};base64,${img.data}`} alt="" />
                                <button
                                  type="button"
                                  aria-label="移除图片"
                                  className="rw-thumb-remove"
                                  onClick={() => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                                >
                                  <X size={10} />
                                </button>
                              </span>
                            ))}
                          </div>
                        ) : null}
                        <div className="composer-v3__editor-row">
                          <div className="composer-v3__editor">
                            <textarea
                              ref={textareaRef}
                              className="composer-text"
                              rows={2}
                              aria-label={answer ? '回答' : '给模型的消息'}
                              disabled={disabled}
                              placeholder={placeholder}
                              value={text}
                              onChange={(e) => {
                                setText(e.target.value)
                                e.target.style.height = 'auto'
                                e.target.style.height = `${e.target.scrollHeight}px`
                              }}
                              onKeyDown={onKeyDown}
                              data-testid="remote-composer-input"
                            />
                          </div>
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
                            disabled={disabled || images.length >= 4 || !!answer}
                            onClick={() => fileInputRef.current?.click()}
                          >
                            <PaperclipIcon className="t3-attach-icon" size={16} />
                          </Btn>
                        </div>
                        <div data-chat-composer-actions="right" className="t3-frame__actions">
                          <div data-chat-composer-controls="footer" className="t3-frame__controls">
                            {models.length > 0 ? (
                              <TextSelect
                                className="t3-model-trigger t3-model-trigger--owned"
                                title="选择模型"
                                value={currentModel ? modelKey(currentModel) : ''}
                                options={models.map((m) => ({ value: modelKey(m), label: m.name || m.id }))}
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
                            {running && !answer ? (
                              <TextSelect
                                className="composer-effort-trigger t3-effort__trigger"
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
