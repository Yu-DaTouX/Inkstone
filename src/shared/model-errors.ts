import { pick } from './ui-lang'

export type ModelErrorKind =
  | 'retryable'
  | 'quota'
  | 'auth'
  | 'context'
  | 'aborted'
  | 'refused'
  | 'request'
  | 'truncated'
  | 'hostSave'

export type ModelErrorQuotaScope = 'usage' | 'rate'

export interface ModelErrorInfo {
  kind: ModelErrorKind
  text: string
  label: string
  quotaScope?: ModelErrorQuotaScope
}

const NOT_IN_PLAN_RE = /not[ _-]in[ _-](?:(?:your|the|this|current|a)[ _-])*(?:plan|subscription)|not (?:included|available|supported) (?:in|on|with) (?:your|the|this) (?:current )?(?:plan|subscription)|不在.{0,8}(?:套餐|订阅)/i

const PATTERNS: { kind: ModelErrorKind; label: string; re: RegExp }[] = [
  {
    kind: 'hostSave',
    label: '会话保存失败',
    re: /回复未能保存到会话|Could not save the Antigravity turn|回合已写入，但 Pi 未能同步该分支/i
  },
  {
    kind: 'refused',
    label: '服务商安全审核拦截',
    re: /\bflagged\b|content[ _-]?(policy|filter|management)|usage polic(y|ies)|(blocked|filtered).{0,40}\bsafety\b|\bsafety (filter|system|polic)|prohibited[ _]content|content exists risk|considered (a )?high risk|inappropriate content|data_inspection_failed|内容安全|(不安全|敏感)(或敏感)?内容|违反.{0,8}(政策|规定|策略|规范)/i
  },
  {
    kind: 'request',
    label: '模型不在当前套餐',
    re: NOT_IN_PLAN_RE
  },
  {
    kind: 'quota',
    label: '额度或限流',
    re: /\b(?:402|429)\b|rate[ _-]?limit|too many requests|quota|resource_exhausted|insufficient[ _](?:balance|funds|credit)|balance|credit|usage limit|extra usage|plan limits?|used all|free requests?|requests for today|额度|配额|余额|限流/i
  },
  {
    kind: 'auth',
    label: '认证或权限',
    re: /\b401\b|\b403\b|oauth (?:token )?refresh failed|token refresh (?:failed|unauthorized)|invalid_grant|refresh[ _-]?token.{0,40}(?:expired|invalid|revoked|not found|reused)|unauthorized|unauthenticated|forbidden|invalid[ _-]api[ _-]key|api[ _-]key[ _-]invalid|api key not valid|authentication|credentials?[ _-]?(?:validation|verification)|(?:validate|verify|validating) (?:the )?credentials?|credentials?.{0,20}(?:failed|invalid|rejected|expired|revoked)|invalid[ _-]credentials?|insufficient permissions|token.{0,12}expired|not logged in|登录|凭证|密钥/i
  },
  {
    kind: 'context',
    label: '上下文超限',
    re: /context[ _-](length|window|limit)|too many tokens|maximum context|token limit|prompt is too long|too long|上下文.{0,6}(超|过|长)/i
  },
  {
    kind: 'request',
    label: '模型或请求配置不受支持',
    re: /model.{0,50}(not found|does not exist|not available|unsupported)|unknown model|model_not_found|invalid_request_error|invalid (request|parameter|argument)|unsupported (parameter|value|model|tool)|tool.{0,40}(schema|invalid|mismatch)|\b(?:400|404|422)\b|模型.{0,8}(不存在|不支持)|参数.{0,8}(错误|无效)/i
  },
  {
    kind: 'aborted',
    label: '本轮被取消',
    re: /\b(aborted by user|(request|operation) (was )?aborted)\b|AbortError|用户取消|主动取消|已取消|已中止|本轮被取消/i
  }
]

const QUOTA_USAGE_RE = /usage limit|extra usage|plan limits?|session limit|used all|free requests?|requests for today|weekly limit|hourly limit|5[ _-]?hour|five[ _-]?hour|resets?\s+(?:at|in)\b|额度|配额|余额|balance|credit|funds|套餐|用量上限/i
const QUOTA_RATE_RE = /rate[ _-]?limit|too many requests|resource_exhausted|requests?\s+per\s+(?:minute|second|hour)|concurren|限流|频率|并发/i
const QUOTA_BALANCE_RE = /insufficient[ _](?:balance|funds|credit|quota)|exceeded your current quota|billing details|balance|credit|funds|extra usage|余额|充值/i

export function isQuotaBalanceText(text: string): boolean {
  return QUOTA_BALANCE_RE.test(text)
}

