import { contextBridge, ipcRenderer } from 'electron'
import {
  REMOTE_CONTROL_COMPUTERS_CHANNEL,
  REMOTE_CONTROL_FORGET_CHANNEL,
  REMOTE_CONTROL_NOTIFY_CHANNEL,
  REMOTE_CONTROL_OPTIONAL_FEATURES_CHANNEL,
  REMOTE_CONTROL_SOCKET_CHANNEL,
  REMOTE_CONTROL_SSH_INSTALL_CHANNEL,
  REMOTE_CONTROL_SSH_OPEN_CHANNEL,
  REMOTE_CONTROL_SSH_STATUS_CHANNEL,
  type RemoteComputerConnection,
  type RemoteComputerView,
  type RemoteControlPortFrame,
  type RemoteDesktopBridge,
  type RemoteDesktopSocket,
  type RemoteDesktopSocketHandlers,
  type RemoteSshClientInstallResult,
  type RemoteSshOpenResult
} from '../shared/remote-control'

// 主窗口里「我去连别的电脑」面板专用的预加载：只给网页版开隧道、弹系统通知、取主程序配对过的电脑、开 SSH 终端和 Windows 可选功能，别的主进程接口一个都不给

const DEVICE_FLAG = '--yan-remote-device='

function deviceName(): string {
  const raw = process.argv.find((arg) => arg.startsWith(DEVICE_FLAG))?.slice(DEVICE_FLAG.length) ?? ''
  try {
    const name = decodeURIComponent(raw).replace(/[\u0000-\u001f\u007f]/g, '').trim()
    return name.slice(0, 60) || 'Inkstone Desktop'
  } catch {
    return 'Inkstone Desktop'
  }
}

function openSocket(url: string, handlers: RemoteDesktopSocketHandlers): RemoteDesktopSocket {
  const channel = new MessageChannel()
  // 预加载跑在渲染进程里，端口是 DOM 的 MessagePort；这里的类型按 Node 配置检查，按 DOM 用法收窄一下
  const port = channel.port1 as unknown as {
    onmessage: ((event: { data: unknown }) => void) | null
    start(): void
    close(): void
    postMessage(message: unknown): void
  }
  let closed = false
  port.onmessage = (event) => {
    const frame = event.data as RemoteControlPortFrame | null
    if (!frame || typeof frame !== 'object') return
    try {
      if (frame.t === 'open') handlers.open()
      else if (frame.t === 'msg' && typeof frame.d === 'string') handlers.message(frame.d)
      else if (frame.t === 'error') handlers.error()
      else if (frame.t === 'close' && !closed) {
        closed = true
        port.close()
        handlers.close(typeof frame.code === 'number' ? frame.code : 1006, typeof frame.reason === 'string' ? frame.reason : '')
      }
    } catch {
    }
  }
  port.start()
  ipcRenderer.postMessage(REMOTE_CONTROL_SOCKET_CHANNEL, { url: String(url) }, [channel.port2])
  return {
    send(text: string) {
      if (!closed) port.postMessage({ t: 'send', d: String(text) } satisfies RemoteControlPortFrame)
    },
    close(code?: number, reason?: string) {
      if (closed) return
      port.postMessage({ t: 'close', ...(typeof code === 'number' ? { code } : {}), ...(typeof reason === 'string' ? { reason } : {}) } satisfies RemoteControlPortFrame)
    }
  }
}

function computers(): { connections: RemoteComputerConnection[]; activeId: string | null } {
  const raw = ipcRenderer.sendSync(REMOTE_CONTROL_COMPUTERS_CHANNEL) as { connections?: unknown; activeId?: unknown } | null
  return {
    connections: Array.isArray(raw?.connections) ? (raw.connections as RemoteComputerConnection[]) : [],
    activeId: typeof raw?.activeId === 'string' ? raw.activeId : null
  }
}

const bridge: RemoteDesktopBridge = {
  kind: 'desktop',
  deviceName: deviceName(),
  openSocket,
  notify(title: string, body: string) {
    ipcRenderer.send(REMOTE_CONTROL_NOTIFY_CHANNEL, { title: String(title ?? ''), body: String(body ?? '') })
  },
  computers,
  sshStatus: (id) => ipcRenderer.invoke(REMOTE_CONTROL_SSH_STATUS_CHANNEL, String(id ?? '')) as Promise<RemoteComputerView | null>,
  openSsh: (id) => ipcRenderer.invoke(REMOTE_CONTROL_SSH_OPEN_CHANNEL, String(id ?? '')) as Promise<RemoteSshOpenResult>,
  installSshClient: () => ipcRenderer.invoke(REMOTE_CONTROL_SSH_INSTALL_CHANNEL) as Promise<RemoteSshClientInstallResult>,
  openOptionalFeatures: () => ipcRenderer.invoke(REMOTE_CONTROL_OPTIONAL_FEATURES_CHANNEL) as Promise<{ ok: boolean }>,
  forget: async (id) => {
    await ipcRenderer.invoke(REMOTE_CONTROL_FORGET_CHANNEL, String(id ?? ''))
  }
}

contextBridge.exposeInMainWorld('inkstoneDesktop', bridge)
