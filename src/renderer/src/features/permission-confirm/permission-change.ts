import type { PermissionMode } from '../../../../shared/approval'

// 放宽权限（切到「全部直接执行」）必须先确认；收紧随时直接生效
export function permissionChangeNeedsConfirm(current: PermissionMode, next: PermissionMode): boolean {
  return next === 'all' && current !== 'all'
}

export type PermissionChangeOutcome = 'unchanged' | 'confirm' | 'applied'

export interface PermissionChangePorts {
  current(): PermissionMode
  apply(next: PermissionMode): void
  ask(next: PermissionMode): void
}

export function requestPermissionChange(ports: PermissionChangePorts, next: PermissionMode): PermissionChangeOutcome {
  const current = ports.current()
  if (next === current) return 'unchanged'
  if (permissionChangeNeedsConfirm(current, next)) {
    ports.ask(next)
    return 'confirm'
  }
  ports.apply(next)
  return 'applied'
}

let pending: PermissionMode | null = null
const listeners = new Set<() => void>()

export function pendingPermissionMode(): PermissionMode | null {
  return pending
}

export function setPendingPermissionMode(next: PermissionMode | null): void {
  if (pending === next) return
  pending = next
  for (const listener of listeners) listener()
}

export function subscribePermissionConfirm(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// 确认时只认此刻仍在等的档位，避免旧对话框把别的请求放行
export function takePendingPermissionMode(): PermissionMode | null {
  const next = pending
  setPendingPermissionMode(null)
  return next
}
