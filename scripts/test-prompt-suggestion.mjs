import './lib/test-isolate.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import {
  SUGGESTION_MARKER,
  SUGGESTION_STATUS_KEY,
  cleanSuggestion,
  createPromptSuggestion,
  finalReply,
  cacheIsCold,
  isCredentialLike,
  lowerReasoning,
  suggestionInstruction
} from '../resources/pi-extensions/prompt-suggestion.js'
import { habitPhrase, loadUserPhrases, projectFamily } from '../resources/pi-extensions/user-phrases.js'

const { ok, count: checks } = createCountingAssertions()
const settle = () => new Promise((done) => setTimeout(done, 0))

ok(cleanSuggestion('  "\u7ee7\u7eed\u5427"  \nsecond line') === '\u7ee7\u7eed\u5427', '\u53ea\u53d6\u7b2c\u4e00\u884c\u5e76\u53bb\u6389\u5f15\u53f7')
ok(cleanSuggestion('\u300c\u7528 A\u300d') === '\u7528 A', '\u53bb\u6389\u4e2d\u6587\u5f15\u53f7')
ok(cleanSuggestion('NONE') === '' && cleanSuggestion('none.') === '' && cleanSuggestion('') === '', 'NONE \u4e0e\u7a7a\u4e32\u4e0d\u663e\u793a')
ok(cleanSuggestion('x'.repeat(241)) === '', '\u592a\u957f\u7684\u4e0d\u663e\u793a')
ok(cleanSuggestion('!npm test') === '' && cleanSuggestion('/compact') === '', '\u4ee5 ! \u6216 / \u5f00\u5934\u7684\u9884\u6d4b\u4e22\u5f03\uff1aEnter \u4f1a\u628a\u5b83\u5f53\u672c\u5730 shell \u6216\u659c\u6760\u547d\u4ee4\u76f4\u63a5\u6267\u884c')

ok(lowerReasoning('openai-responses', { reasoning: { effort: 'high', summary: 'auto' } }).reasoning.effort === 'low', 'Responses \u628a\u63a8\u7406\u6863\u964d\u5230 low')
ok(lowerReasoning('openai-completions', { reasoning_effort: 'max' }).reasoning_effort === 'low', 'Completions \u628a\u63a8\u7406\u6863\u964d\u5230 low')
const anthropicPayload = { thinking: { type: 'enabled', budget_tokens: 4000 } }
ok(lowerReasoning('anthropic-messages', anthropicPayload) === anthropicPayload, 'Anthropic \u4e0d\u52a8\u601d\u8003\u53c2\u6570\uff08\u6539\u4e86\u4f1a\u8ba9\u6d88\u606f\u7f13\u5b58\u5931\u6548\uff09')
ok(lowerReasoning('openai-responses', { input: [] }).reasoning === undefined, '\u6ca1\u6709\u63a8\u7406\u53c2\u6570\u65f6\u4e0d\u8865')

const reply = (text, stopReason = 'stop', extra = []) => ({ role: 'assistant', stopReason, content: [{ type: 'text', text }, ...extra] })
ok(finalReply([{ role: 'user' }, reply('\u505a\u5b8c\u4e86')]) === '\u505a\u5b8c\u4e86', '\u53d6\u6700\u540e\u4e00\u6761\u52a9\u624b\u56de\u590d')
ok(finalReply([reply('x', 'error')]) === '' && finalReply([reply('x', 'aborted')]) === '', '\u51fa\u9519\u6216\u4e2d\u6b62\u7684\u4e00\u8f6e\u4e0d\u9884\u6d4b')
ok(finalReply([reply('x', 'stop', [{ type: 'toolCall' }])]) === '', '\u5e26\u5de5\u5177\u8c03\u7528\u7684\u4e0d\u7b97\u6700\u7ec8\u56de\u590d')
ok(suggestionInstruction('\u56de\u590d\u6b63\u6587').includes(SUGGESTION_MARKER) && suggestionInstruction('\u56de\u590d\u6b63\u6587').includes('<assistant-reply>\n\u56de\u590d\u6b63\u6587'), '\u6307\u4ee4\u5e26\u6807\u8bb0\u548c\u672c\u8f6e\u56de\u590d')
{
  const excerpt = reply => suggestionInstruction(reply).split('<assistant-reply>\n')[1].split('\n</assistant-reply>')[0]
  const full = '开头' + '甲'.repeat(3996) + '结论'
  ok(excerpt(full) === full, '4000 字以内完整保留原回答')
  const start = '应用仍然无法启动。'
  const end = '改动已保存，尚未在桌面版验证。'
  const long = excerpt(start + '甲'.repeat(3000) + '中间的细节' + '乙'.repeat(3000) + end)
  ok(long.startsWith(start) && long.endsWith(end) && long.length <= 4000 && !long.includes('中间的细节') && long.includes('middle omitted'), '长回复同时保留结果和未满足的需求，省略处不拼接原句')
  ok([0, 1].every(offset => excerpt('甲'.repeat(offset) + '🧑'.repeat(3000) + '乙'.repeat(offset)).isWellFormed()), '首尾截取不会留下半个代理对')
  const instruction = suggestionInstruction('只做了排查。', [{ phrase: '发布吧', count: 9 }])
  ok(instruction.indexOf('发布吧') > 0 && instruction.indexOf('发布吧') < instruction.indexOf('A prediction is never authorization'), '历史短句放在预测规则之前，不能在末尾覆盖任务约束')
}

