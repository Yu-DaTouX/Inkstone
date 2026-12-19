import type { LucideIcon } from '../../ui/icons'
import {
  DEFAULT_PERMISSION_MODE,
  normalizePermissionMode,
  type PermissionMode
} from '../../../../shared/approval'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import { requestPermissionMode } from '../../features/permission-confirm'
import { runtimeModeIcons, runtimeModeOrder } from '../components/chat/runtimeModeConfig'

export type RuntimeModeOption = {
  mode: PermissionMode
  label: string
  description: string
  icon: LucideIcon
}

export function usePermissionAdapter(): {
  mode: PermissionMode
  matchesDefault: boolean
  options: readonly RuntimeModeOption[]
  requestMode: (mode: PermissionMode) => void
} {
  const t = useT()
  const stored = useStore((s) => s.settings?.permissionMode)
  const mode = normalizePermissionMode(stored)

  const options: RuntimeModeOption[] = runtimeModeOrder.map((entry) => ({
    mode: entry,
    label: t(`permission.label.${entry}` as 'permission.label.danger'),
    description: t(`permission.hint.${entry}` as 'permission.hint.danger'),
    icon: runtimeModeIcons[entry]
  }))

  return {
    mode,
    matchesDefault: mode === DEFAULT_PERMISSION_MODE,
    options,
    requestMode: requestPermissionMode
  }
}
