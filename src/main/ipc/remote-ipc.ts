import type { AppSettings } from '../../shared/ipc'
import type { RemoteAccessSettings, RemoteAccessStatus } from '../../shared/remote-protocol'
import type { RemoteAccess } from '../remote-access'
import type { RemoteComputers } from '../remote-computers'
import type { PanelBounds, RemoteControlPanel } from '../remote-control-panel'
import type { IpcRegistrar } from './registrar'
import { pick } from '../../shared/ui-lang'
import { remoteTargets } from '../remote-targets'
import { allowRemoteFirewall } from '../remote-firewall'

export interface RemoteIpcDeps {
  access(): RemoteAccess | null
  ensureStarted(): Promise<void>
  saveSettings(remote: RemoteAccessSettings): Promise<AppSettings>
  computers(): RemoteComputers
  panel(): RemoteControlPanel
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

  handle('yan:remote:setDesktop', async (deviceId: string, on: boolean) => {
    const access = deps.access()
    if (!access || !await access.setDeviceDesktop(String(deviceId ?? ''), on === true)) {
      throw new Error(pick('请先确认设备已连接并打开 SSH 完全控制', 'Pair the device and enable SSH full control first'))
    }
    return status()
  })

  handle('yan:remote:sshRetry', async (deviceId: string) => {
    const access = deps.access()
    // 排上队就返回，进度靠设置页刷新状态看
    if (access) {
      void access.runSshSetup(String(deviceId ?? '')).catch((error: unknown) => {
        console.error('[remote] sshRetry failed', error)
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
    return status()
  })

  // 地址和端口取主进程自己的运行状态，不信渲染端传来的
  handle('yan:remote:allowFirewall', async () => {
    const current = await status()
    if (!current?.running) return { ok: false, reason: 'invalid' }
    return allowRemoteFirewall({ host: current.host, port: current.port })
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

  // 控制端不监听任何端口：配对、交公钥、中继上的 SSH 入口都在主进程里，看进度和审批用右栏面板
  handle('yan:remote:computers', async () => deps.computers().list())
  handle('yan:remote:pairComputer', async (link: string) => deps.computers().pair(String(link ?? '')))
  handle('yan:remote:saveComputer', async (id: string, nickname: string, linuxHost?: string) => {
    await deps.computers().saveComputer(String(id ?? ''), nickname, linuxHost)
    await deps.panel().refresh()
  })
  handle('yan:remote:refreshComputer', async (id: string) => deps.computers().refresh(String(id ?? '')))
  handle('yan:remote:removeComputer', async (id: string) => {
    const removed = await deps.computers().remove(String(id ?? ''))
    await deps.panel().refresh()
    return removed
  })
  handle('yan:remote:openComputerSsh', async (id: string) => deps.computers().openSsh(String(id ?? '')))
  handle('yan:remote:installSshClient', async () => deps.computers().installSshClient())
  handle('yan:remote:openOptionalFeatures', async () => deps.panel().openOptionalFeatures())
  handle('yan:remote:showControl', async (id: string) => deps.panel().show(String(id ?? '')))
  handle('yan:remote:controlBounds', async (bounds: PanelBounds | null) => {
    deps.panel().setBounds(bounds && typeof bounds === 'object' ? bounds : null)
  })

  // 输入框 @ 菜单列出的 SSH 别名
  handle('yan:remote:sshTargets', async () => {
    return (await remoteTargets(deps.computers())).map(({ alias, computer, nickname }) => ({ alias, computer, nickname }))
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
