import { Notification } from 'electron'
import { WINDOWS_MCP_SERVER_ID } from '../shared/mcp-native'
import type { RemoteDesktopCall } from '../shared/remote-protocol'
import { pick } from '../shared/ui-lang'
import { computerUseStatus } from './computer-use'
import { RunnerMcpConnections } from './mcp/runner-connections'
import { cuaTools } from './mcp/cua-desktop'
import type { RemoteOperationResult } from './remote-server'

interface Session {
  device: string
  channel: string
  runner: RunnerMcpConnections
  abort: AbortController
  busy: boolean
  timer?: NodeJS.Timeout
}

// A window snapshot belongs to a single controller AND conversation. Never
// reuse the host user's own MCP connection or fall through to arbitrary MCP.
export class RemoteDesktopHost {
  private session?: Session

  stop(device?: string): void {
    const active = this.session
    if (!active || (device && device !== active.device)) return
    this.session = undefined
    clearTimeout(active.timer)
    active.abort.abort()
    void active.runner.close().catch(() => undefined)
  }

  async call(device: string, { channel, tool, args }: RemoteDesktopCall, authorized: () => Promise<boolean>): Promise<RemoteOperationResult> {
    if (!cuaTools.some(entry => entry.name === tool) || Object.hasOwn(args, 'save_path')) {
      return { ok: false, status: 400, error: 'Invalid desktop action' }
    }
    const status = await computerUseStatus()
    if (!status.supported || !status.enabled || status.interactionUncertain || !await authorized()) {
      this.stop(device)
      return { ok: false, status: 403, error: 'Desktop assistance unavailable. Check Computer Use and pairing on the host.' }
    }
    if (this.session?.busy) return { ok: false, status: 409, error: 'Desktop busy; observe again before acting.' }
    if (this.session?.device !== device || this.session.channel !== channel) {
      if (tool !== 'Snapshot') return { ok: false, status: 409, error: 'Start with Snapshot on this computer.' }
      this.stop()
      this.session = { device, channel, runner: new RunnerMcpConnections({ projectId: () => undefined }), abort: new AbortController(), busy: false }
      if (Notification.isSupported()) new Notification({ title: pick('远程桌面协助已开始', 'Remote desktop assistance started'), body: pick('已授权设备正在使用电脑操控，可在「手机与远程」关闭。', 'An authorized device is using Computer Use. Disable it in Phone & remote.') }).show()
    }
    const active = this.session
    active.busy = true
    clearTimeout(active.timer)
    try {
      const manager = active.runner.connectionManager()
      if (!manager.isCua(WINDOWS_MCP_SERVER_ID)) throw new Error('Enable Cua Driver on the host.')
      const data = await manager.callTool(WINDOWS_MCP_SERVER_ID, tool, args, {
        signal: AbortSignal.any([active.abort.signal, AbortSignal.timeout(42_000)]),
        foregroundApproved: args.foreground === true || tool === 'App' || (tool === 'Move' && !args.drag)
      })
      if (this.session !== active || !await authorized()) return { ok: false, status: 403, error: 'Desktop access revoked' }
      if (Buffer.byteLength(JSON.stringify(data)) > 3_500_000) throw new Error('Result too large; use a smaller window or Snapshot without vision.')
      if (tool === 'ControlStatus' && args.release) this.stop(device)
      return { ok: true, data }
    } catch (error) {
      if (this.session === active) this.stop(device)
      return { ok: false, status: 409, error: error instanceof Error ? error.message : 'Observe before retrying.' }
    } finally {
      active.busy = false
      if (this.session === active) {
        active.timer = setTimeout(() => this.stop(device), 120_000)
        active.timer.unref()
      }
    }
  }
}
