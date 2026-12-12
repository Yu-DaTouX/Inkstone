import { forwardRef, type HTMLAttributes, type InputHTMLAttributes, type MouseEvent } from 'react'
import { mergeProps } from '@base-ui/react/merge-props'
import { cx } from './cx'
import { useFieldContext } from './TextField'

export interface InputGroupProps extends HTMLAttributes<HTMLDivElement> {
  size?: 'sm' | 'md'
  variant?: 'default' | 'ghost' | 'bare'
  isDisabled?: boolean
  isInvalid?: boolean
  [key: `data-${string}`]: string | undefined
}

export const InputGroup = forwardRef<HTMLDivElement, InputGroupProps>(function InputGroup(
  { size = 'md', variant = 'default', className, isDisabled, isInvalid, ...props },
  ref
) {
  // 放在 TextField 里时跟随字段的禁用和出错状态，角色交给字段本身
  const field = useFieldContext()
  const disabled = isDisabled ?? field?.isDisabled
  const invalid = isInvalid ?? field?.isInvalid
  return (
    <div
      role={field ? 'presentation' : 'group'}
      aria-disabled={disabled || undefined}
      {...props}
      ref={ref}
      data-disabled={disabled || undefined}
      data-invalid={invalid || undefined}
      className={cx('ui-input-group', size === 'sm' && 'ui-input-group--sm', variant === 'ghost' && 'ui-input-group--ghost', variant === 'bare' && 'ui-input-group--bare', className)}
    />
  )
})

export interface InputGroupAddonProps extends HTMLAttributes<HTMLDivElement> {
  align?: 'start' | 'end'
}

const INTERACTIVE = "button, a, input, select, textarea, [role='button'], [role='combobox'], [role='listbox']"

export function InputGroupAddon({ align = 'start', className, onMouseDown, ...rest }: InputGroupAddonProps) {
  return (
    <div
      {...rest}
      data-align={align}
      className={cx('ui-input-group__addon', className)}
      onMouseDown={(event: MouseEvent<HTMLDivElement>) => {
        onMouseDown?.(event)
        if (event.defaultPrevented) return
        const target = event.target as HTMLElement
        if (target.closest(INTERACTIVE)) return
        event.preventDefault()
        const input = event.currentTarget.parentElement?.querySelector<HTMLInputElement>('input, textarea')
        if (input && document.activeElement !== input) input.focus()
      }}
    />
  )
}

export type InputGroupInputProps = InputHTMLAttributes<HTMLInputElement> & { [key: `data-${string}`]: string | undefined }

export const InputGroupInput = forwardRef<HTMLInputElement, InputGroupInputProps>(function InputGroupInput(
  { className, ...props },
  ref
) {
  const field = useFieldContext()
  return <input {...(field ? mergeProps<'input'>(field.inputProps, props) : props)} ref={ref} className={cx('ui-input-group__input', className)} />
})

export function InputGroupText({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return <span {...rest} className={cx('ui-input-group__text', className)} />
}
