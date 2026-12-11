import { AlertCircle, CircleDot, Inbox, ListFilter, Loader, MailOpen } from '../../ui/icons'
import { memo, type ReactElement, type ReactNode } from 'react'
import { useT } from '../../i18n'
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem } from '../../ui-coss/menu'
import { useAnchoredPopover } from '../../ui-coss/popover'
import { SidebarHeaderIconButton } from '../../t3/components/sidebar/SidebarThreadHeader'
import type { RowStatus } from '../../t3/adapters/sidebar'
import type { SidebarThreadView } from '../../t3/adapters/sidebar/types'

export type SessionStatusFilter = 'unread' | 'working' | 'attention' | 'failed'

export function matchesStatusFilter(filter: SessionStatusFilter, view: SidebarThreadView, status: RowStatus): boolean {
  if (filter === 'unread') return view.unread
  if (filter === 'working') return status === 'working'
  if (filter === 'attention') return status === 'approval' || status === 'input'
  return status === 'failed'
}

/** 单选值不能是 null，“全部”用这个占位 */
const ALL = 'all'

const OPTIONS: ReadonlyArray<{ value: SessionStatusFilter | null; icon: ReactNode; text: string }> = [
  { value: null, icon: <Inbox size={15} aria-hidden="true" />, text: 'all' },
  { value: 'unread', icon: <MailOpen size={15} aria-hidden="true" />, text: 'unread' },
  { value: 'working', icon: <Loader size={15} aria-hidden="true" />, text: 'working' },
  { value: 'attention', icon: <CircleDot size={15} aria-hidden="true" />, text: 'attention' },
  { value: 'failed', icon: <AlertCircle size={15} aria-hidden="true" />, text: 'failed' }
]

interface Props {
  value: SessionStatusFilter | null
  onChange: (value: SessionStatusFilter | null) => void
}

export const StatusFilter = memo(function StatusFilter({ value, onChange }: Props): ReactElement {
  const t = useT()
  const menu = useAnchoredPopover<HTMLElement>()
  const label = value === null ? t('sidebar.t3.statusFilter.label') : t('sidebar.t3.statusFilter.active', { name: t(`sidebar.t3.statusFilter.${value}`) })
  return (
    <>
      <SidebarHeaderIconButton
        label={label}
        data-active={value !== null ? 'true' : undefined}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        data-testid="v3-status-filter"
        onPress={(event) => {
          menu.anchorRef.current = event.target as HTMLElement
          menu.toggle()
        }}
      >
        <ListFilter />
      </SidebarHeaderIconButton>
      <Menu open={menu.open} onOpenChange={menu.onOpenChange}>
        <MenuPopup anchor={menu.anchorRef} align="start" sideOffset={6} aria-label={t('sidebar.t3.statusFilter.label')} testId="v3-status-filter-panel">
          <MenuRadioGroup
            value={value ?? ALL}
            onValueChange={(next) => onChange(next === ALL ? null : (next as SessionStatusFilter))}
          >
            {OPTIONS.map((option) => (
              <MenuRadioItem
                key={option.text}
                id={option.text}
                value={option.value ?? ALL}
                icon={option.icon}
                data-testid={`v3-status-filter-${option.text}`}
              >
                {t(option.value === null ? 'sidebar.t3.statusFilter.all' : `sidebar.t3.statusFilter.${option.value}`)}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </>
  )
})
