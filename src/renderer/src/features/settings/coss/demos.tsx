import { useState, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import type { QueueMode } from '../../../../../shared/ipc'
import { Button } from '../../../ui-coss/button'
import './demos.css'

// 设置旁的演示块：一块固定的小预览区，画出这个选项选了以后会怎样。
// 平时静止显示结果；改了这个设置（或拖了相关的滑块）、或按「重播」时播一遍。减少动效时只显示结果。

export function DemoFrame({
  playKey,
  label,
  replayLabel,
  testId,
  children
}: {
  /** 这个值一变就重播，例如当前选项或压缩线位置 */
  playKey: string
  label: string
  replayLabel: string
  testId?: string
  children: ReactNode
}): ReactElement {
  const [initialKey] = useState(playKey)
  const [run, setRun] = useState(0)
  const playing = run > 0 || playKey !== initialKey
  return (
    <figure className="settings-demo-frame" data-testid={testId}>
      <figcaption className="settings-demo-frame__head">
        <span>{label}</span>
        <Button variant="ghost" size="sm" className="h-6 px-2 text-xs sm:h-6" onClick={() => setRun((n) => n + 1)}>
          {replayLabel}
        </Button>
      </figcaption>
      <div key={`${playKey}:${run}`} className="settings-demo-frame__stage" data-play={playing ? '' : undefined} aria-hidden="true">
        {children}
      </div>
    </figure>
  )
}

export function CompactDemo({ on, at, atLabel, doneLabel, offLabel }: { on: boolean; at: number; atLabel: string; doneLabel: string; offLabel: string }): ReactElement {
  const ratio = Math.max(0.25, Math.min(0.92, at))
  return (
    <div className="settings-demo settings-demo--compact" data-on={on ? 'true' : 'false'} style={{ '--at': `${ratio * 100}%` } as CSSProperties}>
      <span className="settings-demo__track">
        <span className="settings-demo__fill" />
        {on ? (
          <span className="settings-demo__mark">
            <span className="settings-demo__mark-label">{atLabel}</span>
          </span>
        ) : null}
      </span>
      <span className="settings-demo__tag">{on ? doneLabel : offLabel}</span>
    </div>
  )
}

export type DetailLevel = 'brief' | 'standard' | 'detailed'

const DETAIL_LINES: Record<DetailLevel, number[]> = {
  brief: [62],
  standard: [100, 72],
  detailed: [100, 94, 100, 58]
}

export function DetailDemo({ level }: { level: DetailLevel }): ReactElement {
  return (
    <div className="settings-demo settings-demo--detail">
      <span className="settings-demo__bubble">
        {DETAIL_LINES[level].map((width, index) => (
          <span key={index} className="settings-demo__line" style={{ '--w': `${width}%`, '--i': index } as CSSProperties} />
        ))}
      </span>
    </div>
  )
}

export function QueueDemo({ mode, queuedLabel, agentLabel }: { mode: QueueMode; queuedLabel: string; agentLabel: string }): ReactElement {
  return (
    <div className="settings-demo settings-demo--queue" data-mode={mode}>
      <span className="settings-demo__queue">
        <span className="settings-demo__caption">{queuedLabel}</span>
        {[0, 1, 2].map((index) => (
          <span key={index} className="settings-demo__chip" style={{ '--i': index } as CSSProperties} />
        ))}
      </span>
      <span className="settings-demo__agent">{agentLabel}</span>
    </div>
  )
}
