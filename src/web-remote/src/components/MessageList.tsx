import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import type { RemoteArtifact } from '@shared/remote-protocol'
import { Button } from '@coss/button'
import { cn } from '@coss/cn'
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@coss/collapsible'
import { ArrowDown, Ban, Brain, Check, ChevronRight, FileText, LoaderCircle, X } from '@icons'
import type { HistoryMessage, HistoryToolCall, RemoteClient } from '../api/client'
import { MarkdownView } from './MarkdownView'
import { BrandIcon } from './Icons'

function RemoteImageThumb({
  client,
  sessionId,
  messageId,
  index,
  onOpen
}: {
  client: RemoteClient
  sessionId: string
  messageId: string
  index: number
  onOpen: (url: string) => void
}): ReactElement {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void client.fetchImageDataUrl(sessionId, messageId, index).then(
      (url) => { if (!cancelled) setSrc(url) },
      () => { if (!cancelled) setFailed(true) }
    )
    return () => { cancelled = true }
  }, [client, sessionId, messageId, index])

  const box = 'size-20 rounded-lg border object-cover sm:size-16'
  if (failed) return <span className="text-xs text-(--fg3)">[图片加载失败]</span>
  if (!src) return <div className={cn(box, 'animate-pulse bg-(--muted)')} />
  return <img className={cn(box, 'cursor-zoom-in')} src={src} alt="" onClick={() => onOpen(src)} />
}

function deriveToolSummary(call: HistoryToolCall): string {
  if (call.summary?.trim()) return call.summary.trim()
  const args = call.args
  if (!args || typeof args !== 'object') return ''
  const pickStr = (k: string): string => (typeof args[k] === 'string' ? (args[k] as string).trim() : '')
  const raw =
    pickStr('command') ||
    pickStr('path') ||
    pickStr('file_path') ||
    pickStr('filePath') ||
    pickStr('url') ||
    pickStr('query') ||
    pickStr('pattern') ||
    pickStr('description')
  if (!raw) return ''
  const single = raw.replace(/\s+/g, ' ')
  return single.length > 72 ? `${single.slice(0, 71)}…` : single
}

type StepState = 'ok' | 'run' | 'fail' | 'denied' | 'thinking'

// 状态用图标表达，文字只留给读屏
function StepIcon({ state }: { state: StepState }): ReactElement {
  const cls = 'size-4 shrink-0'
  if (state === 'run') return <LoaderCircle className={cn(cls, 'animate-spin text-(--run-t)')} aria-label="运行中" />
  if (state === 'fail') return <X className={cn(cls, 'text-(--fail-t)')} aria-label="失败" />
  if (state === 'denied') return <Ban className={cn(cls, 'text-(--fail-t)')} aria-label="已拒绝或取消" />
  if (state === 'thinking') return <Brain className={cn(cls, 'text-(--fg3)')} aria-hidden />
  return <Check className={cn(cls, 'text-(--ok-t)')} aria-label="完成" />
}

function StepRow({ state, name, summary, children }: { state: StepState; name: string; summary?: string; children: ReactNode }): ReactElement {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex min-h-10 w-full items-center gap-2.5 px-3 text-left text-sm text-(--fg2) transition-colors hover:bg-(--hover) sm:min-h-8 sm:text-[13px]">
        <StepIcon state={state} />
        <span className="shrink-0 font-medium text-(--fg)">{name}</span>
        {summary ? <span className="min-w-0 flex-1 truncate font-mono text-xs text-(--fg3)">{summary}</span> : <span className="flex-1" />}
        <ChevronRight className="size-3.5 shrink-0 text-(--fg3) transition-transform duration-(--dur-base) group-data-[panel-open]:rotate-90" aria-hidden />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="max-h-72 overflow-auto border-t bg-(--sunken) px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-(--fg2)">
          {children}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  )
}

function ToolStep({
  call,
  client,
  sessionId,
  messageId,
  onOpenImage
}: {
  call: HistoryToolCall
  client: RemoteClient
  sessionId: string
  messageId: string
  onOpenImage: (url: string) => void
}): ReactElement {
  const running = call.status === 'running' || call.status === 'pending'
  const state: StepState = call.denied || call.cancelled ? 'denied' : call.status === 'error' ? 'fail' : running ? 'run' : 'ok'
  return (
    <StepRow state={state} name={call.name} summary={deriveToolSummary(call)}>
      {call.args ? `参数:\n${JSON.stringify(call.args, null, 2)}\n\n` : ''}
      {call.output ? `输出:\n${call.output}` : running ? '正在执行…' : '（无文本输出）'}
      {call.images?.length ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {call.images.map((img) => (
            <RemoteImageThumb key={img.index} client={client} sessionId={sessionId} messageId={messageId} index={img.index} onOpen={onOpenImage} />
          ))}
        </div>
      ) : null}
    </StepRow>
  )
}