{
  const update = effort => ({ type: 'configuration_update', reasoning: { effort } })
  const codex = 'openai-codex-responses'
  for (const [baseline, history] of [['high', []], ['low', ['high']], ['medium', ['low', 'xhigh']]]) {
    const h = harness({ api: codex })
    Object.assign(h.ctx.model, { id: 'gpt-6.3-astra', compat: { supportsMidConvoEffort: true } })
    const input = [{ role: 'user', content: '确认一下' }, ...history.map(update)]
    const payload = { input, reasoning: { effort: baseline, summary: 'auto' }, prompt_cache_key: 's1' }
    const original = JSON.stringify(payload)
    h.suggestion.onRequest({ payload }, h.ctx)
    await h.end()
    const predicted = h.calls[0].payload
    ok(predicted.input.at(-1).type === 'configuration_update' && predicted.input.at(-1).reasoning.effort === 'low' && predicted.input.at(-2).content[0].text.includes(SUGGESTION_MARKER), `Codex ${baseline}→${history.at(-1) ?? baseline}：在预测指令之后降到 low`)
    ok(JSON.stringify(payload) === original && predicted.reasoning === payload.reasoning && predicted.input.length === input.length + 2 && input.every((item, i) => predicted.input[i] === item) && predicted.prompt_cache_key === 's1', '主请求、初始档位、历史动态档位和缓存键不变')
  }
  for (const effort of ['low', 'minimal', 'none']) {
    const payload = { reasoning: { effort: 'high' }, input: [update('high'), update(effort), { role: 'user', content: '预测' }] }
    ok(lowerReasoning(codex, payload) === payload, `末条生效档位为 ${effort} 时不升档、不重复追加`)
  }
  const dynamic = { input: [update('high'), { role: 'user', content: '预测' }] }
  const lowered = lowerReasoning('openai-responses', dynamic)
  ok(!lowered.reasoning && lowered.input.at(-1).reasoning.effort === 'low', '只有动态档位时不强加顶层 reasoning')
}

function harness({ completeImpl, enabled = true, api = 'openai-responses', localEnabled = false } = {}) {
  const statuses = []
  const calls = []
  let sessionId = 's1'
  const ui = { setStatus: (key, text) => statuses.push([key, text]) }
  const registry = {
    complete: async (model, context, options) => {
      const payload = options.onPayload()
      calls.push({ model, options, payload })
      return completeImpl ? completeImpl(payload, options) : { stopReason: 'stop', content: [{ type: 'text', text: '\u63d0\u4ea4\u5427' }] }
    }
  }
  const model = { provider: 'p', id: 'm', api }
  const ctx = { model, modelRegistry: registry, ui, sessionManager: { getSessionId: () => sessionId } }
  const suggestion = createPromptSuggestion({ enabled: () => enabled, localEnabled: () => localEnabled })
  const request = () => suggestion.onRequest({ payload: { input: [{ role: 'user', content: 'hi' }], tools: [{ name: 'read' }], reasoning: { effort: 'high' } } }, ctx)
  const end = (text = '\u6539\u597d\u4e86\u3002**\u8981\u4f60\u5b9a\uff1a\u63d0\u4e0d\u63d0\u4ea4\u3002**') => suggestion.onAgentEnd({ messages: [reply(text)] }, ctx)
  const start = (prompt) => suggestion.onAgentStart({ prompt }, ctx)
  return { suggestion, statuses, calls, request, end, start, ctx, setSession: (id) => { sessionId = id } }
}

{
  const h = harness()
  h.request()
  h.end()
  await settle()
  ok(h.calls.length === 1, '\u4e00\u8f6e\u6b63\u5e38\u7ed3\u675f\u540e\u53d1\u4e00\u6b21\u9884\u6d4b\u8bf7\u6c42')
  const payload = h.calls[0].payload
  const last = payload.input.at(-1)
  ok(payload.input[0].content === 'hi' && last.role === 'user' && last.content[0].text.includes(SUGGESTION_MARKER), '\u91cd\u53d1\u4e0a\u4e00\u6b21\u8bf7\u6c42\u4f53\uff0c\u53ea\u5728\u672b\u5c3e\u8ffd\u52a0\u6307\u4ee4\uff08\u524d\u7f00\u4e0d\u53d8\u624d\u80fd\u547d\u4e2d\u7f13\u5b58\uff09')
  ok(payload.tool_choice === 'none' && payload.tools.length === 1, '\u7981\u7528\u5de5\u5177\u4f46\u4e0d\u5220\u5de5\u5177')
  ok(payload.reasoning.effort === 'low' && payload.max_output_tokens === 1024, '\u63a8\u7406\u964d\u6863\u3001\u8f93\u51fa\u6709\u4e0a\u9650')
  ok(h.calls[0].options.sessionId === 's1', '\u5e26\u4f1a\u8bdd ID\uff0c\u548c\u4e3b\u4f1a\u8bdd\u5171\u7528\u7f13\u5b58\u952e')
  ok(h.statuses.at(-1)?.[0] === SUGGESTION_STATUS_KEY && h.statuses.at(-1)?.[1] === '\u63d0\u4ea4\u5427', '\u7ed3\u679c\u5199\u8fdb\u4f1a\u8bdd\u72b6\u6001\uff0c\u7531\u5bbf\u4e3b\u63a8\u5230\u8f93\u5165\u6846')
  h.start('\u63d0\u4ea4\u5427')
  ok(h.statuses.at(-1)?.[1] === undefined, '\u4e0b\u4e00\u8f6e\u5f00\u59cb\u65f6\u6e05\u6389\u5efa\u8bae')
  ok(h.suggestion.state().shown === null, '开始下一轮后不保留旧预测')
}

{
  const h = harness({ api: 'openai-codex-responses' })
  h.request()
  h.end()
  await settle()
  const payload = h.calls[0]?.payload
  ok(payload?.input?.at(-1)?.content?.[0]?.text?.includes(SUGGESTION_MARKER) && payload.reasoning.effort === 'low', 'Codex 订阅接口同样追加指令并降推理档')
  ok(payload && !('max_output_tokens' in payload), 'Codex 订阅后端不接受 max_output_tokens，预测请求不带这个字段')
}

