import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  // test-session-search
  {
    const { visibleMessage, queryTokens, snippetAround } = await compile('src/shared/session-search-text.ts')
    const line = (message, extra = {}) => JSON.stringify({ type: 'message', ...extra, message })
    const textOf = (message) => visibleMessage(line(message))?.text ?? null
    const user = visibleMessage(line({ role: 'user', content: '帮我分析 APK 签名校验' }, { timestamp: '2026-12-01T00:00:00.000Z' }))
    ok(user?.role === 'user' && user.text === '帮我分析 APK 签名校验' && user.at === Date.parse('2026-12-01T00:00:00.000Z'), '用户消息带角色、时间与文字')
    ok(visibleMessage(line({ role: 'user', content: '没有时间' }))?.at === 0, '缺时间记为 0')
    ok(textOf({ role: 'assistant', content: [{ type: 'thinking', thinking: '内部思考' }, { type: 'text', text: '用 jadx 反编译' }] }) === '用 jadx 反编译', '助手只取正文，不取思考')
    ok(textOf({ role: 'toolResult', content: [{ type: 'text', text: 'secret-token-123' }] }) === null, '工具结果不进索引')
    ok(textOf({ role: 'assistant', content: [{ type: 'toolCall', name: 'bash', arguments: { command: 'echo hidden-cmd' } }] }) === null, '工具调用不进索引')
    ok(textOf({ role: 'user', content: [{ type: 'text', text: '多行\n内容   压成一行' }, { type: 'image', data: 'xxxx' }] }) === '多行 内容 压成一行', '多行与连续空白压成一行')
    ok(visibleMessage('') === null && visibleMessage('这一行不是 JSON "message"') === null && visibleMessage(JSON.stringify({ type: 'session', id: 's1' })) === null, '空行、坏行与其他条目不抛错')
    ok(JSON.stringify(queryTokens('  apk   签名  apk ')) === JSON.stringify(['apk', '签名']), '查询按空白拆词并去重')
    ok(queryTokens('a b c d e f g h').length === 6, '词数封顶')
    ok(queryTokens('   ').length === 0, '空查询没有词')
    ok(snippetAround('帮我分析 APK 签名校验', ['apk']) === '帮我分析 APK 签名校验', '片段保留原文大小写，短文本不加省略号')
    ok(snippetAround('a.b*c(d)', ['.b*c(']).includes('.b*c('), '查询里的正则符号按字面匹配')
    const cut = snippetAround(`${'前'.repeat(200)}关键词${'后'.repeat(200)}`, ['关键词'])
    ok(cut.includes('关键词') && cut.startsWith('…') && cut.endsWith('…') && cut.length < 130, '片段取命中处前后一小段并加省略号')
  }
  // test-session-suggest
  {
    const { suggestedTasks, inheritSteps } = await compile('src/shared/session-suggest.ts', { platform: 'neutral' })
    const { runSessionSuggestCommand, SUGGEST_TITLE_MAX } = await compile('src/main/agent-commands/session-suggest.ts')
    const result = runSessionSuggestCommand({ title: '  修复\n登录页  ', task: '  完整说明  ' })
    ok(result.summary.kind === 'session-suggest', '命令返回 session-suggest 摘要')
    ok(result.summary.title === '修复 登录页', '标题合并空白成一行')
    ok(result.summary.task === '完整说明', '任务说明去掉首尾空白')
    ok(typeof result.summary.message === 'string' && result.summary.message.includes('继续当前任务'), '摘要告诉模型继续当前任务')
    const codeOf = (params) => {
        try {
          runSessionSuggestCommand(params)
          return null
        } catch (error) {
          return error.code
        }
      }
    ok(codeOf({ task: 'x' }) === 'session_suggest_title_required', '缺标题报错')
    ok(codeOf({ title: 'x' }) === 'session_suggest_task_required', '缺说明报错')
    ok(codeOf({ title: 'x'.repeat(SUGGEST_TITLE_MAX + 1), task: 'y' }) === 'session_suggest_title_too_long', '标题过长报错')
    const line = (summary, okFlag = true) => JSON.stringify({ ok: okFlag, operationId: 'op', summary })
    const tool = (id, command, output, status = 'ok') => ({ id, name: 'bash', args: { command }, status, output })
    const good = line({ kind: 'session-suggest', title: '整理文档', task: '把 README 的安装一节重写' })
    const found = suggestedTasks([
        tool('a', 'yan session suggest --title 整理文档 --task "把 README 的安装一节重写"', `${good}\n`),
        tool('b', 'yan session move --dir D:/x', good),
        tool('c', 'echo hi', good),
        tool('d', "yan session suggest --request-file - <<'EOF'", good, 'error'),
        tool('e', 'yan.cmd session suggest --request-file req.json', `note\r\n${good}\r\n`),
        tool('f', 'yan session suggest --title t --task x', line({ kind: 'session-suggest', title: 't', task: 'x' }, false))
      ])
    ok(found.length === 2, '只认成功的 yan session suggest 命令', JSON.stringify(found))
    ok(found[0].toolCallId === 'a' && found[0].title === '整理文档' && found[0].task === '把 README 的安装一节重写', '解析出标题与说明')
    ok(found[1].toolCallId === 'e', '支持 yan.cmd 与 CRLF 输出')
    const kinds = (steps) => steps.map((step) => step.kind).join(',')
    ok(inheritSteps(null).length === 0, '没有原会话状态时不改设置')
    ok(inheritSteps({ thinkingLevel: 'high' }).length === 0, '没有模型时不改设置')
    const plain = inheritSteps({ model: { provider: 'openai', id: 'gpt-5' }, thinkingLevel: 'high' })
    ok(kinds(plain) === 'model,thinking', '普通模型先设模型再设思考档', JSON.stringify(plain))
    ok(plain[0].modelId === 'gpt-5' && plain[1].level === 'high', '沿用模型与思考档')
    ok(kinds(inheritSteps({ model: { provider: 'openai', id: 'gpt-5' }, thinkingLevel: 'high', ultracode: true })) === 'model,thinking', '旧状态里的 ultracode 字段不再被继承')
    const ag = inheritSteps({ model: { provider: 'antigravity', id: 'gemini' }, thinkingLevel: 'medium', antigravity: { mode: 'plan', thinking: { current: 'high', options: [] } } })
    ok(kinds(ag) === 'model,mode,thinking' && ag[1].mode === 'plan' && ag[2].level === 'high', 'Antigravity 沿用权限档与自己的思考档', JSON.stringify(ag))
    ok(suggestedTasks([tool('g', 'yan session suggest --title t --task x', '{"ok":true,"summary":{"kind":"session-suggest","title":"","task":"x"}}')]).length === 0, '空标题不出卡片')
  }
})
