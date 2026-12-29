import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { X } from '@icons'
import type { HistoryMessage, HistoryPage, RemoteClient } from '../api/client'
import { useOverlayBack } from '../useOverlayBack'

export interface OutlineEntry {
  id: string
  title: string
}

function outlineEntriesOf(messages: readonly HistoryMessage[]): OutlineEntry[] {
  const out: OutlineEntry[] = []
  for (const m of messages) {
    if (m.role !== 'user' || m.hostNotice) continue
    const title = (m.text ?? '').trim().slice(0, 160).replace(/[\r\n]+/g, ' ')
    out.push({ id: m.id, title: title || (m.images?.length ? '图片' : '提问') })
  }
  return out
}

export function OutlineSheet({
  client,
  sessionId,
  messages,
  hasMore,
  nextBefore,
  currentId,
  onClose,
  onLocate
}: {
  client: RemoteClient
  sessionId: string
  messages: readonly HistoryMessage[]
  hasMore: boolean
  nextBefore?: string
  currentId?: string
  onClose: () => void
  onLocate: (messageId: string) => Promise<boolean>
}): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null)
  const [entries, setEntries] = useState<OutlineEntry[] | null>(null)
  const [error, setError] = useState('')
  const [locating, setLocating] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)

  useOverlayBack([{ open: true, close: onClose }])
  useLayoutEffect(() => {
    const el = dialog.current
    if (!el) return undefined
    el.showModal()
    return () => el.close()
  }, [])

  useEffect(() => {
    let active = true
    setError('')
    setEntries(null)
    const run = async (): Promise<void> => {
      const pages: OutlineEntry[][] = [outlineEntriesOf(messages)]
      const seen = new Set<string>()
      let more = hasMore
      let cursor = nextBefore
      try {
        while (more) {
          if (!cursor || seen.has(cursor)) throw new Error('历史已变化，请重新打开大纲')
          seen.add(cursor)
          const page: HistoryPage = await client.history(sessionId, 500, cursor, true)
          if (!active) return
          pages.unshift(outlineEntriesOf(page.messages))
          more = Boolean(page.hasMore)
          cursor = page.nextBefore
        }
      } catch (err) {
        if (!active) return
        setError(err instanceof Error ? err.message : '没能读取更早的提问')
      }
      if (!active) return
      const dedup = new Map<string, OutlineEntry>()
      for (const list of pages) {
        for (const item of list) if (!dedup.has(item.id)) dedup.set(item.id, item)
      }
      setEntries([...dedup.values()])
    }
    void run()
    return () => { active = false }
    // 固定打开时的快照，避免流式更新重排正在点选的大纲
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, sessionId, retry])

  useLayoutEffect(() => {
    if (!entries?.length) return
    dialog.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'center' })
  }, [entries])

  return (
    <dialog
      ref={dialog}
      className="rw-picker rw-outline-sheet"
      aria-label="会话大纲"
      onCancel={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="rw-picker-body">
        <header>
          <strong>会话大纲</strong>
          <button type="button" aria-label="关闭" onClick={onClose}><X size={18} /></button>
        </header>
        {error ? (
          <div className="rw-outline-err">
            <span>{error}</span>
            <button type="button" className="v3w-btn sm" onClick={() => setRetry((n) => n + 1)}>重试</button>
          </div>
        ) : null}
        <div className="rw-picker-list">
          {entries === null ? (
            <p role="status">正在读取大纲…</p>
          ) : entries.length === 0 ? (
            <p>还没有提问</p>
          ) : (
            entries.map((entry, idx) => {
              const here = entry.id === currentId
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={here}
                  disabled={locating !== null}
                  onClick={async () => {
                    setLocating(entry.id)
                    setError('')
                    const ok = await onLocate(entry.id)
                    setLocating(null)
                    if (ok) onClose()
                    else setError('没能定位到这条提问，请刷新大纲')
                  }}
                >
                  <span className="rw-outline-num">{idx + 1}</span>
                  <span className="rw-outline-text">{entry.title}</span>
                  {locating === entry.id ? <small>定位中…</small> : here ? <small>当前</small> : null}
                </button>
              )
            })
          )}
        </div>
      </div>
    </dialog>
  )
}
