import type { ReactElement, ReactNode } from 'react'

export function SetSection({ title, note, testId, children }: { title?: string; note?: string; testId?: string; children: ReactNode }): ReactElement {
  return (
    <section className="rw-set" data-testid={testId}>
      {title ? <h3>{title}</h3> : null}
      <div className="rw-card">{children}</div>
      {note ? <p>{note}</p> : null}
    </section>
  )
}

export function SetToggle({ label, detail, on, disabled, onChange, testId }: { label: string; detail?: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void; testId?: string }): ReactElement {
  return (
    <label className="rw-set-row" data-disabled={disabled || undefined}>
      <span>{label}{detail ? <small>{detail}</small> : null}</span>
      <input type="checkbox" role="switch" checked={on} disabled={disabled} onChange={(event) => onChange(event.target.checked)} data-testid={testId} />
    </label>
  )
}

export function SetRow({ label, detail, icon, trailing, danger, onPress, testId }: { label: string; detail?: string; icon?: ReactNode; trailing?: ReactNode; danger?: boolean; onPress?: () => void; testId?: string }): ReactElement {
  const body = <>{icon}<span>{label}{detail ? <small>{detail}</small> : null}</span>{trailing}</>
  return onPress
    ? <button type="button" className="rw-set-row" data-danger={danger || undefined} onClick={onPress} data-testid={testId}>{body}</button>
    : <div className="rw-set-row">{body}</div>
}

export function SetChoice<T extends string>({ label, title, value, options, disabled, onChange }: {
  label: string
  /** 卡片里不止一组时，写在分段控件上方 */
  title?: string
  value: T | undefined
  options: readonly (readonly [T, string])[]
  disabled?: boolean
  onChange: (value: T) => void
}): ReactElement {
  return (
    <div className="rw-set-choice">
      {title ? <small>{title}</small> : null}
      <div className="rw-segment" role="group" aria-label={label}>
        {options.map(([key, text]) => (
          <button key={key} type="button" aria-pressed={key === value} disabled={disabled} onClick={() => onChange(key)}>{text}</button>
        ))}
      </div>
    </div>
  )
}