{
  const h = harness()
  for (let round = 0; round < 9; round += 1) {
    h.request()
    h.end()
    await settle()
    h.start(`其他内容 ${round}`)
  }
  ok(h.calls.length === 9, '连续忽略预测也每轮请求一次')
}

{
  const h = harness()
  h.start('<subagent-notification id="x">')
  h.request()
  h.end()
  await settle()
  h.start('<subagent-notification id="y" status="done">')
  ok(h.suggestion.state().shown === null && h.statuses.at(-1)?.[1] === undefined, '子代理通知开启新一轮时清除旧建议')
}

{
  let release
  const h = harness({ completeImpl: () => new Promise((done) => { release = done }) })
  h.request()
  h.end()
  await settle()
  h.start('\u6211\u81ea\u5df1\u6253\u7684\u5b57')
  release({ stopReason: 'stop', content: [{ type: 'text', text: '\u665a\u5230\u7684\u5efa\u8bae' }] })
  await settle()
  ok(!h.statuses.some(([, text]) => text === '\u665a\u5230\u7684\u5efa\u8bae'), '\u65b0\u4e00\u8f6e\u5f00\u59cb\u540e\u665a\u5230\u7684\u7ed3\u679c\u4e22\u5f03')
  ok(h.calls[0].options.signal.aborted, '\u65b0\u4e00\u8f6e\u5f00\u59cb\u65f6\u4e2d\u6b62\u9884\u6d4b\u8bf7\u6c42')
}

{
  let release
  const h = harness({ completeImpl: () => new Promise((done) => { release = done }) })
  h.request()
  h.end()
  await settle()
  h.setSession('s2')
  release({ stopReason: 'stop', content: [{ type: 'text', text: '\u4e32\u4f1a\u8bdd\u7684\u5efa\u8bae' }] })
  await settle()
  ok(!h.statuses.length, '\u540c\u4e00\u8fdb\u7a0b\u5207\u5230\u522b\u7684\u4f1a\u8bdd\u540e\u4e0d\u5199\u5efa\u8bae')
}

{
  const h = harness({ completeImpl: (payload) => payload.reasoning?.effort === 'low' ? { stopReason: 'error', errorMessage: 'Unsupported value: reasoning.effort' } : { stopReason: 'stop', content: [{ type: 'text', text: '\u597d' }] } })
  h.request()
  h.end()
  await settle()
  ok(!h.suggestion.state().lowerReasoningWorks && h.suggestion.state().failures === 0, '\u964d\u6863\u88ab\u62d2\u65f6\u8bb0\u4e0b\u6765\uff0c\u4e0d\u7b97\u5931\u8d25')
  h.request()
  h.end()
  await settle()
  ok(h.calls.at(-1).payload.reasoning.effort === 'high' && h.statuses.at(-1)?.[1] === '\u597d', '\u4e4b\u540e\u4e0d\u518d\u964d\u6863\uff0c\u7167\u5e38\u51fa\u5efa\u8bae')
}

{
  const transient = harness({ completeImpl: () => ({ stopReason: 'error', errorMessage: 'HTTP 429 rate limited' }) })
  transient.request()
  transient.end()
  await settle()
  ok(transient.suggestion.state().lowerReasoningWorks && transient.suggestion.state().failures === 1, '\u9650\u6d41\u3001\u65ad\u7f51\u8fd9\u7c7b\u4e34\u65f6\u9519\u8bef\u7b97\u5931\u8d25\uff0c\u4e0d\u5f53\u6210\u964d\u6863\u88ab\u62d2')

  let failing = true
  const h = harness({ completeImpl: () => failing ? { stopReason: 'error', errorMessage: 'HTTP 503' } : { stopReason: 'stop', content: [{ type: 'text', text: '\u597d' }] } })
  const round = async () => {
    h.request()
    h.end()
    await settle()
  }
  for (let i = 0; i < 13; i += 1) await round()
  ok(h.calls.length === 4, '\u8fde\u7eed\u5931\u8d25\u4e09\u6b21\u540e\u51b7\u5374\uff1a\u4e4b\u540e\u6bcf 10 \u8f6e\u624d\u8bd5\u4e00\u6b21\uff0c\u4e0d\u6c38\u4e45\u505c\u7528')
  failing = false
  await round()
  ok(h.calls.length === 5 && h.suggestion.state().failures === 0 && h.statuses.at(-1)?.[1] === '\u597d', '\u51b7\u5374\u540e\u6210\u529f\u4e00\u6b21\u5c31\u6062\u590d\u6bcf\u8f6e\u9884\u6d4b')
  await round()
  ok(h.calls.length === 6, '\u6062\u590d\u540e\u4e0b\u4e00\u8f6e\u7167\u5e38\u9884\u6d4b')
}

{
  const h = harness()
  h.request()
  h.suggestion.reset(h.ctx.ui)
  h.end()
  await settle()
  ok(h.calls.length === 0, 'fork\u3001\u56de\u9000\u6216\u5207\u6362\u4f1a\u8bdd\u540e\u6e05\u6389\u7f13\u5b58\u7684\u8bf7\u6c42\u4f53\uff0c\u4e0d\u62ff\u65e7\u5206\u652f\u53bb\u9884\u6d4b')
  h.request()
  h.end()
  await settle()
  h.end()
  await settle()
  ok(h.calls.length === 1, '\u8bf7\u6c42\u4f53\u7528\u8fc7\u5373\u5f03\uff0c\u540c\u4e00\u6b21\u8bf7\u6c42\u4e0d\u4f1a\u89e6\u53d1\u4e24\u6b21\u9884\u6d4b')
}

