import {
  createContext,
  forwardRef,
  useContext,
  useId,
  useState,
  type CSSProperties,
  type FocusEvent,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type TextareaHTMLAttributes
} from 'react'
import { mergeProps } from '@base-ui/react/merge-props'
import type { ValidationResult } from 'react-aria-components'
import { Input as CossInput } from '../ui-coss/input'
import { InputGroup as CossInputGroup, InputGroupAddon as CossInputGroupAddon, InputGroupInput as CossInputGroupInput } from '../ui-coss/input-group'
import { Textarea as CossTextarea, textareaAdapterClass } from '../ui-coss/textarea'
import { Search } from './icons'
import { CONTROL_ICON_SIZE } from './sizes'
import { cx } from './cx'

/* 文本框、多行文本框、搜索框：保留原来的接口（onChange 收字符串、isDisabled、isInvalid、errorMessage……），
   外观换成 coss 的 Input / Textarea / InputGroup。onKeyDown 照旧默认不冒泡，要冒泡就调 continuePropagation()。 */

export type FieldErrorContent = ReactNode | ((validation: ValidationResult) => ReactNode)

export type FieldKeyboardEvent<T extends Element = HTMLInputElement> = KeyboardEvent<T> & { continuePropagation: () => void }

type FieldElement = HTMLInputElement & HTMLTextAreaElement

interface FieldBaseProps {
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  onBlur?: (event: FocusEvent<FieldElement>) => void
  onFocus?: (event: FocusEvent<FieldElement>) => void
  onKeyDown?: (event: FieldKeyboardEvent<FieldElement>) => void
  onKeyUp?: (event: FieldKeyboardEvent<FieldElement>) => void
  onCompositionStart?: InputHTMLAttributes<FieldElement>['onCompositionStart']
  onCompositionEnd?: InputHTMLAttributes<FieldElement>['onCompositionEnd']
  isDisabled?: boolean
  isReadOnly?: boolean
  isRequired?: boolean
  isInvalid?: boolean
  autoFocus?: boolean
  name?: string
  type?: string
  inputMode?: InputHTMLAttributes<HTMLInputElement>['inputMode']
  maxLength?: number
  autoComplete?: string
  spellCheck?: boolean
  id?: string
  label?: ReactNode
  description?: ReactNode
  errorMessage?: FieldErrorContent
  placeholder?: string
  size?: 'md' | 'sm'
  className?: string
  style?: CSSProperties
  children?: ReactNode
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-describedby'?: string
  'aria-details'?: string
  'aria-hidden'?: boolean | 'true' | 'false'
  'data-testid'?: string
}

export type FieldInputProps = InputHTMLAttributes<HTMLInputElement> & { [key: `data-${string}`]: string | undefined }

/** TextField 交给内部输入框（含自定义 children 里的 Input / InputGroupInput）的属性 */
export interface FieldContextValue {
  inputProps: Record<string, unknown>
  isDisabled: boolean
  isInvalid: boolean
}

const FieldContext = createContext<FieldContextValue | null>(null)

export function useFieldContext(): FieldContextValue | null {
  return useContext(FieldContext)
}

function withPropagation<E extends Element>(handler: ((event: FieldKeyboardEvent<FieldElement>) => void) | undefined) {
  if (!handler) return undefined
  return (event: KeyboardEvent<E>) => {
    let keep = false
    handler(Object.assign(event as unknown as KeyboardEvent<FieldElement>, { continuePropagation: () => { keep = true } }))
    if (!keep) event.stopPropagation()
  }
}

export function errorContent(errorMessage: FieldErrorContent | undefined): ReactNode {
  if (typeof errorMessage !== 'function') return errorMessage
  return errorMessage({ isInvalid: true, validationErrors: [], validationDetails: {} as ValidityState })
}

function useField(props: FieldBaseProps) {
  const autoId = useId()
  const inputId = props.id ?? `${autoId}-input`
  const labelId = `${autoId}-label`
  const descId = `${autoId}-desc`
  const errId = `${autoId}-err`
  const invalid = !!props.isInvalid
  const error = invalid ? errorContent(props.errorMessage) : null
  const hasError = error != null && error !== false && error !== ''
  const describedBy = [props['aria-describedby'], props.description != null ? descId : null, hasError ? errId : null].filter(Boolean).join(' ') || undefined
  const labelledBy = [props['aria-labelledby'], props.label != null && !props['aria-label'] ? labelId : null].filter(Boolean).join(' ') || undefined
  const inputProps: Record<string, unknown> = {
    id: inputId,
    value: props.value,
    defaultValue: props.defaultValue,
    onChange: props.onChange ? (event: { target: { value: string } }) => props.onChange?.(event.target.value) : undefined,
    onBlur: props.onBlur,
    onFocus: props.onFocus,
    onKeyDown: withPropagation(props.onKeyDown),
    onKeyUp: withPropagation(props.onKeyUp),
    onCompositionStart: props.onCompositionStart,
    onCompositionEnd: props.onCompositionEnd,
    disabled: props.isDisabled || undefined,
    readOnly: props.isReadOnly || undefined,
    required: props.isRequired || undefined,
    'aria-invalid': invalid || undefined,
    'aria-label': props['aria-label'],
    'aria-labelledby': labelledBy,
    'aria-describedby': describedBy,
    'aria-details': props['aria-details'],
    autoFocus: props.autoFocus,
    name: props.name,
    type: props.type,
    inputMode: props.inputMode,
    maxLength: props.maxLength,
    autoComplete: props.autoComplete,
    spellCheck: props.spellCheck,
    placeholder: props.placeholder
  }
  for (const key of Object.keys(inputProps)) if (inputProps[key] === undefined) delete inputProps[key]
  const rootProps = {
    style: props.style,
    'aria-hidden': props['aria-hidden'],
    'data-testid': props['data-testid'],
    'data-disabled': props.isDisabled || undefined,
    'data-invalid': invalid || undefined,
    'data-readonly': props.isReadOnly || undefined,
    'data-required': props.isRequired || undefined
  }
  const head = props.label != null ? (
    <label id={labelId} htmlFor={inputId} className="ui-field__label">
      {props.label}
    </label>
  ) : null
  const foot = (
    <>
      {props.description != null ? (
        <span id={descId} className="ui-field__desc">
          {props.description}
        </span>
      ) : null}
      {hasError ? (
        <span id={errId} className="ui-field__error">
          {error}
        </span>
      ) : null}
    </>
  )
  const context: FieldContextValue = { inputProps, isDisabled: !!props.isDisabled, isInvalid: invalid }
  return { inputProps, rootProps, head, foot, context }
}

