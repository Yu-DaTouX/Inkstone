import type { CSSProperties, ReactElement } from 'react'
import type { QueueMode } from '../../../../../shared/ipc'
import './demos.css'

// 设置旁的小预览动画：只演示这个选项会带来什么，播一次就停在结果上，不循环。
// 进入页面、改值、鼠标移到这一行上时重播（由 SettingsLine 换 key 触发）。减少动效时直接显示结果。
// 纯示意，读屏跳过。

export function CompactDemo({ on, at, doneLabel, offLabel }: { on: boolean; at: number; doneLabel: string; offLabel: string }): ReactElement {
  const ratio = Math.max(0.3, Math.min(0.95, at))
  return (
    <div className="settings-demo settings-demo--compact" data-on={on ? 'true' : 'false'} aria-hidden="true" style={{ '--at': `${ratio * 100}%` } as CSSProperties}>
      <span className="settings-demo__track">
        <span className="settings-demo__fill" />
        {on ? <span className="settings-demo__mark" /> : null}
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
    <div className="settings-demo settings-demo--detail" aria-hidden="true">
      {DETAIL_LINES[level].map((width, index) => (
        <span key={index} className="settings-demo__line" style={{ '--w': `${width}%`, '--i': index } as CSSProperties} />
      ))}
    </div>
  )
}

export function QueueDemo({ mode }: { mode: QueueMode }): ReactElement {
  return (
    <div className="settings-demo settings-demo--queue" data-mode={mode} aria-hidden="true">
      <span className="settings-demo__queue">
        {[0, 1, 2].map((index) => (
          <span key={index} className="settings-demo__chip" style={{ '--i': index } as CSSProperties} />
        ))}
      </span>
      <span className="settings-demo__agent" />
    </div>
  )
}
