import { Shield, ShieldCheckIcon, ShieldOffIcon, type LucideIcon } from '../../../ui/icons'
import { PERMISSION_MODES, type PermissionMode } from '../../../../../shared/approval'

export const runtimeModeIcons: Record<PermissionMode, LucideIcon> = {
  danger: ShieldCheckIcon,
  all: Shield,
  open: ShieldOffIcon
}

export const runtimeModeOrder: readonly PermissionMode[] = PERMISSION_MODES
