import { forwardRef, useCallback, type ReactNode } from 'react'
import {
  Button as RACButton,
  composeRenderProps,
  type ButtonProps as RACButtonProps,
  type TooltipProps as RACTooltipProps
} from 'react-aria-components'
import { cx } from './cx'
import { Tooltip, TooltipHint, TooltipTrigger } from './Tooltip'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'plain' | 'danger' | 'glass'
export type ButtonSize = 'micro' | 'xs' | 'sm' | 'md'

export interface ButtonProps extends RACButtonProps {
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: ReactNode
  trailingIcon?: ReactNode
  block?: boolean
  round?: boolean
  flush?: boolean
  justify?: 'center' | 'start'
  title?: string
  tooltip?: ReactNode
  tooltipShortcut?: ReactNode
  tooltipPlacement?: RACTooltipProps['placement']
  /** 悬停多久后出现提示（毫秒），默认与其他提示一致 */
  tooltipDelay?: number
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    icon,
    trailingIcon,
    block,
    round,
    flush,
    justify = 'center',
    title,
    tooltip,
    tooltipShortcut,
    tooltipPlacement,
    tooltipDelay,
    className,
    children,
    ...props
  },
  ref
) {
  const nativeTitle = title ?? (props.isDisabled && typeof tooltip === 'string' ? tooltip : '')
  const attachRef = useCallback(
    (node: HTMLButtonElement | null) => {
      if (typeof ref === 'function') ref(node)
      else if (ref) (ref as { current: HTMLButtonElement | null }).current = node
      if (node) node.title = nativeTitle
    },
    [ref, nativeTitle]
  )

  const button = (
    <RACButton
      {...props}
      ref={attachRef}
      className={composeRenderProps(className, (cn) =>
        cx(
          'ui-btn',
          `ui-btn--${variant}`,
          size !== 'md' && `ui-btn--${size}`,
          block && 'ui-btn--block',
          round && 'ui-btn--round',
          flush && 'ui-btn--flush',
          justify === 'start' && 'ui-btn--start',
          cn
        )
      )}
    >
      {composeRenderProps(children, (kids) => (
        <>
          {icon != null ? (
            <span className="ui-btn__icon" aria-hidden="true">
              {icon}
            </span>
          ) : null}
          {kids != null ? <span className="ui-btn__label">{kids}</span> : null}
          {trailingIcon != null ? (
            <span className="ui-btn__icon" aria-hidden="true">
              {trailingIcon}
            </span>
          ) : null}
        </>
      ))}
    </RACButton>
  )
  if (tooltip == null || tooltip === false) return button
  return (
    <TooltipTrigger delay={tooltipDelay}>
      {button}
      <Tooltip placement={tooltipPlacement}>
        <TooltipHint label={tooltip} shortcut={tooltipShortcut} />
      </Tooltip>
    </TooltipTrigger>
  )
})

export const BareButton = forwardRef<HTMLButtonElement, RACButtonProps>(function BareButton({ className, ...props }, ref) {
  return <RACButton {...props} ref={ref} className={composeRenderProps(className, (cn) => cx('ui-bare-btn', cn))} />
})
