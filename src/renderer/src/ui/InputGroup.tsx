import { createContext, forwardRef, useContext, type HTMLAttributes, type InputHTMLAttributes, type MouseEvent, type ReactNode } from 'react'
import { mergeProps } from '@base-ui/react/merge-props'
import {
  InputGroup as CossInputGroup,
  InputGroupAddon as CossInputGroupAddon,
  InputGroupInput as CossInputGroupInput,
  inputGroupTextAdapterClass
} from '../ui-coss/input-group'
import { cx } from './cx'
import { useFieldContext } from './TextField'

type Variant = 'default' | 'ghost' | 'bare'
type Size = 'sm' | 'md'

// 命令面板等表头里的搜索框不要边框，由外层容器告诉输入组用 bare 变体
const VariantContext = createContext<Variant | null>(null)

export function InputGroupVariantProvider({ variant, children }: { variant: Variant; children: ReactNode }) {
  return <VariantContext.Provider value={variant}>{children}</VariantContext.Provider>
}

const GroupContext = createContext<{ bare: boolean; size: Size; disabled?: boolean; invalid?: boolean }>({ bare: false, size: 'md' })

export interface InputGroupProps extends HTMLAttributes<HTMLDivElement> {
  size?: Size
  variant?: Variant
  isDisabled?: boolean
  isInvalid?: boolean
  [key: `data-${string}`]: string | undefined
}

export const InputGroup = forwardRef<HTMLDivElement, InputGroupProps>(function InputGroup(
  { size = 'md', variant, className, isDisabled, isInvalid, ...props },
  ref
) {
  // 放在 TextField 里时跟随字段的禁用和出错状态，角色交给字段本身
  const field = useFieldContext()
  const inherited = useContext(VariantContext)
  const bare = (variant ?? inherited ?? 'default') === 'bare'
  const disabled = isDisabled ?? field?.isDisabled
  const invalid = isInvalid ?? field?.isInvalid
  const shared = {
    role: field ? 'presentation' : 'group',
    'aria-disabled': disabled || undefined,
    ...props,
    ref,
    'data-disabled': disabled || undefined,
    'data-invalid': invalid || undefined
  }
  return (
    <GroupContext.Provider value={{ bare, size, disabled, invalid }}>
      {bare ? (
        <div {...shared} className={cx('ui-input-group', 'ui-input-group--bare', size === 'sm' && 'ui-input-group--sm', className)} />
      ) : (
        <CossInputGroup {...shared} className={cx('ui-input-group', className)} />
      )}
    </GroupContext.Provider>
  )
})

export interface InputGroupAddonProps extends HTMLAttributes<HTMLDivElement> {
  align?: 'start' | 'end'
}

const INTERACTIVE = "button, a, input, select, textarea, [role='button'], [role='combobox'], [role='listbox']"

export function InputGroupAddon({ align = 'start', className, onMouseDown, ...rest }: InputGroupAddonProps) {
  const { bare } = useContext(GroupContext)
  // 点附加区的空白处时把焦点交给输入框，点里面的按钮则不管
  const focusInput = (event: MouseEvent<HTMLDivElement>) => {
    onMouseDown?.(event)
    if (event.defaultPrevented) return
    const target = event.target as HTMLElement
    if (target.closest(INTERACTIVE)) return
    event.preventDefault()
    const input = event.currentTarget.parentElement?.querySelector<HTMLInputElement>('input, textarea')
    if (input && document.activeElement !== input) input.focus()
  }
  if (bare) {
    return <div {...rest} data-align={align} className={cx('ui-input-group__addon', className)} onMouseDown={focusInput} />
  }
  return (
    <CossInputGroupAddon
      {...rest}
      align={align === 'end' ? 'inline-end' : 'inline-start'}
      className={className}
      onMouseDown={focusInput}
    />
  )
}

export type InputGroupInputProps = InputHTMLAttributes<HTMLInputElement> & { [key: `data-${string}`]: string | undefined }

export const InputGroupInput = forwardRef<HTMLInputElement, InputGroupInputProps>(function InputGroupInput(
  { className, ...props },
  ref
) {
  const field = useFieldContext()
  const { bare, size, disabled, invalid } = useContext(GroupContext)
  // 输入组整体禁用或出错时，输入框跟着带上，coss 的外框据此变淡、变红
  const own: InputGroupInputProps = { ...props }
  if (own.disabled == null && disabled) own.disabled = true
  if (own['aria-invalid'] == null && invalid) own['aria-invalid'] = true
  const merged = field ? mergeProps<'input'>(field.inputProps, own) : own
  if (bare) return <input {...merged} ref={ref} className={cx('ui-input-group__input', className)} />
  return <CossInputGroupInput nativeInput size={size === 'sm' ? 'sm' : 'default'} {...merged} ref={ref} className={className} />
})

export function InputGroupText({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  const { bare } = useContext(GroupContext)
  if (bare) return <span {...rest} className={cx('ui-input-group__text', className)} />
  // 颜色交给 .ui-input-group__text，查找栏无结果时才能变红
  return <span {...rest} className={cx(inputGroupTextAdapterClass, 'ui-input-group__text', className)} />
}
