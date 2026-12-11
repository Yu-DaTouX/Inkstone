import { Fragment } from 'react'
import { Menu, MenuItem, MenuPopup, MenuSeparator } from '../../../ui-coss/menu'

export interface TabContextMenuItem {
  id: string
  label: string
  shortcut?: string
  disabled?: boolean
  disabledReason?: string
  separatorBefore?: boolean
  danger?: boolean
  onSelect: () => void
}

export interface TabContextMenuProps {
  anchor: HTMLElement | null
  open: boolean
  label: string
  items: readonly TabContextMenuItem[]
  onOpenChange: (open: boolean) => void
}

export function TabContextMenu(props: TabContextMenuProps) {
  if (!props.anchor) return null
  return (
    <Menu open={props.open} onOpenChange={props.onOpenChange}>
      <MenuPopup anchor={props.anchor} align="start" aria-label={props.label}>
        {props.items.map((item) => (
          <Fragment key={item.id}>
            {item.separatorBefore ? <MenuSeparator /> : null}
            <MenuItem
              id={item.id}
              tone={item.danger ? 'danger' : 'default'}
              disabled={item.disabled}
              disabledReason={item.disabledReason}
              shortcut={item.shortcut}
              aria-keyshortcuts={item.shortcut}
              onClick={item.onSelect}
            >
              {item.label}
            </MenuItem>
          </Fragment>
        ))}
      </MenuPopup>
    </Menu>
  )
}
