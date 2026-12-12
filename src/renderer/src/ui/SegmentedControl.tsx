import { useId, type ReactElement, type ReactNode } from 'react'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import {
  SegmentedControl as CossSegmentedControl,
  SegmentedControlItem as CossSegmentedControlItem,
  segmentedControlCompactClassName,
  segmentedControlCompactItemClassName,
  segmentedControlPlainClassName,
  segmentedControlPlainItemClassName
} from '../ui-coss/segmented-control'
import { cx } from './cx'

export interface SegmentedControlOption<T extends string> {
  value: T
  label: string
  icon?: ReactNode
  title?: string
  testId?: string
  disabled?: boolean
}

export interface SegmentedControlProps<T extends string> {
  label: string
  value: T
  options: readonly SegmentedControlOption<T>[]
  onChange: (value: T) => void
  variant?: 'track' | 'plain'
  isDisabled?: boolean
  className?: string
  showLabel?: boolean
}

// 分段切换：coss SegmentedControl 外观 + Base UI 单选组语义（方向键切换，选中块滑动）。
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  variant = 'track',
  isDisabled,
  className,
  showLabel
}: SegmentedControlProps<T>): ReactElement {
  const labelId = useId()
  const plain = variant === 'plain'
  const group = (
    <CossSegmentedControl
      className={cx('ui-seg', segmentedControlCompactClassName, plain ? segmentedControlPlainClassName : undefined, className)}
      data-variant={plain ? 'plain' : undefined}
      render={
        <RadioGroup
          aria-label={showLabel ? undefined : label}
          aria-labelledby={showLabel ? labelId : undefined}
          value={value}
          disabled={isDisabled}
          onValueChange={(next) => {
            if (next !== value) onChange(next as T)
          }}
        />
      }
    >
      {options.map((option) => (
        <CossSegmentedControlItem
          key={option.value}
          className={cx('ui-seg__item', segmentedControlCompactItemClassName, plain ? segmentedControlPlainItemClassName : undefined)}
          render={<Radio.Root value={option.value} disabled={option.disabled} data-testid={option.testId} />}
        >
          {option.icon != null ? (
            <span className="ui-seg__icon" aria-hidden="true">
              {option.icon}
            </span>
          ) : null}
          <span className="ui-seg__label" data-text={option.label} title={option.title}>
            {option.label}
          </span>
        </CossSegmentedControlItem>
      ))}
    </CossSegmentedControl>
  )
  if (!showLabel) return group
  return (
    <div className="ui-field ui-seg-field" data-disabled={isDisabled ? '' : undefined}>
      <span className="ui-field__label" id={labelId}>
        {label}
      </span>
      {group}
    </div>
  )
}
