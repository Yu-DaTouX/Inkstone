import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { ChevronDown, ChevronUp, CircleCheck } from '../../ui/icons'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { Meter } from '../../ui'
import { activeTodoRow, anchorTodoIndex, buildTodoTileModel, hasLiveHelpers, hasTodoTileContent } from '../todos/todo-tile-model'
import { TodoTileRows, todoTileText } from '../todos/TodoTileView'
import { ComposerBanner } from '../../t3/components/chat/ComposerBanner'
import { planCardVisible } from './plan-card-state'
import './plan-card.css'

const PLAN_EXPANDED_STORAGE_KEY = 'inkstone.v3.planCard.expanded'

function readExpanded(): boolean {
  try {
    return localStorage.getItem(PLAN_EXPANDED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function writeExpanded(expanded: boolean): void {
  try {
    localStorage.setItem(PLAN_EXPANDED_STORAGE_KEY, expanded ? '1' : '0')
  } catch {
  }
}

function hidesRowsBelow(el: HTMLElement): boolean {
  return el.scrollHeight - el.clientHeight - el.scrollTop > 1
}

export function PlanCard(): ReactElement | null {
  const t = useT()
  const { lang } = useI18n()
  const rowText = useMemo(() => todoTileText(lang), [lang])
  const listId = useId()

  const inStream = useStore((s) => s.settings?.streamPlanCard !== false)
  const todos = useStore((s) => s.todos)
  const latestRound = useStore((s) => s.todoHistory.at(-1)?.round ?? null)
  const agentRunning = useStore((s) => s.session?.isAgentRunning === true || s.session?.isStreaming === true)
  const helped = useStore((s) => hasLiveHelpers(s.subagents, s.session?.sessionId))
  const userMessageCount = useStore((s) => (s.todoHistory.length ? s.messages.reduce((n, m) => n + (m.role === 'user' ? 1 : 0), 0) : 0))

  const model = useMemo(() => buildTodoTileModel(todos, agentRunning, helped), [todos, agentRunning, helped])
  const activeRow = activeTodoRow(model)
  const anchorIndex = anchorTodoIndex(model)

  const visible = !inStream && planCardVisible(hasTodoTileContent(todos), latestRound, userMessageCount)
  const [expanded, setExpanded] = useState(readExpanded)
  const [overflowing, setOverflowing] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const anchorRowRef = useRef<HTMLLIElement | null>(null)
  const markAnchorRow = useCallback((el: HTMLLIElement | null) => {
    anchorRowRef.current = el
  }, [])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const row = anchorRowRef.current
    if (row) el.scrollTop = Math.max(0, row.offsetTop - row.offsetHeight)
    setOverflowing(hidesRowsBelow(el))
  }, [anchorIndex, model.rows.length, expanded, todos, visible])

  if (!visible) return null

  const toggle = (): void => {
    const next = !expanded
    setExpanded(next)
    writeExpanded(next)
  }

  const complete = model.total > 0 && model.done >= model.total
  const headline = complete ? `${model.done}/${model.total}` : t('plan.title', { done: model.done, total: model.total })
  const nowText = !expanded && activeRow ? activeRow.text : ''

  return (
    <ComposerBanner.Root className="plan-card__root">
    <div className="plan-card" data-testid="plan-card" data-expanded={expanded} data-complete={complete || undefined}>
      <div className="plan-card-head">
        <button
          type="button"
          className="plan-card-toggle"
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          data-testid="plan-card-toggle"
          onClick={toggle}
        >
          <span className="plan-card-title">
            {complete ? <CircleCheck className="plan-card-check" size={14} aria-hidden /> : null}
            <span className="plan-card-count" data-complete={complete || undefined}>{headline}</span>
            {!complete && model.total > 0 ? (
              <Meter
                className="plan-card-meter"
                aria-label={headline}
                value={model.done + (activeRow ? 0.5 : 0)}
                minValue={0}
                maxValue={model.total}
                style={{ width: `${Math.min(160, Math.max(48, model.total * 16))}px` }}
                data-testid="plan-card-meter"
              />
            ) : null}
            {nowText ? <span className="plan-card-now">{nowText}</span> : null}
          </span>
          {expanded ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
        </button>
      </div>
      {expanded ? (
        <div
          id={listId}
          className="plan-card-scroll"
          ref={scrollRef}
          data-testid="plan-card-scroll"
          data-overflow={overflowing}
          onScroll={(event) => setOverflowing(hidesRowsBelow(event.currentTarget))}
        >
          <TodoTileRows model={model} text={rowText} live={agentRunning} anchorIndex={anchorIndex} markAnchorRow={markAnchorRow} />
        </div>
      ) : null}
    </div>
    </ComposerBanner.Root>
  )
}
