import { CapabilityCommandError, type CapabilityCommandResult } from '../capability-server'

export const SUGGEST_TITLE_MAX = 80
export const SUGGEST_TASK_MAX = 20_000

export function runSessionSuggestCommand(params: Record<string, unknown>): CapabilityCommandResult {
  const title = typeof params.title === 'string' ? params.title.replace(/\s+/g, ' ').trim() : ''
  if (!title) throw new CapabilityCommandError('session_suggest_title_required', '缺少 --title（一句话说明要做什么）')
  if (title.length > SUGGEST_TITLE_MAX) throw new CapabilityCommandError('session_suggest_title_too_long', `--title 最多 ${SUGGEST_TITLE_MAX} 个字`)
  const task = typeof params.task === 'string' ? params.task.trim() : ''
  if (!task) throw new CapabilityCommandError('session_suggest_task_required', '缺少 --task（交给新会话的完整说明）')
  if (task.length > SUGGEST_TASK_MAX) throw new CapabilityCommandError('session_suggest_task_too_long', `--task 最多 ${SUGGEST_TASK_MAX} 个字`)
  return {
    data: { title, task },
    summary: {
      kind: 'session-suggest',
      title,
      task,
      message: '已在对话里显示建议卡片，由用户决定开新会话还是在这里做。继续当前任务，不要在这里做这件事，除非用户要求。'
    }
  }
}
