import { pick } from '../../shared/ui-lang'
import { busyWorkspaceOverlap, reserveWorkspaceMutation, workspacePathsOverlap } from '../workspace-mutation'
import { isAbsolute } from 'node:path'
import { executionBusy } from '../../core/run-state'
import type { IpcRegistrar } from './registrar'
import { withRestoredReadonlyGuard } from './restored-guard'
import type { IpcChannel } from '../../shared/ipc-channels'
import type { SessionHost } from '../session-host'
import { assessCheckpointFit, listCheckpoints, listSessionChanges, previewCheckpoint, restoreCheckpoint, revertSessionFile, sessionFileDiff } from '../checkpoints'
import type { CheckpointPreview, CheckpointRecord, CheckpointRestoreResult, SessionChanges, SessionFileDiff, SessionFileRevert, WorkspaceFit } from '../../shared/checkpoints'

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
  const shownFiles = (value: unknown): string[] | undefined =>
    Array.isArray(value) ? value.filter((path): path is string => typeof path === 'string') : undefined
  const restore = async (id: unknown, shown?: unknown): Promise<CheckpointRestoreResult> => {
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
      return await restoreCheckpoint(t.cwd, id, t.key, shownFiles(shown))
    } finally { release() }
  }
  handle('yan:checkpoints:list', async (): Promise<CheckpointRecord[]> => {
    const t = target()
    return t ? listCheckpoints(t.cwd, t.key) : []
  })
  handle('yan:checkpoints:preview', async (recordId: unknown, shown?: unknown): Promise<CheckpointPreview> => {
    const t = target()
    if (!t || typeof recordId !== 'string') return { ok: false, error: pick('没有活动会话', 'No active session'), changes: [], total: 0 }
    return previewCheckpoint(t.cwd, recordId, t.key, shownFiles(shown))
  })
  handle('yan:checkpoints:restore', async (recordId: unknown, shown?: unknown): Promise<CheckpointRestoreResult> => {
    return restore(recordId, shown)
  })
  handle('yan:checkpoints:undo', async (undoId: unknown): Promise<CheckpointRestoreResult> => {
    return restore(undoId)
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
      return await revertSessionFile(t.cwd, t.key, path, version, () => {
        const current = target()
        return current?.cwd === t.cwd && current.key === t.key
      })
    } finally { release() }
  })
  handle('yan:checkpoints:assess', async (cwd: unknown): Promise<WorkspaceFit | null> => {
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) return null
    return assessCheckpointFit(cwd).catch(() => null)
  })
}
