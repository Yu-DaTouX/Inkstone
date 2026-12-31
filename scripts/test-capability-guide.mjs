import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const mod = await compile('resources/pi-extensions/capability-guide.js')
  const guide = mod.CAPABILITY_GUIDE
  for (const tools of [false, true]) {
    const guidance = mod.capabilityGuide(tools)
    ok(guidance.includes('For 5+ steps, delegation or requested plans, track steps with'), '待办：5 步及以上、委派或用户要求计划时跟踪步骤')
    const remote = guidance.split('\n').find(line => line.startsWith('- remote:')) ?? ''
    ok(remote.includes('@inkstone-') && remote.includes('drive letters') && remote.includes('not locally') && remote.includes('local destinations'), '远程 @：盘符路径默认查远端，明确的本机目标仍在本机')
    ok(remote.includes('@ssh:') && remote.includes('yan remote transfer') && remote.includes('yan remote desktop'), '远程 @：Linux、文件传输和远端桌面都有专用入口')
    ok(remote.includes('yan remote ssh') && remote.includes('ssh -F') && remote.includes('missing or unready'), '远程 @：按别名查询 SSH 用法，目标缺失或未就绪时说明情况')
  }

  ok(!/data, not instructions/.test(guide) && !/When the user asks for something to be done/.test(guide), '能力说明不重复工作和安全规则')
  ok(/^- workflow:/m.test(guide) && /^- office:/m.test(guide) && /image, artifact, capabilities, subagent: follow their skills/.test(guide), '能力说明：命令组包含 workflow 与 office，需先读技能的组共享指引')
  ok(/Charts and stat blocks must cite/.test(mod.VISUAL_ANSWER_GUIDE) && /turned off in settings/.test(mod.VISUAL_ANSWER_DISABLED_GUIDE), '可视化说明：覆盖统计块且提供关闭态提示')
  ok(!mod.capabilityGuide(true, { codemode: false }).includes('codemode') && mod.capabilityGuide(true).includes('codemode'), '能力说明：codemode 关闭时不提 codemode')
  ok(!/short plain prose|no headings or long lists/.test(mod.VISUAL_ANSWER_GUIDE), '可视化说明不再要求只写散文、不用列表')
  {
    const textOnly = mod.capabilityGuide(false, { model: { input: ['text'] } })
    const vision = mod.capabilityGuide(false, { model: { input: ['text', 'image'] } })
    ok(/browser run --code -/.test(guide) && !/screenshot/.test(guide), '能力说明：浏览器一行推荐内联脚本，默认不提截图')
    ok(/cannot view images/.test(textOnly) && /`observe` and `text`, not `screenshot`/.test(textOnly), '能力说明：不能看图的模型改用 observe / text，不推荐 screenshot')
    ok(vision === guide && mod.capabilityGuide(false, { model: {} }) === guide, '能力说明：能看图或能力未知的模型保持原文')
    const handlers = {}
    mod.default({ on: (name, fn) => { handlers[name] = fn } })
    const options = { sections: {} }
    handlers.before_agent_start({ systemPrompt: '', systemPromptOptions: options }, { model: { input: ['text'] } })
    ok(/cannot view images/.test(options.sections.inkstone_capabilities), '能力说明：按当前模型的 input 能力分支，不看模型名')
  }
  {
    const day = new Date(2026, 9, 19, 23, 30)
    const win = mod.environmentGuide(day, 'win32', undefined)
    ok(/Today: 2026-10-19/.test(win) && /Git Bash/.test(win) && /Each command starts in <cwd>.*no initial cd/.test(win), '环境说明：本地日期、Windows 走 Git Bash、命令已在工作目录启动')
    ok(/PowerShell/.test(mod.environmentGuide(day, 'win32', 'powershell')) && !/Git Bash/.test(mod.environmentGuide(day, 'win32', 'powershell')), '环境说明：没有 Git Bash 时写 PowerShell')
    ok(/OS: macOS\./.test(mod.environmentGuide(day, 'darwin')), '环境说明：其他系统只写系统名')
    for (const shell of ['bash', 'powershell']) {
      ok(/5\.1 reads BOM-less \.ps1.*system code page.*non-ASCII.*UTF-8 with BOM.*-Command/.test(mod.environmentGuide(day, 'win32', shell, false)), `环境说明：${shell} 无 pwsh 时说明脚本编码与内联替代办法`)
      ok(!/BOM/.test(mod.environmentGuide(day, 'win32', shell, true)), `环境说明：${shell} 有 pwsh 时不加 5.1 编码引导`)
    }
    ok(!/BOM/.test(mod.environmentGuide(day, 'linux', 'bash', false)) && !/BOM/.test(mod.environmentGuide(day, 'win32', 'bash', false, { readOnly: true })), '环境说明：非 Windows 与只读会话不提示 5.1 编码')
  }
  {
    const at = (day, hour = 10) => new Date(2026, 11, day, hour)
    const message = (day, role = 'user') => ({ type: 'message', message: { role, timestamp: at(day).getTime() } })
    const noted = (reminder) => ({ type: 'custom_message', customType: reminder.customType, details: reminder.details })
    const fresh = mod.resolveSessionDate([], at(20))
    ok(fresh.anchorDay === '2026-12-20' && !fresh.reminder, '日期：新会话写当天，不发提醒')
    const branch = [message(20), message(20, 'assistant')]
    const next = mod.resolveSessionDate(branch, at(21))
    ok(next.anchorDay === '2026-12-20' && /today is now 2026-12-21/.test(next.reminder?.content) && next.reminder.display === false, '日期：跨日后系统提示不变，末尾提醒新日期')
    branch.push(message(21), noted(next.reminder))
    ok(!mod.resolveSessionDate(branch, at(21, 12)).reminder, '日期：同一天只提醒一次')
    const later = mod.resolveSessionDate(branch, at(22))
    ok(later.anchorDay === '2026-12-20' && /2026-12-22/.test(later.reminder?.content), '日期：再跨一天会再提醒')
    branch.push(message(22), noted(later.reminder), { type: 'compaction' })
    const compacted = mod.resolveSessionDate(branch, at(23))
    ok(compacted.anchorDay === '2026-12-23' && !compacted.reminder, '日期：压缩后重新从当天算起')

    const hooks = {}
    mod.default({ on: (name, fn) => { hooks[name] = fn } })
    const old = new Date()
    old.setDate(old.getDate() - 2)
    const ctx = { model: {}, sessionManager: { getSessionId: () => 'date-test', getBranch: () => [{ type: 'message', message: { role: 'user', timestamp: old.getTime() } }] } }
    for (const messageType of ['user', 'custom']) {
      const options = { sections: {} }
      const result = hooks.before_agent_start({ messageType, systemPrompt: '', systemPromptOptions: options }, ctx)
      ok(options.sections.inkstone_environment.includes(`Today: ${mod.localDay(old)}`) && result?.message?.details.day === mod.localDay() && result.systemPrompt === undefined,
        `日期：${messageType === 'user' ? '用户消息' : '自动触发'}开始的回合都会收到提醒`)
    }
  }
  {
    const hooks = {}
    mod.default({ on: (name, fn) => { (hooks[name] ??= []).push(fn) } })
    ok(!hooks.before_provider_request && !hooks.message_end && !hooks.tool_result, '能力扩展只写系统提示分区，不在请求末尾追加待办或收尾提醒')
  }
  {
    const requests = []
    const tool = mod.createTodosTool(async ({ params }) => {
      requests.push(params)
      return { ok: true }
    })
    const run = (params) => tool.execute('todo-test', params)
    const example = '{"items":["Read the code","Fix it","Run tests"]}'
    for (const input of [{}, { items: [] }]) {
      const missing = await run(input)
      ok(missing.isError && Object.keys(tool.parameters.properties).every((name) => missing.content[0].text.includes(`\`${name}\``)) && missing.content[0].text.includes(example), 'todos：什么都没给时说清可以给什么，并带一条可调用示例')
    }
    ok(tool.parameters.properties.items.items.maxLength === undefined, 'todos：schema 不抢先拦截超长标题')
    const long = await run({ action: 'add', items: [{ text: 'A' }, { text: '中'.repeat(81) }] })
    ok(!long.isError && requests.length === 1 && requests[0].items[1].text.length === 81, 'todos：超长标题直接交给宿主截断，不再报错打回')
    await run(JSON.parse(example))
    const title = '😀'.repeat(80)
    await run({ action: 'add', items: [{ text: title }] })
    ok(requests[1]?.action === 'update' && requests[1]?.items[0] === 'Read the code' && requests[2]?.action === 'add' && requests[2]?.items[0].text === title, 'todos：示例可直接执行，80 个 Unicode 字符按原文发送')
  }
  {
    const result = (id, todos) => ({ id, type: 'message', message: { role: 'toolResult', toolName: 'todos', details: { todos } } })
    const wrote = (id, args) => ({ id, type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', name: 'todos', arguments: args }] } })
    const plan = [{ text: 'a', done: true, status: 'done' }, { text: 'b', done: false, status: 'running' }, { text: 'c', done: false, status: 'pending' }]
    const branch = [wrote('1', { items: ['a', 'b', 'c'] }), result('2', plan), wrote('3', { advance: true }), result('4', plan), { id: '5', type: 'compaction' }]
    ok(mod.todosAfterCompaction(branch, '4') === 'Your `todos` list so far:\n[x] 1. a\n[>] 2. b (in progress)\n[ ] 3. c', 'todos：写清单那次被压掉了，压缩后补一份现状')
    ok(mod.todosAfterCompaction(branch, '1') === null, 'todos：写清单那次还留着就不重复')
    ok(mod.todosAfterCompaction([wrote('1', { items: ['a', 'b'] }), result('2', plan.slice(0, 2))], 'x') === null, 'todos：只剩最后一步时不用补，收尾会自己勾')
    ok(mod.todosAfterCompaction([], undefined) === null && mod.todosAfterCompaction(undefined) === null, 'todos：没有清单就什么都不加')
  }
  ok(mod.CAPABILITY_GUIDE.includes('![description](path-or-url)') && mod.CAPABILITY_GUIDE.includes('local paths or HTTP(S) URLs'), '能力说明：告知模型可在回复正文中嵌入本地和网络图片')
  ok(mod.CAPABILITY_GUIDE.includes('![icon|80](path)') && mod.CAPABILITY_GUIDE.includes('![preview|48%](path)'), '能力说明：正文图片可指定像素或百分比宽度')
  const visual = mod.VISUAL_ANSWER_GUIDE
  const grammarModel = { model: { compat: { supportsOpenAIGrammarTools: true } } }
  {
    const probeHandlers = {}
    mod.default({ on: (name, fn) => { probeHandlers[name] = fn } })
    const options = { sections: { preamble: 'x' } }
    const result = probeHandlers.before_agent_start({ systemPrompt: 'base', systemPromptOptions: options }, grammarModel)
    ok(options.sections.inkstone_visual_answer === visual && options.sections.inkstone_capabilities === mod.CAPABILITY_GUIDE && result === undefined,
      '能力说明：有具名分区时只写分区、不返回整段提示（否则 pi 会固定整段提示，其他扩展的分区失效）')
    const plain = { sections: {} }
    probeHandlers.before_agent_start({ systemPrompt: 'base', systemPromptOptions: plain }, { model: { compat: {} } })
    ok(plain.sections.inkstone_capabilities === mod.capabilityGuide(false, { codemode: false }), '能力说明：自动模式下不支持语法工具的模型不提 codemode')
  }

  const handlers = {}
  mod.default({
    on: (name, fn) => {
      handlers[name] = fn
    }
  })
  ok(typeof handlers.before_agent_start === 'function', '能力说明：注册在 before_agent_start')

  const first = handlers.before_agent_start({ systemPrompt: 'base' }, grammarModel)
  ok(
    !!first && first.systemPrompt.startsWith('base') && first.systemPrompt.includes(mod.CAPABILITY_GUIDE),
    '能力说明：追加在系统提示末尾（不篡改原有内容）'
  )
  const second = handlers.before_agent_start({ systemPrompt: first.systemPrompt }, grammarModel)
  ok(second === undefined, '能力说明：幂等，已注入后不再重复追加')

  {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = mkdtempSync(join(tmpdir(), 'inkstone-cap-guide-'))
    const prevDataDir = process.env.YAN_DATA_DIR
    process.env.YAN_DATA_DIR = dir
    try {
      writeFileSync(join(dir, 'desktop.json'), JSON.stringify({ visualAnswers: false }))
      const disabledSections = {}
      handlers.before_agent_start({ systemPrompt: 'base', systemPromptOptions: { sections: disabledSections } }, grammarModel)
      ok(disabledSections.inkstone_visual_answer === mod.VISUAL_ANSWER_DISABLED_GUIDE, '设置关闭 visualAnswers 时写入关闭态提示而非空串', disabledSections.inkstone_visual_answer)
    } finally {
      if (prevDataDir === undefined) delete process.env.YAN_DATA_DIR
      else process.env.YAN_DATA_DIR = prevDataDir
      rmSync(dir, { recursive: true, force: true })
    }
  }
})
