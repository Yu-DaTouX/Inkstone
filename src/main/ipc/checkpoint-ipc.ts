import { pick } from '../../shared/ui-lang'
import { busyWorkspaceOverlap, reserveWorkspaceMutation, workspacePathsOverlap } from '../workspace-mutation'
import { isAbsolute } from 'node:path'
import { executionBusy } from '../../core/run-state'
import type { IpcRegistrar } from './registrar'
import { withRestoredReadonlyGuard } from './restored-guard'
import type { IpcChannel } from '../../shared/ipc-channels'
import type { SessionHost } from '../session-host'
import { assessCheckpointFit, listCheckpoints, listSessionChanges, previewCheckpoint, restoreCheckpoint, revertSessionFile, sessionFileDiff } from '../checkpoints'
import { previewTurnUndo, undoRestore, undoTurn } from '../turn-undo'
import { resolveSessionOpenTarget } from '../session-open-target'
import { isSessionFileInSessionsDir } from '../sessions'
import { beginWork } from '../workspace-activity'
import type { CheckpointPreview, CheckpointRecord, CheckpointRestoreResult, SessionChanges, SessionFileDiff, SessionFileRevert, TurnUndoScope, WorkspaceFit } from '../../shared/checkpoints'

const READ_ONLY_CHECKPOINT_CHANNELS = new Set<IpcChannel>([
  'yan:checkpoints:list',
  'yan:checkpoints:preview',
  'yan:checkpoints:sessionChanges',
  'yan:checkpoints:fileDiff',
  'yan:checkpoints:assess'
])

export interface CheckpointIpcOptions {
  activeWriterRoots?: () => readonly string[]
  busyRoots?: () => readonly string[]
}

