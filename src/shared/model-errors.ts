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

const NOT_IN_PLAN_RE = /not[ _-]in[ _-](?:(?:your|the|this|current|a)[ _-])*(?:plan|subscription)|not (?:included|available|supported) (?:in|on|with) (?:your|the|this) (?:current )?(?:plan|subscription)|not supported when using codex with a chatgpt account|不在.{0,8}(?:套餐|订阅)/i

// 403 地区限制与 Gemini 的 FAILED_PRECONDITION 地区错误：重新登录、换 Key 都没用，归请求类只给换模型
const REGION_RE = /unsupported_country|country,? region,? or territory not supported|(?:user )?location is not supported|not available in your (?:country|region)/i
// 413：按字节计的请求体超限（多半是图片或附件），和按 token 计的上下文超限不是一回事
const TOO_LARGE_RE = /request_too_large|request entity too large|payload too large|\b413\b|maximum allowed number of bytes/i
// 月之暗面 429 engine_overloaded_error 是服务端过载，不是账户限流
const ENGINE_OVERLOAD_RE = /engine_overloaded|engine is currently overloaded/i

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
    kind: 'request',
    label: '地区不受支持',
    re: REGION_RE
  },
  {
    kind: 'retryable',
    label: '模型侧错误',
    re: ENGINE_OVERLOAD_RE
  },
  {
    kind: 'quota',
    label: '额度或限流',
    re: /\b(?:402|429)\b|rate[ _-]?limit|too many requests|quota|resource_exhausted|insufficient[ _](?:balance|funds|credit)|(?<![a-z])(?:balance|credits?)(?![a-z])|usage limit|extra usage|plan limits?|spend limit|key limit exceeded|out of budget|budget exceeded|arrearage|billing_error|exhausted your capacity|used all|free requests?|requests for today|额度|配额|余额|限流|欠费|使用上限|限额|速率限制/i
  },
  {
    kind: 'auth',
    label: '认证或权限',
    re: /\b401\b|\b403\b|oauth (?:token )?refresh failed|token refresh (?:failed|unauthorized)|invalid_grant|refresh[ _-]?token.{0,40}(?:expired|invalid|revoked|not found|reused)|unauthorized|unauthenticated|forbidden|invalid[ _-](?:x-)?api[ _-]key|api[ _-]key[ _-]invalid|api key not valid|authentication|permission_(?:error|denied)|does not have permission|credentials?[ _-]?(?:validation|verification)|(?:validate|verify|validating) (?:the )?credentials?|credentials?.{0,20}(?:failed|invalid|rejected|expired|revoked)|invalid[ _-]credentials?|insufficient permissions|token.{0,12}expired|not logged in|登录|凭证|密钥|身份验证/i
  },
  {
    kind: 'context',
    label: '请求体积超限',
    re: TOO_LARGE_RE
  },
  {
    kind: 'context',
    label: '上下文超限',
    re: /context[ _-](length|window|limit)|too many tokens|maximum context|token limit|(?:prompt|input|request|message|messages|conversation) (?:is |are )?too long|input token count.{0,40}exceeds|exceeds the maximum number of tokens|上下文.{0,6}(超|过|长)|超长|输入过长/i
  },
  {
    kind: 'request',
    label: '模型或请求配置不受支持',
    re: /model.{0,50}(not found|does not exist|not available|not supported|unsupported)|unknown model|model_not_found|not_found_error|invalid_request_error|invalid (request|parameter|argument)|unsupported (parameter|value|model|tool)|tool.{0,40}(schema|invalid|mismatch)|\b(?:400|404|422)\b|模型.{0,8}(不存在|不支持)|参数.{0,8}(错误|无效)/i
  },
  {
    kind: 'aborted',
    label: '本轮被取消',
    re: /\b(aborted by user|(request|operation) (was )?aborted)\b|AbortError|用户取消|主动取消|已取消|已中止|本轮被取消/i
  }
]