{
  ok(isCredentialLike('验证码：123456') && isCredentialLike('api key = sk-abcdefghijklmnop') && isCredentialLike('483920'), '验证码、密钥、纯数字串算凭据形状')
  ok(!isCredentialLike('把 token 统计加进会话') && !isCredentialLike('跑 3 轮'), '只是提到 token 的正常句子不算')
  ok(['调查一下 Token 为什么没命中缓存', '密码是什么', 'token 是不是过期了', 'API key 为何失效'].every((text) => !isCredentialLike(text)), '询问凭据的问句不算')
  ok(['密码是 hunter2', 'token 为 abc123', '密码是什么：hunter2', 'token 为什么=abc123'].every(isCredentialLike), '带了值的写法仍算凭据')
  ok(cleanSuggestion('验证码：123456') === '' && cleanSuggestion('👌') === '' && cleanSuggestion('】【。') === '', '凭据形状、只有符号或表情的预测丢弃')
  ok(cleanSuggestion('继续推进吧。', '继续推进吧') === '' && cleanSuggestion('继续推进吧', '先别动') === '继续推进吧', '和用户上一句一样的预测丢弃')

  const asked = '其余升级都没试装。\n\n要不要我先做第一部分，外加 `settings-guard-seal.ts` 的异步改造？这两件改动小。\n\n1. 先跑测试\n2. 直接提交'
  ok(cleanSuggestion('要不要我先做第一部分，外加 settings-guard-seal.ts 的异步改造？', '', asked) === '', '照抄助手的提问不显示，忽略反引号差异')
  ok(cleanSuggestion('要提交吗？', '', '改好了，要提交吗？') === '' && cleanSuggestion('Want me to commit this?', '', 'Done. Want me to commit this?') === '', '抄提问的后半句或英文提问同样不显示')
  ok(cleanSuggestion('收入留白栏已经做好了，接下来最自然的是让我构建并验证一下，或者先看看 i18n 那个失败项。') === '' && cleanSuggestion('接下来最自然的是构建') === '' && cleanSuggestion('The user will likely ask to commit') === '', '分析下一步而不是替用户说话的预测不显示')
  ok(cleanSuggestion('改'.repeat(240)) !== '' && cleanSuggestion('改'.repeat(241)) === '' && cleanSuggestion('word '.repeat(40)) !== '', '预测最长 240 个字符，不另限字数')
  ok(['构建并验证一下', '先看看 i18n 那个失败项', '好，补上并删掉', '看下 src/renderer/src/features/composer/queue-lane.ts', '让这个按钮更自然一点', 'Yes, commit it and push'].every((text) => cleanSuggestion(text) === text), '正常的短句、路径照常显示')
  ok(['让我先检查一下', '我来修复这个问题', "I'll run the tests", 'Let me check'].every((text) => cleanSuggestion(text) === '') && ['让我们换个方案', '我已经重启了', "I've logged in"].every((text) => cleanSuggestion(text) === text), '助手口吻不显示，用户自己的「我已经…」照常显示')
  ok(['谢谢', '看起来不错', '太棒了！', 'Looks good', 'thanks!'].every((text) => cleanSuggestion(text) === ''), '纯评价和道谢不显示')
  ok(['好', '好的', '好，提交吧', '可以', 'looks good, commit it'].every((text) => cleanSuggestion(text) === text), '应答和带请求的肯定照常显示')
  ok(['先提交。再推送', 'Commit it. Then push', '图呢？我没看到图片'].every((text) => cleanSuggestion(text) === text) && cleanSuggestion('提交吧，或者先跑测试') === '', '多句照常显示，给备选的不显示')
  ok(['升级到 1.2.3', '看下 a.ts 里的 x != y', '为什么要异步？'].every((text) => cleanSuggestion(text) === text), '版本号、代码片段和单个问句照常显示')
  ok(cleanSuggestion('"提交吧"') === '提交吧', '整行带引号也能拆开')
  for (const [raw, shows] of [['提交吧', true], ['\n提交吧\n', true], ['NONE', false], ['NONE.\n提交吧', false], ['用户接下来可能会说：提交吧', false]]) {
    const h = harness({ completeImpl: () => ({ stopReason: 'stop', content: [{ type: 'text', text: raw }] }) })
    h.request()
    h.end()
    await settle()
    ok(h.statuses.some(([, text]) => text === '提交吧') === shows && h.suggestion.state().failures === 0, `「${raw}」${shows ? '显示' : '不显示'}，也不算请求失败`)
  }
  ok(cleanSuggestion('先跑测试', '', asked) === '先跑测试' && cleanSuggestion('先测试', '', '要提交还是先测试？') === '先测试', '选助手给的选项照常显示')
  ok(cleanSuggestion('先做第一部分', '', asked) === '先做第一部分' && cleanSuggestion('为什么要异步？', '', asked) === '为什么要异步？', '回答提问或自己发问照常显示')

  for (const api of ['openai-responses', 'openai-codex-responses']) {
    const h = harness({ api })
    const { ctx, suggestion, calls, statuses } = h
    ctx.model.id = 'gpt-6.3-astra'
    ctx.modelRegistry.find = () => ({ id: 'gpt-6-luna' })
    ctx.modelRegistry.streamSimple = () => { throw new Error('不应切换独立模型') }
    const input = [{ role: 'user', content: '修一下' }, { type: 'function_call_output', call_id: 't', output: '通过' }]
    const payload = { input, tools: [{ name: 'read' }], prompt_cache_key: 's1', reasoning: { effort: 'medium' } }
    const run = async (text, usage) => {
      suggestion.onRequest({ payload }, ctx)
      await suggestion.onAgentEnd({ messages: [{ ...reply(text), usage }] }, ctx)
      await settle()
    }
    await run('已修好。', { input: 500, cacheRead: 30000 })
    const [call] = calls
    ok(calls.length === 1 && call.model === ctx.model && call.options.sessionId === 's1' && call.options.disableContinuation, api + '：沿用当前模型和会话，不走 Luna')
    ok((api === 'openai-codex-responses') === (call.options.transport === 'sse'), api + '：只隔离 Codex WebSocket 续传')
    ok(call.payload.input[1] === input[1] && call.payload.input.at(-1).content[0].text.includes('<assistant-reply>\n已修好。') && input.length === 2, api + '：保留工具结果并追加最新回复，不改主请求')
    ok(call.payload.prompt_cache_key === 's1' && call.payload.reasoning.effort === 'low' && call.payload.tool_choice === 'none' && call.payload.tools === payload.tools, api + '：保留缓存键，降低思考，禁止调用工具')
    ok(statuses.at(-1)?.[1] === '提交吧', api + '：非重复建议正常显示')
    h.start('提交吧')
    ctx.sessionManager.getBranch = () => [{ type: 'message', message: { role: 'user', content: '提交吧\u200b。' } }]
    await run('已提交，工作树干净。')
    ok(calls.length === 2 && statuses.at(-1)?.[1] === undefined, api + '：已提交后不复读含零宽字符的上一句')
    await run('已完成。', { input: 10001, cacheRead: 0 })
    ok(calls.length === 2, api + '：大量未缓存输入不重发')
  }
}

