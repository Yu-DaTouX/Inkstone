import type { JSX } from 'react'
import { useEffect, useState } from 'react'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import { compactionElapsedText, compactionErrorText, compactionErrorTip, compactionReasonText, compactionRunningText, compactionSummary, compactionTokensText, compactionTone } from '../../state/compaction-view'
import { Icon } from './Icon'
import { useSessionText } from './text'
import { compactionLineModel } from './turn-lines'
import { useTurnSession } from './turn-scope'

const TONE = { ok: 'ok', warn: 'ask', err: 'fail' } as const

export function CompactionMarker(): JSX.Element | null {
  const t = useT()
  const tt = useSessionText()
  const running = useTurnSession((session) => session?.compaction)
  const last = useTurnSession((session) => session?.lastCompaction)
  const model = compactionLineModel(running, last)
  const live = model?.running === true
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return undefined
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [live])
  if (!model) return null
  const tokens = compactionTokensText(model.run)
  const elapsed = compactionElapsedText(t, model.run, now)
  const failed = !model.running && model.run.status === 'failed'
  const text = model.running
    ? compactionRunningText(t, model.run)
    : failed
      ? [compactionReasonText(t, model.run), compactionErrorText(t, model.run.error)].filter(Boolean).join(' · ')
      : model.run.status === 'completed' ? compactionReasonText(t, model.run) : compactionSummary(t, model.run)
  return (
    <div
      className="v3-compaction"
      data-tone={TONE[compactionTone(model.run)]}
      data-running={model.running ? '1' : '0'}
      data-testid="v3-compaction-marker"
      title={model.run.error ? compactionErrorTip(t, model.run.error) : undefined}
      role={failed ? 'alert' : undefined}
    >
      <Icon name="layers" size={13} />
      {model.running ? null : <span className="v3-compaction-title">{tt(failed ? 'compactionFailedTitle' : model.run.status === 'completed' ? 'compactionTitle' : 'compactionSkippedTitle')}</span>}
      {text ? <span className="v3-compaction-text">{text}</span> : null}
      {tokens ? (
        <span className="v3-compaction-detail">
          {text ? <span className="v3-compaction-sep" aria-hidden="true">·</span> : null}
          <span className="v3-compaction-tokens">{tokens}</span>
        </span>
      ) : null}
      {elapsed ? (
        <span className="v3-compaction-detail">
          {text || tokens ? <span className="v3-compaction-sep" aria-hidden="true">·</span> : null}
          <span className="v3-compaction-elapsed" data-testid="v3-compaction-elapsed">{elapsed}</span>
        </span>
      ) : null}
    </div>
  )
}

export function CompactCommandEcho(): JSX.Element | null {
  const running = useTurnSession((session) => session?.compaction)
  const last = useTurnSession((session) => session?.lastCompaction)
  const sessionId = useTurnSession((session) => session?.sessionId)
  const command = useStore((s) => s.compactCommand?.sessionId === sessionId ? s.compactCommand?.text : undefined)
  const model = compactionLineModel(running, last)
  if (model?.run.reason !== 'manual') return null
  return (
    <div className="v3-msg user" data-testid="v3-compact-command">
      <div className="v3-user-body">
        <div className="v3-bubble">{command ?? '/compact'}</div>
      </div>
    </div>
  )
}
