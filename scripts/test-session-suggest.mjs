import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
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
  const plain = inheritSteps({ model: { provider: 'openai', id: 'gpt-5' }, thinkingLevel: 'high', ultracode: true })
  ok(kinds(plain) === 'model,thinking,ultracode', '普通模型先设模型再设思考档与 ultracode', JSON.stringify(plain))
  ok(plain[0].modelId === 'gpt-5' && plain[1].level === 'high', '沿用模型与思考档')
  ok(kinds(inheritSteps({ model: { provider: 'openai', id: 'gpt-5' }, thinkingLevel: 'off', ultracode: false })) === 'model,thinking', 'ultracode 关闭时不设')
  const ag = inheritSteps({ model: { provider: 'antigravity', id: 'gemini' }, thinkingLevel: 'medium', ultracode: true, antigravity: { mode: 'plan', thinking: { current: 'high', options: [] } } })
  ok(kinds(ag) === 'model,mode,thinking' && ag[1].mode === 'plan' && ag[2].level === 'high', 'Antigravity 沿用权限档与自己的思考档', JSON.stringify(ag))

  ok(suggestedTasks([tool('g', 'yan session suggest --title t --task x', '{"ok":true,"summary":{"kind":"session-suggest","title":"","task":"x"}}')]).length === 0, '空标题不出卡片')
})
