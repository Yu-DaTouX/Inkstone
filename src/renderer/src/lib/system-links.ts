import type { ToolchainStatus } from '../../../shared/ipc'

// 官网拿 Key、下载工具这类页面要登录或下载，交给系统浏览器打开
export function openInSystemBrowser(url: string): void {
  void window.yan.browser.openExternal(url).catch(() => undefined)
}

export function readToolchainStatus(): Promise<ToolchainStatus> {
  return window.yan.toolchainStatus()
}
