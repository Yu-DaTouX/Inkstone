import type { IpcRegistrar } from './registrar'
import { withRestoredReadonlyGuard } from './restored-guard'
import type { IpcChannel } from '../../shared/ipc-channels'
import { changeProjectDirectory } from '../project-directory'
import { providerQuotaWithFallback } from '../quota'

export function registerWorkspaceIpc(ipc: IpcRegistrar): void {
  const { rawHandle } = withRestoredReadonlyGuard(ipc, {
    readOnly: new Set<IpcChannel>(),
    onBlocked(channel, error, args) {
      // 实时查询会保存配额样本。
      if (channel === 'yan:providerQuota') return { provider: String(args[0] ?? ''), supported: false, checkedAt: Date.now(), error }
      return { ok: false, error }
    }
  })
  rawHandle('yan:project:changeDirectory', (_event, request: unknown) => changeProjectDirectory(request))

  rawHandle('yan:providerQuota', (_e, provider: unknown, budget: unknown) => providerQuotaWithFallback(String(provider ?? ''), Number(budget) || undefined))
}
