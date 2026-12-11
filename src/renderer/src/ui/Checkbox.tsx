import { forwardRef, useId, type ReactNode } from 'react'
import { Checkbox as CossCheckbox } from '../ui-coss/checkbox'
import { CheckboxGroup as CossCheckboxGroup, checkboxGroupFieldClass } from '../ui-coss/checkbox-group'
import { cx } from './cx'
import type { FieldErrorContent } from './TextField'

export interface CheckboxProps {
  isSelected?: boolean
  defaultSelected?: boolean
  isIndeterminate?: boolean
  onChange?: (isSelected: boolean) => void
  isDisabled?: boolean
  isReadOnly?: boolean
  isRequired?: boolean
  isInvalid?: boolean
  name?: string
  value?: string
  id?: string
  className?: string
  children?: ReactNode
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-describedby'?: string
  'data-testid'?: string
}

export const Checkbox = forwardRef<HTMLLabelElement, CheckboxProps>(function Checkbox(
  {
    isSelected,
    defaultSelected,
    isIndeterminate,
    onChange,
    isDisabled,
    isReadOnly,
    isRequired,
    isInvalid,
    name,
    value,
    id,
    className,
    children,
    'data-testid': testId,
    ...aria
  },
  ref
) {
  return (
    <label ref={ref} className={cx('ui-checkbox', className)} data-testid={testId}>
      <CossCheckbox
        {...aria}
        id={id}
        name={name}
        value={value}
        checked={isSelected}
        defaultChecked={defaultSelected}
        indeterminate={isIndeterminate}
        onCheckedChange={onChange ? (on) => onChange(on) : undefined}
        disabled={isDisabled}
        readOnly={isReadOnly}
        required={isRequired}
        aria-invalid={isInvalid || undefined}
      />
      {children != null ? <span className="ui-checkbox__label">{children}</span> : null}
    </label>
  )
})

export interface CheckboxGroupProps {
  value?: string[]
  defaultValue?: string[]
  onChange?: (value: string[]) => void
  isDisabled?: boolean
  isInvalid?: boolean
  label?: ReactNode
  description?: ReactNode
  errorMessage?: FieldErrorContent
  className?: string
  children?: ReactNode
  'aria-label'?: string
  'data-testid'?: string
}

export const CheckboxGroup = forwardRef<HTMLDivElement, CheckboxGroupProps>(function CheckboxGroup(
  { value, defaultValue, onChange, isDisabled, isInvalid, label, description, errorMessage, className, children, ...rest },
  ref
) {
  const labelId = useId()
  const descId = useId()
  const error = isInvalid && typeof errorMessage !== 'function' ? errorMessage : null
  return (
    <CossCheckboxGroup
      {...rest}
      ref={ref}
      value={value}
      defaultValue={defaultValue}
      onValueChange={onChange ? (next) => onChange(next) : undefined}
      disabled={isDisabled}
      aria-labelledby={label != null ? labelId : undefined}
      aria-describedby={description != null ? descId : undefined}
      aria-invalid={isInvalid || undefined}
      className={cx('ui-checkbox-group', 'ui-field', checkboxGroupFieldClass, className)}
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
    </CossCheckboxGroup>
  )
})