function quotaScopeOf(text: string): ModelErrorQuotaScope {
  if (QUOTA_USAGE_RE.test(text) || QUOTA_BALANCE_RE.test(text)) return 'usage'
  if (QUOTA_RATE_RE.test(text) || /\b429\b/.test(text)) return 'rate'
  return 'usage'
}

function quotaResetHint(text: string): string {
  const hits = [...text.matchAll(/resets?\s+(?:at\s+)?([\d:.]+\s*[ap]\.?m\.?(?:\s*\([^)]+\))?)/gi)].map((m) => m[1].trim())
  const best = hits.find((h) => h.includes('(')) ?? hits[0]
  if (best) return `恢复时间：${best}`
  const after = text.match(/try again in\s*~?\s*([0-9]+(?:\.[0-9]+)?\s*(?:min(?:ute)?s?|hours?|hrs?|seconds?|秒|分钟|小时))/i)
  if (after) return `${after[1].trim()}后恢复`
  return ''
}

export function modelErrorText(value: unknown, depth = 0): string {
  if (depth > 4) return ''
  if (typeof value === 'string') {
    const raw = value.trim()
    if (raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw)
        const extracted = modelErrorText(parsed, depth + 1)
        if (extracted) return extracted
      } catch { }
    }
    return raw
      .replace(/\bBearer\s+[^\s"',;]+/gi, 'Bearer [已隐藏]')
      .replace(/\bsk-[A-Za-z0-9_-]+/g, '[已隐藏]')
      .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password)\s*[=:]\s*["']?)[^\s"'&,;]+/gi, '$1[已隐藏]')
      .replace(/[\r\n\t]+/g, ' ')
      .slice(0, 900)
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
  const box = value as Record<string, unknown>
  const parts = ['status', 'code', 'message', 'error', 'error_description', 'detail', 'cause']
    .map(key => typeof box[key] === 'number' ? String(box[key]) : modelErrorText(box[key], depth + 1))
    .filter(Boolean)
  return [...new Set(parts)].join('；').slice(0, 900)
}

const OAUTH_REFRESH_RE = /oauth (?:token )?refresh failed|token refresh (?:failed|unauthorized)|invalid_grant|refresh[ _-]?token.{0,40}(?:expired|invalid|revoked|not found|reused)/i

export function isOAuthRefreshFailure(text: unknown): boolean {
  const info = classifyModelError(text)
  return info.kind === 'auth' && OAUTH_REFRESH_RE.test(info.text)
}

function oauthRefreshProvider(text: string): string {
  return text.match(/oauth (?:token )?refresh failed for ([\w.-]+)/i)?.[1] ?? ''
}

export function apiKeyLooksUnusable(text: unknown): boolean {
  const info = classifyModelError(text)
  if (info.kind === 'quota') return info.quotaScope === 'usage'
  return info.kind === 'auth' && /\b401\b|unauthorized|unauthenticated|invalid[ _-]api[ _-]key|api[ _-]key[ _-]invalid|api key not valid|incorrect api key/i.test(info.text)
}

export function isAuthRejected(text: unknown): boolean {
  const info = classifyModelError(text)
  if (info.kind === 'auth' && OAUTH_REFRESH_RE.test(info.text)) return true
  return info.kind === 'auth' && !/\b403\b|forbidden|insufficient permissions/i.test(info.text) &&
    /\b401\b|unauthorized|unauthenticated|authentication[ _]error|invalid authentication/i.test(info.text)
}

const REFRESH_PREFIX_RE = /oauth (?:token )?refresh failed(?: for [\w.-]+)?\s*:?/i
const REFRESH_BARE_RE = /token refresh (?:failed|unauthorized|request failed|error)/i
const REFRESH_DEFINITIVE_RE = /invalid_grant|invalid_client|unauthorized_client|access_denied|login[ _-]required|(?:sign|log)[ _-]?in again|re-?(?:login|authenticat|connect)|please reconnect|\b(?:400|401|403)\b|unauthorized|forbidden|revoked|reused|refresh[ _-]?token.{0,40}(?:expired|invalid|not found)|token.{0,12}expired/i
const REFRESH_SERVER_ERROR_RE = /(?:status(?: code)?|http)[\s:=(]*5\d\d\b|\(5\d\d\)|^\s*5\d\d\b|\b5\d\d\s+(?:internal server error|bad gateway|service unavailable|gateway time-?out)/i

const REFRESH_TRANSPORT_RE = /\bfetch failed\b|\bE(?:CONN[A-Z]+|TIMEDOUT|NOTFOUND|AI_AGAIN|HOSTUNREACH|NETUNREACH|PIPE)\b|\bUND_ERR_[A-Z_]+\b|getaddrinfo|socket hang up|\bTimeoutError\b|aborted due to timeout|connect timeout error|request timed out|timed out after \d|operation was aborted|\bconnection error\b|upstream connect error|connection (?:reset|refused|closed)|\bnetwork error\b/i

function oauthRefreshCause(text: string): string | null {
  const prefixed = REFRESH_PREFIX_RE.exec(text)
  if (prefixed) return text.slice(prefixed.index + prefixed[0].length)
  const bare = REFRESH_BARE_RE.exec(text)
  return bare ? text.slice(bare.index) : null
}

function isTransientOAuthRefresh(text: string): boolean {
  const cause = oauthRefreshCause(text)
  if (!cause || !cause.trim() || REFRESH_DEFINITIVE_RE.test(cause)) return false
  return REFRESH_TRANSPORT_RE.test(cause) || REFRESH_SERVER_ERROR_RE.test(cause)
}

export function classifyModelError(text: unknown): ModelErrorInfo {
  const raw = modelErrorText(text)
  if (raw === TRUNCATED_OUTPUT_NOTICE) return { kind: 'truncated', text: raw, label: '输出被截断' }
  const transientRefresh = isTransientOAuthRefresh(raw)
  for (const item of PATTERNS) {
    if (!transientRefresh && item.re.test(raw)) {
      return item.kind === 'quota'
        ? { kind: item.kind, text: raw, label: item.label, quotaScope: quotaScopeOf(raw) }
        : { kind: item.kind, text: raw, label: item.kind === 'hostSave' ? pick(item.label, 'Session save failed') : item.label }
    }
  }
  return { kind: 'retryable', text: raw, label: raw ? '模型侧错误' : '模型侧错误（没有错误文本）' }
}

const STREAM_BROKEN_RE = /\bterminated\b|websocket|socket hang up|econnreset|epipe|stream.{0,20}(closed|ended)|connection.{0,20}(closed|reset)/i
export const CONNECT_TIMEOUT_RE = /UND_ERR_CONNECT_TIMEOUT|connect timeout error|connect ETIMEDOUT/i
const TIMEOUT_RE = /timeout|timed out|etimedout|超时/i
const OVERLOAD_RE = /\b5\d\d\b|overloaded|overload|server error|service unavailable/i
const UNREACHABLE_RE = /fetch failed|connect|network|enotfound|econn[a-z]+|eai_again|ehostunreach|enetunreach|und_err_[a-z_]+|dns|tls|certificate/i
const CERTIFICATE_RE = /tls|certificate/i

export function isTransientModelError(errorText: unknown): boolean {
  const info = classifyModelError(errorText)
  if (info.kind !== 'retryable' || !info.text) return false
  if (STREAM_BROKEN_RE.test(info.text) || TIMEOUT_RE.test(info.text) || OVERLOAD_RE.test(info.text)) return true
  return UNREACHABLE_RE.test(info.text) && !CERTIFICATE_RE.test(info.text)
}

export const EMPTY_MODEL_ERROR_NOTICE = '模型请求失败：服务商未返回具体原因，无法判断是网络、额度还是请求问题。请查看运行日志，或稍后重试。'

export const TRUNCATED_OUTPUT_NOTICE = '模型输出达到单次长度上限，这条回复不完整。'

export type ModelErrorCause =
  | 'empty'
  | 'refused'
  | 'quotaRate'
  | 'quotaBalance'
  | 'quotaUsage'
  | 'auth'
  | 'authExpired'
  | 'context'
  | 'aborted'
  | 'request'
  | 'notInPlan'
  | 'truncated'
  | 'restart'
  | 'stream'
  | 'timeout'
  | 'overload'
  | 'unreachable'
  | 'hostSave'
  | 'unknown'

export function modelErrorCause(errorText: unknown): ModelErrorCause {
  const info = classifyModelError(errorText)
  if (!info.text) return 'empty'
  switch (info.kind) {
    case 'quota':
      if (info.quotaScope === 'rate') return 'quotaRate'
      return QUOTA_BALANCE_RE.test(info.text) ? 'quotaBalance' : 'quotaUsage'
    case 'retryable':
      if (STREAM_BROKEN_RE.test(info.text)) return /\b1012\b/.test(info.text) ? 'restart' : 'stream'
      if (TIMEOUT_RE.test(info.text)) return 'timeout'
      if (OVERLOAD_RE.test(info.text)) return 'overload'
      if (UNREACHABLE_RE.test(info.text)) return 'unreachable'
      return 'unknown'
    case 'auth':
      return OAUTH_REFRESH_RE.test(info.text) ? 'authExpired' : 'auth'
    case 'request':
      return NOT_IN_PLAN_RE.test(info.text) ? 'notInPlan' : 'request'
    default:
      return info.kind
  }
}

export function modelErrorResetTime(errorText: unknown): string {
  const text = modelErrorText(errorText)
  const hits = [...text.matchAll(/resets?\s+(?:at\s+)?([\d:.]+\s*[ap]\.?m\.?(?:\s*\([^)]+\))?)/gi)].map((m) => m[1].trim())
  const best = hits.find((h) => h.includes('(')) ?? hits[0]
  if (best) return best
  return text.match(/try again in\s*~?\s*([0-9]+(?:\.[0-9]+)?\s*(?:min(?:ute)?s?|hours?|hrs?|seconds?|秒|分钟|小时))/i)?.[1].trim() ?? ''
}

export function modelErrorNotice(errorText: unknown): string {
  const info = classifyModelError(errorText)
  if (!info.text) return EMPTY_MODEL_ERROR_NOTICE
  if (info.kind === 'truncated') return info.text
  let explanation: string
  switch (info.kind) {
    case 'refused': explanation = '服务商安全审核拦截了这轮请求。请检查请求内容与服务商政策；可换个模型继续，直接重发相同内容可能仍被拦截。'; break
    case 'quota': {
      if (info.quotaScope === 'rate') {
        explanation = '服务商返回限流。可能是请求太快，也可能是订阅额度窗口已满（部分服务商额度用尽时同样返回 429）。砚会核对用量窗口；窗口已满时可等恢复后自动续跑，否则稍候重试。'
      } else if (QUOTA_BALANCE_RE.test(info.text)) {
        explanation = '模型账户余额或额度不足。请充值或选择其他可用模型。'
      } else {
        const reset = quotaResetHint(info.text)
        explanation = `模型额度已用尽（达到套餐用量上限或额度窗口用尽）${reset ? `，${reset}` : ''}。请等待额度恢复后重试，或选择其他可用模型。`
      }
      break
    }
    case 'auth': {
      if (OAUTH_REFRESH_RE.test(info.text)) {
        const provider = oauthRefreshProvider(info.text)
        explanation = `${provider ? `${provider} 账号的` : '账号的'}登录已失效（令牌刷新失败）。请到 设置 → 模型 重新登录${provider ? ` ${provider} ` : '这个'}账号；若刚断过网，可稍后重试。`
      } else explanation = '模型认证或访问权限失败。请在设置中重新登录、检查凭证及模型访问权限。'
      break
    }
    case 'context': explanation = '请求超过模型的上下文或输入长度限制。请压缩会话、减少附件，或选择支持更长上下文的模型。'; break
    case 'aborted': explanation = '本轮请求已取消。已执行的工具操作可能保留，继续前请先核对进度。'; break
    case 'hostSave': return pick(`模型已完成回复，但未能写入本地会话记录，重启后本轮内容可能丢失。请查看详情，无需直接重跑模型。 原因：${info.text}`, `The model finished replying, but the turn could not be saved locally and may be missing after restart. Check the details instead of immediately rerunning the model. Reason: ${info.text}`)
    case 'request': explanation = NOT_IN_PLAN_RE.test(info.text)
      ? '该模型不在当前套餐内，无法使用（这不是登录问题，重新登录没有用）。请升级套餐，或选择套餐内的其他模型。'
      : '服务商拒绝了模型或请求配置。请核对模型 ID、接口地址、工具格式及不受支持的参数。'; break
    default:
      if (STREAM_BROKEN_RE.test(info.text)) {
        explanation = /\b1012\b/.test(info.text)
          ? '模型连接被关闭（WebSocket 1012：服务重启）。可稍后重试，继续前先核对已执行的工具。'
          : '模型连接或响应流意外中断。现有信息无法确认中断源，可检查网络后重试；继续前先核对已执行的工具。'
      } else if (TIMEOUT_RE.test(info.text)) {
        explanation = '等待模型响应超时。请检查网络、代理或 VPN 连接及服务商状态后重试。'
      } else if (OVERLOAD_RE.test(info.text)) {
        explanation = '模型服务暂时故障或过载。可稍后重试，或选择其他可用模型。'
      } else if (UNREACHABLE_RE.test(info.text)) {
        explanation = '无法连接模型服务。请检查网络、代理或 VPN 连接、接口地址及证书。'
      } else explanation = '模型请求失败，服务商返回了以下原因。请根据原文检查配置或服务状态。'
  }
  return `${explanation} 原因：${info.text}`
}

