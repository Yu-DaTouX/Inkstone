import type { AppSettings } from '../../shared/ipc'
import type { RemoteAccessSettings, RemoteAccessStatus } from '../../shared/remote-protocol'
import type { RemoteAccess } from '../remote-access'
import type { IpcRegistrar } from './registrar'
import { pick } from '../../shared/ui-lang'
import { readRemoteSshTargets, remoteControlSshDir } from '../remote-control-ssh-targets'

export interface RemoteIpcDeps {
  access(): RemoteAccess | null
  ensureStarted(): Promise<void>
  saveSettings(remote: RemoteAccessSettings): Promise<AppSettings>
  openControl(): { ok: boolean; error?: string }
}

export function registerRemoteIpc(ipc: IpcRegistrar, deps: RemoteIpcDeps): void {
  const { handle } = ipc
  const status = async (): Promise<RemoteAccessStatus | null> => {
    if (!deps.access()) await deps.ensureStarted()
    return (await deps.access()?.status()) ?? null
  }

  handle('yan:remote:status', status)

  handle('yan:remote:configure', async (remote: RemoteAccessSettings) => {
    const saved = await deps.saveSettings(remote)
    if (!deps.access()) await deps.ensureStarted()
    else await deps.access()?.apply(saved.remoteAccess)
    return status()
  })

  handle('yan:remote:cancelPairing', async () => {
    deps.access()?.cancelPairing()
    return status()
  })

  handle('yan:remote:revoke', async (deviceId: string) => {
    await deps.access()?.revoke(String(deviceId ?? ''))
    return status()
  })

  handle('yan:remote:setSsh', async (deviceId: string, on: boolean) => {
    await deps.access()?.setDeviceSsh(String(deviceId ?? ''), on === true)
    return status()
  })

  handle('yan:remote:sshRetry', async (deviceId: string) => {
    const access = deps.access()
    // 排上队就返回，进度靠设置页刷新状态看
    if (access) void access.runSshSetup(String(deviceId ?? ''))
    await new Promise((resolve) => setTimeout(resolve, 50))
    return status()
  })

  handle('yan:remote:relayPair', async () => {
    if (!deps.access()) await deps.ensureStarted()
    await deps.access()?.relayPair()
    return status()
  })

  handle('yan:remote:relayCancel', async () => {
    deps.access()?.cancelRelayPairing()
    return status()
  })

  handle('yan:remote:relayRevoke', async (id: string) => {
    await deps.access()?.relayRevoke(String(id ?? ''))
    return status()
  })

  handle('yan:remote:relayForget', async (id: string) => {
    await deps.access()?.relayForget(String(id ?? ''))
    return status()
  })

  handle('yan:remote:forget', async (deviceId: string) => {
    await deps.access()?.forget(String(deviceId ?? ''))
    return status()
  })

  // 控制端不监听任何端口，只开一个窗口；被控端的开关和配对仍在上面那几个接口里
  handle('yan:remote:openControl', async () => deps.openControl())

  // 输入框 @ 菜单列出的 SSH 别名
  handle('yan:remote:sshTargets', async () => {
    const dir = remoteControlSshDir()
    if (!dir) return []
    return (await readRemoteSshTargets(dir)).map(({ alias, computer }) => ({ alias, computer }))
  })

  handle('yan:share:start', async (sessionId: string, title: string) => {
    if (!deps.access()) await deps.ensureStarted()
    const access = deps.access()
    const id = String(sessionId ?? '').trim()
    if (!access || !id) return { ok: false, reason: 'failed', error: pick('远程访问还没有启动', 'Remote access is not started') }
    return access.startShare(id, String(title ?? '').trim() || id)
  })

  handle('yan:share:get', async (sessionId: string) => deps.access()?.shareView(String(sessionId ?? '')) ?? null)

  handle('yan:share:stop', async (sessionId: string) => {
    deps.access()?.stopShare(String(sessionId ?? ''))
  })

  handle('yan:share:removeViewer', async (sessionId: string, deviceId: string) => {
    const access = deps.access()
    if (!access) return null
    await access.removeViewer(String(sessionId ?? ''), String(deviceId ?? ''))
    return access.shareView(String(sessionId ?? ''))
  })

  handle('yan:remote:resetIdentity', async () => {
    if (!deps.access()) await deps.ensureStarted()
    const access = deps.access()
    if (!access) return { ok: false, error: pick('远程访问还没有启动', 'Remote access is not started') }
    try {
      const result = await access.resetIdentity()
      return { ok: true, revokedDevices: result.revokedDevices, hostFingerprint: result.hostFingerprint }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
