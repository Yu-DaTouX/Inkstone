import type { ReactElement } from 'react'
import './close-choice.css'

export type CloseAction = 'quit' | 'tray'

// 两张示意图：窗口整个淡出（退出）；窗口缩进右下角托盘图标（留在托盘）。悬停或选中时播放一次
export function CloseChoiceArt({ action }: { action: CloseAction }): ReactElement {
  return (
    <svg className="cc-art" data-action={action} viewBox="0 0 120 72" aria-hidden="true">
      <rect className="cc-desk" x="0.5" y="0.5" width="119" height="71" rx="6" />
      <g className="cc-win">
        <rect x="22" y="10" width="68" height="40" rx="4" />
        <line x1="22" y1="18" x2="90" y2="18" />
        <line x1="30" y1="27" x2="64" y2="27" />
        <line x1="30" y1="34" x2="76" y2="34" />
        <line x1="30" y1="41" x2="56" y2="41" />
      </g>
      <line className="cc-bar" x1="1" y1="60.5" x2="119" y2="60.5" />
      {action === 'tray' ? (
        <>
          <path className="cc-path" d="M92 44 C 100 46, 104 52, 105 59" />
          <rect className="cc-tray" x="101" y="63" width="8" height="6" rx="1.5" />
        </>
      ) : (
        <g className="cc-off">
          <path d="M101.5 30.5 A 7 7 0 1 0 110.5 30.5" />
          <line x1="106" y1="27" x2="106" y2="34" />
        </g>
      )}
    </svg>
  )
}