// Gemini 的 429 一律写「exceeded your current quota…billing details」，真正的区别在配额指标：每分钟的是限流，每天的是日额度，都不是余额
const GOOGLE_QUOTA_METRIC_RE = /quota exceeded for (?:quota )?metric/i
const GOOGLE_DAY_METRIC_RE = /per ?day/i
const GOOGLE_RATE_METRIC_RE = /per ?minute|please retry in \d/i
const QUOTA_USAGE_RE = /usage limit|extra usage|plan limits?|session limit|used all|free requests?|requests for today|weekly limit|hourly limit|5[ _-]?hour|five[ _-]?hour|resets?\s+(?:at|in|after)\b|exhausted your capacity|quota will reset|per ?day|daily|额度|配额|余额|(?<![a-z])(?:balance|credits?|funds)(?![a-z])|套餐|用量上限|使用上限|限额/i
const QUOTA_RATE_RE = /rate[ _-]?limit|too many requests|resource_exhausted|requests?\s+per\s+(?:minute|second|hour)|concurren|限流|频率|并发/i
const QUOTA_BALANCE_RE = /insufficient[ _](?:balance|funds|credit|quota)|exceeded your current quota|billing details|billing_error|(?<![a-z])(?:balance|credits?|funds)(?![a-z])|\b402\b|extra usage|spend limit|key limit exceeded|specified (?:api )?usage limits?|out of budget|budget exceeded|arrearage|free tier.{0,30}exhausted|余额|充值|欠费/i

type QuotaKind = 'rate' | 'usage' | 'balance'

function quotaKindOf(text: string): QuotaKind {
  if (GOOGLE_QUOTA_METRIC_RE.test(text)) return !GOOGLE_DAY_METRIC_RE.test(text) && GOOGLE_RATE_METRIC_RE.test(text) ? 'rate' : 'usage'
  if (QUOTA_BALANCE_RE.test(text)) return 'balance'
  if (QUOTA_USAGE_RE.test(text)) return 'usage'
  if (QUOTA_RATE_RE.test(text) || /\b429\b/.test(text)) return 'rate'
  return 'usage'
}

export function isQuotaBalanceText(text: string): boolean {
  return quotaKindOf(text) === 'balance'
}

function quotaScopeOf(text: string): ModelErrorQuotaScope {
  return quotaKindOf(text) === 'rate' ? 'rate' : 'usage'
}

function quotaResetHint(text: string): string {
  const reset = resetTimeOf(text)
  if (!reset) return ''
  return reset.after ? pick(`${reset.value}后恢复`, `resets in ${reset.value}`) : pick(`恢复时间：${reset.value}`, `resets ${reset.value}`)
}

function resetTimeOf(text: string): { value: string; after: boolean } | null {
  const hits = [...text.matchAll(/resets?\s+(?:at\s+)?([\d:.]+\s*[ap]\.?m\.?(?:\s*\([^)]+\))?)/gi)].map((m) => m[1].trim())
  const best = hits.find((h) => h.includes('(')) ?? hits[0]
  if (best) return { value: best, after: false }
  const after = text.match(/(?:try again in|reset after)\s*~?\s*([0-9]+(?:\.[0-9]+)?\s*(?:min(?:ute)?s?|hours?|hrs?|seconds?|秒|分钟|小时)|\d+h(?:\d+m)?(?:\d+s)?|\d+m(?:\d+s)?)/i)
  if (after) return { value: after[1].trim(), after: true }
  const at = text.match(/将在\s*(\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}(?::\d{2})?)\s*重置/) // 智谱套餐 5 小时、每周额度
  return at ? { value: at[1], after: false } : null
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
  // Anthropic 流内错误只带 {type, error: {type, message}}，错误类别只在 type 里
  const parts = ['status', 'code', 'type', 'message', 'error', 'error_description', 'detail', 'cause']
    .map(key => key === 'type' && box[key] === 'error' ? '' : typeof box[key] === 'number' ? String(box[key]) : modelErrorText(box[key], depth + 1))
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
// 服务商自己处理超时（504、408、Anthropic timeout_error、Google DEADLINE_EXCEEDED），本机网络没问题
const SERVER_TIMEOUT_RE = /timeout_error|deadline[ _]exceeded|deadline expired|\b(?:408|504)\b|gateway time-?out/i
const TIMEOUT_RE = /timeout|timed out|etimedout|超时/i
const OVERLOAD_RE = /\b5\d\d\b|overloaded|overload|server error|service unavailable|server_error|api_error|error occurred while processing your request|\bunavailable\b/i
const UNREACHABLE_RE = /fetch failed|connect|network|enotfound|econn[a-z]+|eai_again|ehostunreach|enetunreach|und_err_[a-z_]+|dns|tls|certificate/i
const CERTIFICATE_RE = /tls|certificate/i
const PERMISSION_RE = /permission_(?:error|denied)|does not have permission|insufficient permissions|not have access/i
// Gemini 泄露、停用的 Key 也返回 PERMISSION_DENIED，这时要换 Key，不是去查权限
const KEY_REVOKED_RE = /leaked|(?:been|was|is) (?:blocked|suspended|disabled|revoked)|denied access/i
// Codex 等登录态会话过期时不经过令牌刷新，直接提示重新登录
const SIGN_IN_AGAIN_RE = /(?:sign(?:ing)?|log(?:ging)?) in again|token.{0,20}(?:expired|invalidated)|session.{0,12}expired/i

