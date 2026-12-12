import { Children, isValidElement, useId, useRef, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import {
  Select as CossSelect,
  SelectItem as CossSelectItem,
  SelectPopup as CossSelectPopup,
  SelectTrigger as CossSelectTrigger,
  SelectValue as CossSelectValue
} from '../ui-coss/select'
import { cx } from './cx'
import { errorContent, type FieldErrorContent } from './TextField'

type Key = string | number

/* 下拉选择：外观和弹层换成 coss Select（Base UI），接口保持不变——
   子项照旧写 <ListBoxItem id textValue>，选中用 selectedKey / onSelectionChange。 */
export interface SelectProps<T extends object = object> {
  label?: ReactNode
  description?: ReactNode
  errorMessage?: FieldErrorContent
  placeholder?: string
  children: ReactNode | ((item: T) => ReactNode)
  items?: Iterable<T>
  selectedKey?: Key | null
  defaultSelectedKey?: Key | null
  onSelectionChange?: (key: Key | null) => void
  isDisabled?: boolean
  isInvalid?: boolean
  isRequired?: boolean
  isOpen?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  name?: string
  id?: string
  className?: string
  style?: CSSProperties
  triggerClassName?: string
  listClassName?: string
  size?: 'md' | 'sm'
  autoFocus?: boolean
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-describedby'?: string
  'data-testid'?: string
}

interface Option {
  id: Key
  label: ReactNode
  text?: string
  disabled?: boolean
  testId?: string
  className?: string
}

type ItemProps = {
  id?: Key
  textValue?: string
  children?: ReactNode | ((state: never) => ReactNode)
  isDisabled?: boolean
  className?: unknown
  'data-testid'?: string
}

// 从 <ListBoxItem> 子元素里读出选项；文字优先用 textValue，其次用纯文本子节点
function collectOptions<T extends object>(children: SelectProps<T>['children'], items: Iterable<T> | undefined): Option[] {
  const nodes = typeof children === 'function' ? Array.from(items ?? [], (item) => children(item)) : children
  const options: Option[] = []
  Children.forEach(nodes, (node) => {
    if (!isValidElement<ItemProps>(node)) return
    const props = node.props
    const id = props.id ?? (node.key != null ? String(node.key).replace(/^\.\$/, '') : undefined)
    if (id == null) return
    const content = typeof props.children === 'function' ? null : props.children
    const text = props.textValue ?? (typeof content === 'string' || typeof content === 'number' ? String(content) : undefined)
    options.push({ id, label: content ?? text ?? String(id), text, disabled: props.isDisabled, testId: props['data-testid'], className: typeof props.className === 'string' ? props.className : undefined })
  })
  return options
}

export function Select<T extends object = object>({
  label,
  description,
  errorMessage,
  placeholder,
  className,
  style,
  triggerClassName,
  listClassName,
  size = 'md',
  children,
  items,
  selectedKey,
  defaultSelectedKey,
  onSelectionChange,
  isDisabled,
  isInvalid,
  isRequired,
  isOpen,
  defaultOpen,
  onOpenChange,
  name,
  id,
  autoFocus,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  'data-testid': testId
}: SelectProps<T>): ReactElement {
  const auto = useId()
  const triggerId = id ?? `${auto}-trigger`
  const labelId = `${auto}-label`
  const descId = `${auto}-desc`
  const errorId = `${auto}-error`
  const triggerRef = useRef<HTMLButtonElement>(null)
  const options = collectOptions(children, items)
  const error = isInvalid ? errorContent(errorMessage) : null
  const describedBy = [ariaDescribedBy, description != null ? descId : null, error != null ? errorId : null].filter(Boolean).join(' ') || undefined
  const labelledBy = ariaLabelledBy ?? (label != null && !ariaLabel ? labelId : undefined)
  const controlled = selectedKey !== undefined
  return (
    <div
      className={cx('ui-field', 'ui-select', size === 'sm' && 'ui-field--sm ui-select--sm', className)}
      style={style}
      data-testid={testId}
      data-disabled={isDisabled || undefined}
      data-invalid={isInvalid || undefined}
      data-required={isRequired || undefined}
    >
      {label != null ? (
        // 点标签只聚焦下拉按钮，不直接展开，和原来一致
        <label id={labelId} className="ui-field__label" onClick={() => triggerRef.current?.focus()}>
          {label}
        </label>
      ) : null}
      <CossSelect<Key>
        items={options.map((option) => ({ value: option.id, label: option.label }))}
        {...(controlled ? { value: selectedKey ?? null } : { defaultValue: defaultSelectedKey ?? null })}
        onValueChange={(value) => onSelectionChange?.(value ?? null)}
        open={isOpen}
        defaultOpen={defaultOpen}
        onOpenChange={onOpenChange ? (open) => onOpenChange(open) : undefined}
        disabled={isDisabled}
        required={isRequired}
        name={name}
      >
        <CossSelectTrigger
          ref={triggerRef}
          id={triggerId}
          size="sm"
          autoFocus={autoFocus}
          aria-label={ariaLabel}
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          aria-invalid={isInvalid || undefined}
          className={cx('min-w-0', triggerClassName)}
        >
          <CossSelectValue placeholder={placeholder} />
        </CossSelectTrigger>
        <CossSelectPopup className={listClassName}>
          {options.map((option) => (
            <CossSelectItem
              key={String(option.id)}
              value={option.id}
              label={option.text}
              disabled={option.disabled}
              data-testid={option.testId}
              className={option.className}
            >
              {option.label}
            </CossSelectItem>
          ))}
        </CossSelectPopup>
      </CossSelect>
      {description != null ? (
        <span id={descId} className="ui-field__desc">
          {description}
        </span>
      ) : null}
      {error != null ? (
        <span id={errorId} className="ui-field__error">
          {error}
        </span>
      ) : null}
    </div>
  )
}
