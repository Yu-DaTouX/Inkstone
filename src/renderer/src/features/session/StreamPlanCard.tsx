import { useMemo, type JSX } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { SessionTodo, SessionTodoSnapshot } from '../../../../shared/ipc'
import { useI18n } from '../../i18n'
import { useStore, type Store } from '../../state/store'
import { buildTodoTileModel, hasLiveHelpers, hasTodoTileContent } from '../todos/todo-tile-model'
import { TodoTileRows, todoTileText } from '../todos/TodoTileView'
import { planCardVisible } from '../composer/plan-card-state'
import './stream-plan-card.css'

const NO_TODOS: SessionTodo[] = []
const NO_HISTORY: SessionTodoSnapshot[] = []

interface PlanSource {
  todos: SessionTodo[]
  latestRound: number | null
  scope: string | null
  userMessages: number
  running: boolean
  helped: boolean
}

function planSource(s: Store, sessionId: string | null): PlanSource {
  const active = !sessionId || s.session?.sessionId === sessionId
  const runtime = active ? null : s.sessionRuntimes[sessionId]
  const todos = active ? s.todos : runtime?.todos ?? NO_TODOS
  const history = active ? s.todoHistory : runtime?.todoHistory ?? NO_HISTORY
  const session = active ? s.session : runtime?.session ?? null
  const messages = active ? s.messages : runtime?.messages ?? []
  const latest = history.length ? history[history.length - 1] : null
  const latestRound = latest ? latest.round : null
  return {
    todos,
    latestRound,
    scope: latest?.scope ?? null,
    userMessages: latestRound === null ? 0 : messages.reduce((n, m) => n + (m.role === 'user' ? 1 : 0), 0),
    running: session?.isAgentRunning === true || session?.isStreaming === true,
    helped: hasLiveHelpers(s.subagents, session?.sessionId)
  }
}

export function StreamPlanCard({ sessionId }: { sessionId: string | null }): JSX.Element | null {
  const { lang } = useI18n()
  const enabled = useStore((s) => s.settings?.streamPlanCard !== false)
  const { todos, latestRound, scope, userMessages, running, helped } = useStore(useShallow((s) => planSource(s, sessionId)))
  const model = useMemo(() => buildTodoTileModel(todos, running, helped), [todos, running, helped])
  const rowText = useMemo(() => todoTileText(lang), [lang])
  if (!enabled || !planCardVisible(hasTodoTileContent(todos), latestRound, userMessages)) return null
  return (
    <div className="v3-stream-plan" data-testid="v3-stream-plan">
      <TodoTileRows model={model} text={rowText} live={running} quietRunning heading={scope} />
    </div>
  )
}
