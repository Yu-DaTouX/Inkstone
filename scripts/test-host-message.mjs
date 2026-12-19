import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { piCompactionRules } from './lib/pi-compaction-rules.mjs'

const { hostMessageKind, isHostAutomatedMessage, isHostContinuation } = await import('../resources/pi-extensions/host-message.js')
const { requestSlice } = await import('../resources/pi-extensions/ultracode.js')
const { visibleTurns } = await import('../resources/pi-extensions/prompt-suggestion.js')
const { subagentCapabilityGuide, default: subagentGuideExtension } = await import('../resources/pi-extensions/subagent-guide.js')
const { environmentGuide } = await import('../resources/pi-extensions/capability-guide.js')
const { runnerPrompt, SUBAGENT_WORK_GUIDANCE, SUBAGENT_READ_ONLY_WORK_GUIDANCE } = await import('../resources/pi-extensions/preamble.js')

let checks = 0
const ok = (condition, label, detail) => {
  assert.ok(condition, detail === undefined ? label : `${label}（${detail}）`)
  checks += 1
}

const HOST_MESSAGES = [
  ['<subagent-notification id="sub-1" status="done">\n完成\n</subagent-notification>', 'subagent-notice'],
  ['[循环恢复 · 自动继续 1/1]\n上一轮因输出重复被安全中止。', 'continuation'],
  ['[模型错误恢复 · 自动继续 1/1]\n上一轮模型请求中断。', 'continuation'],
  ['[额度换号 · 自动继续 1/1]\n上一轮因订阅账号额度用完中断。', 'continuation'],
  ['[Auto-continue 1/1] The previous model request failed with a temporary error.', 'continuation'],
  ['额度已恢复，请从上一轮中断的地方继续完成任务。', 'quota-resume'],
  ['[砚宿主通知：后台终端命令]\n终端：bash', 'host-notice'],
  ['[Inkstone host notice: session moved]', 'host-notice'],
  ['[系统通知：会话已移动]', 'host-notice'],
  ['[System notice: session moved]', 'host-notice'],
  ['【宿主提示】已到时间上限。不要再调用任何工具，立刻用已有的资料交出结论：先说已确认的结论，再说明哪些部分没来得及核实。', 'host-notice'],
  ['【主会话追加】请在继续之前先考虑这条信息；仍在原任务范围内工作。\n\n继续排查', 'parent-followup'],
  ['<fork-directive>\nYou are a forked worker.\n\n改 b.ts\n</fork-directive>', 'fork-directive'],
  ['<side-question>\nThe user is asking a quick side question.\n\n为什么这样改？\n</side-question>', 'side-question']
]

for (const [text, kind] of HOST_MESSAGES) {
  ok(hostMessageKind(text) === kind && isHostAutomatedMessage(text), `识别宿主消息：${kind}`, hostMessageKind(text))
}
ok(hostMessageKind('请帮我看看这个函数') === null, '普通用户消息不是宿主消息')
ok(!isHostAutomatedMessage('请解释 <subagent-notification> 这个标签的含义'), '正文里提到标签但开头不是通知时不误判')
ok(isHostContinuation('[额度换号 · 自动继续 1/1]\n…') && !isHostContinuation('[砚宿主通知：会话已移动]'), '区分续跑句与宿主通知')

{
  // 与 pi 压缩侧（core/compaction/host-messages.ts）对照，防止两份规则漂移
  const rules = await piCompactionRules('宿主消息规则与 pi 压缩侧对照')
  if (rules) {
    const extra = ['请帮我看看这个函数', '请解释 <subagent-notification> 这个标签的含义', '【用户追加】这是用户转达的话']
    for (const text of [...HOST_MESSAGES.map(([sample]) => sample), ...extra]) {
      ok(rules.classifyHostMessage(text) === hostMessageKind(text), 'pi 压缩侧与 host-message.js 判定一致', `${text.slice(0, 30)} → ${rules.classifyHostMessage(text)} / ${hostMessageKind(text)}`)
    }
    const OTHER = new Set(['subagent-notice', 'parent-followup', 'fork-directive'])
    for (const [text, kind] of HOST_MESSAGES) {
      const block = rules.formatUserMessagesBlock(undefined, [
        { role: 'user', content: '真实用户请求', timestamp: 1 },
        { role: 'user', content: text, timestamp: 2 }
      ], 1, 20000)
      const userPart = block.match(/<user-messages>[\s\S]*?<\/user-messages>/)?.[0] ?? ''
      const otherPart = block.match(/<other-session-messages>[\s\S]*?<\/other-session-messages>/)?.[0] ?? ''
      const head = text.split('\n')[0]
      ok(userPart.includes('真实用户请求') && !userPart.includes(head), `压缩时 ${kind} 不进 <user-messages>`, block)
      ok(OTHER.has(kind) ? otherPart.includes(head) : otherPart === '', `压缩时 ${kind} ${OTHER.has(kind) ? '单独标成其他会话' : '直接排除'}`, block)
    }
  }
}

