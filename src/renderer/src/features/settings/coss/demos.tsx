import type { CSSProperties, ReactElement } from 'react'
import './demos.css'

// 回复详细度的示例：同一个问题，简洁只答一句，标准多一句，详细再多一句。
// 换档时多出来的句子平滑展开或收起，不打字、不循环；减少动效时直接切换。

export type DetailLevel = 'brief' | 'standard' | 'detailed'

const SHOWN: Record<DetailLevel, number> = { brief: 1, standard: 2, detailed: 3 }

export function DetailPreview({
  level,
  label,
  question,
  sentences
}: {
  level: DetailLevel
  label: string
  question: string
  sentences: [string, string, string]
}): ReactElement {
  const shown = SHOWN[level]
  return (
    <figure className="settings-detail-preview" aria-hidden="true" data-testid="v3-session-response-detail-preview">
      <div className="settings-detail-preview__head">
        <figcaption className="settings-detail-preview__label">{label}</figcaption>
        <p className="settings-detail-preview__question">{question}</p>
      </div>
      <div className="settings-detail-preview__answer">
        {sentences.map((sentence, index) => (
          <div
            key={index}
            className="settings-detail-preview__part"
            data-open={index < shown ? '' : undefined}
            style={{ '--i': index } as CSSProperties}
          >
            <p className="settings-detail-preview__sentence">{sentence}</p>
          </div>
        ))}
      </div>
    </figure>
  )
}