{
  const cached = { type: 'ephemeral' }
  const mainPayload = () => ({
    model: 'claude-opus-5-6', max_tokens: 64000, thinking: { type: 'adaptive' }, output_config: { effort: 'low' },
    system: [{ type: 'text', text: 'sys', cache_control: cached }], tools: [{ name: 'read' }],
    messages: [
      { role: 'user', content: [{ type: 'text', text: '修一下' }] },
      { role: 'system', content: [], output_config: { effort: 'high' } },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'read', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok', cache_control: cached }] },
      { role: 'system', content: [], output_config: { effort: 'high' } }
    ]
  })
  // 断点及之前的内容；断点之后怎么变都不影响命中
  const prefix = (payload) => {
    const flat = [payload.system, payload.tools, payload.thinking, payload.output_config, payload.tool_choice, ...payload.messages.flatMap((message) => message.content.length ? message.content.map((block) => [message.role, block]) : [[message.role, message.output_config]])].map((part) => JSON.stringify(part))
    return flat.slice(0, flat.findLastIndex((part) => part?.includes('cache_control')) + 1)
  }
  const claudeRun = async ({ payload = mainPayload(), usage, at, answer } = {}) => {
    const calls = []
    const statuses = []
    const suggestion = createPromptSuggestion({ enabled: () => true, localEnabled: () => false })
    const ctx = {
      model: { provider: 'anthropic', id: 'claude-opus-5-6', api: 'anthropic-messages' },
      modelRegistry: {
        find: () => { throw new Error('不该换模型') },
        streamSimple: () => { throw new Error('不该走独立请求') },
        complete: async (model, _context, options) => { calls.push({ model, payload: options.onPayload(), options }); return { stopReason: 'stop', content: answer ?? [{ type: 'text', text: '提交吧' }] } }
      },
      ui: { setStatus: (_key, text) => statuses.push(text) },
      sessionManager: { getSessionId: () => 'c1', getBranch: () => [] }
    }
    const now = Date.now
    if (at) Date.now = () => now() - at
    try { suggestion.onRequest({ payload }, ctx) } finally { Date.now = now }
    suggestion.onAgentEnd({ messages: [{ ...reply('修好了。'), usage }] }, ctx)
    await settle()
    return { calls, statuses, state: suggestion.state() }
  }
  const warm = { input: 3, cacheRead: 90_000, cacheWrite: 20_000, output: 15_000 }
  const main = mainPayload()
  const { calls, statuses } = await claudeRun({ payload: main, usage: warm })
  const sent = calls[0]?.payload
  ok(calls.length === 1 && calls[0].model.id === 'claude-opus-5-6' && calls[0].options.sessionId === 'c1' && statuses.at(-1) === '提交吧', 'Claude 会话用同款模型和同一会话 ID 预测；刚写入缓存、回复很长都不算冷')
  ok(JSON.stringify(prefix(sent)) === JSON.stringify(prefix(main)) && prefix(main).length > 5 && !('tool_choice' in sent), '断点及之前逐字节不变，不改工具、思考和 tool_choice')
  ok(sent.messages.at(-2).content.at(-1).text.includes(SUGGESTION_MARKER) && sent.messages.at(-1).output_config.effort === 'low' && sent.messages[1].output_config.effort === 'high', '指令加在断点之后，只把末尾这次回答的思考档降到 low')
  ok(sent.max_tokens === 4096 && JSON.stringify(main) === JSON.stringify(mainPayload()), '输出有上限，且不改动捕获的主请求')
  ok(calls[0].options.disableContinuation === true, '不占用主会话在服务端的续传状态')
  const systemTail = mainPayload()
  delete systemTail.messages[3].content[0].cache_control
  systemTail.messages.splice(4, 1, { role: 'system', content: [{ type: 'text', text: '工具有变化', cache_control: cached }] })
  const afterSystem = (await claudeRun({ payload: systemTail, usage: warm })).calls[0].payload
  ok(JSON.stringify(prefix(afterSystem)) === JSON.stringify(prefix(systemTail)) && afterSystem.messages.at(-1).role === 'user', '断点落在末尾 system 消息上时，指令加在它后面')
  const tool = await claudeRun({ usage: warm, answer: [{ type: 'text', text: '提交吧' }, { type: 'toolCall', id: 'x', name: 'bash', arguments: {} }] })
  ok(tool.statuses.length === 0 && tool.state.failures === 0, '模型想调用工具时不执行也不显示')
  ok((await claudeRun({ usage: { ...warm, input: 10_001 } })).calls.length === 0, '上次请求有大量输入没走缓存时不预测')
  ok((await claudeRun({ usage: warm, at: 5 * 60_000 })).calls.length === 0 && (await claudeRun({ usage: { ...warm, cacheWrite1h: 20_000 }, at: 5 * 60_000 })).calls.length === 1, '距上次请求超过缓存有效期不预测；一小时缓存按一小时算')
  ok(cacheIsCold({ cacheWrite1h: 1 }, 0, 60 * 60_000) && !cacheIsCold(undefined, 0, 1000), '一小时缓存也会过期；没有用量时只看时间')
}

