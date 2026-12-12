import { Children, isValidElement, useState, type CSSProperties, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { Tabs as CossTabs, TabsList as CossTabsList, TabsPanel as CossTabsPanel, TabsTab as CossTabsTab, tabsCompactListClassName, tabsCompactRootClassName, tabsCompactTabClassName } from '../ui-coss/tabs'
import { X } from './icons'
import { useOptionalT } from '../i18n'
import { cx } from './cx'
import { CLOSE_ICON_SIZE } from './sizes'

export type TabKey = string

type DataAttrs = { [key: `data-${string}`]: string | undefined }

export interface TabsProps extends DataAttrs {
  selectedKey?: TabKey
  defaultSelectedKey?: TabKey
  onSelectionChange?: (key: TabKey) => void
  orientation?: 'horizontal' | 'vertical'
  className?: string
  style?: CSSProperties
  id?: string
  children?: ReactNode
}

export interface TabListProps extends DataAttrs {
  'aria-label'?: string
  'aria-labelledby'?: string
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

export interface TabProps extends DataAttrs {
  id: TabKey
  isDisabled?: boolean
  onClose?: () => void
  closeLabel?: string
  className?: string
  style?: CSSProperties
  title?: string
  children?: ReactNode
}

export interface TabPanelProps extends DataAttrs {
  id: TabKey
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

// 没给初始选中项时选第一个可用标签（和原来的行为一致）。
function firstTabKey(children: ReactNode): TabKey | undefined {
  let found: TabKey | undefined
  const walk = (nodes: ReactNode): void => {
    Children.forEach(nodes, (node) => {
      if (found !== undefined || !isValidElement<{ id?: unknown; isDisabled?: boolean; children?: ReactNode }>(node)) return
      if (node.type === Tab) {
        if (!node.props.isDisabled && typeof node.props.id === 'string') found = node.props.id
        return
      }
      walk(node.props.children)
    })
  }
  walk(children)
  return found
}

// 标签页：coss Tabs（下划线样式）+ Base UI 语义，方向键切换并立即选中。
export function Tabs({ selectedKey, defaultSelectedKey, onSelectionChange, orientation = 'horizontal', className, children, ...rest }: TabsProps): ReactElement {
  const [initial] = useState(() => defaultSelectedKey ?? firstTabKey(children) ?? null)
  const controlled = selectedKey !== undefined
  return (
    <CossTabs
      {...rest}
      orientation={orientation}
      className={cx('ui-tabs', tabsCompactRootClassName, className)}
      {...(controlled ? { value: selectedKey } : { defaultValue: initial })}
      onValueChange={(next) => {
        if (typeof next === 'string' && next !== selectedKey) onSelectionChange?.(next)
      }}
    >
      {children}
    </CossTabs>
  )
}

export function TabList({ className, children, ...rest }: TabListProps): ReactElement {
  return (
    <CossTabsList {...rest} variant="underline" activateOnFocus className={cx('ui-tablist', tabsCompactListClassName, className)}>
      {children}
    </CossTabsList>
  )
}

export function Tab({ id, isDisabled, onClose, closeLabel, className, children, ...rest }: TabProps): ReactElement {
  const t = useOptionalT()
  const onKeyDown = onClose
    ? (event: KeyboardEvent<HTMLElement>) => {
        if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault()
          onClose()
        }
      }
    : undefined
  return (
    <CossTabsTab
      {...rest}
      value={id}
      disabled={isDisabled}
      nativeButton={false}
      render={<div />}
      onKeyDown={onKeyDown}
      className={cx('ui-tab', tabsCompactTabClassName, className)}
    >
      <span className="ui-tab__label">{children}</span>
      {onClose ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={closeLabel ?? t('ui.close')}
          className="ui-tab__close"
          onPointerDown={(event) => {
            event.stopPropagation()
            event.preventDefault()
          }}
          onClick={(event) => {
            event.stopPropagation()
            onClose()
          }}
        >
          <X size={CLOSE_ICON_SIZE.micro} aria-hidden="true" />
        </button>
      ) : null}
    </CossTabsTab>
  )
}

export function TabPanels({ children }: { children?: ReactNode }): ReactElement {
  return <>{children}</>
}

export function TabPanel({ id, className, children, ...rest }: TabPanelProps): ReactElement {
  return (
    <CossTabsPanel {...rest} value={id} className={cx('ui-tabpanel', className)}>
      {children}
    </CossTabsPanel>
  )
}
