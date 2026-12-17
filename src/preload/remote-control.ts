import { contextBridge, ipcRenderer } from 'electron'
import {
  REMOTE_CONTROL_NOTIFY_CHANNEL,
  REMOTE_CONTROL_SOCKET_CHANNEL,
  REMOTE_CONTROL_SSH_KEY_CHANNEL,
  REMOTE_CONTROL_SSH_OPEN_CHANNEL,
  REMOTE_CONTROL_SSH_INSTALL_CHANNEL,
  REMOTE_CONTROL_SSH_PREPARE_CHANNEL,
  REMOTE_CONTROL_SSH_STREAM_CHANNEL,
  type RemoteControlPortFrame,
  type RemoteDesktopSshStream,
  type RemoteSshPrepareResult,
  type RemoteSshTarget,
  type RemoteSshClientInstallResult,
  type RemoteDesktopBridge,
  type RemoteDesktopSocket,
  type RemoteDesktopSocketHandlers
} from '../shared/remote-control'

// 「控制其他电脑」窗口专用的预加载：只给网页版开隧道、弹系统通知、交 SSH 公钥、开 SSH 终端和转 SSH 字节流，别的主进程接口一个都不给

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

function sshTarget(target: RemoteSshTarget): RemoteSshTarget {
  return {
    host: String(target?.host ?? ''),
    user: String(target?.user ?? ''),
    port: Number(target?.port),
    hostKeys: Array.isArray(target?.hostKeys) ? target.hostKeys.map(String).slice(0, 6) : [],
    computer: String(target?.computer ?? '').slice(0, 60),
    hostKey: String(target?.hostKey ?? '').slice(0, 128)
  }
}

type DomPort = {
  onmessage: ((event: { data: unknown }) => void) | null
  start(): void
  close(): void
  postMessage(message: unknown): void
}

let sshStreamHandler: ((stream: RemoteDesktopSshStream) => void) | null = null

// 主进程把 ssh 连上本机隧道入口的每条连接交过来：字节在这里和网页之间转一手，网页加密后送进隧道
ipcRenderer.on(REMOTE_CONTROL_SSH_STREAM_CHANNEL, (event, payload: unknown) => {
  const port = event.ports?.[0] as unknown as DomPort | undefined
  if (!port) return
  const alias = payload && typeof payload === 'object' ? String((payload as { alias?: unknown }).alias ?? '') : ''
  if (!sshStreamHandler || !alias) return port.close()
  let ended = false
  let onData: ((bytes: Uint8Array) => void) | null = null
  let onEnd: (() => void) | null = null
  const queued: Uint8Array[] = []
  let endQueued = false
  port.onmessage = (message) => {
    const frame = message.data as { t?: unknown; d?: unknown } | null
    if (frame?.t === 'data' && frame.d instanceof Uint8Array) {
      if (onData) onData(frame.d)
      else queued.push(frame.d)
    } else if (frame?.t === 'end') {
      if (onEnd) onEnd()
      else endQueued = true
    }
  }
  port.start()
  sshStreamHandler({
    alias,
    send(bytes: Uint8Array) {
      if (!ended) port.postMessage({ t: 'data', d: new Uint8Array(bytes) })
    },
    end() {
      if (ended) return
      ended = true
      port.postMessage({ t: 'end' })
      port.close()
    },
    listen(data, end) {
      onData = data
      onEnd = end
      for (const bytes of queued.splice(0)) data(bytes)
      if (endQueued) end()
    }
  })
})

const bridge: RemoteDesktopBridge = {
  kind: 'desktop',
  deviceName: deviceName(),
  openSocket,
  notify(title: string, body: string) {
    ipcRenderer.send(REMOTE_CONTROL_NOTIFY_CHANNEL, { title: String(title ?? ''), body: String(body ?? '') })
  },
  installSshClient: () => ipcRenderer.invoke(REMOTE_CONTROL_SSH_INSTALL_CHANNEL) as Promise<RemoteSshClientInstallResult>,
  sshPublicKey: () => ipcRenderer.invoke(REMOTE_CONTROL_SSH_KEY_CHANNEL) as Promise<string>,
  openSsh: (target) => ipcRenderer.invoke(REMOTE_CONTROL_SSH_OPEN_CHANNEL, sshTarget(target)),
  prepareSsh: (target) => ipcRenderer.invoke(REMOTE_CONTROL_SSH_PREPARE_CHANNEL, sshTarget(target)) as Promise<RemoteSshPrepareResult>,
  onSshStream(handler) {
    sshStreamHandler = typeof handler === 'function' ? handler : null
  }
}

contextBridge.exposeInMainWorld('inkstoneDesktop', bridge)
