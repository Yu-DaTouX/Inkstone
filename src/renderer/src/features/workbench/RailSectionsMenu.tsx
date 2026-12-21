import { useMemo, useRef, type ReactElement, type RefObject } from 'react'
import { RotateCcw } from '../../ui/icons'
import { Menu, MenuCheckboxItem, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator } from '../../ui-coss/menu'
import {
  canHideRailSection,
  isRailSectionHidden,
  railSectionsAreDefault,
  resolveRailOrder,
  RAIL_SECTION_IDS,
  useRailSections,
  type RailSectionId
} from './rail-sections'
import type { RailText } from './rail-text'

const HIDEABLE = RAIL_SECTION_IDS.filter(canHideRailSection)

export interface RailSectionsMenuProps {
  anchor: RefObject<HTMLElement | null>
  open: boolean
  onOpenChange: (open: boolean) => void
  text: RailText
  empty?: ReadonlySet<RailSectionId>
}

export function RailSectionsMenu({ anchor, open, onOpenChange, text, empty }: RailSectionsMenuProps): ReactElement {
  const hidden = useRailSections((s) => s.hidden)
  const order = useRailSections((s) => s.order)
  const setHidden = useRailSections((s) => s.setHidden)
  const reset = useRailSections((s) => s.reset)
  const shown = HIDEABLE.filter((id) => !isRailSectionHidden({ hidden }, id))
  const atDefault = railSectionsAreDefault({ order, hidden })
  const listed = resolveRailOrder(order).filter((id) => HIDEABLE.includes(id))
  // 在菜单里隐藏触发它的分区会卸载锚点标题；锚点断开后停在最后一次的位置，不让菜单跳到左上角
  const lastRect = useRef<DOMRect | null>(null)
  const pinned = useMemo(
    () => ({
      getBoundingClientRect: (): DOMRect => {
        const el = anchor.current
        if (el?.isConnected) lastRect.current = el.getBoundingClientRect()
        return lastRect.current ?? new DOMRect()
      },
      get contextElement(): Element | undefined {
        const el = anchor.current
        return el?.isConnected ? el : undefined
      }
    }),
    [anchor]
  )

  // 勾选显示/隐藏时菜单不收起，方便连着改几项
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuPopup anchor={pinned} align="start" aria-label={text.sectionsMenu} testId="wb-rail-menu">
        <MenuGroup>
          <MenuGroupLabel>{text.show}</MenuGroupLabel>
          {listed.map((id) => {
            const visible = shown.includes(id)
            return (
              <MenuCheckboxItem
                key={id}
                id={id}
                checked={visible}
                closeOnClick={false}
                onCheckedChange={(next) => setHidden(id, !next)}
                trailingValue={visible && empty?.has(id) ? text.sectionEmpty : undefined}
                data-testid={`wb-rail-menu-${id}`}
              >
                {text.sections[id]}
              </MenuCheckboxItem>
            )
          })}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem id="reset" icon={<RotateCcw size={14} />} disabled={atDefault} onClick={reset} data-testid="wb-rail-menu-reset">
          {text.reset}
        </MenuItem>
      </MenuPopup>
    </Menu>
  )
}
