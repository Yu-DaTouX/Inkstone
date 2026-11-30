import { CapabilityCommandError, type CapabilityCommandResult } from '../capability-server'
import { pick, toModelText } from '../../shared/ui-lang'

export const SUGGEST_TITLE_MAX = 80
export const SUGGEST_TASK_MAX = 20_000

export function runSessionSuggestCommand(params: Record<string, unknown>): CapabilityCommandResult {
  const title = typeof params.title === 'string' ? params.title.replace(/\s+/g, ' ').trim() : ''
  if (!title) throw new CapabilityCommandError('session_suggest_title_required', pick('缺少 --title（一句话说明要做什么）', 'Missing --title (one sentence describing the task)'))
  if (title.length > SUGGEST_TITLE_MAX) throw new CapabilityCommandError('session_suggest_title_too_long', pick(`--title 最多 ${SUGGEST_TITLE_MAX} 个字`, `--title must be at most ${SUGGEST_TITLE_MAX} characters`))
  const task = typeof params.task === 'string' ? params.task.trim() : ''
  if (!task) throw new CapabilityCommandError('session_suggest_task_required', pick('缺少 --task（交给新会话的完整说明）', 'Missing --task (complete instructions for the new session)'))
  if (task.length > SUGGEST_TASK_MAX) throw new CapabilityCommandError('session_suggest_task_too_long', pick(`--task 最多 ${SUGGEST_TASK_MAX} 个字`, `--task must be at most ${SUGGEST_TASK_MAX} characters`))
  return {
    data: { title, task },
    summary: {
      kind: 'session-suggest',
      title,
      task,
      message: toModelText(pick('已在对话里显示建议卡片，由用户决定开新会话还是在这里做。继续当前任务，不要在这里做这件事，除非用户要求。', 'A suggestion card is visible. The user decides whether to start a new session or do the task here. Continue the current task; do not do the suggested task here unless the user asks.'))
    }
  }
}