{
  const branch = [
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: '第一轮真实问题' }] } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '回答' }] } },
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: '[额度换号 · 自动继续 1/1]\n上一轮因订阅账号额度用完中断。' }] } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '继续' }] } }
  ]
  const slice = requestSlice(branch)
  ok(slice.prompt === '第一轮真实问题', 'ultracode 把续跑句排除在用户回合之外', slice.prompt)
  const turns = visibleTurns(branch)
  ok(turns.length === 1 && turns[0].includes('第一轮真实问题') && turns[0].includes('继续'), '提示建议只按真实用户回合建模，续跑回答归入原回合', JSON.stringify(turns))
  const forkBranch = [
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: '父会话问题' }] } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '父会话回答' }] } },
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: '<fork-directive>\nYou are a forked worker.\n\n子任务\n</fork-directive>' }] } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '子任务独立结果' }] } }
  ]
  const forkTurns = visibleTurns(forkBranch)
  ok(forkTurns.length === 1 && !forkTurns[0].includes('子任务独立结果'), '非续跑的 fork 指令后，子任务回答不拼到父会话上一真人回合', JSON.stringify(forkTurns))
}

{
  const commands = ['danger.confirm', 'danger.prefs', 'search.query', 'search.fetch', 'search.docs', 'artifact.preview']
  const readOnly = subagentCapabilityGuide(commands, { readOnly: true })
  ok(/read-only/i.test(readOnly) && !/Git Bash|\bbash\b/.test(readOnly), '只读子代理指南不教 bash / Git Bash', readOnly)
  ok(/read tools in your tool list/.test(readOnly) && !/git_inspect|grep, find/.test(readOnly), '只读指南指向工具列表，不重复列工具名', readOnly)
  ok(!/\byan\b/.test(readOnly), '只读子代理没有 shell，指南不列用不了的 yan 命令', readOnly)
  ok(/main agent should run it/.test(readOnly) && readOnly.match(/no shell/g)?.length === 1, '只读指南要求把需要的命令写进报告，没有 shell 只说一次', readOnly)
  const normal = subagentCapabilityGuide(commands, { readOnly: false })
  ok(/The `yan` CLI is on PATH/.test(normal) && !/read-only/i.test(normal), '普通子代理指南不变', normal)

  const previousDir = process.env.PI_CODING_AGENT_DIR
  try {
    process.env.PI_CODING_AGENT_DIR = join(tmpdir(), 'custom agent')
    ok(environmentGuide().includes(join(process.env.PI_CODING_AGENT_DIR, 'AGENTS.md')), '会话使用当前全局指令路径')
    ok(!environmentGuide(undefined, undefined, undefined, false, { readOnly: true }).includes('AGENTS.md'), '只读子代理不提示编辑全局文件')
  } finally {
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previousDir
  }
  const readOnlyEnv = environmentGuide(new Date(2026, 10, 10), 'win32', undefined, true, { readOnly: true })
  ok(readOnlyEnv === 'Today: 2026-11-10 (local date). OS: Windows.', '只读环境说明是一行字符串，只给日期与系统，不提 shell 与 Git Bash', readOnlyEnv)
  ok(/Git Bash/.test(environmentGuide(new Date(2026, 10, 10), 'win32', undefined, true)), '普通子代理环境说明不变')

  const readOnlyPrompt = runnerPrompt({ YAN_RUNNER_KIND: 'subagent', YAN_READ_ONLY_SUBAGENT: '1' })
  ok(readOnlyPrompt.work === SUBAGENT_READ_ONLY_WORK_GUIDANCE && !/shell/.test(readOnlyPrompt.work), '只读子代理工作说明不提 shell（只在能力段说一次）', readOnlyPrompt.work)
  ok(readOnlyPrompt.work !== SUBAGENT_WORK_GUIDANCE, '只读与可写子代理的工作说明分开')
  const normalPrompt = runnerPrompt({ YAN_RUNNER_KIND: 'subagent' })
  ok(/shell commands that may take long/.test(normalPrompt.work), '普通子代理工作说明不变', normalPrompt.work)
}

{
  const saved = process.env.YAN_READ_ONLY_SUBAGENT
  process.env.YAN_SUBAGENT_COMMANDS = 'danger.confirm,search.query'
  process.env.YAN_READ_ONLY_SUBAGENT = '1'
  try {
    const handlers = {}
    subagentGuideExtension({ on: (name, fn) => { handlers[name] = fn } })
    const sections = {}
    handlers.before_agent_start({ systemPrompt: 'base', systemPromptOptions: { sections } })
    ok(/read-only/i.test(sections.inkstone_capabilities) && /^Today: \d{4}-\d{2}-\d{2} \(local date\)\. OS: [^.]+\.$/.test(sections.inkstone_environment), '只读子代理的段落注入只读指南与环境', sections.inkstone_environment)
    ok(!/Git Bash/.test(`${sections.inkstone_capabilities}${sections.inkstone_environment}`), '只读子代理的段落里没有 Git Bash 指引')
  } finally {
    if (saved === undefined) delete process.env.YAN_READ_ONLY_SUBAGENT
    else process.env.YAN_READ_ONLY_SUBAGENT = saved
    delete process.env.YAN_SUBAGENT_COMMANDS
  }
}

console.log(`host-message: ${checks} checks passed`)
