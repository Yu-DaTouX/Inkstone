import type { SessionTodo, SubagentRun } from '../../../../shared/ipc'
import { taskNotes, type TaskNote } from '../../../../shared/task-plan'

export type TodoRowKind = 'done' | 'running' | 'blocked' | 'pending'

export interface TodoTileRow {
  index: number
  text: string
  kind: TodoRowKind
  note: TaskNote | null
}

export interface TodoTileModel {
  total: number
  done: number
  rows: TodoTileRow[]
  activeIndex: number
}

export function hasTodoTileContent(todos: readonly SessionTodo[]): boolean {
  return todos.length > 0
}

export function hasLiveHelpers(runs: readonly Pick<SubagentRun, 'parentSessionId' | 'status'>[], sessionId: string | undefined): boolean {
  return !!sessionId && runs.some((run) => run.parentSessionId === sessionId && (run.status === 'running' || run.status === 'starting'))
}

function isDone(todo: SessionTodo): boolean {
  return todo.done || todo.status === 'done'
}

function resolveActiveIndex(todos: readonly SessionTodo[], agentRunning: boolean): number {
  const explicit = todos.findIndex((todo) => todo.status === 'running')
  if (explicit >= 0) return explicit
  if (todos.some((todo) => !isDone(todo) && todo.status !== undefined)) return -1
  if (!agentRunning) return -1
  return todos.findIndex((todo) => !isDone(todo))
}

/** waitingOn：回合停了，但还有子代理在替它干活，不算停在这步 */
export function buildTodoTileModel(todos: readonly SessionTodo[], agentRunning: boolean, waitingOn = false): TodoTileModel {
  const activeIndex = resolveActiveIndex(todos, agentRunning)
  const notes = taskNotes(todos, agentRunning || waitingOn)
  const rows: TodoTileRow[] = todos.map((todo, index) => ({
    index,
    text: todo.text,
    kind: isDone(todo)
      ? 'done'
      : todo.status === 'blocked'
        ? 'blocked'
        : todo.status === 'running' || index === activeIndex
          ? 'running'
          : 'pending',
    note: notes[index]
  }))
  return { total: todos.length, done: todos.filter(isDone).length, rows, activeIndex }
}

export function activeTodoRow(model: TodoTileModel): TodoTileRow | undefined {
  return model.activeIndex >= 0 ? model.rows[model.activeIndex] : undefined
}

export function anchorTodoIndex(model: TodoTileModel): number {
  if (model.activeIndex >= 0) return model.activeIndex
  return model.rows.findIndex((row) => row.kind !== 'done')
}

