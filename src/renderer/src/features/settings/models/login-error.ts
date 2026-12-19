import type { ModelsTextKey } from './models-text'

export type LoginFailureKind =
  | 'cancelled'
  | 'busy'
  | 'timeout'
  | 'port'
  | 'save'
  | 'unsupported'
  | 'browser'
  | 'denied'
  | 'network'
  | 'other'

// 主进程和 pi 登录模块返回的原文按中英两种界面语言都要认；先认具体的，网络放最后兜住底层报错
const RULES: readonly (readonly [LoginFailureKind, RegExp])[] = [
  ['cancelled', /^\s*(已取消登录|Sign-in canceled)\s*$/i],
  ['busy', /已有.*登录.*进行|already in progress/i],
  ['timeout', /超时|timed out/i],
  ['port', /端口|EADDRINUSE|callback port|port \d+ is in use/i],
  ['save', /写入|auth\.json|saving the credentials|failed to write/i],
  ['unsupported', /登录模块|不支持在应用内登录|sign-in module|in-app sign-in/i],
  ['browser', /打不开浏览器|cannot open the browser/i],
  ['denied', /授权被拒绝|access_denied|authorization denied/i],
  ['network', /网络请求失败|fetch failed|network|ECONN(RESET|REFUSED|ABORTED)|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|UND_ERR|certificate|self[- ]signed|TLS|proxy|代理/i]
]

const TEXT: Record<LoginFailureKind, ModelsTextKey> = {
  cancelled: 'loginCancelled',
  busy: 'loginBusy',
  timeout: 'loginTimeout',
  port: 'loginPortBusy',
  save: 'loginNotSaved',
  unsupported: 'loginUnsupported',
  browser: 'loginNoBrowser',
  denied: 'loginDenied',
  network: 'loginNetwork',
  other: 'loginGeneric'
}

export function loginFailureKind(raw: string): LoginFailureKind {
  return RULES.find(([, pattern]) => pattern.test(raw))?.[0] ?? 'other'
}

export interface LoginFailure {
  kind: 'fail' | 'info'
  text: string
  /** 原文，界面里折叠起来，反馈时复制用 */
  detail?: string
  /** 网络类失败：给「网络设置」 */
  network?: boolean
}

export function describeLoginFailure(raw: string | undefined, text: (key: ModelsTextKey) => string): LoginFailure {
  const original = (raw ?? '').trim()
  const kind = original ? loginFailureKind(original) : 'other'
  if (kind === 'cancelled') return { kind: 'info', text: text('loginCancelled') }
  return {
    kind: 'fail',
    text: text(TEXT[kind]),
    ...(original && kind !== 'busy' ? { detail: original } : {}),
    ...(kind === 'network' || kind === 'timeout' ? { network: true } : {})
  }
}
