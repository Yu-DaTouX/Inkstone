import type { SessionTimers } from './session-timers'

// 归档、删除会话的代码也会在没有桌面调度器的辅助进程中运行。
export let sessionTimers: SessionTimers | undefined

export function bindSessionTimers(service: SessionTimers): void {
  sessionTimers = service
}
