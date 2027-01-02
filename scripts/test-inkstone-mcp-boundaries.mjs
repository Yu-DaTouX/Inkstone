import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _compile, { compileInline, tempDir }) => {
  const S = await compileInline(`
    export { prepareFiles } from './src/main/inkstone-mcp/files'
    export { remoteHistoryPage } from './src/shared/remote-history-page'
    export { AGENT_ACTIONS, remoteAction } from './src/main/remote-actions'
    export { createTools, chooseModel, TOOLS } from './src/main/inkstone-mcp/tools'
    export { InkstoneError } from './src/main/inkstone-mcp/connection'
    export { parseWaitArgs, waitCommand, waitForSessions } from './src/main/inkstone-mcp/wait'
    export { RemoteSendReceipts } from './src/main/remote-send-receipts'
  `)
  const dir = await tempDir()
  const file = { filename: '../报告 #1.txt', mediaType: 'text/plain', bytes: Buffer.alloc(0) }
  let interrupted = false
  const download = S.createTools({
    call: async () => ({}),
    file: async () => {
      if (interrupted) throw new S.InkstoneError('interrupted', 'offline')
      return file
    }
  })
  const get = async () => JSON.parse((await download('inkstone_get_file', { session_id: 's', file_id: 'art', save_dir: dir }, { agent: 'fixture' })).content[0].text)
  const first = await get()
  assert.equal(first.saved_to, join(dir, '报告 #1.txt'))
  assert.equal((await fs.stat(first.saved_to)).size, 0)
  file.bytes = Buffer.from('test')
  interrupted = true
  assert.equal((await get()).code, 'offline')
  interrupted = false
  assert.deepEqual(await fs.readdir(dir), ['报告 #1.txt'])
  const originalWrite = fs.writeFile
  const originalUnlink = fs.unlink
  try {
    fs.writeFile = async (target, data, options) => {
      await originalWrite(target, data.subarray(0, 1), options)
      throw new Error('fixture ENOSPC')
    }
    syncBuiltinESMExports()
    assert.match((await get()).error, /ENOSPC/)
    fs.unlink = async target => {
      await originalUnlink(target)
      throw new Error('fixture cleanup failed')
    }
    syncBuiltinESMExports()
    assert.match((await get()).error, /ENOSPC/, '清理失败不能盖掉最初的写入错误')
  } finally {
    fs.unlink = originalUnlink
    fs.writeFile = originalWrite
    syncBuiltinESMExports()
  }
  assert.deepEqual(await fs.readdir(dir), ['报告 #1.txt'], '写一半失败只清掉本次创建的副本')
  assert.equal((await fs.stat(first.saved_to)).size, 0)
  const saved = await Promise.all([get(), get()])
  assert.equal(new Set(saved.map(r => r.saved_to)).size, 2)
  for (const r of saved) assert.deepEqual(await fs.readFile(r.saved_to), file.bytes)
  ok(true, '空文件、路径穿越、同名并发、中断与部分写失败')

  const pairedDir = join(dir, '.inkstone-mcp')
  await fs.mkdir(pairedDir)
  const fake = join(pairedDir, 'example.json')
  await fs.writeFile(fake, '{}')
  for (const local of [true, false]) await assert.rejects(S.prepareFiles('看', [fake], local), { code: 'secret_file' })
  const big = join(dir, '大文件.txt')
  await fs.writeFile(big, Buffer.alloc(100000, 65))
  await assert.rejects(S.prepareFiles('看', [big], false), { code: 'bad_file' })
  assert.equal((await S.prepareFiles('看', [big], true)).sent[0].as, 'path')
  ok(true, '程序配对目录不转发，大文件只在本机给路径')

  // 后台等待：按步推进的假砚，每次 status 走一步
  const reply = (text, timestamp, terminalReason = 'completed') => ({ id: text, role: 'assistant', text, timestamp, turnTiming: { terminalReason } })
  const waitFor = async (targets, step, options = {}, timing = {}) => {
    let n = 0
    let now = {}
    const client = { call: async (name, args) => {
      if (name === 'status') { now = step(n++) ?? now; if (now.fail) throw new S.InkstoneError('断线', now.fail, now.status ?? 0); return { agent: { runners: now.runners ?? [] }, sessions: [] } }
      if (name === 'questions') return { questions: now.questions ?? [] }
      if (name === 'session.history') {
        const found = now.sessions?.[args.sessionId]
        if (!found) throw new S.InkstoneError('找不到目标会话', 'request_failed', 404)
        return { session: { title: '名 ' + args.sessionId }, ...found }
      }
      return {}
    } }
    return { ...await S.waitForSessions(client, targets, { maxMs: 5000, ...options }, { pollMs: 1, confirmMs: 1, startMs: 1000, offlineMs: 20, ...timing }), steps: n }
  }
  const on = (id, extra = { running: true }) => ({ runId: 'r-' + id, sessionId: id, ...extra })
  const oldReply = { messages: [reply('旧', 50)] }
  const late = await waitFor([{ id: 'a', since: 100 }], n => n < 3 ? { sessions: { a: oldReply } } : n < 5 ? { runners: [on('a')] } : { sessions: { a: { messages: [reply('新', 150)] } } })
  assert.ok(late.report.sessions[0].last_reply === '新' && late.steps >= 6, '还没开始时的旧回复不算完成')
  const instant = await waitFor([{ id: 'a', since: 100 }], () => ({ sessions: { a: { messages: [reply('新', 150)] } } }))
  assert.ok(instant.reason === 'finished' && instant.steps === 2, '等待开始前就做完了也不漏')
  const fresh = await waitFor([{ id: 'a', since: 0 }], n => n < 3 ? { sessions: { a: { messages: [] } } } : { sessions: { a: { messages: [reply('首答', 5)] } } })
  assert.equal(fresh.report.sessions[0].state, 'done', '新会话还没有消息时接着等')
  const never = await waitFor([{ id: 'a', since: 100 }], () => ({ sessions: { a: oldReply } }))
  assert.ok(never.report.sessions[0].state === 'not_started' && !JSON.stringify(never.report).includes('旧'), '一直没开始时说没开始，不拿旧回复充数')
  const between = await waitFor([{ id: 'a' }], n => n < 4 ? { sessions: { a: { ...oldReply, queue: { items: { followUp: [{ id: 'q', text: 'x' }] } } } } } : n === 4 ? { sessions: { a: oldReply } } : n < 7 ? { runners: [on('a')] } : { sessions: { a: { messages: [reply('排队那条', 60)] } } })
  assert.equal(between.report.sessions[0].last_reply, '排队那条', '还有排队，或排队的刚取走那一瞬间，都不算完成')
  const held = await waitFor([{ id: 'a' }], () => ({ sessions: { a: { ...oldReply, queue: { items: { steering: [{ id: 'q', text: 'x' }] } } } } }))
  assert.equal(held.report.sessions[0].state, 'not_started', '排队一直没人取时不会永远等下去')
  ok(true, '后台等待不把旧回复、回合间隙当成完成，也不漏掉刚好结束的')

  const two = n => ({ runners: [...(n < 2 ? [on('a')] : []), ...(n < 6 ? [on('b', { running: true })] : [])], sessions: { a: { messages: [reply('甲', 1)] }, b: { messages: [reply('乙', 1, 'stopped')] } } })
  const any = await waitFor([{ id: 'a' }, { id: 'b', since: 9 }], two)
  assert.deepEqual([any.report.sessions.map(s => s.session_id), any.report.still_running.map(s => s.session_id), any.running], [['a'], ['b'], [{ id: 'b', since: 9 }]])
  const both = await waitFor([{ id: 'a' }, { id: 'b' }], two, { all: true })
  assert.deepEqual(both.report.sessions.map(s => s.state), ['done', 'stopped'])
  const asks = await waitFor([{ id: 'a' }, { id: 'b' }], n => ({ runners: [on('a'), on('b')], questions: n < 2 ? [] : [{ id: 'q', sessionId: 'b', title: '选哪个', sensitive: true }] }), { all: true })
  assert.ok(asks.reason === 'needs_someone' && asks.report.sessions[0].state === 'needs_user' && asks.report.still_running[0].session_id === 'a', '等全部时有人要回答也马上回来')
  const untitled = await waitFor([{ id: 'a' }], () => ({ questions: [{ id: 'q', sessionId: 'a', title: '', message: '用哪个库？' }, { id: 'p', sessionId: 'a', title: '', message: 'rm -rf x', sensitive: true }] }))
  assert.deepEqual(untitled.report.sessions[0].questions.map(q => q.title), ['用哪个库？', ''], '普通提问没有标题时带问题，审批不带正文')
  const crashed = await waitFor([{ id: 'a', since: 100 }], n => ({ runners: [on('a', n < 2 ? { running: true } : { failed: true })], sessions: { a: oldReply } }))
  assert.equal(crashed.report.sessions[0].state, 'failed')
  const gone = await waitFor([{ id: 'x' }], () => ({}))
  assert.equal(gone.report.sessions[0].state, 'not_found')
  const back = await waitFor([{ id: 'a' }], n => n < 4 ? { fail: n % 2 ? 'timed_out' : 'offline' } : { sessions: { a: { messages: [reply('重启后', 1, 'interrupted')] } } })
  assert.equal(back.report.sessions[0].state, 'stopped', '断线后接着等，砚重启打断的算停下')
  const lost = await waitFor([{ id: 'a' }], () => ({ fail: 'offline' }))
  assert.deepEqual([lost.code, lost.reason, lost.report.unknown.length], [1, 'offline', 1])
  await assert.rejects(waitFor([{ id: 'a' }], () => ({ fail: 'unauthorized', status: 401 })), { code: 'unauthorized' })
  const limit = await waitFor([{ id: 'a' }], () => ({ runners: [on('a')] }), { maxMs: 20 })
  assert.deepEqual([limit.code, limit.reason, limit.report.still_running.length], [2, 'time_limit', 1])
  ok(true, '同时等多个、等全部、要人、崩溃、不存在、断线、配对失效和超时都会退出并说清楚')

  assert.deepEqual(S.parseWaitArgs(['a@5', 'b', '--all', '--minutes', '30']), { targets: [{ id: 'a', since: 5 }, { id: 'b' }], options: { all: true, maxMs: 1800000 } })
  for (const bad of [[], ['a;b'], ['--minutes', '0', 'a'], ['--nope'], ['$(x)']]) assert.throws(() => S.parseWaitArgs(bad), { code: 'bad_arguments' })
  const win = { execPath: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\Users\\张 三\\.inkstone-mcp\\inkstone-mcp.mjs', platform: 'win32', args: ['--as', 'codex'] }
  const full = S.waitCommand(win, [{ id: 'a', since: 5 }, { id: 'b' }])
  assert.equal(full.wait_command, '"C:/Program Files/nodejs/node.exe" "C:/Users/张 三/.inkstone-mcp/inkstone-mcp.mjs" --as codex wait a@5 b')
  assert.equal(full.wait_command_powershell, '& ' + full.wait_command)
  assert.deepEqual(S.waitCommand({ ...win, electron: true }, [{ id: 'a' }]), {}, '砚自带的运行时不能在壳里直接调')
  assert.deepEqual(S.waitCommand(win, [{ id: 'a; rm -rf x' }]), {}, '不像会话 id 的不拼进命令')
  assert.ok(S.waitCommand({ ...win, script: 'C:\\a$b\\x.mjs' }, [{ id: 'a' }]).wait_command.includes("'C:/a$b/x.mjs'"))
  ok(true, '等待命令的参数和路径引号')

  const session = { session_id: 's' }
  const useClient = (handlers, timing) => {
    const tools = S.createTools({ call: async (name, ...args) => handlers[name]?.(...args) ?? (name === 'session.approvals' ? { receipts: [], reviewing: [] } : {}) }, timing)
    return async (name, args = {}) => {
      const result = await tools('inkstone_' + name, { ...session, ...args }, { agent: 'fixture' })
      return JSON.parse(result.content[0].text)
    }
  }

  const invoked = []
  const model = { provider: 'openai-codex', id: 'gpt-6.3-astra' }
  const available = { models: [model], current: model, speed: { value: 'fast', ultrafastSupported: true } }
  const setup = {
    'session.new': () => ({ sessionId: 's' }),
    'session.models': () => available,
    'session.model': () => { invoked.push('model'); return {} },
    'session.thinking': ({ level }) => { invoked.push(level); return { level } },
    'session.speed': ({ provider, modelId, speed }) => { invoked.push([provider, modelId, speed]); return { speed } },
    'session.send': () => { invoked.push('sent'); return {} },
    'session.history': () => ({ messages: [], speed: 'fast' })
  }
  const configured = useClient(setup)
  assert.deepEqual((await configured('models')).speeds, ['standard', 'fast', 'ultrafast'])
  assert.equal((await configured('progress')).speed, 'fast')
  assert.equal((await configured('send', { session_id: undefined, text: 'hi', model: model.id, thinking_level: 'high', speed: 'ultrafast' })).speed, 'ultrafast')
  assert.deepEqual(invoked.splice(0), ['model', 'high', [model.provider, model.id, 'ultrafast'], 'sent'])
  assert.equal((await configured('set_model', { speed: 'standard' })).speed, 'standard')
  assert.equal((await configured('send', { speed: 'turbo', text: 'hi' })).code, 'bad_arguments')
  for (const [override, code] of [
    [{ 'session.models': () => ({ ...available, speed: null }) }, 'speed_unavailable'],
    [{ 'session.models': () => ({ ...available, speed: { value: 'fast', ultrafastSupported: false } }) }, 'speed_unavailable'],
    [{ 'session.models': () => ({ ...available, pending: true }) }, 'model_pending'],
    [{ 'session.speed': () => ({ speed: 'fast' }) }, 'speed_unavailable'],
    ...['not_found', 'session_busy', 'human_only', 'unknown_action'].map(code => [{ 'session.speed': () => { throw new S.InkstoneError('fixture', code) } }, code])
  ]) {
    const result = await useClient({ ...setup, ...override })('send', { text: 'hi', speed: 'ultrafast' })
    assert.equal(result.code, code)
    assert.equal(result.sent, false)
    if (['human_only', 'unknown_action'].includes(code)) assert.match(result.error, /更新砚|update Inkstone/i)
  }
  assert.ok(!invoked.includes('sent'))
  ok(true, '首发先设模型、思考和速度；切速失败、旧宿主、忙碌或不支持时都不发送')

  const targets = [
    ['branches', {}, 'session.branches', { branches: [] }],
    ['session_action', { action: 'compact' }, 'session.compact', { sessionId: 's' }],
    ['session_action', { action: 'switch_branch', branch: 'topic' }, 'session.branch', { branch: 'topic' }],
    ['subagent_send', { subagent_id: 'sub-1', text: 'hi' }, 'subagent.send', { delivery: 'steer' }],
    ['changes', { subagent_id: 'sub-1' }, 'subagent.patch', { patch: 'redacted', files: 1 }],
    ['stop', { subagent_id: 'sub-1' }, 'subagent.stop', { status: 'cancelled' }],
    ['stop', { job_id: 'term-job-abc-1' }, 'job.stop', { state: 'stopping' }],
    ...['pause', 'resume', 'stop'].map(action => ['workflow', { action, workflow_id: 'wf-1234abcd' }, 'workflow.control', { action }])
  ]
  for (const [name, args, action, reply] of targets) {
    assert.ok(S.AGENT_ACTIONS.has(action), action)
    const definition = S.TOOLS.find(t => t.name === 'inkstone_' + name)
    assert.equal(definition.annotations.readOnlyHint, ['branches', 'changes'].includes(name))
    const client = useClient({ [action]: body => {
      const parsed = S.remoteAction(action).parse(body)
      assert.equal(parsed.sessionId, 's')
      if (args.subagent_id) assert.equal(parsed.runId, args.subagent_id)
      if (args.workflow_id) assert.equal(parsed.workflowId, args.workflow_id)
      return reply
    } })
    assert.deepEqual(await client(name, args), reply)
    assert.equal((await client(name, { ...args, session_id: '' })).code, 'bad_arguments')
    for (const code of ['unknown_action', 'human_only', 'session_busy', 'not_found', 'refused']) {
      const failing = useClient({ [action]: () => { throw new S.InkstoneError('host', code) } })
      const result = await failing(name, args)
      assert.equal(result.code, code)
      if (['unknown_action', 'human_only'].includes(code)) assert.match(result.error, /更新砚|update Inkstone/i)
    }
  }
  for (const [name, args] of [['session_action', { action: 'switch_branch' }], ['stop', { job_id: 'bad' }], ['stop', { subagent_id: 'sub-1', job_id: 'term-job-abc-1' }], ['changes', { subagent_id: 'bad' }], ['workflow', { action: 'delete' }], ['subagent_send', { subagent_id: 'sub-1' }]]) {
    assert.equal((await useClient({})(name, args)).code, 'bad_arguments')
  }
  const work = await useClient({ ...setup, 'session.workflows': () => ({ runs: [{ id: 'wf-1234abcd', status: 'paused' }] }) })('progress')
  assert.equal(work.workflows[0].workflow_id, 'wf-1234abcd')
  assert.equal((await useClient({ ...setup, 'session.workflows': () => { throw new S.InkstoneError('old', 'human_only') } })('progress')).speed, 'fast')
  ok(true, '会话、子代理、后台任务和工作流按 ID 路由，宿主拒绝、参数无效与旧版不误报成功')

  const messages = Array.from({ length: 10_037 }, (_, i) => ({ id: 'm' + i, role: 'assistant', text: '消息' + i }))
  const history = useClient({
    'session.history': ({ limit, before }) => S.remoteHistoryPage(messages, limit, before)
  })
  const collect = async () => {
    const result = []
    let before
    do {
      const page = await history('history', { limit: 100, before })
      const size = JSON.stringify(page).length
      assert.ok(size <= 30_000, '序列化结果超限：' + size)
      assert.ok(page.messages.length && result.length < messages.length)
      result.unshift(...page.messages.map(m => m.text))
      before = page.next_before
    } while (before)
    return result
  }
  assert.deepEqual(await collect(), messages.map(m => m.text))
  ok(true, '10037 条消息经实际游标分页不重不漏')
  messages.splice(0, messages.length - 100)
  for (const m of messages) m.qa = [{ question: '问', answer: '"'.repeat(1024) }]
  assert.deepEqual(await collect(), messages.map(m => m.text))
  const huge = useClient({ 'session.history': () => ({
    truncated: true, truncatedBytes: 123, messages: [{ role: 'assistant', id: 'a', text: '中'.repeat(2999) + '🌍尾', qa: [{ question: '问', answer: '答'.repeat(50000) }] }]
  }) })
  const clipped = await huge('history')
  assert.ok(clipped.messages[0].text.isWellFormed() && clipped.messages[0].text.includes('…'))
  ok(clipped.truncated && clipped.truncated_bytes === 123 && JSON.stringify(clipped).length <= 30_000, '超长单条消息有截断标记，保留电脑端截断字节数，字符不切半')

  const edge = useClient({ 'session.history': () => ({ messages: [{ id: 'a', role: 'assistant', text: '中'.repeat(2999) + '🌍尾' }] }) })
  const boundary = await edge('history')
  ok(boundary.messages[0].text.isWellFormed() && boundary.truncated, '正文截断不能留下半个表情')

  const longProgress = useClient({ 'session.history': () => ({ messages: messages.slice(-20) }) })
  const progress = await longProgress('progress', { messages: 20 })
  assert.ok(JSON.stringify(progress).length <= 30_000 && progress.truncated, '进度中超长问答不能挤掉状态')
  assert.equal(progress.messages.at(-1).text, messages.at(-1).text)
  const sameName = [{ provider: 'a', id: 'x', name: '同名' }, { provider: 'b', id: 'y', name: '同名' }]
  assert.throws(() => S.chooseModel(sameName, '同名'), /a\/x.*b\/y/)
  assert.equal(S.chooseModel(sameName, 'b/y'), sameName[1])
  ok(true, '重名模型列出候选，完整标识可消歧')

  const receipts = new Map()
  let sends = 0
  const retry = useClient({
    'session.receipt': ({ key }) => ({ state: receipts.has(key) ? 'accepted' : 'missing' }),
    'session.send': (args, { key }) => {
      if (receipts.has(key)) {
        if (JSON.stringify(args) !== receipts.get(key)) throw new S.InkstoneError('changed', 'idempotency_key_reused')
        return { accepted: true }
      }
      sends++
      receipts.set(key, JSON.stringify(args))
      throw new S.InkstoneError('timeout', 'timed_out')
    }
  })
  const text = '任务'
  const { request_id } = await retry('send', { text })
  assert.ok(request_id)
  assert.equal((await retry('send', { text, request_id })).accepted, true)
  for (const changed of [{ text: '改' }, { delivery: 'steer' }, { session_id: 'other' }]) {
    assert.equal((await retry('send', { text, request_id, ...changed })).code, 'idempotency_key_reused')
  }
  receipts.clear()
  const pendingRetry = useClient({
    'session.receipt': () => ({ state: 'pending' }),
    'session.send': () => { sends++; return { accepted: true } }
  })
  assert.equal((await pendingRetry('send', { text, request_id })).code, 'send_uncertain')
  const expired = await retry('send', { text, request_id })
  assert.equal(sends, 1, '过期或丢失回执后不能把重试当作新消息')
  ok(expired.sent === 'unknown' && !expired.accepted, '超时重试复用原键、拒绝参数变化，回执失效时不猜测结果')

  const running = { runId: 'r1', sessionId: 's', running: true }
  const quiet = { ...running, running: false }
  const old = { id: 'a', role: 'assistant', text: '上一轮', timestamp: 100 }
  const snapshot = runner => ({ generatedAt: 200, agent: { runners: runner ? [runner] : [] } })
  const handlers = {
    status: () => snapshot(quiet),
    'session.send': () => ({ delivered: 'started' }),
    'session.history': () => ({ messages: [old] })
  }
  const overdue = useClient(handlers, { graceMs: 0 })
  await overdue('send', { text })
  assert.equal((await overdue('progress')).state, 'running', '启动宽限期已过，但只有早于接收的旧回复')
  const queued = useClient({
    status: () => snapshot(quiet),
    'session.history': () => ({ messages: [old], queue: { items: { followUp: [{ id: 'q', text }] } } })
  })
  assert.equal((await queued('progress')).state, 'running', '两轮间仍有待执行消息，不是已完成')

  const use = useClient(handlers, { pollMs: 2500 })
  const sent = await use('send', { text, wait_seconds: 1 })
  assert.equal(sent.progress.state, 'running', '接收后尚无新活动，不能把上轮回复当成本轮完成')
  assert.equal((await use('progress')).state, 'running')
  handlers.status = () => snapshot(running)
  assert.equal((await use('progress')).state, 'running')
  handlers.status = () => snapshot(quiet)
  handlers['session.history'] = () => ({ messages: [{ ...old, timestamp: 300, text: '本轮' }] })
  assert.equal((await use('progress')).state, 'done')
  ok(true, '短等待和后续查询跨过接收空窗，真正完成才报 done')

  for (const [state, runner, messages] of [
    ['idle', null, []], ['done', null, [old]], ['stopped', quiet, [{ ...old, turnTiming: { terminalReason: 'stopped' } }]],
    ['failed', quiet, [{ ...old, error: 'fixture' }]], ['failed', { ...quiet, failed: true }, [old]],
    ['compacting', { ...quiet, compacting: true }, [old]], ['retrying', { ...quiet, retry: { attempt: 1, maxAttempts: 3 } }, [old]]
  ]) {
    const read = useClient({ status: () => snapshot(runner), 'session.history': () => ({ messages }) })
    assert.equal((await read('progress')).state, state)
  }
  ok(true, '空会话、停止、失败、压缩、重试与正常完成可区分')

  for (const outcome of ['asking', 'needs_user', 'failed', 'done', 'offline', 'deleted', 'archived']) {
    let polls = 0
    const read = useClient({
      status: () => {
        polls++
        if (polls === 1) return snapshot(running)
        if (outcome === 'offline') throw new S.InkstoneError('offline', 'offline')
        return snapshot(outcome === 'failed' ? { ...quiet, failed: true } : quiet)
      },
      questions: () => ({ questions: polls > 1 && ['asking', 'needs_user'].includes(outcome)
        ? [{ id: 'q', sessionId: 's', message: '', sensitive: outcome === 'needs_user' }] : [] }),
      'session.history': () => {
        if (outcome === 'deleted') throw new S.InkstoneError('gone', 'not_found', 404)
        return { session: { archivedAt: outcome === 'archived' ? 123 : undefined }, messages: [old] }
      }
    }, { pollMs: 1 })
    const result = await read('progress', { wait_seconds: 1 })
    assert.equal(polls, 2)
    if (outcome === 'archived') assert.equal(result.archived, true)
    else assert.equal(result.code ?? result.state, outcome === 'deleted' ? 'not_found' : outcome)
  }
  ok(true, '等待遇到问题、完成、失败、断线、删除或归档时返回对应结果')

  const others = Array.from({ length: 14 }, (_, i) => ({ id: 'q' + i, sessionId: 'other' + i, sensitive: i === 13 }))
  const waiting = await useClient({ questions: () => ({ questions: others }), 'session.history': () => ({ messages: [] }) })('progress')
  assert.deepEqual(waiting.also_waiting.map(q => q.question_id), others.map(q => q.id))
  ok(waiting.also_waiting.at(-1).needs_user, '其他会话待办超过十条也不能漏掉最后的审批')

  for (const delivered of ['queued', 'steered', 'started']) {
    const read = useClient({
      status: () => snapshot(delivered === 'started' ? running : quiet),
      'session.send': () => ({ delivered })
    })
    assert.equal((await read('send', { text, delivery: delivered === 'steered' ? 'steer' : 'queue' })).delivered, delivered)
  }
  ok(true, '回合边界以电脑端回执为准，不按发送前的快照猜是否入队')

  const receiptsDir = await tempDir()
  for (const delivered of ['queued', 'steered', 'started']) {
    const key = `retry-mcp-${delivered}`
    const before = new S.RemoteSendReceipts(receiptsDir)
    await before.execute('fixture', key, 'fp', async () => ({ ok: true, data: { delivered, text: '不应落盘' } }))
    const after = new S.RemoteSendReceipts(receiptsDir)
    const retry = useClient({
      status: () => snapshot(delivered === 'started' ? running : quiet),
      'session.receipt': async ({ key }) => ({ state: await after.lookup('fixture', key) }),
      'session.send': async (_, { key }) => (await after.execute('fixture', key, 'fp', () => assert.fail('重复投递'))).data
    })
    const replay = await retry('send', { text, request_id: key, delivery: delivered === 'steered' ? 'steer' : 'queue' })
    assert.equal(replay.delivered, delivered, '重启后重试仍回报原投递方式')
  }
  ok(!(await fs.readFile(join(receiptsDir, 'remote-send-receipts.json'), 'utf8')).includes('不应落盘'), '投递方式随回执保留，不存正文')
})