{
  const root = await mkdtemp(resolve('node_modules/.prompt-suggestion-phrases-'))
  try {
    const line = (role, text, extra = {}) => JSON.stringify({ type: 'message', id: 'i', parentId: null, timestamp: '2026-12-01T00:00:00.000Z', message: { role, content: [{ type: 'text', text }], ...extra } })
    const done = line('assistant', '做完了', { stopReason: 'stop' })
    const session = async (dir, name, lines) => { await mkdir(join(root, dir), { recursive: true }); await writeFile(join(root, dir, name), [JSON.stringify({ type: 'session', id: name }), ...lines].join('\n')) }
    const said = (...texts) => texts.flatMap((text) => [done, line('user', text)])
    await session('--E--app--', 'a.jsonl', [line('user', '开场白'), ...said('提交吧', '提交吧。', '验证码：123456', '/compact', '看 https://x.y', '<subagent-notification>', '这是一条很长很长很长很长很长很长很长很长的需求说明')])
    await session('--E--app-worktrees-Inkstone-1--', 'b.jsonl', [...said('提交吧', '合入主线吧'), line('assistant', '先看看', { stopReason: 'toolUse' }), line('user', '插一句')])
    await session('--E--app--', 'current.jsonl', said('当前会话说的'))
    await session('--E--other--', 'c.jsonl', said('推上去吧', '别的项目的私事'))
    await session('--E--third--', 'd.jsonl', said('推上去吧'))
    const current = join(root, '--E--app--', 'current.jsonl')
    const phrases = await loadUserPhrases(current, isCredentialLike)
    ok(phrases[0].phrase === '提交吧' && phrases[0].count === 3 && phrases.some((item) => item.phrase === '合入主线吧'), '同项目和它的工作树一起统计，句尾标点不同算同一句，最常用的排前面')
    ok(phrases.length === 3 && phrases[2].phrase === '推上去吧', '开场、插话、长消息、命令、网址、宿主消息、凭据和当前会话都不收；不够时只补两个以上项目都说过的')
    ok((await loadUserPhrases(undefined)).length === 0 && (await loadUserPhrases(join(root, 'none', 'x', 'y.jsonl'))).length === 0, '没有会话文件或目录不存在时为空')
    ok(projectFamily('--E--app-worktrees-Inkstone-1--') === projectFamily('--E--app--') && projectFamily('--E--app2--') !== projectFamily('--E--app--') && habitPhrase('多行\n内容') === '', '工作树归到原项目，名字相近的项目不混')
  } finally {
    await rm(root, { recursive: true, force: true })
  }

  const run = async ({ model, habitsEnabled, sessionId = () => 'p1', rounds = 1 }) => {
    const calls = []
    let loads = 0
    const suggestion = createPromptSuggestion({ enabled: () => true, localEnabled: () => false, habitsEnabled, loadPhrases: async () => { loads += 1; return [{ phrase: '提交吧', count: 7 }, { phrase: '修了吧', count: 1 }] } })
    const answer = { stopReason: 'stop', content: [{ type: 'text', text: 'NONE' }] }
    const ctx = {
      model, ui: { setStatus: () => {} },
      modelRegistry: { complete: async (_m, _c, options) => { calls.push(JSON.stringify(options.onPayload())); return answer } },
      sessionManager: { getSessionId: sessionId, getSessionFile: () => 'x', getBranch: () => [{ type: 'message', message: { role: 'user', content: '改一下' } }] }
    }
    for (let i = 0; i < rounds; i += 1) {
      suggestion.onRequest({ payload: { [model.api === 'anthropic-messages' ? 'messages' : 'input']: [{ role: 'user', content: 'hi' }] } }, ctx)
      await suggestion.onAgentEnd({ messages: [reply('改好了')] }, ctx)
    }
    return { calls, loads }
  }
  const claude = { provider: 'anthropic', id: 'claude-opus-5-6', api: 'anthropic-messages' }
  const gpt = { provider: 'openai-codex', id: 'gpt-6', api: 'openai-codex-responses' }
  const same = await run({ model: claude, habitsEnabled: () => true, rounds: 2 })
  ok(same.calls.length === 2 && same.loads === 1 && same.calls[0].includes('- 提交吧 ×7') && same.calls[0].includes('- 修了吧') && !same.calls[0].includes('修了吧 ×'), '常用短句随指令附在末尾，每个会话只读一次')
  const gptRun = await run({ model: gpt, habitsEnabled: () => true, rounds: 2 })
  ok(gptRun.loads === 1 && gptRun.calls.length === 2 && gptRun.calls.every(call => call.includes('- 提交吧 ×7')), 'GPT 同模型请求沿用会话短句')
  const off = await run({ model: gpt, habitsEnabled: () => false })
  ok(off.loads === 0 && !off.calls[0].includes('- 提交吧 ×7'), '记忆关掉的会话不读也不带历史短句')
}

