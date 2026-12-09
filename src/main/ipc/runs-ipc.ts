import type { IpcRegistrar } from './registrar'
import type { RunSnapshot } from '../../shared/runs'

export interface RunsIpcDeps {
  snapshot(): { revision: number; runs: RunSnapshot[] }
  markSeen(runId: string): { ok: boolean }
}

export function registerRunsIpc(ipc: IpcRegistrar, deps: RunsIpcDeps): void {
  const { handle } = ipc

  handle('yan:runs:snapshot', async () => deps.snapshot())
  handle('yan:runs:markSeen', async (runId: unknown) => deps.markSeen(typeof runId === 'string' ? runId : ''))
}
