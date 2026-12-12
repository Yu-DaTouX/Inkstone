import type { CSSProperties, ReactNode } from 'react'
import { MeterPrimitive } from '../ui-coss/meter'
import { ProgressPrimitive } from '../ui-coss/progress'
import { cx } from './cx'
import { SPINNER_SIZE, type SpinnerSizeName } from './sizes'

export type { SpinnerSizeName }

export type ProgressTone = 'ink' | 'run' | 'ask' | 'fail' | 'muted'

// 进度条和计量条：Base UI（coss 用的底层）提供 progressbar / meter 语义和数值格式；
// 外观保留砚的点阵轨道、预测段和仪表样式（coss 没有对应款）。

interface RangeProps {
  value?: number
  minValue?: number
  maxValue?: number
  label?: ReactNode
  showValue?: boolean
  tone?: ProgressTone
  className?: string
  style?: CSSProperties
  id?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  'data-testid'?: string
}

const percentOf = (value: number, min: number, max: number): number => (max > min ? ((value - min) / (max - min)) * 100 : 0)
const clampPct = (pct: number): number => Math.min(100, Math.max(0, pct))
const fillScale = (pct: number): CSSProperties => ({ transform: `scaleX(${clampPct(pct) / 100})` })

export interface ProgressBarProps extends RangeProps {
  isIndeterminate?: boolean
}

export function ProgressBar({ label, showValue = false, tone = 'ink', className, value = 0, minValue = 0, maxValue = 100, isIndeterminate, ...props }: ProgressBarProps) {
  const pct = percentOf(value, minValue, maxValue)
  return (
    <ProgressPrimitive.Root
      {...props}
      value={isIndeterminate ? null : value}
      min={minValue}
      max={maxValue}
      className={cx('ui-progress', `ui-progress--${tone}`, className)}
    >
      {label != null || showValue ? (
        <div className="ui-progress__head">
          {label != null ? <ProgressPrimitive.Label className="ui-progress__label">{label}</ProgressPrimitive.Label> : <span />}
          {showValue && !isIndeterminate ? <ProgressPrimitive.Value className="ui-progress__value" /> : null}
        </div>
      ) : null}
      <div className="ui-progress__track">
        <div className="ui-progress__fill" style={isIndeterminate ? undefined : fillScale(pct)} />
      </div>
    </ProgressPrimitive.Root>
  )
}

export interface MeterProps extends RangeProps {
  projectedPercent?: number | null
  variant?: 'dots' | 'gauge'
  markPercent?: number | null
  trailing?: ReactNode
}

export function Meter({ label, showValue = false, projectedPercent, tone = 'ink', variant = 'dots', markPercent, trailing, className, value = 0, minValue = 0, maxValue = 100, ...props }: MeterProps) {
  const pct = percentOf(value, minValue, maxValue)
  if (variant === 'gauge') {
    return (
      <MeterPrimitive.Root {...props} value={value} min={minValue} max={maxValue} className={cx('ui-progress', 'ui-meter', 'ui-meter--gauge', `ui-progress--${tone}`, className)}>
        <div className="ui-progress__track">
          <div className="ui-progress__fill" style={{ width: `${clampPct(pct)}%` }} />
          {markPercent != null ? <span className="ui-meter__mark" style={{ left: `${Math.min(99, Math.max(1, markPercent))}%` }} aria-hidden="true" /> : null}
          {trailing != null ? <span className="ui-meter__trailing">{trailing}</span> : null}
        </div>
      </MeterPrimitive.Root>
    )
  }
  return (
    <MeterPrimitive.Root {...props} value={value} min={minValue} max={maxValue} className={cx('ui-progress', 'ui-meter', `ui-progress--${tone}`, className)}>
      {label != null || showValue ? (
        <div className="ui-progress__head">
          {label != null ? <MeterPrimitive.Label className="ui-progress__label">{label}</MeterPrimitive.Label> : <span />}
          {showValue ? <MeterPrimitive.Value className="ui-progress__value" /> : null}
        </div>
      ) : null}
      <div className="ui-progress__track">
        {projectedPercent != null && projectedPercent > pct ? (
          <div className="ui-progress__projection" data-testid="ui-meter-projection" style={fillScale(projectedPercent)} />
        ) : null}
        <div className="ui-progress__fill" style={fillScale(pct)} />
      </div>
    </MeterPrimitive.Root>
  )
}

export interface MeterRingProps extends Omit<RangeProps, 'label' | 'showValue' | 'tone'> {
  size?: number
  strokeWidth?: number
}

export function MeterRing({ size = 24, strokeWidth = 3, className, value = 0, minValue = 0, maxValue = 100, ...props }: MeterRingProps) {
  const percentage = clampPct(percentOf(value, minValue, maxValue))
  const center = size / 2
  const radius = (size - strokeWidth) / 2
  const circumference = 2 * Math.PI * radius
  return (
    <MeterPrimitive.Root {...props} value={value} min={minValue} max={maxValue} className={cx('ui-meter-ring', className)}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="ui-meter-ring__track" cx={center} cy={center} r={radius} strokeWidth={strokeWidth} fill="none" />
        {percentage > 0 ? (
          <circle
            className="ui-meter-ring__fill"
            cx={center}
            cy={center}
            r={radius}
            strokeWidth={strokeWidth}
            fill="none"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - percentage / 100)}
            transform={`rotate(-90 ${center} ${center})`}
          />
        ) : null}
      </svg>
    </MeterPrimitive.Root>
  )
}

export interface SpinnerProps {
  className?: string
  label?: string
  size?: SpinnerSizeName | number
}

export function Spinner({ className, label, size: sizeProp = 'md' }: SpinnerProps) {
  const size = typeof sizeProp === 'number' ? sizeProp : SPINNER_SIZE[sizeProp]
  return (
    <span
      className={cx('ui-spinner', className)}
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={{ width: size, height: size }}
    />
  )
}
