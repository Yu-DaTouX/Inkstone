import './lib/test-isolate.mjs'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const userEntry = () => ({ type: 'message', message: { role: 'user', content: 'hi' } })
const marker = (mode) => ({ type: 'custom_message', customType: 'yan-ultracode', details: { mode } })

export async function runUltracodeExtensionTests(ok, mod) {
  const { needsReviewGate, GATE_LIMIT, chooseReminder, lastAnnouncement, hasKeyword, isPrimaryRunner, default: extension } = mod
  ok(!('readEnabled' in mod) && !('ULTRACODE_STATE_FILE' in mod) && !('SPARSE_EVERY' in mod), '常驻模式已删除：不再读会话开关、不再定期复读')

  ok(hasKeyword('/ultracode 审计全部接口'), '消息开头的 /ultracode 触发')
  ok(hasKeyword('  /ULTRACODE\n修一下'), '前导空白与大小写不影响')
  ok(!hasKeyword('ultracode: 审计全部接口'), '不带斜杠不触发')
  ok(!hasKeyword('请用 /ultracode 处理'), '不在开头不触发')
  ok(!hasKeyword('/ultracoder 修一下'), '更长的命令名不触发')
  ok(!hasKeyword(undefined), '没有文本不触发')

  ok(isPrimaryRunner({ YAN_RUNNER_ID: 'primary' }), 'primary 是主会话')
  ok(isPrimaryRunner({ YAN_RUNNER_ID: 's1', YAN_SESSION_ID: 's1' }), '运行 ID 等于会话 ID 时是主会话')
  ok(!isPrimaryRunner({ YAN_RUNNER_ID: 'sub-1', YAN_SESSION_ID: 's1' }), '子代理运行 ID 与会话 ID 不同时不是主会话')
  ok(!isPrimaryRunner({ YAN_RUNNER_ID: 'f1', YAN_SESSION_ID: 'f1', YAN_RUNNER_KIND: 'fork' }), 'fork 子代理的运行 ID 与会话 ID 相同也不算主会话')
  ok(isPrimaryRunner({ YAN_RUNNER_ID: 'f1', YAN_SESSION_ID: 'f1' }), '没有 YAN_RUNNER_KIND 标记时保留原判定（兼容旧环境）')

  ok(lastAnnouncement([]).mode === 'off', '没有记录时视为关闭')
  const afterOn = lastAnnouncement([userEntry(), marker('on'), userEntry(), userEntry()])
  ok(afterOn.mode === 'on' && afterOn.turnsSince === 2, '统计开启后的用户轮数', JSON.stringify(afterOn))
  ok(lastAnnouncement([userEntry(), marker('on'), userEntry(), marker('keyword')]).mode === 'on', '单轮关键词记录不改变开关状态')
  ok(lastAnnouncement([marker('on'), { type: 'compaction' }, userEntry()]).mode === 'off', '压缩后视为需要重新发完整提醒')

  const pick = (keyword, last) => chooseReminder({ keyword, last })?.mode
  ok(pick(false, { mode: 'off', turnsSince: 0 }) === undefined, '没有关键词时不提醒')
  ok(pick(true, { mode: 'off', turnsSince: 0 }) === 'keyword', '/ultracode 只对这一轮生效')
  ok(pick(false, { mode: 'on', turnsSince: 3 }) === 'off' && pick(false, { mode: 'sparse', turnsSince: 1 }) === 'off', '旧版常驻提醒还在历史里时补发一次关闭说明')
  ok(pick(false, { mode: 'off', turnsSince: 3 }) === undefined, '已补发关闭后不再提醒')
  const exitWithKeyword = chooseReminder({ keyword: true, last: { mode: 'on', turnsSince: 1 } })
  ok(exitWithKeyword?.mode === 'off' && /\/ultracode/.test(exitWithKeyword.text), '补发关闭的当轮带关键词时同时给出单轮提醒')
  const keywordOnly = chooseReminder({ keyword: true, last: { mode: 'off', turnsSince: 0 } })?.text ?? ''
  ok(keywordOnly.includes('workflow.md') && keywordOnly.includes('yan workflow run'), '单轮提醒引导写工作流并用 yan workflow run 运行')
  ok(!/ultracode\.md/.test(keywordOnly), '提醒不再把 ultracode.md 当作做法入口')
  ok(/\/ultracode/.test(keywordOnly) && /do not sleep or poll/.test(keywordOnly), '单轮提醒说明来自 /ultracode 且不要轮询工作流')
  ok(!/not limited|not a concern|cost is not|never cut/i.test(keywordOnly), '单轮提醒不再写「token 不限、成本不是问题」')
  ok(!/adversarial|two rounds|two in a row/i.test(keywordOnly), '质量配方留在 workflow.md，提醒里不写死')
  const exitText = chooseReminder({ keyword: false, last: { mode: 'on', turnsSince: 3 } })?.text ?? ''
  ok(/off/.test(exitText) && !/yan workflow run/.test(exitText), '关闭说明不引导写工作流')

  const user = (text) => ({ type: 'message', message: { role: 'user', content: [{ type: 'text', text }] } })
  const call = (name, args) => ({ type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', name, arguments: args }] } })
  const gateMark = { type: 'custom_message', customType: 'yan-ultracode-gate' }
  const notice = user('<subagent-notification id="a1" status="done">\n结果\n这是宿主自动发出的通知')
  const edit = call('edit', { path: 'a.ts' })
  const review = call('bash', { command: 'yan subagent start --read-only --task 复核' })
  ok(!needsReviewGate([user('看看')]).needed, '没改文件不拦')
  ok(needsReviewGate([user('改'), edit]).needed, '改了文件且没派复核时拦一次')
  ok(!needsReviewGate([user('改'), edit, review]).needed, '改完派了子 Agent 就放行')
  ok(needsReviewGate([user('改'), review, edit]).needed, '复核之后又改了文件要再拦')
  ok(!needsReviewGate([user('改'), call('codemode', { code: 'await tools.bash({command:"yan subagent start --request-file r.json"})' }), edit, call('codemode', { code: 'tools.bash({command:\'yan subagent start --task x\'})' })]).needed, 'codemode 里派子 Agent 也算')
  ok(needsReviewGate([user('改'), edit, notice, edit]).needed, '子 Agent 通知不算新的用户请求')
  ok(needsReviewGate([user('改'), call('multi_edit', { path: 'a.ts' })]).needed && needsReviewGate([user('改'), call('apply_patch', { patch: 'x' })]).needed, 'multi_edit 与 apply_patch 也算改文件')
  ok(needsReviewGate([user('改'), edit, call('bash', { command: 'yan subagent start --help' })]).needed, '只看 subagent start --help 不算派复核')
  ok(['yan subagent start -h', 'yan subagent start --task x -h', 'yan subagent start --task x --help'].every((command) => needsReviewGate([user('改'), edit, call('bash', { command })]).needed), '-h 与写在后面的 --help 也不算派复核')
  ok(!needsReviewGate([user('改'), edit, call('bash', { command: 'yan subagent start --help; yan subagent start --request-file r.json' })]).needed, '看过帮助后真正派出复核要放行')
  ok(!needsReviewGate([user('改'), edit, call('bash', { command: 'yan workflow run --file .tmp/review.js' })]).needed, '改完跑了 yan workflow run 也算派了复核')
  ok(!needsReviewGate([user('改'), edit, call('codemode', { code: 'await tools.bash({ command: "yan workflow run --request-file run.json" })' })]).needed, 'codemode 里跑工作流也算')
  ok(needsReviewGate([user('改'), call('bash', { command: 'yan workflow run --file .tmp/review.js' }), edit]).needed, '工作流之后又改了文件要再拦')
  ok(['yan workflow run --help', 'yan workflow run -h', 'yan workflow --help', 'yan workflow list', 'yan workflow get --id wf-1a2b3c4d'].every((command) => needsReviewGate([user('改'), edit, call('bash', { command })]).needed), '只看工作流帮助或查询不算派复核')
  ok(!needsReviewGate([user('改'), edit, call('bash', { command: 'yan workflow run --help; yan workflow run --file r.js' })]).needed, '看过工作流帮助后真正运行要放行')
  ok(needsReviewGate([user('改'), call('codemode', { code: 'await tools.edit({ path: "a.ts", edits: [] })' })]).needed, 'codemode 里改文件也算改过')
  ok(!needsReviewGate([user('改'), call('codemode', { code: 'await tools.write({ path: "a.ts", content: "x" })\nawait tools.bash({ command: "yan subagent start --request-file r.json" })' })]).needed, '同一段 codemode 里改完再派复核要放行')
  ok(needsReviewGate([user('改'), call('codemode', { code: 'await tools.bash({ command: "yan subagent start --request-file r.json" })\nawait tools.edit({ path: "a.ts", edits: [] })' })]).needed, '同一段 codemode 里先派复核再改文件仍要拦')
  ok(!needsReviewGate([user('改'), edit, call('bash', { command: 'yan subagent start --read-only --task "核对 --help 文案与 -h 输出"' })]).needed, '任务文本里出现 --help / -h 不影响派复核的判定')
  ok(needsReviewGate([user('改'), edit, call('codemode', { code: 'await tools.bash({ command: "yan subagent start --help" })' })]).needed, 'codemode 里用双引号只看 --help 也不算派复核')
  ok(needsReviewGate([user('改'), edit, call('codemode', { code: 'await tools.bash({ command: `yan subagent start --help` })' })]).needed, 'codemode 里用反引号只看 --help 也不算派复核')
  ok(!needsReviewGate([user('改'), edit, call('bash', { command: 'yan subagent start --task "核对 --help 文案; 再跑测试"' })]).needed, '引号里带分号和 --help 的任务仍算派了复核')
  ok(!needsReviewGate([user('改'), edit, call('bash', { command: 'yan subagent start --request-file r.json # 别加 --help' })]).needed, '命令行尾注释里的 --help 不算看帮助')
  ok(needsReviewGate([user('改'), edit, call('bash', { command: 'yan subagent start \\\n  --help' })]).needed, '反斜杠续行后的 --help 也算只看帮助')
  ok(!needsReviewGate([user('改'), call('codemode', { code: 'await tools.bash({ command: "grep -rn tools.write( src" })' })]).needed, 'codemode 字符串里出现 tools.write( 不算改文件')
  ok(needsReviewGate([user('/ultracode 改'), notice, edit]).prompt.startsWith('/ultracode'), '通知落在编辑之前也取到真正的用户请求')
  ok(needsReviewGate([user('/ultracode 改'), edit, notice]).prompt.startsWith('/ultracode'), '取到真正的用户请求文本')
  ok(!needsReviewGate([user('改'), edit, ...Array(GATE_LIMIT).fill(gateMark)]).needed, `每条请求最多拦 ${GATE_LIMIT} 次`)
  ok(needsReviewGate([user('改'), edit, gateMark, gateMark, user('再改'), edit]).needed, '新请求重新计数')

  const dir = mkdtempSync(join(tmpdir(), 'yan-ultracode-'))
  const prevData = process.env.YAN_DATA_DIR
  const prevRunner = process.env.YAN_RUNNER_ID
  const prevSession = process.env.YAN_SESSION_ID
  try {
    writeFileSync(join(dir, 'ultracode-sessions.json'), JSON.stringify({ s1: true }), 'utf8')
    process.env.YAN_DATA_DIR = dir
    process.env.YAN_RUNNER_ID = 'primary'
    delete process.env.YAN_SESSION_ID
    const handlers = {}
    const sent = []
    extension({ on: (name, fn) => (handlers[name] = fn), sendMessage: (message, options) => sent.push({ message, options }) })
    ok(typeof handlers.before_agent_start === 'function', '扩展注册了 before_agent_start')
    const ctx = (sessionId, branch) => ({ sessionManager: { getSessionId: () => sessionId, getBranch: () => branch } })
    ok(handlers.before_agent_start({ messageType: 'user', prompt: '改一下' }, ctx('s1', [])) === undefined, '旧版开关文件里标记开启的会话也不再注入')
    const keyword = handlers.before_agent_start({ messageType: 'user', prompt: '/ultracode 改一下' }, ctx('s2', []))
    ok(keyword?.message?.customType === 'yan-ultracode' && keyword.message.display === false && keyword.message.details?.mode === 'keyword', '/ultracode 注入隐藏的单轮提醒', JSON.stringify(keyword))
    const legacy = handlers.before_agent_start({ messageType: 'user', prompt: '改一下' }, ctx('s1', [userEntry(), marker('on'), userEntry()]))
    ok(legacy?.message?.details?.mode === 'off', '历史里还有旧版常驻提醒时补发关闭说明', JSON.stringify(legacy))
    ok(handlers.before_agent_start({ messageType: 'custom', message: {} }, ctx('s1', [])) === undefined, '自定义消息触发的轮次不注入')
    handlers.agent_before_settle({ outcome: 'completed' }, ctx('s1', [user('改'), edit]))
    ok(sent.length === 0, '没有 /ultracode 的请求不拦（即使旧开关文件标记开启）')
    handlers.agent_before_settle({ outcome: 'completed' }, ctx('s2', [user('/ultracode 改'), edit]))
    ok(sent.length === 1 && sent[0].message.customType === 'yan-ultracode-gate' && sent[0].message.display === false && sent[0].options?.deliverAs === 'followUp', '/ultracode 请求收尾前追加隐藏的复核提醒', JSON.stringify(sent))
    handlers.agent_before_settle({ outcome: 'aborted' }, ctx('s2', [user('/ultracode 改'), edit]))
    ok(sent.length === 1, '中止或出错时不拦')

    let scans = 0
    const watched = { type: 'message', message: { role: 'assistant', get content() { scans += 1; return [{ type: 'toolCall', name: 'edit', arguments: { path: 'a.ts' } }] } } }
    handlers.agent_before_settle({ outcome: 'completed' }, ctx('s2', [user('改'), watched]))
    ok(scans === 0 && sent.length === 1, '无关键词时不计算复核闸门')
    handlers.agent_before_settle({ outcome: 'completed' }, ctx('s2', [user('/ultracode 改'), watched]))
    ok(scans > 0 && sent.length === 2, '关键词请求会计算并触发闸门')

    process.env.YAN_RUNNER_ID = 'sub-1'
    process.env.YAN_SESSION_ID = 's1'
    const forkHandlers = {}
    extension({ on: (name, fn) => (forkHandlers[name] = fn) })
    ok(!forkHandlers.before_agent_start, '子代理里扩展不注册')

    process.env.YAN_RUNNER_ID = 'f1'
    process.env.YAN_SESSION_ID = 'f1'
    process.env.YAN_RUNNER_KIND = 'fork'
    const forkHandlers2 = {}
    extension({ on: (name, fn) => (forkHandlers2[name] = fn) })
    ok(!forkHandlers2.before_agent_start, 'fork 子代理（运行 ID 等于会话 ID）里扩展也不注册，不会误触发复核闸门')
    delete process.env.YAN_RUNNER_KIND
  } finally {
    if (prevData === undefined) delete process.env.YAN_DATA_DIR
    else process.env.YAN_DATA_DIR = prevData
    if (prevRunner === undefined) delete process.env.YAN_RUNNER_ID
    else process.env.YAN_RUNNER_ID = prevRunner
    if (prevSession === undefined) delete process.env.YAN_SESSION_ID
    else process.env.YAN_SESSION_ID = prevSession
    rmSync(dir, { recursive: true, force: true })
  }

  const playbook = readFileSync(new URL('../resources/skills/subagent/workflow.md', import.meta.url), 'utf8')
  ok(['一项一代理', '对抗复核投票', '连续两轮没有新发现', '多角度出方案', '改到检查通过', '完整性检查'].every((word) => playbook.includes(word)), 'workflow.md 写了常用模式')
  ok(['200', '1000', 'Date.now()', 'Math.random()', 'import()', 'additionalProperties', 'A、B、C、D'].every((word) => playbook.includes(word)), 'workflow.md 写了限制、schema 和续跑例子')
}

await runSuite(import.meta.url, async (ok) => {
  await runUltracodeExtensionTests(ok, await import('../resources/pi-extensions/ultracode.js'))
})