function EmptyState({ title, text }: { title: string; text: string }): ReactElement {
  return (
    <div className="m-auto flex max-w-80 flex-col items-center gap-2 px-6 py-14 text-center text-(--fg3)">
      <BrandIcon size={28} />
      <h2 className="m-0 mt-1 text-[17px] font-semibold text-(--fg)">{title}</h2>
      <p className="m-0 text-sm">{text}</p>
    </div>
  )
}

interface MessageListProps {
  client: RemoteClient
  sessionId: string | null
  messages: readonly HistoryMessage[]
  hasMore: boolean
  loadingMore: boolean
  running: boolean
  onLoadMore: () => void
  onOpenArtifact: (artifact: RemoteArtifact) => void
  onOpenImage: (url: string) => void
}

export function MessageList({
  client,
  sessionId,
  messages,
  hasMore,
  loadingMore,
  running,
  onLoadMore,
  onOpenArtifact,
  onOpenImage
}: MessageListProps): ReactElement {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const pinnedRef = useRef(true)
  const [showJump, setShowJump] = useState(false)

  const scrollToBottom = (smooth = false): void => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    pinnedRef.current = true
    setShowJump(false)
  }

  useEffect(() => {
    if (pinnedRef.current) scrollToBottom(false)
  }, [messages, running, sessionId])

  const onScroll = (): void => {
    const el = scrollRef.current
    if (!el) return
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    const nearBottom = dist < 80
    pinnedRef.current = nearBottom
    setShowJump(!nearBottom && dist > 160)
  }

  if (!sessionId) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <EmptyState title="Inkstone" text="在左侧选择一个会话，或新建对话开始。" />
      </div>
    )
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain [-webkit-overflow-scrolling:touch]"
        ref={scrollRef}
        onScroll={onScroll}
        data-testid="remote-message-list"
      >
        <div className="mx-auto flex w-full max-w-[740px] flex-col gap-4 px-4 pt-3 pb-6 sm:px-5">
          {hasMore ? (
            <Button variant="ghost" size="sm" className="self-center text-(--fg3)" loading={loadingMore} onClick={onLoadMore}>
              加载更早消息
            </Button>
          ) : null}

          {messages.length === 0 ? <EmptyState title="开始新对话" text="问点什么，或在电脑上让 Agent 直接动手。" /> : null}

          {messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[88%] rounded-2xl rounded-br-md border bg-(--bubble) px-3.5 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap break-words text-(--fg) sm:max-w-[80%] sm:text-sm">
                    {msg.text}
                    {msg.images?.length ? (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {msg.images.map((img, i) => (
                          <RemoteImageThumb
                            key={img.index ?? i}
                            client={client}
                            sessionId={sessionId}
                            messageId={msg.id}
                            index={img.index ?? i}
                            onOpen={onOpenImage}
                          />
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              )
            }
            if (msg.role === 'system') {
              return msg.text ? (
                <div key={msg.id} className="text-center text-xs text-(--fg3)">
                  {msg.text}
                </div>
              ) : null
            }
            const thinking = msg.thinking?.trim()
            return (
              <div key={msg.id} className="flex flex-col gap-2.5">
                {thinking || msg.toolCalls?.length ? (
                  <div className="divide-y overflow-hidden rounded-xl border bg-(--surface)">
                    {thinking ? (
                      <StepRow state="thinking" name="思考" summary={`${thinking.length} 字`}>
                        <span className="font-sans">{thinking}</span>
                      </StepRow>
                    ) : null}
                    {msg.toolCalls?.map((call) => (
                      <ToolStep key={call.id} call={call} client={client} sessionId={sessionId} messageId={msg.id} onOpenImage={onOpenImage} />
                    ))}
                  </div>
                ) : null}
                {msg.text?.trim() ? <MarkdownView text={msg.text} /> : null}
                {msg.isError && msg.errorMessage ? (
                  <div className="rounded-xl bg-(--fail-bg) px-3 py-2.5 text-sm text-(--fail-t)">{msg.errorMessage}</div>
                ) : null}
                {msg.artifacts?.length ? (
                  <div className="flex flex-wrap gap-2">
                    {msg.artifacts.map((art) => (
                      <Button key={art.id} variant="outline" size="sm" className="max-w-full" onClick={() => onOpenArtifact(art)}>
                        <FileText />
                        <span className="truncate">{art.filename}</span>
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })}

          {running ? (
            <div className="flex items-center gap-2 text-sm text-(--fg3)" role="status">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-(--run) opacity-60" />
                <span className="relative inline-flex size-2 rounded-full bg-(--run)" />
              </span>
              运行中
            </div>
          ) : null}
        </div>
      </div>

      {showJump ? (
        <Button
          variant="outline"
          size="icon-sm"
          className="absolute right-4 bottom-3 size-10 rounded-full shadow-e2 before:rounded-full sm:size-8"
          aria-label="回到底部"
          onClick={() => scrollToBottom(true)}
        >
          <ArrowDown />
        </Button>
      ) : null}
    </div>
  )
}
