import type { UIMessage } from '../../../shared/ipc'
import type { ComposerSubmitIdentity } from './composer-recovery'

export interface SubmittingMessage {
  identity: ComposerSubmitIdentity
  message: UIMessage & { timestamp: number }
  previousIds: string[]
  /** 主进程已收下、正式消息还在路上 */
  accepted?: boolean
}

export const SUBMISSION_HANDOFF_MS = 1000

/** 只有会马上开始新一轮的普通消息才会换来一条正式用户消息；排队和斜杠命令不会。 */
export function awaitsUserMessage(text: string, mode: 'steer' | 'followUp' | undefined, running: boolean): boolean {
  return !mode && !running && !text.trimStart().startsWith('/')
}

export function withSubmittingMessages(messages: UIMessage[], submissions: SubmittingMessage[]): UIMessage[] {
  const pending = submissions.filter((item) => !messages.some((message) =>
    message.role === 'user' && (item.accepted || message.text === item.message.text) && !item.previousIds.includes(message.id)
  ))
  return pending.length ? [...messages, ...pending.map((item) => item.message)] : messages
}
