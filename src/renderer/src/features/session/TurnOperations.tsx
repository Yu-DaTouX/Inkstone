import { useContext, useMemo, useState, type PointerEvent } from 'react'
import { formatDuration } from '../../../../shared/duration'
import type { TurnSegment } from '../../../../shared/turns'
import type { UIToolCall } from '../../../../shared/ipc'
import { useT } from '../../i18n'
import { BareButton, Focusable, Tooltip, TooltipTrigger } from '../../ui'
import { ArrowUpRight } from '../../ui/icons'
import { openTurnTrace } from '../workbench/trace-navigation'
import { lastProcessFailure, processOperations, processStrip, stripEntryAt } from './process-strip'
import { useSessionText } from './text'
import { stepState, toolStepTitle } from './tool-title'
import { ToolJumpScope } from './use-tool-run'

export function TurnOperationTimeline({ actions, segments, messageId }: { actions: number; segments: readonly TurnSegment[]; messageId?: string }) {
  const tt = useSessionText()
  const strip = useMemo(() => processStrip(segments, 32), [segments])
  const [hovered, setHovered] = useState<{ strip: typeof strip; entry: ReturnType<typeof stripEntryAt> } | null>(null)
  const entry = hovered?.strip === strip ? hovered.entry : null
  const count = actions === 1 ? tt('processActions1') : tt('processActions', { n: actions })
  const onMove = (event: PointerEvent<HTMLSpanElement>): void => {
    if (event.pointerType === 'touch') return
    const part = event.target instanceof HTMLElement ? event.target : null
    const index = Number(part?.dataset.part)
    const rect = Number.isInteger(index) ? part?.getBoundingClientRect() : undefined
    if (!rect?.width) return
    const next = stripEntryAt(strip, index, (event.clientX - rect.left) / rect.width)
    setHovered((previous) => previous?.strip === strip && previous.entry === next ? previous : { strip, entry: next })
  }
  const visuals = (
    <>
      {strip.parts.length ? (
        <span className="v3-process-strip" aria-hidden="true" data-testid="v3-process-strip" onPointerMove={onMove} onPointerLeave={() => setHovered(null)}>
          {strip.parts.map((part, index) => <i key={index} data-kind={part.kind} data-part={index} style={{ flexGrow: part.ms }} />)}
        </span>
      ) : null}
      <span className="v3-operation-count" data-testid="v3-turn-actions">{count}{messageId ? <ArrowUpRight size={12} aria-hidden="true" /> : null}</span>
    </>
  )
  return (
    <TooltipTrigger trigger="hover" isOpen={!!entry} onOpenChange={(open) => { if (!open) setHovered(null) }}>
      {messageId ? (
        <BareButton className="v3-operation-trigger" data-sum="" data-testid="v3-operation-timeline-toggle" aria-label={`${tt('operationTimeline')} · ${count}`} onPress={() => {
          setHovered(null)
          openTurnTrace(messageId)
        }}>{visuals}</BareButton>
      ) : <Focusable><span tabIndex={-1} className="v3-operation-trigger" data-sum="">{visuals}</span></Focusable>}
      {entry ? (
        <Tooltip placement="top start" variant="card" className="v3-operation-tooltip" data-testid="v3-operation-entry">
          <OperationHover call={entry.call} kind={entry.kind} approvalWait={entry.approvalWait} ms={entry.recordedMs} />
        </Tooltip>
      ) : null}
    </TooltipTrigger>
  )
}

export function operationDuration(ms: number | null): string {
  return ms === null ? '—' : ms > 0 && ms < 1000 ? '<1s' : formatDuration(ms)
}

export function useOperationStatus(call: UIToolCall | undefined): string | undefined {
  const t = useT()
  const tt = useSessionText()
  if (!call) return undefined
  const state = stepState(call)
  return call.cancelled ? t('run.cancelled') : state === 'denied' ? tt('approvalDenied') : state === 'failed' ? tt('stepFailedMark') : state === 'running' ? tt('timelineRunning') : tt('stepDoneMark')
}

function OperationHover({ call, kind, approvalWait, ms }: { call?: UIToolCall; kind: string; approvalWait?: boolean; ms: number | null }) {
  const tt = useSessionText()
  const status = useOperationStatus(call)
  const title = call ? toolStepTitle(call, tt) : null
  const phase = kind === 'think' ? tt('timelineThinking') : approvalWait ? tt('timelineWait') : kind === 'sub' ? tt('timelineSubagents') : undefined
  return (
    <div className="v3-operation-tip-body">
      <span className="v3-operation-tip-title">{title ? [phase, title.label, title.meta].filter(Boolean).join(' · ') : phase}</span>
      {status && !approvalWait ? <span data-failed={kind === 'fail' || undefined}>{status}</span> : null}
      <span className="ui-num" title={ms === null ? tt('timelineNoDuration') : undefined}>{operationDuration(ms)}</span>
    </div>
  )
}

export function TurnOperationFailure({ segments, failed, alert }: { segments: readonly TurnSegment[]; failed: number; alert: boolean }) {
  const t = useT()
  const tt = useSessionText()
  const jump = useContext(ToolJumpScope)
  const label = t('tool.wsFailed', { n: failed })
  return jump ? (
    <BareButton className="v3-turn-sum v3-operation-failure" data-sum="" data-alert={alert || undefined} data-testid="v3-turn-failed" aria-label={`${label} · ${tt('timelineJumpFailure')}`} onPress={() => {
      const target = lastProcessFailure(processOperations(segments))
      if (target) void jump(target.messageId, target.call.id)
    }}>{label}</BareButton>
  ) : <span className="v3-turn-sum" data-sum="" data-alert={alert || undefined} data-testid="v3-turn-failed">{label}</span>
}