export function isTransientModelError(errorText: unknown): boolean {
  const info = classifyModelError(errorText)
  if (info.kind !== 'retryable' || !info.text) return false
  if (STREAM_BROKEN_RE.test(info.text) || SERVER_TIMEOUT_RE.test(info.text) || TIMEOUT_RE.test(info.text) || OVERLOAD_RE.test(info.text)) return true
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
  | 'permission'
  | 'region'
  | 'context'
  | 'tooLarge'
  | 'aborted'
  | 'request'
  | 'notInPlan'
  | 'truncated'
  | 'restart'
  | 'stream'
  | 'serverTimeout'
  | 'timeout'
  | 'overload'
  | 'unreachable'
  | 'hostSave'
  | 'unknown'

function causeOf(info: ModelErrorInfo): ModelErrorCause {
  if (!info.text) return 'empty'
  switch (info.kind) {
    case 'quota':
      if (info.quotaScope === 'rate') return 'quotaRate'
      return isQuotaBalanceText(info.text) ? 'quotaBalance' : 'quotaUsage'
    case 'retryable':
      if (STREAM_BROKEN_RE.test(info.text)) return /\b1012\b/.test(info.text) ? 'restart' : 'stream'
      if (SERVER_TIMEOUT_RE.test(info.text)) return 'serverTimeout'
      if (TIMEOUT_RE.test(info.text)) return 'timeout'
      if (OVERLOAD_RE.test(info.text) || ENGINE_OVERLOAD_RE.test(info.text)) return 'overload'
      if (UNREACHABLE_RE.test(info.text)) return 'unreachable'
      return 'unknown'
    case 'auth':
      if (OAUTH_REFRESH_RE.test(info.text) || SIGN_IN_AGAIN_RE.test(info.text)) return 'authExpired'
      if (PERMISSION_RE.test(info.text) && !KEY_REVOKED_RE.test(info.text) && !/\b401\b|unauthenticated|unauthorized/i.test(info.text)) return 'permission'
      return 'auth'
    case 'context':
      return TOO_LARGE_RE.test(info.text) ? 'tooLarge' : 'context'
    case 'request':
      if (NOT_IN_PLAN_RE.test(info.text)) return 'notInPlan'
      return REGION_RE.test(info.text) ? 'region' : 'request'
    default:
      return info.kind
  }
}

export function modelErrorCause(errorText: unknown): ModelErrorCause {
  return causeOf(classifyModelError(errorText))
}

export function modelErrorResetTime(errorText: unknown): string {
  return resetTimeOf(modelErrorText(errorText))?.value ?? ''
}

export function modelErrorNotice(errorText: unknown): string {
  const info = classifyModelError(errorText)
  if (!info.text) return EMPTY_MODEL_ERROR_NOTICE
  if (info.kind === 'truncated') return info.text
  let explanation: string
  switch (causeOf(info)) {
    case 'refused': explanation = '服务商安全审核拦截了这轮请求。请检查请求内容与服务商政策；可换个模型继续，直接重发相同内容可能仍被拦截。'; break
    case 'quotaRate': explanation = '服务商返回限流。可能是请求太快，也可能是订阅额度窗口已满（部分服务商额度用尽时同样返回 429）。砚会核对用量窗口；窗口已满时可等恢复后自动续跑，否则稍候重试。'; break
    case 'quotaBalance': explanation = pick('账户余额不足，或达到了服务商后台设置的花费上限。请充值、调高上限，或选择其他可用模型。', 'The account is out of credit or has reached a spend limit set with the provider. Top up, raise the limit, or pick another model.'); break
    case 'quotaUsage': {
      const reset = quotaResetHint(info.text)
      explanation = `模型额度已用尽（达到套餐用量上限或额度窗口用尽）${reset ? `，${reset}` : ''}。请等待额度恢复后重试，或选择其他可用模型。`
      break
    }
    case 'authExpired': {
      const provider = oauthRefreshProvider(info.text)
      explanation = OAUTH_REFRESH_RE.test(info.text)
        ? `${provider ? `${provider} 账号的` : '账号的'}登录已失效（令牌刷新失败）。请到 设置 → 模型 重新登录${provider ? ` ${provider} ` : '这个'}账号；若刚断过网，可稍后重试。`
        : pick('账号登录已过期。请到 设置 → 模型 重新登录这个账号。', 'The sign-in has expired. Sign in to this account again in Settings → Models.')
      break
    }
    case 'region': explanation = pick('服务商不向当前所在地区提供服务（按网络出口判断，与登录和 Key 无关）。请换代理节点，或选择其他服务商的模型。', 'The provider does not serve your current region (judged by your network exit, not your sign-in or key). Switch proxy, or pick a model from another provider.'); break
    case 'permission': explanation = pick('凭证有效，但这个 Key 或账号没有权限使用该模型或接口。请到服务商后台检查权限，或换一个有权限的 Key。', 'The credential is valid, but this key or account lacks access to this model or endpoint. Check its permissions with the provider, or use another key.'); break
    case 'auth': explanation = '模型认证失败：Key 无效、已过期或已被吊销，或账号登录失效。请到设置换 Key 或重新登录。'; break
    case 'tooLarge': explanation = pick('请求体积超过服务商上限（按字节计，多半是图片或附件太大）。请减少图片或附件后重试。', 'The request is larger than the provider allows (by size in bytes, usually images or attachments). Remove some and retry.'); break
    case 'context': explanation = '请求超过模型的上下文或输入长度限制。请压缩会话、减少附件，或选择支持更长上下文的模型。'; break
    case 'aborted': explanation = '本轮请求已取消。已执行的工具操作可能保留，继续前请先核对进度。'; break
    case 'hostSave': return pick(`模型已完成回复，但未能写入本地会话记录，重启后本轮内容可能丢失。请查看详情，无需直接重跑模型。 原因：${info.text}`, `The model finished replying, but the turn could not be saved locally and may be missing after restart. Check the details instead of immediately rerunning the model. Reason: ${info.text}`)
    case 'notInPlan': explanation = '该模型不在当前套餐内，无法使用（这不是登录问题，重新登录没有用）。请升级套餐，或选择套餐内的其他模型。'; break
    case 'request': explanation = '服务商拒绝了模型或请求配置。请核对模型 ID、接口地址、工具格式及不受支持的参数。'; break
    case 'restart': explanation = '模型连接被关闭（WebSocket 1012：服务重启）。可稍后重试，继续前先核对已执行的工具。'; break
    case 'stream': explanation = '模型连接或响应流意外中断。现有信息无法确认中断源，可检查网络后重试；继续前先核对已执行的工具。'; break
    case 'serverTimeout': explanation = pick('服务商处理这轮请求超时（问题在服务端，不是本机网络）。可稍后重试，或选择其他可用模型。', 'The provider timed out while processing this request (a server-side problem, not your network). Retry later, or pick another model.'); break
    case 'timeout': explanation = '等待模型响应超时。请检查网络、代理或 VPN 连接及服务商状态后重试。'; break
    case 'overload': explanation = '模型服务暂时故障或过载。可稍后重试，或选择其他可用模型。'; break
    case 'unreachable': explanation = '无法连接模型服务。请检查网络、代理或 VPN 连接、接口地址及证书。'; break
    default: explanation = '模型请求失败，服务商返回了以下原因。请根据原文检查配置或服务状态。'
  }
  return `${explanation} 原因：${info.text}`
}
