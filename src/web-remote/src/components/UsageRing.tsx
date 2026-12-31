import { useEffect, useRef, useState, type ReactElement } from 'react'
import type { RemoteQuotaCard, RemoteSessionStats } from '@shared/remote-protocol'
import { formatContextWindow } from '@shared/model-selection'
import type { RemoteClient } from '../api/client'
import { resetText } from '../api/reset-text'
import { Sheet } from './ActionSheet'

const RING = 2 * Math.PI * 16.5

function Line({ name, percent, note, high }: { name: string; percent: number; note?: string; high: boolean }): ReactElement {
  return (
    <div className="rw-usage-line">
      <span>{name}</span><strong>{Math.trunc(percent)}%</strong>
      <i data-high={high || undefined}><b style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} /></i>
      {note ? <small>{note}</small> : null}
    </div>
  )
}

function UsagePanel({ client, context, at, onClose }: { client: RemoteClient; context: NonNullable<RemoteSessionStats['context']>; at: Element | null; onClose: () => void }): ReactElement {
  const [card, setCard] = useState<RemoteQuotaCard | null>(null)
  useEffect(() => {
    let current = true
    client.quota().then((res) => { if (current) setCard(res.cards.find((c) => c.active) ?? null) }, () => undefined)
    return () => { current = false }
  }, [client])
  return (
    <Sheet title="用量" className="rw-usage" at={at} onClose={onClose}>
      <div className="rw-picker-list" data-testid="remote-usage-panel">
        {context.percent === null ? null : <Line name="上下文" percent={context.percent} note={`${formatContextWindow(context.tokens ?? 0)} / ${formatContextWindow(context.window)}`} high={context.percent >= 85} />}
        {card?.windows.filter((w) => w.total > 0).map((w) => {
          const percent = w.used / w.total * 100
          return <Line key={w.label} name={w.label} percent={percent} note={w.resetAt ? `${resetText(w.resetAt)} 重置` : undefined} high={!!w.exceeded || percent >= 90} />
        })}
        {card?.balance?.amount != null ? <div className="rw-usage-line"><span>{card.balance.label || '余额'}</span><strong>{card.balance.amount.toFixed(2)} {card.balance.currency}</strong></div> : null}
      </div>
    </Sheet>
  )
}

/** 顶栏的圆环：上下文用了多少；点开再看订阅额度 */
export function UsageRing({ client, context }: { client: RemoteClient; context: RemoteSessionStats['context'] }): ReactElement | null {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  if (!context || context.percent === null) return null
  const percent = Math.max(0, Math.min(100, context.percent))
  return (
    <>
      <button ref={button} type="button" className="rw-usage-ring" data-high={percent >= 85 || undefined} aria-label={`用量，上下文已用 ${Math.trunc(percent)}%`} aria-haspopup="dialog" onClick={() => setOpen(true)} data-testid="remote-usage">
        <svg viewBox="0 0 36 36" aria-hidden><circle cx="18" cy="18" r="16.5" /><circle cx="18" cy="18" r="16.5" strokeDasharray={`${RING * percent / 100} ${RING}`} /></svg>
        <span>{Math.trunc(percent)}</span>
      </button>
      {open ? <UsagePanel client={client} context={context} at={button.current} onClose={() => setOpen(false)} /> : null}
    </>
  )
}
