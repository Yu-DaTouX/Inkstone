import { ShieldCheckIcon, ShieldOffIcon, type LucideIcon } from '../../../ui/icons'
import type { PermissionMode } from '../../../../../shared/approval'

export const runtimeModeIcons: Record<PermissionMode, LucideIcon> = {
  danger: ShieldCheckIcon,
  all: ShieldOffIcon
}

export const runtimeModeOrder: readonly PermissionMode[] = ['danger', 'all']
