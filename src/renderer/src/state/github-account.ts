import { useSyncExternalStore } from 'react'
import type { GithubAccountStatus } from '../../../shared/github'

// 左栏与个人主页共用一份结果：各自请求时一边成功一边失败，就会出现左栏有头像、主页显示未连接。
// 只在启动和进入个人主页时检测；gh/网络偶发失败（带 error）保留上次结果并退避重试，明确未登录/未安装才清空。
const MAX_RETRIES = 4

let account: GithubAccountStatus | null = null
let pending = false
let retries = 0
let retryTimer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function publish(next: GithubAccountStatus | null): void {
  account = next
  for (const listener of listeners) listener()
}

function retryLater(): void {
  if (retryTimer !== undefined || retries >= MAX_RETRIES) return
  retryTimer = setTimeout(() => {
    retryTimer = undefined
    retries += 1
    refreshGithubAccount()
  }, 5_000 * 2 ** retries)
}

export function refreshGithubAccount(): void {
  if (pending) return
  pending = true
  void window.yan.github.account().then((next) => {
    if (next.authed) {
      retries = 0
      publish(next)
    } else if (!next.error) {
      publish(null)
    } else {
      retryLater()
    }
  }).catch(retryLater).finally(() => { pending = false })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useGithubAccount(): GithubAccountStatus | null {
  return useSyncExternalStore(subscribe, () => account)
}
