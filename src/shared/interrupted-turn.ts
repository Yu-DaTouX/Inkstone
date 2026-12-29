import type { UIMessage } from './ui-message'

/** 最后一轮是否被意外打断（断电、崩溃、应用退出）；用户自己停止的不算 */
export function endsInterrupted(messages: readonly Pick<UIMessage, 'role' | 'turnTiming'>[]): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const { role, turnTiming } = messages[i]
    if (role === 'user') return false
    if (turnTiming) return turnTiming.terminalReason === 'interrupted'
  }
  return false
}
