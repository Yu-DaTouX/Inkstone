import { useEffect, useRef, type JSX } from 'react'
import { Menu, MenuItem, MenuPopup } from '../../ui-coss/menu'
import { closeMessageMenu, registerMessageMenuHost, useMessageMenu } from './message-menu'

export function MessageMenuHost(): JSX.Element {
  const request = useMessageMenu()
  const anchor = useRef<HTMLSpanElement>(null)
  useEffect(() => registerMessageMenuHost(), [])
  return (
    <>
      <span
        ref={anchor}
        className="v3-msgmenu-anchor"
        aria-hidden
        style={request ? { left: request.x, top: request.y } : undefined}
      />
      {request ? (
        <Menu open onOpenChange={(open) => { if (!open) closeMessageMenu() }}>
          <MenuPopup anchor={anchor} align="start" sideOffset={2} aria-label={request.label} testId="v3-message-menu">
            {request.items.map((item) => (
              <MenuItem
                key={item.id}
                id={item.id}
                onClick={() => {
                  closeMessageMenu()
                  item.run()
                }}
              >
                {item.label}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
    </>
  )
}
