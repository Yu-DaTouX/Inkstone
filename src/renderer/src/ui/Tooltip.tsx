// 提示气泡：底层换成 coss（Base UI）提示气泡，保留原来的写法——
// <TooltipTrigger>{触发元素}<Tooltip>内容</Tooltip></TooltipTrigger>
// 触发元素可以直接是按钮，也可以像以前一样用 Focusable 包一层（这里会拆掉那层）。
import {
  Children,
  cloneElement,
  createContext,
  forwardRef,
  isValidElement,
  useCallback,
  useContext,
  useId,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject
} from 'react'
import { Focusable, type TooltipProps as RACTooltipProps } from 'react-aria-components'
import { Tooltip as TooltipRoot, TooltipPopup, TooltipTrigger as TooltipTriggerPart } from '../ui-coss/tooltip'
import { cx } from './cx'

// 规范：鼠标首次 500–600ms；键盘聚焦由底座 useFocus 即时打开，不受此值影响
export const TOOLTIP_OPEN_DELAY_MS = 500
export const TOOLTIP_CLOSE_DELAY_MS = 200

/** 与以前一致的位置写法：'top'、'top start'、'right top'、'left' 等 */
export type TooltipPlacement = NonNullable<RACTooltipProps['placement']>

export interface TooltipTriggerComponentProps {
  children: ReactNode
  /** 悬停多久后出现（毫秒） */
  delay?: number
  /** 移开多久后消失（毫秒） */
  closeDelay?: number
  isDisabled?: boolean
  isOpen?: boolean
  defaultOpen?: boolean
  onOpenChange?: (isOpen: boolean) => void
  /** 旧接口：只在悬停时出现。受控用法由 isOpen 决定，这里不再单独处理 */
  trigger?: 'hover' | 'focus'
}

const TooltipIdContext = createContext<string | undefined>(undefined)

function isTooltipElement(node: ReactNode): boolean {
  return isValidElement(node) && node.type === Tooltip
}

/** 以前的触发元素常用 Focusable 包一层，这里取出里面真正的元素 */
function unwrapTrigger(node: ReactElement): ReactElement {
  if (node.type !== Focusable) return node
  const inner = (node.props as { children?: ReactNode }).children
  return isValidElement(inner) ? inner : node
}

export function TooltipTrigger({
  children,
  delay = TOOLTIP_OPEN_DELAY_MS,
  closeDelay = TOOLTIP_CLOSE_DELAY_MS,
  isDisabled,
  isOpen,
  defaultOpen,
  onOpenChange
}: TooltipTriggerComponentProps) {
  const tipId = useId()
  const [ownOpen, setOwnOpen] = useState(defaultOpen ?? false)
  const open = isOpen ?? ownOpen
  const changeOpen = useCallback(
    (next: boolean) => {
      setOwnOpen(next)
      onOpenChange?.(next)
    },
    [onOpenChange]
  )
  const items = Children.toArray(children)
  const triggerIndex = items.findIndex((item) => isValidElement(item) && !isTooltipElement(item))
  const rest = items.filter((_, index) => index !== triggerIndex)
  // 气泡内容可能包在别的组件里（如会话行的悬停卡片），触发元素之外的元素都算气泡内容
  const hasTip = rest.some(isValidElement)
  if (triggerIndex < 0) return <>{children}</>
  // 没有气泡内容（例如由别处接管时不渲染 Tooltip）就只留触发元素；受控用法保持挂载，免得触发元素重建
  if (!hasTip && isOpen === undefined) return <>{children}</>
  const triggerEl = unwrapTrigger(items[triggerIndex] as ReactElement) as ReactElement<{ 'aria-describedby'?: string }>
  const describedBy = cx(triggerEl.props['aria-describedby'], hasTip && open && !isDisabled && tipId) || undefined
  return (
    <TooltipRoot open={isOpen} defaultOpen={defaultOpen} onOpenChange={changeOpen} disabled={isDisabled}>
      <TooltipTriggerPart delay={delay} closeDelay={closeDelay} render={cloneElement(triggerEl, { 'aria-describedby': describedBy })} />
      <TooltipIdContext.Provider value={tipId}>{rest}</TooltipIdContext.Provider>
    </TooltipRoot>
  )
}

