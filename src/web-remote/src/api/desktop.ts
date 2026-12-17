import type { RemoteDesktopBridge } from '@shared/remote-control'

// 砚桌面端的「控制其他电脑」窗口会加载同一份网页版，并由 preload 注入 window.inkstoneDesktop。
// 网页本身不能直接开 WebSocket（窗口的 CSP 只放行自己），所以加密隧道的连接交给主进程代开，
// 这里把它包成和浏览器 WebSocket 一样用法的小对象；密钥和明文都只留在网页里
export function desktopBridge(): RemoteDesktopBridge | null {
  if (typeof window === 'undefined') return null
  const bridge = (window as { inkstoneDesktop?: RemoteDesktopBridge }).inkstoneDesktop
  return bridge?.kind === 'desktop' && typeof bridge.openSocket === 'function' ? bridge : null
}

export function isDesktopController(): boolean {
  return desktopBridge() !== null
}

/** tunnel.ts 用到的那一小部分 WebSocket 接口 */
export interface TunnelSocket {
  onopen: ((event?: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event?: unknown) => void) | null
  onclose: ((event: { code: number; reason?: string }) => void) | null
  send(data: string): void
  close(code?: number, reason?: string): void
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
