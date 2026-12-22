const RESPONSES_APIS = new Set(['openai-responses', 'azure-openai-responses', 'openai-codex-responses'])
const GOOGLE_APIS = new Set(['google-generative-ai', 'google-vertex'])
const hasBreakpoint = (message) => Array.isArray(message.content) && message.content.some((block) => block?.cache_control)

/** keepPrefix：只在缓存断点之后追加，不改 tool_choice（改了会让 Anthropic 的消息缓存失效）；调用方要自己丢弃工具调用 */
export function appendInstruction(api, payload, text, maxTokens, { keepPrefix = false } = {}) {
  if (!payload || typeof payload !== 'object') return null
  const hasTools = Array.isArray(payload.tools) && payload.tools.length > 0
  if (RESPONSES_APIS.has(api)) {
    if (!Array.isArray(payload.input)) return null
    return {
      ...payload,
      input: [...payload.input, { role: 'user', content: [{ type: 'input_text', text }] }],
      ...(hasTools ? { tool_choice: 'none' } : {}),
      ...(api === 'openai-codex-responses' ? {} : { max_output_tokens: maxTokens })
    }
  }
  if (api === 'anthropic-messages') {
    if (!Array.isArray(payload.messages)) return null
    const messages = [...payload.messages]
    let i = messages.length - 1
    while (i >= 0 && messages[i]?.role === 'system' && !(keepPrefix && hasBreakpoint(messages[i]))) i--
    const last = messages[i]
    if (last?.role === 'user') {
      const content = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : Array.isArray(last.content) ? last.content : []
      messages[i] = { ...last, content: [...content, { type: 'text', text }] }
    } else {
      messages.splice(i + 1, 0, { role: 'user', content: [{ type: 'text', text }] })
    }
    const budget = payload.thinking?.type === 'enabled' ? payload.thinking.budget_tokens ?? 0 : 0
    return { ...payload, messages, ...(hasTools && !keepPrefix ? { tool_choice: { type: 'none' } } : {}), max_tokens: maxTokens + budget }
  }
  if (api === 'openai-completions') {
    if (!Array.isArray(payload.messages)) return null
    const limit = 'max_completion_tokens' in payload ? { max_completion_tokens: maxTokens } : 'max_tokens' in payload ? { max_tokens: maxTokens } : {}
    return { ...payload, messages: [...payload.messages, { role: 'user', content: text }], ...(hasTools ? { tool_choice: 'none' } : {}), ...limit }
  }
  if (GOOGLE_APIS.has(api)) {
    if (!Array.isArray(payload.contents)) return null
    const contents = [...payload.contents]
    const last = contents.at(-1)
    if (last?.role === 'user' && Array.isArray(last.parts)) {
      contents[contents.length - 1] = { ...last, parts: [...last.parts, { text }] }
    } else {
      contents.push({ role: 'user', parts: [{ text }] })
    }
    const prevConfig = payload.config && typeof payload.config === 'object' ? payload.config : {}
    const hasGoogleTools = Array.isArray(prevConfig.tools) && prevConfig.tools.length > 0
    return {
      ...payload,
      contents,
      config: {
        ...prevConfig,
        maxOutputTokens: maxTokens,
        ...(hasGoogleTools ? { toolConfig: { functionCallingConfig: { mode: 'NONE' } } } : {})
      }
    }
  }
  return null
}
