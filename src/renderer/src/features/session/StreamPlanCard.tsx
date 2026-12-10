import { useMemo, type JSX } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { SessionTodo, SessionTodoSnapshot } from '../../../../shared/ipc'
import { useI18n } from '../../i18n'
import { useStore, type Store } from '../../state/store'
import { Check, CircleAlert, CircleDashed } from '../../ui/icons'
import { Spinner } from '../../ui'
import { buildTodoTileModel, hasTodoTileContent, type TodoRowKind } from '../todos/todo-tile-model'
import { todoTileText } from '../todos/TodoTileView'
import { planCardVisible } from '../composer/plan-card-state'
import './stream-plan-card.css'

const NO_TODOS: SessionTodo[] = []
const NO_HISTORY: SessionTodoSnapshot[] = []

interface PlanSource {
  todos: SessionTodo[]
  latestRound: number | null
  userMessages: number
  running: boolean
}

function planSource(s: Store, sessionId: string | null): PlanSource {
  const active = !sessionId || s.session?.sessionId === sessionId
  const runtime = active ? null : s.sessionRuntimes[sessionId]
  const todos = active ? s.todos : runtime?.todos ?? NO_TODOS
  const history = active ? s.todoHistory : runtime?.todoHistory ?? NO_HISTORY
  const session = active ? s.session : runtime?.session ?? null
  const messages = active ? s.messages : runtime?.messages ?? []
  const latestRound = history.length ? history[history.length - 1].round : null
  return {
    todos,
    latestRound,
    userMessages: latestRound === null ? 0 : messages.reduce((n, m) => n + (m.role === 'user' ? 1 : 0), 0),
    running: session?.isAgentRunning === true || session?.isStreaming === true
  }
}

function RowMark({ kind }: { kind: TodoRowKind }): JSX.Element {
  if (kind === 'done') return <span className="v3-stream-plan-done"><Check size={10} aria-hidden /></span>
  if (kind === 'running') return <Spinner size={13} className="v3-stream-plan-spin" />
  if (kind === 'blocked') return <CircleAlert size={14} aria-hidden />
  return <CircleDashed size={14} aria-hidden />
}

export function StreamPlanCard({ sessionId }: { sessionId: string | null }): JSX.Element | null {
  const { lang } = useI18n()
  const enabled = useStore((s) => s.settings?.streamPlanCard !== false)
  const { todos, latestRound, userMessages, running } = useStore(useShallow((s) => planSource(s, sessionId)))
  const model = useMemo(() => buildTodoTileModel(todos, running), [todos, running])
  const rowText = useMemo(() => todoTileText(lang), [lang])
  if (!enabled) return null
  const stale = latestRound !== null && userMessages > latestRound
  if (!planCardVisible({ hasTodos: hasTodoTileContent(todos), total: model.total, done: model.done, stale, dismissed: false })) return null
  return (
    <ul className="v3-stream-plan" data-testid="v3-stream-plan">
      {model.rows.map((row) => (
        <li key={row.index} className="v3-stream-plan-row" data-kind={row.kind} data-testid="v3-todo-row" title={row.text}>
          <span className="v3-stream-plan-mark" role="img" aria-label={rowText[row.kind]}>
            <RowMark kind={row.kind} />
          </span>
          <span className="v3-stream-plan-text">{row.text}</span>
        </li>
      ))}
    </ul>
  )
}
