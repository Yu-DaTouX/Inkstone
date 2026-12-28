import { useLayoutEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import type { SessionMessage, SessionReplyStatus } from '../../../../shared/session-message'
import { Button } from '../../ui'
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
  const label = message.kind === 'message' ? tt('messageArrived') : tt(REPLY_LABEL[message.status ?? 'done'])
  return (
    <div className="v3-session-message" data-kind={message.kind} data-status={message.status} data-testid="v3-session-message">
      <div className="v3-session-message-head">
        <button type="button" className="v3-session-message-origin" disabled={!reachable} title={title} onClick={() => openSessionById(message.sessionId)} data-testid="v3-session-message-origin">
          <Icon name="message" size={14} />
          <span className="v3-session-message-name">{title}</span>
        </button>
        <span className="v3-session-message-state">{label}</span>
        {meta}
      </div>
      <div ref={bodyRef} className="v3-session-message-body" data-expanded={expanded ? '' : undefined} data-clipped={clipped && !expanded ? '' : undefined}>
        <UserText text={message.body} />
      </div>
      {clipped || expanded ? (
        <Button variant="ghost" size="sm" className="v3-session-message-more" aria-expanded={expanded} onPress={() => setExpanded((value) => !value)}>{tt(expanded ? 'messageLess' : 'messageMore')}</Button>
      ) : null}
    </div>
  )
}
