import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await runModelErrorTests(ok, {
    shared: await compile('src/shared/model-errors.ts', { platform: 'neutral' }),
    normalize: await compile('src/main/normalize.ts', { platform: 'neutral' }),
    projector: await compile('src/main/session-items/projector.ts', { platform: 'neutral' })
  })
})

export async function runModelErrorTests(ok, modules) {
  const { shared } = modules
  const cases = [
    ['429 Too Many Requests', 'quota'],
    ["You've used all 100 free requests for today", 'quota'],
    ['Rate limit exceeded', 'quota'],
    ['insufficient balance', 'quota'],
    ['429 配额已用尽', 'quota'],
    ['401 Unauthorized', 'auth'],
    ['403 Forbidden', 'auth'],
    ['invalid api key', 'auth'],
    ['Authentication failed: not logged in', 'auth'],
    ['请先登录', 'auth'],
    ['maximum context length is 128000 tokens', 'context'],
    ['prompt is too long', 'context'],
    ['上下文超过上限', 'context'],
    ['Request aborted', 'aborted'],
    ['已取消', 'aborted'],
    ['aborted by user', 'aborted'],
    ['RequestAbortedError: AbortError', 'aborted'],
    ['upstream request cancelled', 'retryable'],
    ['ECONNRESET', 'retryable'],
    ['insufficient credit balance', 'quota'],
    ['400 {"type":"error","error":{"type":"invalid_request_error","message":"Third-party apps now draw from your extra usage, not your plan limits. Add more at claude.ai/settings/usage and keep going."}}', 'quota'],
    [
      'Codex error: This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request. If you’re doing authorized security work that requires more cyber permissive safeguards, apply for Daybreak access via https://platform.openai.com/settings/organization/status-and-access before retrying.',
      'refused'
    ],
    ['400 Invalid prompt: your prompt was flagged as potentially violating our usage policy', 'refused'],
    ["The response was filtered due to the prompt triggering Azure OpenAI's content management policy", 'refused'],
    ['finish_reason: content_filter', 'refused'],
    ['Response was blocked due to SAFETY', 'refused'],
    ['Content Exists Risk', 'refused'],
    ['The request was rejected because it was considered high risk', 'refused'],
    ['data_inspection_failed: Input data may contain inappropriate content.', 'refused'],
    ['系统检测到输入或生成内容可能包含不安全或敏感内容', 'refused'],
    ['WebSocket error', 'retryable'],
    ['Internal Server Error (500)', 'retryable'],
    ['socket hang up', 'retryable'],
    ['fetch failed', 'retryable'],
    ['', 'retryable']
  ]
  for (const [text, kind] of cases) {
    const info = shared.classifyModelError(text)
    ok(info.kind === kind, `分类「${text.slice(0, 34) || '(空)'}」→ ${kind}（实际 ${info.kind}）`)
  }
  ok(shared.classifyModelError(null).kind === 'retryable', '缺失错误文本归入通用错误类别')
  ok(/429/.test(shared.classifyModelError('429 Too Many Requests').text), '保留原始错误文本（排障要看）')
  ok(shared.classifyModelError('429 too many requests').kind === 'quota', '大小写不敏感')

  const flagged = 'Codex error: This content was flagged for possible cybersecurity risk.'
  const refusedNotice = shared.modelErrorNotice(flagged)
  ok(/安全审核/.test(refusedNotice) && /换个模型/.test(refusedNotice), `安全审核拦截说清原因与出路（${refusedNotice}）`)
  ok(/连接或响应流意外中断/.test(shared.modelErrorNotice('WebSocket error')), '连接错误说明中断原因')
  ok(/未返回具体原因/.test(shared.modelErrorNotice(undefined)), '没有原文时明确未知，不编造原因')
  const windowLimit = "Claude rate limit (five_hour) — resets 10:30:00 pm: You've hit your session limit · resets 10:30pm (Australia/Sydney)"
  const windowNotice = shared.modelErrorNotice(windowLimit)
  ok(shared.classifyModelError(windowLimit).kind === 'quota', '会话窗口额度用尽归入额度类')
  ok(shared.classifyModelError(windowLimit).quotaScope === 'usage', '窗口额度用尽与请求频率限流分开')
  ok(/额度已用尽/.test(windowNotice) && /恢复时间：10:30pm/.test(windowNotice), `额度用尽说清原因与恢复时间（${windowNotice}）`)
  ok(!/降低并发/.test(windowNotice) && !/请求频率/.test(windowNotice), '额度用尽不误报成请求频率限流')
  ok(shared.classifyModelError('429 Too Many Requests').quotaScope === 'rate', '429 仍归入频率限流')

  const openaiQuotaMessage = 'You exceeded your current quota, please check your plan and billing details. For more information on this error, read the docs: https://platform.openai.com/docs/guides/error-codes/api-errors.'
  for (const raw of [
    `429 ${openaiQuotaMessage}`,
    `429 {"error":{"message":"${openaiQuotaMessage}","type":"insufficient_quota","param":null,"code":"insufficient_quota"}}`,
    { status: 429, error: { code: 'insufficient_quota', message: openaiQuotaMessage } },
    '429 insufficient_quota',
    'Error code: 429 - insufficient_quota'
  ]) {
    const label = typeof raw === 'string' ? raw.slice(0, 48) : JSON.stringify(raw).slice(0, 48)
    const info = shared.classifyModelError(raw)
    ok(info.kind === 'quota' && info.quotaScope === 'usage', `OpenAI insufficient_quota 不归入频率限流：${label}`, [info.kind, info.quotaScope])
    ok(shared.modelErrorCause(raw) === 'quotaBalance', `OpenAI insufficient_quota → quotaBalance：${label}`, shared.modelErrorCause(raw))
    ok(/充值/.test(shared.modelErrorNotice(raw)), `OpenAI insufficient_quota 提示充值或换模型：${label}`)
  }
  for (const raw of [
    '429 {"error":{"message":"Rate limit reached for gpt-4o in organization org-x on requests per min (RPM): Limit 3, Used 3, Requested 1. Please try again in 20s.","type":"requests","param":null,"code":"rate_limit_exceeded"}}',
    '429 Rate limit reached for default-gpt-3.5-turbo in organization org-x on requests per min. Limit: 3 / min. Please try again in 20s. Please add a payment method to your account to increase your rate limit. Visit https://platform.openai.com/account/billing to add a payment method.',
    'rate_limit_exceeded',
    '429 Too Many Requests',
    'Too many requests per minute'
  ]) {
    ok(shared.modelErrorCause(raw) === 'quotaRate', `真正的限流仍是 quotaRate：${raw.slice(0, 48)}`, shared.modelErrorCause(raw))
  }
  for (const [raw, cause] of [
    ['400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}', 'quotaBalance'],
    ['402 Insufficient Balance', 'quotaBalance'],
    ['insufficient balance', 'quotaBalance'],
    ['402 This request requires more credits, or fewer max_tokens.', 'quotaBalance'],
    ['400 Third-party apps now draw from your extra usage, not your plan limits.', 'quotaBalance'],
    ['429 配额已用尽', 'quotaUsage'],
    ['You have hit your ChatGPT usage limit (plus plan). Try again in ~76 min.', 'quotaUsage']
  ]) {
    ok(shared.modelErrorCause(raw) === cause, `已有额度文案分类不变：${raw.slice(0, 48)} → ${cause}`, shared.modelErrorCause(raw))
  }

  for (const [raw, expected] of [
    ['terminated', /响应流意外中断/],
    ['insufficient balance', /余额/],
    ['WebSocket closed 1012', /服务重启/],
    ['You have hit your ChatGPT usage limit (plus plan). Try again in ~76 min.', /套餐用量上限/],
    ['429 Too Many Requests', /限流.*用量窗口/],
    ['Rate limit exceeded, please slow down', /限流.*用量窗口/],
    ['401 invalid api key', /重新登录/],
    ['context_length_exceeded: maximum context length', /压缩会话/],
    ['503 overloaded', /故障或过载/],
    ['ETIMEDOUT', /响应超时/],
    ['upstream connect error: Connection refused', /无法连接模型服务/],
    ['404 model_not_found', /模型 ID/],
    ['400 unsupported parameter temperature', /不受支持的参数/]
  ]) {
    const result = shared.modelErrorNotice(raw)
    ok(expected.test(result) && result.includes(raw), `错误保留原因与处理建议：${raw}`)
  }

  // 各家官方文档里的状态码与报错原文（见 inkstone-error-copy 对照表），逐条锁定归因
  for (const [raw, cause] of [
    ["403: {\"message\":\"Country, region, or territory not supported\",\"type\":\"request_forbidden\",\"param\":null,\"code\":\"unsupported_country_region_territory\"}", "region"],
    ["429: {\"message\":\"Your project reached its enforced spend limit.\",\"code\":\"project_spend_limit_exceeded\"}", "quotaBalance"],
    ["429: {\"message\":\"Your project API key reached its monthly hard spend limit.\",\"code\":\"api_key_spend_limit_exceeded\"}", "quotaBalance"],
    ["429: {\"message\":\"Your request rate increased too quickly. Please slow down.\",\"type\":\"rate_limit_error\",\"code\":\"slow_down\"}", "quotaRate"],
    ["400: {\"message\":\"Invalid 'tools[0].function.description': string too long. Expected a string with maximum length 1024, but got a string with length 2000 instead.\",\"type\":\"invalid_request_error\",\"code\":\"string_above_max_length\"}", "request"],
    ["402 {\"type\":\"error\",\"error\":{\"type\":\"billing_error\",\"message\":\"There is an issue with your billing or payment information.\"}}", "quotaBalance"],
    ["403 {\"type\":\"error\",\"error\":{\"type\":\"permission_error\",\"message\":\"Your API key does not have permission to use the specified resource.\"}}", "permission"],
    ["413 {\"type\":\"error\",\"error\":{\"type\":\"request_too_large\",\"message\":\"Request exceeds the maximum allowed number of bytes.\"}}", "tooLarge"],
    ["400 {\"type\":\"error\",\"error\":{\"type\":\"invalid_request_error\",\"message\":\"You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.\"}}", "quotaBalance"],
    ["504 {\"type\":\"error\",\"error\":{\"type\":\"timeout_error\",\"message\":\"Request timed out\"}}", "serverTimeout"],
    ["{\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"invalid x-api-key\"}}", "auth"],
    ["{\"type\":\"error\",\"error\":{\"type\":\"invalid_request_error\",\"message\":\"messages.1.content.0: unexpected tool_use_id\"}}", "request"],
    ["400 {\"type\":\"error\",\"error\":{\"type\":\"invalid_request_error\",\"message\":\"`max_tokens` must be greater than `thinking.budget_tokens`\"}}", "request"],
    ["{\"error\":{\"code\":403,\"message\":\"Your API key was reported as leaked. Please use another API key.\",\"status\":\"PERMISSION_DENIED\"}}", "auth"],
    ["{\"error\":{\"code\":400,\"message\":\"User location is not supported for the API use.\",\"status\":\"FAILED_PRECONDITION\"}}", "region"],
    ["{\"error\":{\"code\":400,\"message\":\"Gemini API free tier is not available in your country. Please enable billing on your project in Google AI Studio.\",\"status\":\"FAILED_PRECONDITION\"}}", "region"],
    ["{\"error\":{\"code\":429,\"message\":\"You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.\\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 5, model: gemini-2.5-pro\\nPlease retry in 32.5s.\",\"status\":\"RESOURCE_EXHAUSTED\"}}", "quotaRate"],
    ["{\"error\":{\"code\":429,\"message\":\"You exceeded your current quota, please check your plan and billing details.\\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 100, model: gemini-2.5-pro, quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier\",\"status\":\"RESOURCE_EXHAUSTED\"}}", "quotaUsage"],
    ["{\"error\":{\"code\":400,\"message\":\"The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).\",\"status\":\"INVALID_ARGUMENT\"}}", "context"],
    ["{\"error\":{\"code\":504,\"message\":\"Deadline expired before operation could complete.\",\"status\":\"DEADLINE_EXCEEDED\"}}", "serverTimeout"],
    ["RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 2h30m5s.", "quotaUsage"],
    ["RESOURCE_EXHAUSTED (code 429): Quota exceeded for quota metric 'Gemini 2.5 Pro Requests' and limit 'Gemini 2.5 Pro Requests per day per user per tier'", "quotaUsage"],
    ["DEADLINE_EXCEEDED (code 504): Deadline exceeded", "serverTimeout"],
    ["Provided authentication token is expired. Please try signing in again.", "authExpired"],
    ["The 'gpt-5.5-pro' model is not supported when using Codex with a ChatGPT account.", "notInPlan"],
    ["Codex error: An error occurred while processing your request. You can retry your request, or contact us through our help center at help.openai.com if the error persists.", "overload"],
    ["Codex SSE response headers timed out after 60000ms", "timeout"],
    ["403: {\"message\":\"Key limit exceeded (total limit). Manage it using https://openrouter.ai/settings/keys\",\"code\":403}", "quotaBalance"],
    ["408: {\"message\":\"Request timed out\",\"code\":408}", "serverTimeout"],
    ["429: {\"error\":{\"message\":\"The engine is currently overloaded, please try again later\",\"type\":\"engine_overloaded_error\"}}", "overload"],
    ["429: {\"error\":{\"message\":\"Your account org-x request reached organization max RPM: 3, please try again after 1 seconds\",\"type\":\"rate_limit_reached_error\"}}", "quotaRate"],
    ["429: {\"error\":{\"code\":\"1302\",\"message\":\"您的账户已达到速率限制，请您控制请求频率\"}}", "quotaRate"],
    ["429: {\"error\":{\"code\":\"1308\",\"message\":\"已达到 5 小时的使用上限。您的限额将在 2026-12-20 03:00:00 重置。\"}}", "quotaUsage"],
    ["429: {\"error\":{\"code\":\"1310\",\"message\":\"已达到每周/每月使用上限。您的限额将在 2026-12-27 00:00:00 重置。\"}}", "quotaUsage"],
    ["400: {\"error\":{\"code\":\"1261\",\"message\":\"Prompt 超长\"}}", "context"],
    ["429: {\"error\":{\"code\":\"1112\",\"message\":\"您的账户已欠费，请充值后重试。\"}}", "quotaBalance"],
    ["400: {\"error\":{\"code\":\"Arrearage\",\"message\":\"Access denied, please make sure your account is in good standing.\"}}", "quotaBalance"],
    ["403: {\"error\":{\"code\":\"AllocationQuota.FreeTierOnly\",\"message\":\"The free tier of the model has been exhausted.\"}}", "quotaBalance"],
    ["502 Bad Gateway: upstream load balancer error", "overload"],
    ["401: {\"message\":\"Incorrect API key provided: sk-abc. You can find your API key at https://platform.openai.com/account/api-keys.\",\"type\":\"invalid_request_error\",\"param\":null,\"code\":\"invalid_api_key\"}", "auth"],
    ["402: {\"error\":{\"message\":\"Insufficient Balance\",\"type\":\"unknown_error\"}}", "quotaBalance"],
  ]) {
    ok(shared.modelErrorCause(raw) === cause, `供应商原文归因：${raw.slice(0, 60)} → ${cause}`, shared.modelErrorCause(raw))
  }
  ok(!shared.isTransientModelError('429: {"error":{"message":"Your project reached its enforced spend limit.","code":"project_spend_limit_exceeded"}}'), '花费上限不当作限流反复重试')
  ok(shared.isTransientModelError('429: {"error":{"message":"The engine is currently overloaded, please try again later","type":"engine_overloaded_error"}}'), '月之暗面引擎过载按瞬时错误续跑')
  ok(!shared.isAuthRejected('403: {"message":"Country, region, or territory not supported","code":"unsupported_country_region_territory"}') && !shared.apiKeyLooksUnusable('403: {"message":"Country, region, or territory not supported","code":"unsupported_country_region_territory"}'), '地区限制不触发认证闪断续跑或换 Key')
  ok(shared.modelErrorResetTime('RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 2h30m5s.') === '2h30m5s', '读出 Antigravity 额度恢复时长')
  ok(shared.modelErrorResetTime('429: {"error":{"code":"1308","message":"已达到 5 小时的使用上限。您的限额将在 2026-12-20 03:00:00 重置。"}}') === '2026-12-20 03:00:00', '读出智谱套餐额度重置时间')
  ok(/代理节点/.test(shared.modelErrorNotice('{"error":{"code":400,"message":"User location is not supported for the API use.","status":"FAILED_PRECONDITION"}}')), '地区限制提示换代理节点，不提示核对参数')
  ok(!/网络、代理或 VPN/.test(shared.modelErrorNotice('504 {"type":"error","error":{"type":"timeout_error","message":"Request timed out"}}')), '服务端超时不让人查本机网络')
  ok(shared.classifyModelError('You have hit your ChatGPT usage limit').kind === 'quota', 'ChatGPT 套餐上限识别为额度错误')
  ok(shared.classifyModelError('400 unsupported parameter').kind === 'request', '参数错误不当成网络错误反复重试')
  ok(shared.classifyModelError('403 insufficient permissions').kind === 'auth', '权限不足不误判成额度不足')
  for (const text of ['403 {"type":"error","error":{"type":"permission_error","message":"MODEL_NOT_IN_PLAN: Claude Sonnet 5 available in Pro and above plans or extra usage"}}', '403 MODEL_NOT_IN_PLAN', '403 this model is not in your plan', 'Forbidden: model not included in your plan', '该模型不在当前套餐内']) {
    const info = shared.classifyModelError(text)
    ok(info.kind === 'request', `模型不在套餐归为请求类：${text.slice(0, 40)}`, info.kind)
    ok(shared.modelErrorCause(text) === 'notInPlan', `模型不在套餐有单独原因：${text.slice(0, 40)}`)
    const notice = shared.modelErrorNotice(text)
    ok(/不在当前套餐/.test(notice) && !/重新登录、检查凭证/.test(notice), `提示套餐问题而不是认证失败：${text.slice(0, 40)}`)
    ok(!shared.isAuthRejected(text) && !shared.apiKeyLooksUnusable(text) && !shared.isOAuthRefreshFailure(text) && !shared.isTransientModelError(text), `不触发 401 补救、换 Key、换号或临时错误续跑：${text.slice(0, 40)}`)
  }
  ok(shared.classifyModelError('403 Forbidden').kind === 'auth' && shared.modelErrorCause('403 Forbidden') === 'auth', '普通 403 仍按认证或权限处理')
  ok(shared.classifyModelError('403 insufficient permissions for this resource').kind === 'auth', '权限不足仍是认证类，不被套餐规则吞掉')
  ok(shared.classifyModelError('You have hit your plan limits').kind === 'quota', '套餐用量上限仍是额度类')
  ok(shared.classifyModelError('400 unsupported parameter').kind === 'request' && shared.modelErrorCause('400 unsupported parameter') === 'request', '普通请求类错误不变')
  for (const text of ['503 credential validation failed', '503 {"error":{"message":"Credential validation failed"}}', 'invalid credentials', 'failed to validate credentials', 'credentials expired']) {
    const info = shared.classifyModelError(text)
    ok(info.kind === 'auth', `credential 校验失败归入认证类：${text.slice(0, 40)}`, info.kind)
    ok(shared.modelErrorCause(text) === 'auth' && /换 Key 或重新登录/.test(shared.modelErrorNotice(text)) && !/过载/.test(shared.modelErrorNotice(text)), `提示认证问题而不是服务过载：${text.slice(0, 40)}`)
    ok(!shared.isTransientModelError(text), `认证类不当作临时错误续跑：${text.slice(0, 40)}`)
    ok(!shared.isAuthRejected(text) && !shared.apiKeyLooksUnusable(text), `只改提示归类，不触发 401 补救或换 Key：${text.slice(0, 40)}`)
  }
  for (const text of ['503 Service Unavailable', '503 (no body)', '529 Overloaded', 'credit balance is too low']) {
    ok(shared.modelErrorCause(text) !== 'auth', `其他 503 与额度文案不受影响：${text}`)
  }
  ok(shared.modelErrorCause('503 Service Unavailable') === 'overload' && shared.isTransientModelError('503 Service Unavailable'), '普通 503 仍提示过载并可续跑')
  ok(shared.isTransientModelError('ECONNRESET'), 'ECONNRESET 是可重试的临时错误')
  ok(!shared.isTransientModelError('upstream request cancelled'), '上游取消不当作临时错误自动重试')
  ok(shared.isAuthRejected('401 {"type":"error","error":{"type":"authentication_error","message":"Invalid authentication credentials"},"request_id":"req_x"}'), 'Anthropic 401 认证拒绝识别为可续跑一次的认证闪断')
  ok(!shared.isAuthRejected('403 Forbidden: insufficient permissions'), '403 权限不足不当作认证闪断')
  ok(!shared.isAuthRejected('429 rate limit'), '限流不当作认证闪断')
  for (const text of ['OAuth refresh failed for anthropic', 'OAuth refresh failed for openai-codex: Error: 400 {"error":"invalid_grant","error_description":"Refresh token expired"}', 'invalid_grant', 'Kimi Code token refresh unauthorized (status 401)', 'refresh token has been revoked']) {
    ok(shared.classifyModelError(text).kind === 'auth', `OAuth 刷新失败认成认证错误：${text}`)
    ok(shared.isOAuthRefreshFailure(text) && shared.isAuthRejected(text), `OAuth 刷新失败可走 401 补救与换号：${text}`)
    ok(shared.modelErrorCause(text) === 'authExpired', `OAuth 刷新失败单独给出重新登录提示：${text}`)
  }
  const refreshNotice = shared.modelErrorNotice('OAuth refresh failed for anthropic')
  ok(/登录已失效/.test(refreshNotice) && /设置 → 模型/.test(refreshNotice) && refreshNotice.includes('anthropic') && refreshNotice.includes('原因：OAuth refresh failed for anthropic'), '提示到设置里重新登录对应服务商的账号，并保留原文', refreshNotice)
  ok(!/abc123/.test(shared.modelErrorNotice('OAuth refresh failed for anthropic: refresh_token=abc123')), '刷新失败原文里的刷新令牌被遮掉')
  ok(!shared.isOAuthRefreshFailure('401 Unauthorized') && shared.modelErrorCause('401 Unauthorized') === 'auth', '普通 401 仍是通用认证提示')
  ok(shared.classifyModelError('OAuth refresh failed for anthropic: 429 rate limit').kind === 'quota', '刷新接口被限流仍按限流处理')
  for (const [text, cause] of [
    ['OAuth refresh failed for anthropic: fetch failed', 'unreachable'],
    ['OAuth refresh failed for openai-codex: Error: read ECONNRESET', 'stream'],
    ['OAuth refresh failed for openai-codex: connect ETIMEDOUT 104.18.0.1:443', 'timeout'],
    ['OAuth refresh failed for anthropic: TimeoutError: The operation was aborted due to timeout', 'timeout'],
    ['OAuth refresh failed for github-copilot: User OAuth refresh failed (HTTP 503): upstream unavailable', 'overload'],
    ['OAuth refresh failed for kimi-coding: Kimi Code token refresh failed with status 502', 'overload'],
    ['OAuth refresh failed for anthropic: User OAuth refresh failed to reach token endpoint: TypeError: fetch failed', 'unreachable'],
    ['OAuth refresh failed for qwen: token refresh request failed. url=https://example.test/token; details=getaddrinfo ENOTFOUND example.test', 'unreachable']
  ]) {
    const info = shared.classifyModelError(text)
    ok(info.kind === 'retryable' && shared.modelErrorCause(text) === cause, `刷新时断网、超时或令牌接口 5xx 不算登录失效：${text.slice(0, 60)}`, info.kind + '/' + shared.modelErrorCause(text))
    ok(!shared.isOAuthRefreshFailure(text) && !shared.isAuthRejected(text), `不触发重新登录与换号：${text.slice(0, 60)}`)
    ok(!/登录已失效|重新登录/.test(shared.modelErrorNotice(text)), `提示不要求重新登录：${text.slice(0, 60)}`)
  }
  for (const text of ['OAuth refresh failed for anthropic: fetch failed', 'OAuth refresh failed for openai-codex: read ECONNRESET', 'OAuth refresh failed for anthropic: TimeoutError: The operation was aborted due to timeout', 'OAuth refresh failed for github-copilot: User OAuth refresh failed (HTTP 503): upstream unavailable']) {
    ok(shared.isTransientModelError(text), `刷新时的网络、超时与 5xx 走原有瞬时错误续跑：${text.slice(0, 60)}`)
  }
  for (const text of [
    'OAuth refresh failed for anthropic: User OAuth refresh failed (HTTP 400): {"error":"invalid_grant"}',
    'OAuth refresh failed for anthropic: invalid_grant',
    'OAuth refresh failed for openai-codex: Error: 401 Unauthorized',
    'OAuth refresh failed for kimi-coding: Kimi Code token refresh unauthorized (status 401)',
    'OAuth refresh failed for openai-codex: refresh token was revoked',
    'OAuth refresh failed for openai-codex: Refresh token has expired',
    'OAuth refresh failed for anthropic: User OAuth refresh failed (HTTP 503): invalid_grant',
    'OAuth refresh failed for anthropic: token refresh failed with status 403',
    'OAuth refresh failed for anthropic: Token refresh response missing required fields',
    'OAuth refresh failed for anthropic: refresh returned 500 tokens'
  ]) {
    ok(shared.isOAuthRefreshFailure(text) && shared.isAuthRejected(text) && shared.modelErrorCause(text) === 'authExpired', `明确的令牌失效仍算登录失效：${text.slice(0, 70)}`)
    ok(!shared.isTransientModelError(text), `登录失效不当作瞬时错误：${text.slice(0, 70)}`)
  }
  for (const text of [
    'OAuth refresh failed for anthropic: please reconnect your account',
    'OAuth refresh failed for anthropic: session timed out, sign in again',
    'OAuth refresh failed for openai-codex: Your session timed out',
    'OAuth refresh failed for github-copilot: network access denied (access_denied)',
    'OAuth refresh failed for anthropic: login required',
    'OAuth refresh failed for anthropic: Please sign in again',
    'OAuth refresh failed for anthropic: TLS client certificate rejected',
    'OAuth refresh failed for anthropic: connect your account again',
    'OAuth refresh failed for anthropic: network policy blocked the refresh token'
  ]) {
    ok(shared.classifyModelError(text).kind === 'auth' && shared.isOAuthRefreshFailure(text) && shared.isAuthRejected(text), `含 connect、network、timed out、tls 字样的登录失效不被当成瞬时：${text}`)
    ok(shared.modelErrorCause(text) === 'authExpired' && !shared.isTransientModelError(text), `仍提示重新登录且不按瞬时续跑：${text}`)
  }
  for (const [text, cause] of [
    ['OAuth refresh failed for anthropic: getaddrinfo EAI_AGAIN auth.example.test', 'unreachable'],
    ['OAuth refresh failed for openai-codex: connect ECONNREFUSED 127.0.0.1:443', 'unreachable'],
    ['OAuth refresh failed for openai-codex: ECONNABORTED', 'unreachable'],
    ['OAuth refresh failed for qwen: write EPIPE', 'stream'],
    ['OAuth refresh failed for anthropic: TypeError: fetch failed; cause: UND_ERR_CONNECT_TIMEOUT', 'timeout'],
    ['OAuth refresh failed for anthropic: Error: 503 Service Unavailable', 'overload']
  ]) {
    ok(shared.classifyModelError(text).kind === 'retryable' && !shared.isOAuthRefreshFailure(text) && shared.modelErrorCause(text) === cause, `错误码锚定的传输层失败仍算瞬时：${text}`, shared.modelErrorCause(text))
    ok(shared.isTransientModelError(text), `错误码锚定的传输层失败按瞬时续跑：${text}`)
  }
  for (const text of [
    'OAuth refresh failed for anthropic: Request timed out.',
    'OAuth refresh failed for anthropic: Request timed out after 30000ms',
    'OAuth refresh failed for openai-codex: Connection error.',
    'OAuth refresh failed for anthropic: upstream connect error or disconnect/reset before headers. reset reason: connection failure',
    'OAuth refresh failed for anthropic: Network error'
  ]) {
    ok(shared.classifyModelError(text).kind === 'retryable' && !shared.isOAuthRefreshFailure(text) && shared.isTransientModelError(text), `不带错误码的超时与断连仍算瞬时，不换号：${text.slice(0, 70)}`, shared.classifyModelError(text).kind)
  }
  ok(shared.classifyModelError('OAuth refresh failed for anthropic: This operation was aborted').kind !== 'auth' && !shared.isOAuthRefreshFailure('OAuth refresh failed for anthropic: This operation was aborted'), '刷新被中止不算登录失效，不换号')
  ok(shared.modelErrorNotice('upstream request cancelled').includes('upstream request cancelled'), '取消类原文仍保留在错误内容里')
  ok(/quota/.test(shared.modelErrorNotice({ error: { code: 'insufficient_quota', message: 'quota exhausted' } })), '嵌套服务商错误字段可读取')
  ok(!shared.modelErrorNotice('fetch failed Authorization=abc123 Bearer secret-token api_key=private-key sk-secret123').includes('secret-token'), '错误原文中的 Bearer 凭证脱敏')
  ok(!/abc123|private-key|sk-secret123/.test(shared.modelErrorNotice('fetch failed Authorization=abc123 api_key=private-key sk-secret123')), '常见密钥字段脱敏')

  const { normalizeMessage } = modules.normalize
  const { projectHistory } = modules.projector
  const notice = '<subagent-notification id="sub-test" status="done">\n后台结果\n</subagent-notification>'
  const history = projectHistory([
    { role: 'user', content: '原任务' },
    { role: 'user', content: notice },
    { role: 'assistant', content: [{ type: 'text', text: '继续处理' }] }
  ])
  ok(history[1].text === notice && history[2].id === 'm2', '历史通知保留完整标记和稳定消息编号，不修改持久记录')
  const failedAssistant = (errorMessage) =>
    normalizeMessage({ role: 'assistant', content: [], stopReason: 'error', ...(errorMessage ? { errorMessage } : {}) }, 0)
  ok(/安全审核/.test(failedAssistant(flagged).error ?? ''), '历史读回的拦截消息带同一句说明')
  ok(/未返回具体原因/.test(failedAssistant().error), '旧历史没有原文时明确缺失原因')
  ok(normalizeMessage({ role: 'assistant', content: [], stopReason: 'stop' }, 0).error === undefined, '正常结束没有错误行')

  const cut = normalizeMessage({ role: 'assistant', content: [{ type: 'text', text: '写到一半' }], stopReason: 'length' }, 0)
  ok(cut.error === shared.TRUNCATED_OUTPUT_NOTICE && cut.text === '写到一半', '输出被截断的消息保留正文并带截断说明', cut.error)
  ok(shared.classifyModelError(cut.error).kind === 'truncated' && shared.modelErrorCause(cut.error) === 'truncated', '截断说明归入截断类，不当成模型侧错误')
  ok(shared.modelErrorNotice(cut.error) === shared.TRUNCATED_OUTPUT_NOTICE, '截断说明再过一遍通知文案不变')
  ok(!shared.isTransientModelError(cut.error) && !shared.isAuthRejected(cut.error), '截断不触发临时错误续跑或认证闪断续跑')
  ok(shared.classifyModelError('finish_reason: length').kind !== 'truncated', '服务商原文里的 length 字样不误判成截断')

}
