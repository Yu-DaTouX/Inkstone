import type { RunnerStatus } from '../../../../shared/ipc'
import { normalizeLayoutPath } from '../../../../shared/session-path'

export function hasOtherRunningSession(cwd: string, runners: readonly RunnerStatus[], activeId?: string | null): boolean {
  if (!cwd) return false
  const folder = normalizeLayoutPath(cwd)
  return runners.some((runner) => runner.running && !runner.failed && (runner.runId ?? runner.id) !== activeId && normalizeLayoutPath(runner.cwd) === folder)
}
