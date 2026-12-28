import { isSubagentNotice } from './subagent-notice'
import { parseHostTextNotice, type HostTextNotice } from './host-notice-text'
import { isSessionMessage, parseSessionMessage, type SessionMessage } from './session-message'

export type HostNotice = HostTextNotice | { kind: 'subagent' } | { kind: 'session-message'; message: SessionMessage }

export function parseHostNotice(text: string | undefined): HostNotice | null {
  const notice = parseHostTextNotice(text)
  if (notice) return notice
  const body = (text ?? '').trim()
  const message = parseSessionMessage(body)
  if (message) return { kind: 'session-message', message }
  if (isSessionMessage(body)) return { kind: 'generic', title: '会话消息' }
  return body && isSubagentNotice(body) ? { kind: 'subagent' } : null
}