export function registerCheckpointIpc(
  ipc: IpcRegistrar,
  host: SessionHost,
  hasSubagentWriter: (cwd: string) => boolean = () => false,
  options: CheckpointIpcOptions = {}
): void {
  const { handle } = withRestoredReadonlyGuard(ipc, {
    readOnly: READ_ONLY_CHECKPOINT_CHANNELS,
    onBlocked(channel, error) {
      if (channel === 'yan:checkpoints:restore' || channel === 'yan:checkpoints:undo') {
        return { ok: false, error, restored: 0 }
      }
      return { ok: false, error }
    }
  })
  const target = (): { cwd: string; key: string } | null => {
    const agent = host.ac()
    const state = agent?.getState()
    if (!agent || !state) return null
    const key = state.conversationId ?? state.sessionId
    return key ? { cwd: agent.workingDirectory, key } : null
  }
  const overlappingRunnerBusy = (cwd: string): boolean => {
    const registry = host.runners()
    if (!registry) return false
    const statuses = registry.statuses()
    return statuses.some((status) => (status.running || status.waiting) && workspacePathsOverlap(status.cwd, cwd))
  }
  const turnScope = (value: unknown): TurnUndoScope | undefined => {
    if (!value || typeof value !== 'object') return undefined
    const { files, mentioned, until } = value as Record<string, unknown>
    const paths = (list: unknown): string[] => Array.isArray(list) ? list.filter((path): path is string => typeof path === 'string') : []
    return { files: paths(files), mentioned: paths(mentioned), ...(typeof until === 'number' && Number.isFinite(until) ? { until } : {}) }
  }
  const restore = async (id: unknown, run: (cwd: string, id: string, key: string) => Promise<CheckpointRestoreResult>): Promise<CheckpointRestoreResult> => {
    const t = target()
    if (!t || typeof id !== 'string') return { ok: false, error: pick('没有活动会话', 'No active session'), restored: 0 }
    const release = reserveWorkspaceMutation(t.cwd)
    if (!release) return { ok: false, error: pick('项目正在回退，请稍后重试', 'The project is being rolled back. Try again shortly'), restored: 0 }
    try {
      const registry = host.runners()
      const agent = host.ac()
      const busy = registry?.hasBusyCwd(t.cwd) || registry?.hasExecutionAdmission(t.cwd) ||
        executionBusy(agent?.getState() ?? null, () => agent?.hasRunningBash() ?? false, () => agent?.getPendingUiCount() ?? 0)
      const writer = hasSubagentWriter(t.cwd) || busyWorkspaceOverlap(t.cwd, options.activeWriterRoots?.() ?? [])
      if (writer) return { ok: false, error: pick('有子 Agent 正在这个文件夹里写文件，请等它结束或先停止再回退代码', 'A subagent is writing in this folder. Wait for it or stop it before rolling back.'), restored: 0 }
      const overlapBusy = overlappingRunnerBusy(t.cwd) || busyWorkspaceOverlap(t.cwd, options.busyRoots?.() ?? [])
      if (busy || overlapBusy) return { ok: false, error: pick('同一项目的会话仍在运行，请先停止再回退代码', 'A session in this project is still running. Stop it before rolling back code'), restored: 0 }
      // 回退也会动文件，别算到哪一轮头上
      const work = beginWork(`rollback:${id}`, t.cwd, true)
      return await run(t.cwd, id, t.key).finally(() => work.end())
    } finally { release() }
  }
  // 正在看的不一定是激活的那个，按它自己的文件找项目
  const viewedCwd = async (sessionId: string, sessionFile: string): Promise<string | null> => {
    if (!(await isSessionFileInSessionsDir(sessionFile).catch(() => false))) return null
    const opened = await resolveSessionOpenTarget({
      sessionId, sessionFile, fallbackCwd: '', projectIdForCwd: () => undefined,
      usable: async (cwd) => {
        const checked = await host.validateCwd(cwd)
        return checked.ok ? checked : { ok: true, cwd }
      }
    })
    return opened.fromSession ? opened.cwd : null
  }
  handle('yan:checkpoints:list', async (view?: unknown): Promise<CheckpointRecord[]> => {
    const t = target()
    if (view === undefined || view === null) return t ? listCheckpoints(t.cwd, t.key) : []
    const { sessionId, sessionFile } = typeof view === 'object' ? view as Record<string, unknown> : {}
    if (typeof sessionId !== 'string' || !sessionId) return []
    if (t?.key === sessionId) return listCheckpoints(t.cwd, t.key)
    const cwd = typeof sessionFile === 'string' && sessionFile ? await viewedCwd(sessionId, sessionFile) : null
    return cwd ? listCheckpoints(cwd, sessionId) : []
  })
  handle('yan:checkpoints:preview', async (recordId: unknown, turn?: unknown): Promise<CheckpointPreview> => {
    const t = target()
    if (!t || typeof recordId !== 'string') return { ok: false, error: pick('没有活动会话', 'No active session'), changes: [], total: 0 }
    const scope = turnScope(turn)
    return scope ? previewTurnUndo(t.cwd, recordId, t.key, scope) : previewCheckpoint(t.cwd, recordId, t.key)
  })
  handle('yan:checkpoints:restore', async (recordId: unknown, turn?: unknown): Promise<CheckpointRestoreResult> => {
    const scope = turnScope(turn)
    return restore(recordId, scope ? (cwd, id, key) => undoTurn(cwd, id, key, scope) : restoreCheckpoint)
  })
  handle('yan:checkpoints:undo', async (undoId: unknown): Promise<CheckpointRestoreResult> => {
    return restore(undoId, undoRestore)
  })
  handle('yan:checkpoints:sessionChanges', async (): Promise<SessionChanges> => {
    const t = target()
    return t ? listSessionChanges(t.cwd, t.key) : { ok: true, since: null, files: [], total: 0 }
  })
  handle('yan:checkpoints:fileDiff', async (path: unknown, version: unknown): Promise<SessionFileDiff> => {
    const t = target()
    if (!t || typeof path !== 'string' || typeof version !== 'string') return { ok: false, error: pick('没有活动会话或文件版本', 'No active session or file version'), patch: '', truncated: false, binary: false }
    return sessionFileDiff(t.cwd, t.key, path, version)
  })
  handle('yan:checkpoints:revertFile', async (path: unknown, version: unknown): Promise<SessionFileRevert> => {
    const t = target()
    if (!t || typeof path !== 'string' || typeof version !== 'string') return { ok: false, error: pick('没有活动会话或文件版本', 'No active session or file version') }
    const release = reserveWorkspaceMutation(t.cwd)
    if (!release) return { ok: false, error: pick('项目正在回退，请稍后重试', 'The project is being rolled back. Try again shortly') }
    try {
      const registry = host.runners()
      const agent = host.ac()
      const busy = registry?.hasBusyCwd(t.cwd) || registry?.hasExecutionAdmission(t.cwd) ||
        executionBusy(agent?.getState() ?? null, () => agent?.hasRunningBash() ?? false, () => agent?.getPendingUiCount() ?? 0) ||
        overlappingRunnerBusy(t.cwd) || busyWorkspaceOverlap(t.cwd, options.busyRoots?.() ?? [])
      if (hasSubagentWriter(t.cwd) || busyWorkspaceOverlap(t.cwd, options.activeWriterRoots?.() ?? [])) return { ok: false, error: pick('有子 Agent 正在这个文件夹里写文件，请等它结束再撤销', 'A subagent is writing in this folder. Wait for it before undoing.') }
      if (busy) return { ok: false, error: pick('同一项目的会话仍在运行，请先停止再撤销', 'A session in this project is still running. Stop it before undoing.') }
      const work = beginWork(`revert:${path}`, t.cwd, true)
      return await revertSessionFile(t.cwd, t.key, path, version, () => {
        const current = target()
        return current?.cwd === t.cwd && current.key === t.key
      }).finally(() => work.end())
    } finally { release() }
  })
  handle('yan:checkpoints:assess', async (cwd: unknown): Promise<WorkspaceFit | null> => {
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) return null
    return assessCheckpointFit(cwd).catch(() => null)
  })
}
