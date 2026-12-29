import { useLayoutEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import type { SessionMessage, SessionReplyStatus } from '../../../../shared/session-message'
import { useStore } from '../../state/store'
import { Icon } from './Icon'
import { openSessionById, sessionPathOf } from './open-session'
import { useSessionText, type SessionTextKey } from './text'
import { UserText } from './UserText'
import './session-message.css'

const REPLY_LABEL: Record<SessionReplyStatus, SessionTextKey> = {
  done: 'messageReplied',
  stopped: 'messageReplyStopped',
  error: 'messageReplyFailed',
  interrupted: 'messageReplyInterrupted',
  unconfirmed: 'messageReplyUnconfirmed'
}

/** 外部 Agent 经 MCP 发来的消息，气泡上方标明是谁；名字由对方自报 */
export function AgentOrigin({ agent }: { agent: string }): JSX.Element {
  const [before, after] = useSessionText()('messageFromAgent').split('{title}')
  return (
    <div className="v3-session-message-head">
      <span className="v3-session-message-origin" title={agent} data-testid="v3-agent-origin">
        <Icon name="message" size={12} />
        <span>{before}</span>
        <span className="v3-session-message-name">{agent}</span>
        <span>{after}</span>
      </span>
    </div>
  )
}

export function SessionMessageBlock({ message, meta }: { message: SessionMessage; meta: ReactNode }): JSX.Element {
  const tt = useSessionText()
  const reachable = useStore((state) => !!sessionPathOf(state, message.sessionId))
  // 改过名的会话显示现在的名字，点进去才对得上
  const title = useStore((state) => state.manualTitles[message.sessionId] || state.titles[message.sessionId] || message.title)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body || expanded) return undefined
    const measure = (): void => setClipped(body.scrollHeight > body.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    return () => observer.disconnect()
  }, [expanded, message.body])
  const [before, after] = (message.kind === 'message' ? tt('messageArrived') : tt(REPLY_LABEL[message.status ?? 'done'])).split('{title}')
  return (
    <div className="v3-session-message" data-kind={message.kind} data-status={message.status} data-testid="v3-session-message">
      <div className="v3-session-message-head">
        {meta}
        <button type="button" className="v3-session-message-origin" disabled={!reachable} title={title} onClick={() => openSessionById(message.sessionId)} data-testid="v3-session-message-origin">
          <Icon name="message" size={12} />
          <span>{before}</span>
          <span className="v3-session-message-name">{title}</span>
          <span>{after}</span>
        </button>
      </div>
      <div className="v3-bubble v3-session-message-bubble">
        <div ref={bodyRef} className="v3-session-message-body" data-expanded={expanded ? '' : undefined} data-clipped={clipped && !expanded ? '' : undefined}>
          <UserText text={message.body} />
        </div>
        {clipped || expanded ? (
          <button type="button" className="v3-session-message-more" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
            {tt(expanded ? 'messageLess' : 'messageMore')}
            <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={14} />
          </button>
        ) : null}
      </div>
    </div>
  )
}
