import type { JSX } from 'react'
import { useT } from '../../i18n'
import type { QuestionFieldOption } from '../../../../shared/question-form'
import { monoRuns } from '../../../../shared/mono-cells'

export function OptionCopy({ option }: { option: QuestionFieldOption }): JSX.Element {
  const t = useT()
  return (
    <span className="v3-qoption-copy">
      <span className="v3-qoption-label">
        {option.label}
        {option.recommended ? <span className="v3-qrec">{t('q.recommended')}</span> : null}
      </span>
      {option.description ? <span className="v3-qoption-desc">{option.description}</span> : null}
    </span>
  )
}

// 所有示意图叠在同一格里，只露出一张：切换时卡片高度不跳
export function OptionPreviews({ idPrefix, options, active }: { idPrefix: string; options: readonly QuestionFieldOption[]; active: string }): JSX.Element {
  return (
    <div className="v3-qpreviews" data-testid="v3-question-preview">
      {options.map((option, i) => option.preview ? (
        <pre key={option.label} id={`${idPrefix}-${i}`} className="v3-qpreview" data-on={option.label === active || undefined}>{monoRuns(option.preview).map((run, k) => run.wide || run.symbol ? <span key={k} className={run.wide ? 'v3-qpreview-wide' : 'v3-qpreview-symbol'}>{run.text}</span> : run.text)}</pre>
      ) : null)}
    </div>
  )
}
