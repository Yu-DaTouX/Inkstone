import type { SubagentRun } from '../../../../shared/ipc'
import { compactTaskPaths, subagentTitle } from './SubagentLine'

export function subagentPaneName(run: Pick<SubagentRun, 'task' | 'brief'>): string {
  return run.brief?.title || compactTaskPaths(subagentTitle(run.task))
}
