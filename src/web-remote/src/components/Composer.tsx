import { useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactElement } from 'react'
import type { RemoteImageInput, RemoteModel, RemoteQueue, RemoteQueueOp } from '@shared/remote-protocol'
import { CloseIcon, PaperclipIcon, SendIcon, StopIcon } from './Icons'

interface ComposerProps {
  disabled: boolean
  running: boolean
  models: readonly RemoteModel[]
  currentModel: RemoteModel | null
  thinkingLevel: string
  thinkingLevels: readonly string[]
  queue: RemoteQueue | null
  onSend: (text: string, images: RemoteImageInput[], mode?: 'steer' | 'followUp') => Promise<void>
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

export function Composer({
  disabled,
  running,
  models,
  currentModel,
  thinkingLevel,
  thinkingLevels,
  queue,
  onSend,
  onAbort,
  onSelectModel,
  onSelectThinking,
  onQueueOp
}: ComposerProps): ReactElement {
  const [text, setText] = useState('')
  const [images, setImages] = useState<RemoteImageInput[]>([])
  const [sendMode, setSendMode] = useState<'steer' | 'followUp'>('followUp')
  const [sending, setSending] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const canSend = !disabled && !sending && (text.trim().length > 0 || images.length > 0)

  const submit = async (): Promise<void> => {
    if (!canSend) return
    const body = text
    const pics = images
    setSending(true)
    try {
      await onSend(body, pics, running ? sendMode : undefined)
      setText('')
      setImages([])
      if (textareaRef.current) textareaRef.current.style.height = 'auto'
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

  const currentModelKey = currentModel ? `${currentModel.provider}::${currentModel.id}` : ''

  return (
    <div className="v3w-composer-outer">
      {queuedItems.length > 0 ? (
        <div className="v3w-queue-bar">
          <div className="v3w-muted">待发队列（{queuedItems.length}）</div>
          {queuedItems.map((item) => (
            <div key={item.id} className="v3w-queue-item">
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                [{item.kind === 'steer' ? '插话' : '排队'}] {item.text}
              </span>
              {item.kind === 'followUp' && item.digest ? (
                <button
                  type="button"
                  className="v3w-btn sm"
                  style={{ height: 22, padding: '0 6px' }}
                  onClick={() => void onQueueOp({ op: 'steer', id: item.id, expect: item.digest! })}
                >
                  插话
                </button>
              ) : null}
              {item.digest ? (
                <button
                  type="button"
                  className="v3w-btn sm"
                  style={{ height: 22, padding: '0 6px' }}
                  onClick={() => void onQueueOp({ op: 'remove', id: item.id, expect: item.digest! })}
                >
                  删
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <div className="v3w-composer-shell">
        {images.length > 0 ? (
          <div className="v3w-img-grid" style={{ marginTop: 0 }}>
            {images.map((img, i) => (
              <div key={i} style={{ position: 'relative' }}>
                <img
                  className="v3w-img-thumb"
                  style={{ width: 58, height: 58 }}
                  src={`data:${img.mimeType};base64,${img.data}`}
                  alt=""
                />
                <button
                  type="button"
                  className="v3w-icon-btn"
                  style={{ position: 'absolute', top: 2, right: 2, width: 18, height: 18, background: 'rgba(0,0,0,0.65)', color: '#fff', borderRadius: 999 }}
                  onClick={() => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                >
                  <CloseIcon size={11} />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <textarea
          ref={textareaRef}
          className="v3w-composer-textarea"
          rows={1}
          disabled={disabled}
          placeholder={running ? '运行中可继续发消息（插话或排队）…' : '问点什么…'}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            e.target.style.height = 'auto'
            e.target.style.height = `${Math.min(160, e.target.scrollHeight)}px`
          }}
          onKeyDown={onKeyDown}
          data-testid="remote-composer-input"
        />

        <div className="v3w-composer-bar">
          <div className="v3w-composer-left">
            <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => void onFiles(e)} />
            <button
              type="button"
              className="v3w-icon-btn"
              title="添加图片（最多 4 张）"
              disabled={disabled || images.length >= 4}
              onClick={() => fileInputRef.current?.click()}
            >
              <PaperclipIcon size={15} />
            </button>
          </div>

          <div className="v3w-composer-right">
            {models.length > 0 ? (
              <span className="v3w-fit-select" title="选择模型">
                <span className="v3w-fit-select-label">{currentModel?.name || currentModel?.id || '模型'}</span>
                <select
                  className="v3w-fit-select-native"
                  aria-label="选择模型"
                  value={currentModelKey}
                  onChange={(e) => {
                    const found = models.find((m) => `${m.provider}::${m.id}` === e.target.value)
                    if (found) void onSelectModel(found)
                  }}
                >
                  {models.map((m) => (
                    <option key={`${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
                      {m.name || m.id}
                    </option>
                  ))}
                </select>
              </span>
            ) : null}

            {thinkingLevels.length > 1 ? (
              <span className="v3w-fit-select think" title="思考档位">
                <span className="v3w-fit-select-label">{thinkingLevel || thinkingLevels[0]}</span>
                <select
                  className="v3w-fit-select-native"
                  aria-label="思考档位"
                  value={thinkingLevel}
                  onChange={(e) => void onSelectThinking(e.target.value)}
                >
                  {thinkingLevels.map((lvl) => (
                    <option key={lvl} value={lvl}>{lvl}</option>
                  ))}
                </select>
              </span>
            ) : null}

            {running ? (
              <span className="v3w-fit-select" title="运行中发送方式">
                <span className="v3w-fit-select-label">{sendMode === 'steer' ? '插话' : '排队'}</span>
                <select
                  className="v3w-fit-select-native"
                  aria-label="发送模式"
                  value={sendMode}
                  onChange={(e) => setSendMode(e.target.value === 'steer' ? 'steer' : 'followUp')}
                >
                  <option value="followUp">排队</option>
                  <option value="steer">插话</option>
                </select>
              </span>
            ) : null}

            {running && !canSend ? (
              <button type="button" className="v3w-send-btn stop" title="停止当前运行" onClick={() => void onAbort()}>
                <StopIcon size={13} />
              </button>
            ) : (
              <button
                type="button"
                className="v3w-send-btn"
                title="发送"
                disabled={!canSend}
                onClick={() => void submit()}
                data-testid="remote-composer-send"
              >
                <SendIcon size={14} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
