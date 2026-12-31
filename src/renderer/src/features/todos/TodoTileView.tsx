import type { ReactElement } from 'react'
import { Circle, CircleAlert, CircleCheck, CircleDashed, CircleEllipsis } from '../../ui/icons'
import { Spinner } from '../../ui'
import type { Lang } from '../../i18n'
import type { TaskNote } from '../../../../shared/task-plan'
import type { TodoRowKind, TodoTileModel } from './todo-tile-model'
import './todo-tile.css'

export interface TodoTileText {
  done: string
  running: string
  blocked: string
  pending: string
  notes: Record<TaskNote, string>
}

const ZH: TodoTileText = { done: '已完成', running: '进行中', blocked: '受阻', pending: '待做', notes: { missed: '未标完成', stopped: '停在这步' } }
const EN: TodoTileText = { done: 'Done', running: 'In progress', blocked: 'Blocked', pending: 'Pending', notes: { missed: 'Not marked done', stopped: 'Stopped here' } }

export function todoTileText(lang: Lang): TodoTileText {
  return lang === 'en-US' ? EN : ZH
}

function markIcon(kind: TodoRowKind, live: boolean, quietRunning: boolean): ReactElement {
  if (kind === 'done') return <CircleCheck size={14} aria-hidden />
  if (kind === 'running') return quietRunning ? <Circle size={14} aria-hidden /> : live ? <Spinner size={14} /> : <CircleEllipsis size={14} aria-hidden />
  if (kind === 'blocked') return <CircleAlert size={14} aria-hidden />
  return <CircleDashed size={14} aria-hidden />
}

/** 消息流、输入框上方和工作树准备步骤共用的一套进度图标；quietRunning 时用静态高亮圆避免与消息流底部动画冲突 */
export function TodoMark({ kind, live, quietRunning = false, label }: { kind: TodoRowKind; live: boolean; quietRunning?: boolean; label?: string }): ReactElement {
  return <span className="v3-todo-mark" data-kind={kind} data-quiet={quietRunning || undefined} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>{markIcon(kind, live, quietRunning)}</span>
}

export function TodoTileRows({
  model,
  text,
  live,
  quietRunning = false,
  heading,
  anchorIndex = model.activeIndex,
  markAnchorRow
}: {
  model: TodoTileModel
  text: TodoTileText
  live: boolean
  quietRunning?: boolean
  heading?: string | null
  anchorIndex?: number
  markAnchorRow?: (el: HTMLLIElement | null) => void
}): ReactElement {
  return (
    <>
      {heading ? <p className="v3-todo-heading" data-testid="v3-todo-heading">{heading}</p> : null}
      <ul className="v3-todo-list" data-quiet-running={quietRunning || undefined}>
        {model.rows.map((row) => (
          <li
            key={row.index}
            ref={row.index === anchorIndex ? markAnchorRow : undefined}
            className="v3-todo-row"
            data-kind={row.kind}
            data-testid="v3-todo-row"
            title={row.text}
          >
            <TodoMark kind={row.kind} live={live} quietRunning={quietRunning} label={text[row.kind]} />
            <span className="v3-todo-text">{row.text}</span>
            {row.note ? <span className="v3-todo-note">{text.notes[row.note]}</span> : null}
          </li>
        ))}
      </ul>
    </>
  )
}
