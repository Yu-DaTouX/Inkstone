import { useState, type ReactElement } from 'react'
import { Bot, Check, Terminal } from '@icons'
import type { SessionTodo } from '@shared/ipc'
import { taskNotes } from '@shared/task-plan'

export type PlanStep = SessionTodo

const NOTES = { missed: '未标完成', stopped: '停在这步' }

const stepState = (step: PlanStep): string => step.status ?? (step.done ? 'done' : 'pending')

/** 输入框上方一行：待办做到第几步（点开看清单）、几个子 Agent、几条后台命令。什么都没有就不占位 */
export function StatusStrip({ todos, running, agents, jobs, onWork }: { todos: readonly PlanStep[]; running: boolean; agents: number; jobs: number; onWork: () => void }): ReactElement | null {
  const [open, setOpen] = useState(false)
  const done = todos.filter((step) => stepState(step) === 'done').length
  // 全做完、也不在跑了，清单就没有再看的必要
  const plan = todos.length > 0 && (done < todos.length || running)
  if (!plan && !agents && !jobs) return null
  const now = todos.find((step) => stepState(step) === 'running') ?? todos.find((step) => stepState(step) !== 'done')
  const notes = taskNotes(todos, running || agents > 0)
  return (
    <div className="rw-strip" data-testid="remote-status-strip">
      {plan && open ? (
        <ol className="rw-steps">
          {todos.map((step, i) => (
            <li key={i} data-state={stepState(step)}><span aria-hidden>{stepState(step) === 'done' ? <Check size={12} /> : null}</span><span className="rw-step-text">{step.text}</span>{notes[i] ? <small>{NOTES[notes[i]]}</small> : null}</li>
          ))}
        </ol>
      ) : null}
      <div className="rw-strip-row">
        {plan ? (
          <button type="button" className="rw-pill" aria-expanded={open} aria-label={`待办 ${done}/${todos.length}`} onClick={() => setOpen((v) => !v)}>
            <span className="rw-ring" style={{ background: `conic-gradient(var(--accent) ${(done / todos.length) * 360}deg, var(--line2) 0)` }} />
            <span>{done}/{todos.length}</span>
            {now ? <span className="rw-pill-text">{now.text}</span> : null}
          </button>
        ) : null}
        {agents ? <button type="button" className="rw-pill" aria-label={`${agents} 个子 Agent 在跑`} onClick={onWork}><Bot size={15} />{agents}</button> : null}
        {jobs ? <button type="button" className="rw-pill" aria-label={`${jobs} 条后台命令`} onClick={onWork}><Terminal size={15} />{jobs}</button> : null}
      </div>
    </div>
  )
}
