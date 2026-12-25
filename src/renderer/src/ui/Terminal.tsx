import type { HTMLAttributes } from 'react'
import { cx } from './cx'
import { pixelGrid, type PixelVariant } from '../../../shared/pixel-animations'
import { installPixelSnap } from '../../../shared/pixel-snap'

const SPINNER_FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'

export interface TermSpinnerProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  label?: string
  variant?: PixelVariant
}

export function TermSpinner({ label, className, variant, ...rest }: TermSpinnerProps) {
  if (variant) installPixelSnap()
  return (
    <span {...rest} role={label ? 'status' : undefined} aria-label={label} aria-hidden={label ? undefined : true} className={cx('ui-term-spinner', className)} data-variant={variant} data-grid={variant ? pixelGrid(variant).size : undefined}>
      {variant ? (
        pixelGrid(variant).cells.map((cell, index) => (
          <span key={index} className="ui-term-spinner__pixel" data-px={cell.state} style={cell.animation ? { animation: cell.animation } : undefined} />
        ))
      ) : (
        <span className="ui-term-spinner__strip">
          {[...SPINNER_FRAMES].map((frame, index) => <span key={index}>{frame}</span>)}
        </span>
      )}
    </span>
  )
}
