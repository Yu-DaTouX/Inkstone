import { useEffect, useRef, useState } from 'react'
import { ArrowLeft } from '@icons'
import { RemoteHttpError, type RemoteClient, type SubagentItem } from '../api/client'
import { mergeHistoryTail, type LoadedHistory } from '../api/refresh'
import { MessageList } from './MessageList'

const live = (status: string) => status === 'running' || status === 'starting'
const noop = () => {}

export function SubagentDetail({ client, sessionId, run, connected, signal, onBack, label, onStatus }: {
  client: RemoteClient
  sessionId: string
  run: SubagentItem
  connected: boolean
  signal: { current: (() => void) | null }
  onBack: () => void
  label: (status: string) => string
  onStatus: (status: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const load = useRef<(older?: boolean) => void>(noop)
  const [history, setHistory] = useState<LoadedHistory>({ messages: [] })
  const [status, setStatus] = useState(run.status)
  const [loading, setLoading] = useState(true)
  const [older, setOlder] = useState(false)
  const [error, setError] = useState('')
  const [blocked, setBlocked] = useState(false)
  const notify = useRef(onStatus)
  notify.current = onStatus
  const online = useRef(connected)
  online.current = connected
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    let disposed = false, busy = false, pending = false, stopped = false
    let snapshot: LoadedHistory = { messages: [] }
    let timer: number | undefined
    let current = run.status
    const schedule = (delay: number) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => { pending = false; void read() }, delay)
    }
    async function read(earlier = false) {
      if (disposed || busy || stopped) return
      window.clearTimeout(timer)
      busy = true
      pending = false
      setOlder(earlier)
      try {
        const page = await client.subagentHistory(sessionId, run.runId, earlier ? snapshot.nextBefore : undefined)
        if (disposed) return
        // 子记录没有会话图片或成果下载端点，不能用父会话的同名消息代取。
        page.messages = page.messages.map(m => ({ ...m, images: undefined, artifacts: undefined,
          toolCalls: m.toolCalls?.map(c => ({ ...c, images: undefined, imageIndexes: undefined })) }))
        snapshot = earlier ? { ...page, messages: [...page.messages, ...snapshot.messages] } : mergeHistoryTail(snapshot, page)
        setHistory(snapshot)
        if (earlier) {
          if (live(current) && !live(page.status)) pending = true
        } else {
          if (page.status !== current) notify.current(page.status)
          current = page.status
          setStatus(current)
        }
        setError('')
      } catch (err) {
        if (disposed) return
        const http = err instanceof RemoteHttpError ? err : null
        stopped = http?.status === 404 || http?.status === 410 || http?.status === 403
        setBlocked(stopped)
        setError(http?.code === 'unknown_action' || http?.code === 'version_mismatch' ? '电脑端版本较旧，更新后可查看' : http?.message || '读取失败')
      } finally {
        busy = false
        if (!disposed) {
          setLoading(false)
          setOlder(false)
          if (!stopped && live(current) && online.current) schedule(pending ? 800 : 5000)
        }
      }
    }
    load.current = read
    signal.current = () => {
      if (pending || stopped || !live(current)) return
      pending = true
      if (!busy) schedule(800)
    }
    void read()
    return () => { disposed = true; window.clearTimeout(timer); signal.current = null }
  }, [client, sessionId, run, signal])
  useEffect(() => { if (connected) load.current() }, [connected])

  return <dialog ref={dialog} className="rw-run-detail" aria-label="子 Agent 详情" onCancel={e => { e.preventDefault(); onBack() }}>
    <header>
      <button type="button" className="rw-round" aria-label="返回活动" onClick={onBack}><ArrowLeft size={20} /></button>
      <strong>{run.title || run.role || '子 Agent'}</strong><span className="v3w-muted">{label(status)}</span>
    </header>
    {error || (!connected && live(status)) ? <div role="status">{error || '正在重连电脑…'}
      {error && !blocked ? <button className="v3w-btn" onClick={() => load.current()}>重试</button> : null}</div> : null}
    <MessageList client={client} sessionId={`sub:${sessionId}:${run.runId}`} messages={history.messages} models={[]}
      unread={false} onSeen={noop} loading={loading} readFailed={!!error} running={!error && !loading && live(status)}
      changes={null} onOpenChanges={noop} hasMore={!!history.hasMore} loadingMore={older}
      onLoadMore={() => load.current(true)} onOpenArtifact={noop} onOpenImage={noop} />
  </dialog>
}