/** 不带外观的输入框（给画布标签这类自己画外观的地方用）；放在 TextField 里会接上它的值和无障碍属性 */
export const Input = forwardRef<HTMLInputElement, FieldInputProps>(function Input(props, ref) {
  const field = useFieldContext()
  return <input {...(field ? mergeProps<'input'>(field.inputProps, props) : props)} ref={ref} />
})

export interface TextFieldProps extends FieldBaseProps {
  inputClassName?: string
  /** 直接交给输入框的额外属性，例如 min、max、step、data-testid */
  inputProps?: FieldInputProps
}

export const TextField = forwardRef<HTMLDivElement, TextFieldProps>(function TextField(props, ref) {
  const { className, inputClassName, size = 'md', children } = props
  const { inputProps, rootProps, head, foot, context } = useField(props)
  return (
    <FieldContext.Provider value={context}>
      <div {...rootProps} ref={ref} className={cx('ui-field', size === 'sm' && 'ui-field--sm', className)}>
        {children ?? (
          <>
            {head}
            <CossInput nativeInput size="sm" className={inputClassName} {...mergeProps<'input'>(inputProps, props.inputProps ?? {})} />
            {foot}
          </>
        )}
      </div>
    </FieldContext.Provider>
  )
})

export interface TextAreaProps extends FieldBaseProps {
  textAreaClassName?: string
  rows?: number
}

export const TextArea = forwardRef<HTMLDivElement, TextAreaProps>(function TextArea(props, ref) {
  const { className, textAreaClassName, size = 'md', rows = 3, children } = props
  const { inputProps, rootProps, head, foot, context } = useField(props)
  return (
    <FieldContext.Provider value={context}>
      <div {...rootProps} ref={ref} className={cx('ui-field', size === 'sm' && 'ui-field--sm', className)}>
        {children ?? (
          <>
            {head}
            <CossTextarea
              size="sm"
              rows={rows}
              textareaClassName={cx('ui-textarea', textareaAdapterClass, textAreaClassName)}
              {...(inputProps as TextareaHTMLAttributes<HTMLTextAreaElement>)}
            />
            {foot}
          </>
        )}
      </div>
    </FieldContext.Provider>
  )
})

export interface SearchFieldProps extends FieldBaseProps {
  inputClassName?: string
  hint?: string
}

export const SearchField = forwardRef<HTMLDivElement, SearchFieldProps>(function SearchField(props, ref) {
  const { className, inputClassName, size = 'md', hint, value, defaultValue, onChange, onKeyDown } = props
  const [own, setOwn] = useState(defaultValue ?? '')
  const current = value ?? own
  const change = (next: string) => {
    if (value === undefined) setOwn(next)
    onChange?.(next)
  }
  const { inputProps, rootProps, head, foot, context } = useField({
    ...props,
    type: 'search',
    value: current,
    defaultValue: undefined,
    onChange: change,
    // 与旧搜索框一致：有内容时 Esc 清空并停在这里，没内容时 Esc 照常冒泡
    onKeyDown: (event) => {
      onKeyDown?.(event)
      if (event.defaultPrevented) return
      if (event.key === 'Escape' && current !== '' && !props.isReadOnly && !props.isDisabled) {
        event.preventDefault()
        change('')
      } else if (!onKeyDown || event.key === 'Escape') event.continuePropagation()
    }
  })
  return (
    <FieldContext.Provider value={context}>
      <div {...rootProps} ref={ref} className={cx('ui-field', 'ui-search', size === 'sm' && 'ui-field--sm ui-search--sm', className)}>
        {head}
        <CossInputGroup title={hint}>
          <CossInputGroupAddon className="shrink-0">
            <Search size={size === 'sm' ? CONTROL_ICON_SIZE.sm : 15} aria-hidden="true" />
          </CossInputGroupAddon>
          <CossInputGroupInput nativeInput size="sm" className={inputClassName} {...inputProps} />
        </CossInputGroup>
        {foot}
      </div>
    </FieldContext.Provider>
  )
})