{
  const h = harness({ enabled: false })
  h.request()
  h.end()
  await settle()
  ok(h.calls.length === 0, '\u8bbe\u7f6e\u5173\u6389\u65f6\u4e0d\u9884\u6d4b')
  const other = harness()
  other.request()
  other.ctx.model = { provider: 'p', id: 'other', api: 'openai-responses' }
  other.end()
  await settle()
  ok(other.calls.length === 0, '\u6a21\u578b\u6362\u4e86\u5c31\u4e0d\u91cd\u53d1\u65e7\u8bf7\u6c42\u4f53')
  const errored = harness()
  errored.request()
  errored.suggestion.onAgentEnd({ messages: [reply('x', 'error')] }, errored.ctx)
  await settle()
  ok(errored.calls.length === 0, '\u51fa\u9519\u7684\u4e00\u8f6e\u4e0d\u9884\u6d4b')
  const local = harness({ api: 'openai-completions' })
  local.ctx.model = { provider: 'ninfer', id: 'inkling-2-mini', api: 'openai-completions', baseUrl: 'http://127.0.0.1:8080/v1' }
  local.request()
  local.end()
  await settle()
  ok(local.calls.length === 0, '本地模型默认跳过回合末隐藏预测请求，避免抢占本机 GPU')
  const forced = harness({ localEnabled: true })
  forced.ctx.model = { provider: 'ninfer', id: 'inkling-2-mini', api: 'openai-responses', baseUrl: 'http://127.0.0.1:8080/v1' }
  forced.request()
  forced.end()
  await settle()
  ok(forced.calls.length === 1 && forced.calls[0].model.id === 'inkling-2-mini', '设置里打开「本地模型也预测」后照常发请求')
}

{
  const dir = await mkdtemp(resolve('node_modules/.prompt-suggestion-json-'))
  const previous = process.env.YAN_DATA_DIR
  process.env.YAN_DATA_DIR = dir
  try {
    await writeFile(join(dir, 'desktop.json'), JSON.stringify({ promptSuggestionsLocal: true }))
    const calls = []
    const suggestion = createPromptSuggestion()
    const ctx = {
      model: { provider: 'ninfer', id: 'inkling-2-mini', api: 'openai-responses', baseUrl: 'http://127.0.0.1:8080/v1' },
      modelRegistry: { complete: async (model, context, options) => { calls.push({ model, payload: options.onPayload() }); return { stopReason: 'stop', content: [{ type: 'text', text: '继续' }] } } },
      ui: { setStatus: () => {} },
      sessionManager: { getSessionId: () => 'local-1' }
    }
    suggestion.onRequest({ payload: { input: [{ role: 'user', content: 'hi' }], tools: [] } }, ctx)
    suggestion.onAgentEnd({ messages: [reply('跑完了。')] }, ctx)
    await settle()
    ok(calls.length === 1 && calls[0].model.id === 'inkling-2-mini', '扩展按桌面设置读取开关，打开后本地模型照常请求')
  } finally {
    if (previous === undefined) delete process.env.YAN_DATA_DIR
    else process.env.YAN_DATA_DIR = previous
    await rm(dir, { recursive: true, force: true })
  }
}

