import { forwardRef, useCallback, useEffect, useId, useRef, type ReactNode, type Ref } from 'react'
import { SliderPrimitive, Slider as CossSlider } from '../ui-coss/slider'
import { cx } from './cx'

export interface SliderProps {
  label?: ReactNode
  description?: ReactNode
  errorMessage?: ReactNode
  isInvalid?: boolean
  showValue?: boolean
  thumbLabels?: string[]
  value?: number | number[]
  defaultValue?: number | number[]
  minValue?: number
  maxValue?: number
  step?: number
  orientation?: 'horizontal' | 'vertical'
  isDisabled?: boolean
  onChange?: (value: number | number[]) => void
  onChangeEnd?: (value: number | number[]) => void
  className?: string
  id?: string
  'aria-label'?: string
  'aria-describedby'?: string
  'aria-errormessage'?: string
  'data-testid'?: string
}

export const Slider = forwardRef<HTMLDivElement, SliderProps>(function Slider(
  {
    label,
    description,
    errorMessage,
    isInvalid = false,
    showValue = false,
    thumbLabels,
    value,
    defaultValue,
    minValue = 0,
    maxValue = 100,
    step = 1,
    orientation = 'horizontal',
    isDisabled,
    onChange,
    onChangeEnd,
    className,
    id,
    'aria-label': ariaLabel,
    'aria-describedby': ariaDescribedBy,
    'aria-errormessage': ariaErrorMessage,
    'data-testid': testId
  },
  ref
) {
  const descriptionId = useId()
  const errorId = useId()
  const invalid = isInvalid || errorMessage != null
  const describedBy =
    [description != null ? descriptionId : null, ariaDescribedBy ?? null].filter(Boolean).join(' ') || undefined
  const errorMessageId =
    [errorMessage != null ? errorId : null, ariaErrorMessage ?? null].filter(Boolean).join(' ') || undefined
  const head = label != null || showValue
  const rootRef = useRef<HTMLDivElement | null>(null)
  const setRoot = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef.current = node
      assignRef(ref, node)
    },
    [ref]
  )
  // Base UI 只把 aria-describedby 转给滑块里的 input；错误状态和错误说明在这里补上
  useEffect(() => {
    for (const input of rootRef.current?.querySelectorAll('input[type="range"]') ?? []) {
      setAttr(input, 'aria-invalid', invalid ? 'true' : null)
      setAttr(input, 'aria-errormessage', errorMessageId ?? null)
    }
  })

  return (
    <CossSlider
      ref={setRoot}
      id={id}
      value={value}
      defaultValue={defaultValue}
      min={minValue}
      max={maxValue}
      step={step}
      orientation={orientation}
      disabled={isDisabled}
      onValueChange={onChange ? (next) => onChange(next as number | number[]) : undefined}
      onValueCommitted={onChangeEnd ? (next) => onChangeEnd(next as number | number[]) : undefined}
      className={cx('ui-slider', 'ui-field', invalid && 'ui-slider--invalid', className)}
      data-invalid={invalid ? '' : undefined}
      data-testid={testId}
      getAriaLabel={
        thumbLabels?.length || (label == null && ariaLabel)
          ? (index) => thumbLabels?.[index] ?? ariaLabel ?? ''
          : undefined
      }
      thumbProps={{ 'aria-describedby': describedBy }}
    >
      {head ? (
        <div className="ui-slider__head">
          {label != null ? <SliderPrimitive.Label className="ui-field__label">{label}</SliderPrimitive.Label> : null}
          {showValue ? <SliderPrimitive.Value className="ui-slider__value" /> : null}
        </div>
      ) : null}
      {description != null || errorMessage != null ? (
        <div className="ui-slider__foot">
          {description != null ? (
            <span id={descriptionId} className="ui-field__desc">
              {description}
            </span>
          ) : null}
          {errorMessage != null ? (
            <span id={errorId} className="ui-field__error">
              {errorMessage}
            </span>
          ) : null}
        </div>
      ) : null}
    </CossSlider>
  )
})

function setAttr(el: Element, name: string, value: string | null): void {
  if (value == null) el.removeAttribute(name)
  else if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value)
  else if (ref) (ref as { current: T | null }).current = value
}
