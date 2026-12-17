import type { RemoteDesktopBridge } from '@shared/remote-control'
import type { TunnelSocket } from '@shared/remote-tunnel-client'

// 砚主窗口里「控制其他电脑」的面板会加载同一份网页版，并由 preload 注入 window.inkstoneDesktop。
// 网页本身不能直接开 WebSocket（面板的 CSP 只放行自己），所以加密隧道的连接交给主进程代开，
// 这里把它包成和浏览器 WebSocket 一样用法的小对象；密钥和明文都只留在网页里
export function desktopBridge(): RemoteDesktopBridge | null {
  if (typeof window === 'undefined') return null
  const bridge = (window as { inkstoneDesktop?: RemoteDesktopBridge }).inkstoneDesktop
  return bridge?.kind === 'desktop' && typeof bridge.openSocket === 'function' ? bridge : null
}

export function isDesktopController(): boolean {
  return desktopBridge() !== null
}


class DesktopSocket implements TunnelSocket {
  onopen: TunnelSocket['onopen'] = null
  onmessage: TunnelSocket['onmessage'] = null
  onerror: TunnelSocket['onerror'] = null
  onclose: TunnelSocket['onclose'] = null
  private closed = false
  private readonly socket

  constructor(bridge: RemoteDesktopBridge, url: string) {
    this.socket = bridge.openSocket(url, {
      open: () => {
        if (!this.closed) this.onopen?.()
      },
      message: (data) => {
        if (!this.closed) this.onmessage?.({ data })
      },
      error: () => {
        if (!this.closed) this.onerror?.()
      },
      close: (code, reason) => {
        if (this.closed) return
        this.closed = true
        this.onclose?.({ code, reason })
      }
    })
  }

  send(data: string): void {
    if (this.closed) throw new Error('socket closed')
    this.socket.send(data)
  }

  close(code?: number, reason?: string): void {
    if (this.closed) return
    this.closed = true
    this.socket.close(code, reason)
  }
}

export function openTunnelSocket(url: string): TunnelSocket {
  const bridge = desktopBridge()
  return bridge ? new DesktopSocket(bridge, url) : (new WebSocket(url) as unknown as TunnelSocket)
}