export interface TooltipProps {
  children?: ReactNode
  placement?: TooltipPlacement
  /** 与触发元素的间距 */
  offset?: number
  /** 沿边对齐方向的偏移 */
  crossOffset?: number
  /** 气泡对齐到另一个元素，而不是触发元素 */
  triggerRef?: RefObject<Element | null>
  className?: string
  'data-testid'?: string
  /** default：一行提示；card：悬停卡片 */
  variant?: 'default' | 'card'
}

type Side = 'top' | 'bottom' | 'left' | 'right' | 'inline-start' | 'inline-end'
type Align = 'start' | 'center' | 'end'

const SIDE: Record<string, Side> = { top: 'top', bottom: 'bottom', left: 'left', right: 'right', start: 'inline-start', end: 'inline-end' }
const ALIGN: Record<string, Align> = { start: 'start', top: 'start', left: 'start', end: 'end', bottom: 'end', right: 'end' }

/** 'right top' → 右侧、顶端对齐 */
export function placementToSide(placement: TooltipPlacement = 'top'): { side: Side; align: Align } {
  const [first, second] = placement.split(' ')
  return { side: SIDE[first] ?? 'top', align: (second && ALIGN[second]) || 'center' }
}

export const Tooltip = forwardRef<HTMLDivElement, TooltipProps>(function Tooltip(
  { children, placement, offset = 6, crossOffset = 0, triggerRef, className, variant = 'default', 'data-testid': testId },
  ref
) {
  const tipId = useContext(TooltipIdContext)
  const { side, align } = placementToSide(placement)
  // 不在 TooltipTrigger 里就没有气泡根节点，直接不渲染，免得整个界面报错
  if (tipId === undefined) return null
  return (
    <TooltipPopup
      ref={ref}
      id={tipId}
      side={side}
      align={align}
      sideOffset={offset}
      alignOffset={crossOffset}
      anchor={triggerRef}
      variant={variant === 'card' ? 'card' : 'hint'}
      className={className}
      testId={testId}
    >
      {children}
    </TooltipPopup>
  )
})

export interface TooltipTextProps {
  tooltip: ReactNode
  tooltipShortcut?: ReactNode
  tooltipDetail?: ReactNode
  tooltipPlacement?: TooltipPlacement
  className?: string
  underline?: boolean
  children: ReactNode
  'data-testid'?: string
}

export function TooltipText({
  tooltip,
  tooltipShortcut,
  tooltipDetail,
  tooltipPlacement,
  className,
  underline,
  children,
  'data-testid': testId
}: TooltipTextProps) {
  return (
    <TooltipTrigger>
      <span tabIndex={0} className={cx('ui-tooltip-text', className)} data-underline={underline ? '' : undefined} data-testid={testId}>
        {children}
      </span>
      <Tooltip placement={tooltipPlacement}>
        <TooltipHint label={tooltip} shortcut={tooltipShortcut} detail={tooltipDetail} />
      </Tooltip>
    </TooltipTrigger>
  )
}

export interface TooltipHintProps {
  label: ReactNode
  shortcut?: ReactNode
  detail?: ReactNode
}

export function TooltipHint({ label, shortcut, detail }: TooltipHintProps) {
  return (
    <span className={cx('ui-tooltip__stack', shortcut == null && detail == null && 'ui-tooltip__line')}>
      <span className="ui-tooltip__line">
        <span className="ui-tooltip__label">{label}</span>
        {shortcut != null ? <span className="ui-tooltip__shortcut">{shortcut}</span> : null}
      </span>
      {detail != null ? <span className="ui-tooltip__detail">{detail}</span> : null}
    </span>
  )
}
