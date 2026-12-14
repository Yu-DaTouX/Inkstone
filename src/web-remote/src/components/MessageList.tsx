import { useEffect, useRef, useState, type ReactElement } from 'react'
import type { RemoteArtifact } from '@shared/remote-protocol'
import type { HistoryMessage, HistoryToolCall, RemoteClient } from '../api/client'
import { MarkdownView } from './MarkdownView'
import { BrandIcon, ChevronDownIcon, ChevronRightIcon, FileIcon } from './Icons'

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

  if (failed) return <span className="v3w-muted">[图片加载失败]</span>
  if (!src) return <div className="v3w-img-thumb" style={{ background: 'var(--muted)' }} />
  return <img className="v3w-img-thumb" src={src} alt="" onClick={() => onOpen(src)} />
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

function ToolCallStrip({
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
  const [open, setOpen] = useState(false)
  const running = call.status === 'running' || call.status === 'pending'
  const failed = call.status === 'error' || call.denied || call.cancelled
  const stateClass = failed ? 'fail' : running ? 'run' : 'ok'
  const stateText = call.denied ? '已拒绝' : call.cancelled ? '已取消' : failed ? '失败' : running ? '运行中' : ''
  const summary = deriveToolSummary(call)

  return (
    <div>
      <button type="button" className="v3w-strip-btn" onClick={() => setOpen((v) => !v)}>
        <span className="v3w-strip-name">{call.name}</span>
        {summary ? <span className="v3w-strip-summary">{summary}</span> : null}
        {stateText ? <span className={`v3w-strip-state ${stateClass}`}>{stateText}</span> : null}
        {open ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
      </button>
      {open ? (
        <div className="v3w-strip-detail">
          {call.args ? `参数:\n${JSON.stringify(call.args, null, 2)}\n\n` : ''}
          {call.output ? `输出:\n${call.output}` : running ? '正在执行…' : '（无文本输出）'}
          {call.images?.length ? (
            <div className="v3w-img-grid">
              {call.images.map((img) => (
                <RemoteImageThumb
                  key={img.index}
                  client={client}
                  sessionId={sessionId}
                  messageId={messageId}
                  index={img.index}
                  onOpen={onOpenImage}
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function ThinkingStrip({ text }: { text: string }): ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button type="button" className="v3w-strip-btn" onClick={() => setOpen((v) => !v)}>
        <span>思考过程 · {text.length} 字</span>
        {open ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
      </button>
      {open ? <div className="v3w-strip-detail" style={{ fontFamily: 'inherit' }}>{text}</div> : null}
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
      <div className="v3w-stream-wrap">
        <div className="v3w-empty">
          <BrandIcon size={28} />
          <h2>Inkstone</h2>
          <p>在左侧选择一个会话，或新建对话开始。</p>
        </div>
      </div>
    )
  }

  return (
    <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div className="v3w-stream-wrap" ref={scrollRef} onScroll={onScroll} data-testid="remote-message-list">
        <div className="v3w-stream-inner">
          {hasMore ? (
            <div style={{ textAlign: 'center' }}>
              <button type="button" className="v3w-btn sm" disabled={loadingMore} onClick={onLoadMore}>
                {loadingMore ? '正在加载更早消息…' : '加载更早消息'}
              </button>
            </div>
          ) : null}

          {messages.length === 0 ? (
            <div className="v3w-empty">
              <BrandIcon size={26} />
              <h2>开始新对话</h2>
              <p>问点什么，或在电脑上让 Agent 直接动手。</p>
            </div>
          ) : null}

          {messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="v3w-user-row">
                  <div className="v3w-user-bubble">
                    {msg.text}
                    {msg.images?.length ? (
                      <div className="v3w-img-grid">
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
                <div key={msg.id} className="v3w-muted" style={{ textAlign: 'center', padding: '2px 0' }}>
                  {msg.text}
                </div>
              ) : null
            }
            const hasProse = Boolean(msg.text?.trim())
            const hasSteps = Boolean(msg.thinking?.trim() || msg.toolCalls?.length)
            return (
              <div key={msg.id} className={`v3w-asst-turn${hasProse ? ' has-prose' : ' steps-only'}${hasSteps ? ' has-steps' : ''}`}>
                {msg.thinking?.trim() || msg.toolCalls?.length ? (
                  <div className="v3w-strip-list">
                    {msg.thinking?.trim() ? <ThinkingStrip text={msg.thinking} /> : null}
                    {msg.toolCalls?.map((call) => (
                      <ToolCallStrip
                        key={call.id}
                        call={call}
                        client={client}
                        sessionId={sessionId}
                        messageId={msg.id}
                        onOpenImage={onOpenImage}
                      />
                    ))}
                  </div>
                ) : null}
                {msg.text?.trim() ? <MarkdownView text={msg.text} /> : null}
                {msg.isError && msg.errorMessage ? (
                  <div className="v3w-msg-error">{msg.errorMessage}</div>
                ) : null}
                {msg.artifacts?.length ? (
                  <div className="v3w-artifacts">
                    {msg.artifacts.map((art) => (
                      <button key={art.id} type="button" className="v3w-artifact-link" onClick={() => onOpenArtifact(art)}>
                        <FileIcon size={13} />
                        <span>{art.filename}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })}

          {running ? (
            <div className="v3w-muted" style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 8 }}>
              <span className="v3w-dot run" />
              <span>运行中…</span>
            </div>
          ) : null}
        </div>
      </div>

      {showJump ? (
        <button type="button" className="v3w-jump-btn" title="回到底部" onClick={() => scrollToBottom(true)}>
          <ChevronDownIcon size={16} />
        </button>
      ) : null}
    </div>
  )
}
