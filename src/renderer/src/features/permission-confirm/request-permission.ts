import { normalizePermissionMode, type PermissionMode } from '../../../../shared/approval'
import { useStore } from '../../state/store'
import {
  requestPermissionChange,
  setPendingPermissionMode,
  takePendingPermissionMode,
  type PermissionChangeOutcome
} from './permission-change'

function applyPermissionMode(next: PermissionMode): void {
  const { patchSettings, notify } = useStore.getState()
  void patchSettings({ permissionMode: next }).catch((error) => notify('error', String(error)))
}

// 所有能改权限档的入口都走这里：放宽先弹全局确认框，收紧直接生效
export function requestPermissionMode(next: PermissionMode): PermissionChangeOutcome {
  return requestPermissionChange(
    {
      current: () => normalizePermissionMode(useStore.getState().settings?.permissionMode),
      apply: applyPermissionMode,
      ask: setPendingPermissionMode
    },
    next
  )
}

export function confirmPendingPermissionMode(): void {
  const next = takePendingPermissionMode()
  if (next) applyPermissionMode(next)
}

export function cancelPendingPermissionMode(): void {
  setPendingPermissionMode(null)
}
