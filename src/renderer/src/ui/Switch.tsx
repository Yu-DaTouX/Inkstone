import { forwardRef, type ReactNode } from 'react'
import { Switch as CossSwitch } from '../ui-coss/switch'
import { cx } from './cx'

export interface SwitchProps {
  isSelected?: boolean
  defaultSelected?: boolean
  onChange?: (isSelected: boolean) => void
  isDisabled?: boolean
  isReadOnly?: boolean
  isRequired?: boolean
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

export const Switch = forwardRef<HTMLElement, SwitchProps>(function Switch(
  {
    isSelected,
    defaultSelected,
    onChange,
    isDisabled,
    isReadOnly,
    isRequired,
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
  const control = (
    <CossSwitch
      {...aria}
      ref={children == null ? ref : undefined}
      id={id}
      name={name}
      value={value}
      checked={isSelected}
      defaultChecked={defaultSelected}
      onCheckedChange={onChange ? (on) => onChange(on) : undefined}
      disabled={isDisabled}
      readOnly={isReadOnly}
      required={isRequired}
      className={children == null ? className : undefined}
      data-testid={children == null ? testId : undefined}
    />
  )
  if (children == null) return control
  return (
    <label ref={ref as never} className={cx('ui-switch', className)} data-testid={testId}>
      {control}
      <span className="ui-switch__label">{children}</span>
    </label>
  )
})
