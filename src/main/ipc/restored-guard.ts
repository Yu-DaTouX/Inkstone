import type { IpcChannel } from '../../shared/ipc-channels'
import { isRestoredReadonly, restoredReadonlyMessage } from '../restored-readonly'
import type { IpcRegistrar } from './registrar'

export interface RestoredReadonlyPolicy {
  readonly readOnly: ReadonlySet<IpcChannel>
  readonly allow?: (channel: IpcChannel, args: readonly unknown[]) => boolean
  readonly onBlocked?: (channel: IpcChannel, error: string, args: readonly unknown[]) => unknown
}

// 统一只读恢复拦截：未在白名单的通道默认按写处理，按原返回契约拒绝
export function withRestoredReadonlyGuard(ipc: IpcRegistrar, policy: RestoredReadonlyPolicy): IpcRegistrar {
  const allow = (channel: IpcChannel, args: readonly unknown[]): boolean =>
    !isRestoredReadonly() || policy.readOnly.has(channel) || (policy.allow?.(channel, args) ?? false)
  const blocked = (channel: IpcChannel, args: readonly unknown[]): unknown => {
    const error = restoredReadonlyMessage()
    return policy.onBlocked ? policy.onBlocked(channel, error, args) : { ok: false, error }
  }
  return {
    handle(channel, fn) {
      const call = fn as (...args: unknown[]) => unknown
      ipc.handle(channel, ((...args: unknown[]) => (
        allow(channel, args) ? call(...args) : blocked(channel, args)
      )) as never)
    },
    rawHandle(channel, fn) {
      const call = fn as (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
      ipc.rawHandle(channel, ((event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => (
        allow(channel, args) ? call(event, ...args) : blocked(channel, args)
      )) as never)
    }
  }
}
