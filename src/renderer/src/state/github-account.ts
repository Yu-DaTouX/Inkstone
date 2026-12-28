import type { GithubAccountStatus } from '../../../shared/github'
import { createAtom, useAtom } from '../lib/atom-store'

// 左栏与个人主页共用一份结果：各自请求时一边成功一边失败，就会出现左栏有头像、主页显示未连接。
// 只在启动和进入个人主页时检测；gh/网络偶发失败（带 error）保留上次结果并退避重试，明确未登录/未安装才清空。
const MAX_RETRIES = 4

const account = createAtom<GithubAccountStatus | null>(null)
let pending = false
let retries = 0
let retryTimer: ReturnType<typeof setTimeout> | undefined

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
      account.set(next)
    } else if (!next.error) {
      account.set(null)
    } else {
      retryLater()
    }
  }).catch(retryLater).finally(() => { pending = false })
}

export const useGithubAccount = (): GithubAccountStatus | null => useAtom(account)
