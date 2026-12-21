import { createContext, forwardRef, useContext, useImperativeHandle, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react'
import { CollapsiblePrimitive } from '../ui-coss/collapsible'
import { ChevronRight } from './icons'
import { cx } from './cx'
import { CHEVRON_ICON_SIZE } from './sizes'
import { revealCollapsedHeader } from './disclosure-scroll'
import { usePresence } from './motion-hooks'

// 折叠面板：底层是 coss / Base UI Collapsible，对外仍是原来的 isExpanded / onExpandedChange 接口。

const ExpandedContext = createContext(false)

export interface CollapsibleProps {
  isExpanded?: boolean
  defaultExpanded?: boolean
  onExpandedChange?: (expanded: boolean) => void
  isDisabled?: boolean
  id?: string
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

export const Collapsible = forwardRef<HTMLDivElement, CollapsibleProps>(function Collapsible(
  { className, isExpanded, defaultExpanded = false, onExpandedChange, isDisabled, children, ...props },
  ref
) {
  const root = useRef<HTMLDivElement>(null)
  useImperativeHandle(ref, () => root.current!)
  const [own, setOwn] = useState(defaultExpanded)
  const expanded = isExpanded ?? own
  const change = (next: boolean): void => {
    if (!next) revealCollapsedHeader(root.current?.querySelector<HTMLElement>('.ui-collapsible__trigger, .ws-cap') ?? null)
    if (isExpanded === undefined) setOwn(next)
    onExpandedChange?.(next)
  }
  return (
    <CollapsiblePrimitive.Root
      {...props}
      ref={root}
      open={expanded}
      onOpenChange={change}
      disabled={isDisabled}
      className={cx('ui-collapsible', className)}
      data-expanded={expanded || undefined}
    >
      <ExpandedContext.Provider value={expanded}>{children}</ExpandedContext.Provider>
    </CollapsiblePrimitive.Root>
  )
})

export interface CollapsiblePanelProps {
  animated?: boolean
  id?: string
  className?: string
  style?: CSSProperties
  role?: string
  'aria-label'?: string
  children?: ReactNode
}

export const CollapsiblePanel = forwardRef<HTMLDivElement, CollapsiblePanelProps>(function CollapsiblePanel(
  { className, animated, children, role = 'group', ...props },
  ref
) {
  // 调用方常在收起时把内容换成 null；收起过渡期间留住上一份内容，高度才从展开的样子收回去
  const expanded = useContext(ExpandedContext)
  const presence = usePresence(expanded, { animate: !!animated, exit: '2' })
  const kept = useRef<ReactNode>(children)
  if (expanded) kept.current = children
  const content = !expanded && presence.closing ? kept.current : children
  return (
    <CollapsiblePrimitive.Panel
      {...props}
      ref={ref}
      role={role}
      hiddenUntilFound
      data-animated={animated ? 'true' : undefined}
      className={cx('ui-collapsible__panel', className)}
    >
      {content}
    </CollapsiblePrimitive.Panel>
  )
})

export interface CollapsibleChevronProps {
  expanded?: boolean
  className?: string
}

export function CollapsibleChevron({ expanded, className }: CollapsibleChevronProps) {
  return (
    <span
      className={cx('ui-chevron', className)}
      data-expanded={expanded === undefined ? undefined : expanded ? 'true' : 'false'}
      aria-hidden="true"
    >
      <ChevronRight size={CHEVRON_ICON_SIZE} />
    </span>
  )
}

export interface CollapsibleHeaderProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className'> {
  children: ReactNode
  className?: string
  icon?: ReactNode
  accessory?: ReactNode
  actions?: ReactNode
  tone?: 'muted' | 'emphasized'
  chevron?: 'start' | 'end' | 'none'
  rule?: boolean
  rowHover?: boolean
  size?: 'md' | 'compact'
}

export function CollapsibleHeader({
  children,
  icon,
  accessory,
  actions,
  tone = 'muted',
  chevron = 'start',
  rule = false,
  rowHover = false,
  size = 'md',
  className,
  ...props
}: CollapsibleHeaderProps) {
  return (
    <div className={cx('ui-collapsible__head', className)} data-tone={tone} data-size={size === 'compact' ? 'compact' : undefined} data-row-hover={rowHover ? '' : undefined}>
      <CollapsiblePrimitive.Trigger {...props} className="ui-collapsible__trigger">
        {chevron === 'start' ? <CollapsibleChevron className="ui-collapsible__chevron" /> : null}
        {icon != null ? (
          <span className="ui-collapsible__icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <span className="ui-collapsible__label">{children}</span>
        {rule ? <span className="ui-collapsible__rule" aria-hidden="true" /> : null}
        {accessory != null ? <span className="ui-collapsible__accessory">{accessory}</span> : null}
        {chevron === 'end' ? <CollapsibleChevron className="ui-collapsible__chevron" /> : null}
      </CollapsiblePrimitive.Trigger>
      {actions != null ? <span className="ui-collapsible__actions">{actions}</span> : null}
    </div>
  )
}