const dir = await mkdtemp(resolve('node_modules/.prompt-suggestion-'))
try {
  const out = join(dir, 'composer-suggestion.mjs')
  await build({ entryPoints: ['src/renderer/src/features/composer/prompt-suggestion.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' })
  const ui = await import(pathToFileURL(out).href)
  const inkOut = join(dir, 'suggestion-ink.mjs')
  await build({ entryPoints: ['src/shared/suggestion-ink.ts'], outfile: inkOut, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' })
  const { inkSweep } = await import(pathToFileURL(inkOut).href)
  const wrapped = inkSweep([150, 300, 50])
  ok(inkSweep([240]).ms === 400 && inkSweep([300, 150]).ms === 600 && inkSweep([300, 300, 300, 300]).ms === 800, '荧光笔一行 400ms，多行按总宽加时，最多 800ms')
  ok(wrapped.parts.every((part, i) => Math.abs(part.from - (i ? wrapped.parts[i - 1].from + wrapped.parts[i - 1].span : 0)) < 1e-9) && Math.abs(wrapped.parts[2].from + wrapped.parts[2].span - 1) < 1e-9, '上一行划完下一行才起笔，中间不停顿')
  ok(Math.abs(wrapped.parts[0].span / 150 - wrapped.parts[2].span / 50) < 1e-9, '各行划的速度一样')
  const quote = '要不要把通过的项目折叠起来？'
  const choices = ['全部展开', '只展开异常项']
  const pair = { choices, quote, target: 1 }
  for (const extra of [pair, { ...pair, target: 9 }, { ...pair, quote: '不存在的原句' }, { ...pair, choices: ['全部展开', '全部展开！'] }, { ...pair, choices: ['/new', '继续'] }, { ...pair, choices: ['验证码是123456', '继续'] }, { ...pair, choices: ['继续', 'a\nb'] }]) {
    const raw = `只展开异常项\n${JSON.stringify(extra)}`
    const h = harness({ completeImpl: () => ({ stopReason: 'stop', content: [{ type: 'text', text: raw }] }) })
    h.request()
    h.end(quote)
    await settle()
    const status = h.statuses.at(-1)?.[1]
    const result = ui.replyPair(status, quote)
    ok(h.calls.length === 1 && (extra.choices === choices && extra.quote === quote ? result?.choices[1] === choices[1] && result.target === (extra.target === 1 ? 1 : null) : status === '只展开异常项'), '预测只调用一次，非法选项回落到单句、非法指向不画箭头')
    ok(!ui.replyPair(status, '另一轮回复'), '不把旧建议配给新回复')
  }
  ok(!ui.replyPair('pair:{', quote), '截断的结构化状态不展示')
  {
    const quote = '保持现状，五项都展开，还是只展开异常项？'
    const raw = `保持现状\n${JSON.stringify({ quote, choices: ['五项都展开', '保持现状'], target: null })}`
    const h = harness({ completeImpl: () => ({ stopReason: 'stop', content: [{ type: 'text', text: raw }] }) })
    h.request()
    h.end(quote)
    await settle()
    ok(h.statuses.at(-1)?.[1] === '保持现状', '同侧的标签和解释不能拆成两个不同选择')
  }
  const question = '保存为 `JPEG` 还是 `PNG`？'
  for (const [source, expected] of [[question, true], [question + '\n' + '甲'.repeat(5000), true], [question + '\n保存为 **JPEG** 还是 **PNG**？', false]]) {
    const raw = `保存 PNG\n${JSON.stringify({ choices: ['保存 JPEG', '保存 PNG'], quote: '保存为 JPEG 还是 PNG？', target: null })}`
    const h = harness({ completeImpl: () => ({ stopReason: 'stop', content: [{ type: 'text', text: raw }] }) })
    h.request()
    h.end(source)
    await settle()
    const result = ui.replyPair(h.statuses.at(-1)?.[1], source)
    ok(expected ? result?.quote === question : !result, '省略 Markdown 的整句引用只接受唯一匹配，长回复开头的问题也能定位')
  }
  ok(ui.PROMPT_SUGGESTION_STATUS_KEY === SUGGESTION_STATUS_KEY, '\u8f93\u5165\u6846\u548c\u6269\u5c55\u7528\u540c\u4e00\u4e2a\u72b6\u6001\u952e')
  const view = { suggestion: '\u63d0\u4ea4\u5427', dismissed: null, enabled: true, running: false, answering: false, value: '', attachmentCount: 0 }
  ok(ui.visibleSuggestion(view) === '\u63d0\u4ea4\u5427', '\u8f93\u5165\u6846\u7a7a\u7740\u65f6\u663e\u793a\u5efa\u8bae')
  ok(ui.visibleSuggestion({ ...view, lastUser: '提交吧\u200b。' }) === null, '输入框拦截与上句重复的旧灰字')
  ok(ui.visibleSuggestion({ ...view, lastUser: '修一下' }) === '提交吧', '不误拦不同的下一句')
  ok(ui.visibleSuggestion({ ...view, value: 'a' }) === null && ui.visibleSuggestion({ ...view, attachmentCount: 1 }) === null, '\u6709\u5b57\u6216\u6709\u9644\u4ef6\u65f6\u4e0d\u663e\u793a')
  ok(ui.visibleSuggestion({ ...view, running: true }) === null && ui.visibleSuggestion({ ...view, answering: true }) === null, '\u8fd0\u884c\u4e2d\u6216\u5728\u7b54\u9898\u65f6\u4e0d\u663e\u793a')
  ok(ui.visibleSuggestion({ ...view, suggestion: '!rm -rf build' }) === null && ui.visibleSuggestion({ ...view, suggestion: '/new' }) === null, '\u8f93\u5165\u6846\u4e5f\u4e0d\u663e\u793a ! \u6216 / \u5f00\u5934\u7684\u5efa\u8bae\uff08\u53cc\u91cd\u4fdd\u9669\uff09')
  ok(ui.visibleSuggestion({ ...view, composing: true }) === null, '\u8f93\u5165\u6cd5\u7ec4\u5b57\u65f6\u4e0d\u663e\u793a\uff0c\u514d\u5f97\u538b\u5728\u62fc\u97f3\u4e0b\u9762')
  ok(ui.visibleSuggestion({ ...view, dismissed: '\u63d0\u4ea4\u5427' }) === null && ui.visibleSuggestion({ ...view, enabled: false }) === null, 'Esc \u5173\u6389\u6216\u8bbe\u7f6e\u5173\u95ed\u65f6\u4e0d\u663e\u793a')
  const key = (key, mods = {}) => ({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false, nativeEvent: {}, preventDefault() {}, ...mods })
  ok(ui.suggestionKeyAction(key('Tab'), 'auto') === 'fill' && ui.suggestionKeyAction(key('ArrowRight'), 'auto') === 'fill', 'Tab \u548c \u2192 \u586b\u5165')
  ok(ui.suggestionKeyAction(key('Enter'), 'auto') === 'fill', '首次 Enter 只填入预测回复')
  ok(ui.suggestionKeyAction(key('Enter'), 'ctrlEnter') === null && ui.suggestionKeyAction(key('Enter', { ctrlKey: true }), 'ctrlEnter') === 'fill', 'Ctrl+Enter 模式按发送键只填入，普通 Enter 保持换行')
  ok(ui.suggestionKeyAction(key('Escape'), 'auto') === 'dismiss', 'Esc \u5173\u6389\u5efa\u8bae')
  ok(ui.suggestionKeyAction(key('Tab', { shiftKey: true }), 'auto') === null && ui.suggestionKeyAction(key('Enter', { shiftKey: true }), 'auto') === null, 'Shift+Tab\u3001Shift+Enter \u4fdd\u6301\u539f\u6837')
  ok(ui.suggestionKeyAction(key('Tab', { nativeEvent: { isComposing: true } }), 'auto') === null, '\u8f93\u5165\u6cd5\u7ec4\u5b57\u65f6\u4e0d\u63a5\u7ba1\u6309\u952e')
  const at = (owner) => ({ closest: (selector) => owner && selector.split(', ').includes(owner) ? {} : null })
  ok(ui.takesOutsideTab(key('Tab'), at(null)) && ui.takesOutsideTab(key('Tab'), null), '焦点在普通按钮、链接或页面上时 Tab 接受预测')
  ok(['input', 'textarea', '[contenteditable="true"]', '[role="dialog"]', '[role="menu"]', '[role="listbox"]'].every((owner) => !ui.takesOutsideTab(key('Tab'), at(owner))), '在别的输入框、终端、对话框和菜单里 Tab 保持原样')
  ok(!ui.takesOutsideTab(key('Tab', { shiftKey: true }), null) && !ui.takesOutsideTab(key('Tab', { isComposing: true }), null) && !ui.takesOutsideTab(key('Enter'), null), 'Shift+Tab、组字中与其他键不接管')
} finally {
  await rm(dir, { recursive: true, force: true })
}

console.log(`prompt-suggestion: ${checks()} checks passed (offline, no model calls)`)
