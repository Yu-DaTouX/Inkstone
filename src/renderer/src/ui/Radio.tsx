import { forwardRef, useId, type ReactNode } from 'react'
import { Radio as CossRadio, RadioGroup as CossRadioGroup } from '../ui-coss/radio-group'
import { cx } from './cx'
import type { FieldErrorContent } from './TextField'

export interface RadioProps {
  value: string
  isDisabled?: boolean
  id?: string
  className?: string
  children?: ReactNode
  'aria-label'?: string
  'data-testid'?: string
}

export const Radio = forwardRef<HTMLLabelElement, RadioProps>(function Radio(
  { value, isDisabled, id, className, children, 'data-testid': testId, ...aria },
  ref
) {
  return (
    <label ref={ref} className={cx('ui-radio', className)} data-testid={testId}>
      <CossRadio {...aria} id={id} value={value} disabled={isDisabled} />
      {children != null ? <span className="ui-radio__label">{children}</span> : null}
    </label>
  )
})

export interface RadioGroupProps {
  value?: string | null
  defaultValue?: string | null
  onChange?: (value: string) => void
  isDisabled?: boolean
  isReadOnly?: boolean
  isRequired?: boolean
  isInvalid?: boolean
  name?: string
  label?: ReactNode
  description?: ReactNode
  errorMessage?: FieldErrorContent
  className?: string
  children?: ReactNode
  'aria-label'?: string
  'data-testid'?: string
}

export const RadioGroup = forwardRef<HTMLDivElement, RadioGroupProps>(function RadioGroup(
  {
    value,
    defaultValue,
    onChange,
    isDisabled,
    isReadOnly,
    isRequired,
    isInvalid,
    name,
    label,
    description,
    errorMessage,
    className,
    children,
    ...rest
  },
  ref
) {
  const labelId = useId()
  const descId = useId()
  const error = isInvalid && typeof errorMessage !== 'function' ? errorMessage : null
  return (
    <CossRadioGroup
      {...rest}
      ref={ref}
      name={name}
      value={value}
      defaultValue={defaultValue}
      onValueChange={onChange ? (next) => onChange(next as string) : undefined}
      disabled={isDisabled}
      readOnly={isReadOnly}
      required={isRequired}
      aria-labelledby={label != null ? labelId : undefined}
      aria-describedby={description != null ? descId : undefined}
      aria-invalid={isInvalid || undefined}
      className={cx('ui-radio-group', 'ui-field', 'gap-2', className)}
    >
      {label != null ? (
        <span id={labelId} className="ui-field__label">
          {label}
        </span>
      ) : null}
      {children}
      {description != null ? (
        <span id={descId} className="ui-field__desc">
          {description}
        </span>
      ) : null}
      {error != null ? <span className="ui-field__error">{error}</span> : null}
    </CossRadioGroup>
  )
})
