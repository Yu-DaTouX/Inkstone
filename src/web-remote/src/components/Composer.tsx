import { useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactElement } from 'react'
import type { RemoteImageInput, RemoteModel, RemoteQueue, RemoteQueueOp } from '@shared/remote-protocol'
import { Badge } from '@coss/badge'
import { Button } from '@coss/button'
import { ArrowUp, ChevronDown, CornerUpRight, ImagePlus, Square, Trash2, X } from '@icons'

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

// 胶囊样式的下拉：外观自绘，点开仍是系统原生选择器，手机上滚轮选择更顺手
function PillSelect({
  label,
  value,
  title,
  accent,
  onChange,
  children
}: {
  label: string
  value: string
  title: string
  accent?: boolean
  onChange: (value: string) => void
  children: ReactElement[]
}): ReactElement {
  return (
    <span
      className={`relative inline-flex h-8 max-w-36 min-w-0 items-center gap-1 rounded-full px-2.5 text-[13px] transition-colors hover:bg-(--hover) has-focus-visible:ring-2 has-focus-visible:ring-ring sm:h-7 sm:max-w-44 sm:text-xs ${accent ? 'text-(--accent-t)' : 'text-(--fg2)'}`}
      title={title}
    >
      <span className="truncate">{label}</span>
      <ChevronDown className="size-3 shrink-0 opacity-60" aria-hidden />
      <select className="absolute inset-0 cursor-pointer opacity-0" aria-label={title} value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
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
    <div className="shrink-0 px-3 pt-1 pb-[calc(0.625rem+env(safe-area-inset-bottom))] sm:px-5 sm:pb-4">
      <div className="mx-auto flex w-full max-w-[740px] flex-col gap-2">
        {queuedItems.length > 0 ? (
          <div className="divide-y overflow-hidden rounded-xl border bg-(--surface)" aria-label={`待发队列 ${queuedItems.length} 条`}>
            {queuedItems.map((item) => (
              <div key={item.id} className="flex min-h-10 items-center gap-2 px-3 text-sm sm:min-h-8 sm:text-[13px]">
                <Badge variant={item.kind === 'steer' ? 'warning' : 'secondary'} size="sm">
                  {item.kind === 'steer' ? '插话' : '排队'}
                </Badge>
                <span className="min-w-0 flex-1 truncate">{item.text}</span>
                {item.kind === 'followUp' && item.digest ? (
                  <Button variant="ghost" size="icon-sm" aria-label="改成插话" title="改成插话" onClick={() => void onQueueOp({ op: 'steer', id: item.id, expect: item.digest! })}>
                    <CornerUpRight />
                  </Button>
                ) : null}
                {item.digest ? (
                  <Button variant="ghost" size="icon-sm" aria-label="删除" title="删除" onClick={() => void onQueueOp({ op: 'remove', id: item.id, expect: item.digest! })}>
                    <Trash2 />
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        <div className="flex flex-col rounded-2xl border bg-(--surface) shadow-e1 transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/16">
          {images.length > 0 ? (
            <div className="flex flex-wrap gap-2 px-3 pt-3">
              {images.map((img, i) => (
                <div key={i} className="relative">
                  <img className="size-16 rounded-lg border object-cover" src={`data:${img.mimeType};base64,${img.data}`} alt="" />
                  <button
                    type="button"
                    aria-label="移除图片"
                    className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-(--fg) text-(--bg) shadow-e1 pointer-coarse:after:absolute pointer-coarse:after:size-11"
                    onClick={() => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                  >
                    <X className="size-3" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <textarea
            ref={textareaRef}
            className="max-h-40 min-h-12 w-full resize-none border-0 bg-transparent px-3.5 pt-3 pb-1 text-base leading-normal text-(--fg) outline-none placeholder:text-(--fg3) sm:text-sm"
            rows={1}
            disabled={disabled}
            placeholder={running ? '继续说，运行中也能发' : '问点什么…'}
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              e.target.style.height = 'auto'
              e.target.style.height = `${Math.min(160, e.target.scrollHeight)}px`
            }}
            onKeyDown={onKeyDown}
            data-testid="remote-composer-input"
          />

          <div className="flex items-center gap-1 px-2 pb-2">
            <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => void onFiles(e)} />
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-9 rounded-full before:rounded-full text-(--fg2) sm:size-7"
              aria-label="添加图片（最多 4 张）"
              title="添加图片（最多 4 张）"
              disabled={disabled || images.length >= 4}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus />
            </Button>

            <div className="ml-auto flex min-w-0 items-center gap-0.5">
              {models.length > 0 ? (
                <PillSelect
                  title="选择模型"
                  label={currentModel?.name || currentModel?.id || '模型'}
                  value={currentModelKey}
                  onChange={(v) => {
                    const found = models.find((m) => `${m.provider}::${m.id}` === v)
                    if (found) void onSelectModel(found)
                  }}
                >
                  {models.map((m) => (
                    <option key={`${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
                      {m.name || m.id}
                    </option>
                  ))}
                </PillSelect>
              ) : null}

              {thinkingLevels.length > 1 ? (
                <PillSelect title="思考档位" label={thinkingLevel || thinkingLevels[0]} value={thinkingLevel} accent onChange={(v) => void onSelectThinking(v)}>
                  {thinkingLevels.map((lvl) => (
                    <option key={lvl} value={lvl}>{lvl}</option>
                  ))}
                </PillSelect>
              ) : null}

              {running ? (
                <PillSelect title="运行中发送方式" label={sendMode === 'steer' ? '插话' : '排队'} value={sendMode} onChange={(v) => setSendMode(v === 'steer' ? 'steer' : 'followUp')}>
                  <option value="followUp">排队</option>
                  <option value="steer">插话</option>
                </PillSelect>
              ) : null}

              {running && !canSend ? (
                <Button
                  size="icon-sm"
                  className="ml-1 size-9 rounded-full border-transparent bg-(--fail) text-white before:rounded-full hover:bg-(--fail)/90 sm:size-8"
                  aria-label="停止当前运行"
                  title="停止当前运行"
                  onClick={() => void onAbort()}
                >
                  <Square weight="fill" className="size-3.5" />
                </Button>
              ) : (
                <Button
                  size="icon-sm"
                  className="ml-1 size-9 rounded-full before:rounded-full sm:size-8"
                  aria-label="发送"
                  title="发送"
                  disabled={!canSend}
                  loading={sending}
                  onClick={() => void submit()}
                  data-testid="remote-composer-send"
                >
                  <ArrowUp />
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
