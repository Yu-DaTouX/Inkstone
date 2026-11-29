import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react'
import { Button } from './Button'
import { MiddleTruncate } from './MiddleTruncate'
import { MeterRing } from './Progress'
import { MiniBars } from './Stat'
import { SegmentBar } from './SegmentBar'
import { StatusDot, type StatusDotKind } from './StatusDot'
import { cx } from './cx'
import './Rail.css'

export type RailTone = 'ok' | 'ask' | 'fail'

export type RailGlyph =
  | { kind: 'ring'; percent: number | null; label: string }
  | { kind: 'segments'; done: number; total: number }
  | { kind: 'bars'; values: readonly number[]; pending?: number | null; slots?: number }
  | { kind: 'dot'; status: StatusDotKind }
  | { kind: 'delta'; added: number; removed: number; quiet?: boolean }
  | { kind: 'dirty' }

export interface RailValueProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  glyph?: RailGlyph
  glyphEnd?: boolean
  value?: ReactNode
  unit?: ReactNode
  tone?: RailTone
  error?: boolean
  digits?: number
  joined?: boolean
}

function ringPercent(percent: number | null): number {
  return percent === null || !Number.isFinite(percent) ? 0 : Math.min(100, Math.max(0, Math.round(percent)))
}

function RailGlyphMark({ glyph }: { glyph: RailGlyph }) {
  switch (glyph.kind) {
    case 'ring':
      return (
        <MeterRing
          aria-label={glyph.label}
          className="ui-rail-value__ring"
          size={14}
          strokeWidth={2}
          value={ringPercent(glyph.percent)}
          minValue={0}
          maxValue={100}
        />
      )
    case 'segments': {
      const total = Math.max(0, glyph.total)
      const done = Math.min(total, Math.max(0, glyph.done))
      return (
        <span className="ui-rail-value__track" aria-hidden="true">
          {done > 0 ? (
            <SegmentBar
              aria-label=""
              aria-hidden
              className="ui-rail-value__fill"
              style={{ width: `${total > 0 ? (done / total) * 100 : 0}%` }}
              segments={[{ key: 'done', value: 1, tone: 1 }]}
            />
          ) : null}
        </span>
      )
    }
    case 'bars':
      return <MiniBars className="ui-rail-value__bars" values={glyph.values} pending={glyph.pending} slots={glyph.slots} />
    case 'dot':
      return <StatusDot className="ui-rail-value__dot" kind={glyph.status} />
    case 'dirty':
      return <span className="ui-rail-value__dirty" aria-hidden="true" />
    case 'delta':
      return (
        <span className="ui-rail-value__delta" data-quiet={glyph.quiet ? '' : undefined}>
          {glyph.added > 0 || glyph.removed === 0 ? <span data-sign="add">+{glyph.added}</span> : null}
          {glyph.removed > 0 ? <span data-sign="del">−{glyph.removed}</span> : null}
        </span>
      )
  }
}

export function RailValue({ glyph, glyphEnd, value, unit, tone, error, digits, joined, className, style, ...rest }: RailValueProps) {
  const mark = glyph ? <RailGlyphMark glyph={glyph} /> : null
  const numStyle: CSSProperties | undefined = digits ? { minWidth: `${digits}ch` } : undefined
  return (
    <span
      {...rest}
      className={cx('ui-rail-value', className)}
      data-tone={tone}
      data-error={error ? '1' : undefined}
      data-joined={joined ? '1' : undefined}
      style={style}
    >
      {glyphEnd ? null : mark}
      {value != null ? (
        <span className="ui-rail-value__num" style={numStyle}>
          {value}
        </span>
      ) : null}
      {unit != null ? <span className="ui-rail-value__unit">{unit}</span> : null}
      {glyphEnd ? mark : null}
    </span>
  )
}

export interface RailRowButtonProps {
  ref?: Ref<HTMLButtonElement>
  'aria-haspopup'?: 'menu' | 'dialog' | 'listbox' | boolean
  'aria-expanded'?: boolean
  'aria-label'?: string
  'data-testid'?: string
}

export interface RailRowProps {
  label: string
  hint?: string
  truncate?: 'start' | 'middle'
  title?: string
  noTip?: boolean
  icon?: ReactNode
  dot?: StatusDotKind
  value?: ReactNode
  error?: boolean
  selected?: boolean
  onPress?: () => void
  isDisabled?: boolean
  action?: ReactNode
  actionReveal?: 'always' | 'hover'
  iconOnly?: boolean
  buttonProps?: RailRowButtonProps
  className?: string
  'data-testid'?: string
  children?: ReactNode
}

export function RailRow({
  label,
  hint,
  truncate,
  title,
  noTip,
  icon,
  dot,
  value,
  error,
  selected,
  onPress,
  isDisabled,
  action,
  actionReveal = 'always',
  iconOnly,
  buttonProps,
  className,
  children,
  ...rest
}: RailRowProps) {
  const tip = noTip ? undefined : (title ?? label)
  const body = (
    <>
      <span className="ui-rail-row__lead" aria-hidden="true">
        {dot ? <StatusDot kind={dot} /> : icon}
      </span>
      {iconOnly ? null : (
        <span className="ui-rail-row__label">
          {truncate === 'start' ? <bdi>{label}</bdi> : truncate === 'middle' ? <MiddleTruncate value={label} showTitle={false} /> : label}
          {hint ? <span className="ui-rail-row__hint">{hint}</span> : null}
        </span>
      )}
      {!iconOnly && value != null ? <span className="ui-rail-row__value">{value}</span> : null}
    </>
  )
  const { ref: buttonRef, ...buttonRest } = buttonProps ?? {}
  return (
    <li {...rest} className={cx('ui-rail-row', className)} data-error={error ? '1' : undefined} data-selected={selected ? '1' : undefined} data-truncate={truncate} data-action-reveal={actionReveal === 'hover' ? 'hover' : undefined} data-icon-only={iconOnly ? '1' : undefined} title={tip}>
      {onPress ? (
        <Button
          aria-label={iconOnly ? label : undefined}
          {...buttonRest}
          aria-current={selected ? 'true' : undefined}
          ref={buttonRef}
          variant="ghost"
          size="sm"
          className="ui-rail-row__main"
          title={tip}
          isDisabled={isDisabled}
          onPress={onPress}
        >
          {body}
        </Button>
      ) : (
        <span className="ui-rail-row__main">{body}</span>
      )}
      {!iconOnly && action != null ? <span className="ui-rail-row__action">{action}</span> : null}
      {children}
    </li>
  )
}
