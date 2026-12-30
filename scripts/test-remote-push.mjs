import './lib/test-isolate.mjs'
import { importTestOutput } from './lib/test-bundle.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { remoteHostElectronStub } from './lib/electron-test-fixtures.mjs'

const root = await mkdtemp(join(tmpdir(), 'inkstone-remote-push-'))
const sessionsDir = join(root, 'sessions')
await mkdir(sessionsDir, { recursive: true })
const sessionFile = join(sessionsDir, 's-branch.jsonl')
const head = { type: 'session', id: 's-branch', cwd: 'C:\\Users\\someone\\private-project', timestamp: new Date(1_700_000_000_000).toISOString(), parentSession: 'C:\\Users\\someone\\sessions\\s-parent.jsonl' }
const messages = [
  { type: 'message', id: 'm1', message: { role: 'user', content: '第一句话' } },
  { type: 'message', id: 'm2', message: { role: 'assistant', content: '好的' } }
]
await writeFile(sessionFile, [head, ...messages].map((line) => JSON.stringify(line)).join('\n') + '\n', 'utf8')

process.env.YAN_DATA_DIR = join(root, 'yan')
process.env.YAN_PI_DIR = join(root, 'pi')
process.env.YAN_SESSIONS_DIR = sessionsDir
process.env.YAN_USER_DATA = join(root, 'electron')

let disposeSessionSearch
try {
  const outfile = join(root, 'remote-host.mjs')
  const host = await importTestOutput({ stdin: { contents: "export * from './src/main/remote-host'; export { bindQuotaResumes } from './src/main/quota-resume-link'; export { disposeSessionSearch } from './src/main/session-search'", resolveDir: process.cwd(), loader: 'ts' }, outfile, logLevel: 'silent', plugins: [remoteHostElectronStub()] })

  disposeSessionSearch = host.disposeSessionSearch
  const waits = new Map([['a', { armedAt: 11, resetAt: 22, provider: 'private' }], ['b', { armedAt: 33 }]])
  host.bindQuotaResumes({ view: id => waits.get(id), cancel: id => waits.delete(id) })
  assert.deepEqual(host.remoteSessionSummary({ id: 'a', cwd: 'test' }).quotaResume, { armedAt: 11, resetAt: 22 })
  await host.remoteSetSessionFlag('a', { cancelQuotaResume: 10 })
  assert.equal(waits.size, 2, '旧页面不能取消新一轮等待')
  await host.remoteSetSessionFlag('a', { cancelQuotaResume: 11 })
  assert.deepEqual([...waits.keys()], ['b'], '只取消目标会话')
  const sending = host.executeRemoteCommand({ action: 'send', sessionId: 'b', text: 'new' })
  assert.equal(waits.size, 0, '远程发送在等待后台实例前先取消额度等待')
  await sending.catch(() => undefined)
  const runner = { id: 'run-1', runId: 'r1', sessionId: 's-branch', projectId: 'p1', generation: 1, cwd: 'C:\\Users\\someone\\private-project', running: true, waiting: false, failed: false, conn: 'connected', createdAt: 1, lastActiveAt: 2, isActive: true, sessionFile: 'C:\\Users\\someone\\sessions\\s-branch.jsonl' }
  let agent = null
  const state = { sessionId: 's-branch', cwd: 'C:\\Users\\someone\\private-project', sessionFile: 'C:\\Users\\someone\\sessions\\s-branch.jsonl', thinkingLevel: 'off', availableThinkingLevels: ['off'], isStreaming: false, isCompacting: false, messageCount: 2, pendingMessageCount: 0 }

  let focused = false
  let idle = 'active'
  host.configureRemoteHost({
    win: () => ({ isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => focused }),
    idleState: seconds => { assert.equal(seconds, 60); return idle },
    remoteAccess: () => null,
    runners: () => ({ agentOf: () => agent, statuses: () => [runner] }),
    ac: () => null,
    readHistoryWithArtifacts: async () => ({
      messages: [
        { id: 'm1', role: 'user', text: '第一句话' },
        { id: 'm2', role: 'user', text: '[砚宿主通知：后台终端命令]' },
        { id: 'm3', role: 'assistant', text: '[砚宿主通知：后台终端命令]', toolCalls: ['still', 'stopped', 'unknown'].map((id) => ({ id, name: 'bash', status: 'ok', cancelled: true })) }
      ],
      total: 3,
      truncated: 4096,
      bytes: 8192
    }),
    sessionChains: { load: async () => undefined, chains: () => [], representativeOf: () => null }
  })

  assert.deepEqual(host.remotePushPayload('runs', { upsert: [
    { sessionId: 's1', phase: { kind: 'failed', seen: true, message: '不外发的错误详情' } },
    { sessionId: 's1', phase: { kind: 'done', seen: true }, sessionPath: '/private' },
    { sessionId: 's2', phase: { kind: 'done', seen: false } },
    { sessionId: 's3', phase: { kind: 'running', seen: true } }
  ] }), ['s1'], '已读投影只包含去重后的终态会话标识，不能转发任务详情、路径或运行中状态')
  const suggestionKey = 'inkstone_prompt_suggestion'
  assert.deepEqual(host.remotePushPayload('status', { key: suggestionKey, text: '跑一下测试', cwd: 'C:/x' }), { key: suggestionKey, text: '跑一下测试' }, '预测的下一句发给手机，不带别的字段')
  assert.deepEqual(host.remotePushPayload('status', { key: suggestionKey }), { key: suggestionKey }, '清掉预测也要通知手机')
  assert.deepEqual(host.remotePushPayload('status', { key: 'other_extension', text: '扩展状态' }), {}, '其他扩展的状态文字不外发')
  const asked = []
  agent = { getState: () => state, getStreamingMessage: () => null, getMessages: async () => [{ id: 'm3', role: 'assistant', text: '', toolCalls: [{ id: 'still', name: 'bash', status: 'running', output: '一半' }, { id: 'stopped', name: 'bash', status: 'ok', cancelled: true }] }], statusText: (key) => (asked.push(key), '跑一下测试') }
  const live = await host.remoteHistory('s-branch', 10)
  assert.deepEqual(live.data.messages.map(m => m.hostNotice), [undefined, true, undefined], '只标记用户侧宿主通知，保留历史顺序和回复正文')
  assert.deepEqual(live.data.messages[2].toolCalls.map((call) => [call.id, call.status, call.cancelled, call.output]), [['still', 'running', undefined, '一半'], ['stopped', 'ok', true, undefined], ['unknown', 'ok', true, undefined]], '存档里还没结果的工具，运行中的按实际状态给，真停掉的仍是已取消')
  assert.deepEqual(host.remotePushPayload('fast-mode', { sessionId: 's-branch', fastMode: true }), { sessionId: 's-branch' })
  agent = null
  assert.deepEqual([live.data.suggestion, live.data.suggestionInk, asked], ['跑一下测试', 'green', [suggestionKey]], '打开会话时带上当前的预测和荧光笔颜色')
  assert.equal((await host.remoteHistory('s-branch', 10)).data.suggestion, undefined, '会话没在运行时没有预测')
  focused = true
  for (const channel of ['turn-settled', 'agent-error', 'approval', 'ui-request']) {
    assert.equal(host.remotePushPayload(channel, { sessionId: 's-branch' }).silent, true, channel)
  }
  agent = { pendingUiRequests: () => [{ id: 'q', method: 'input', title: '测试', message: '问题' }] }
  assert.equal((await host.remoteQuestions())[0].silent, true, '静默时仍同步待处理问题')
  for (idle of ['idle', 'locked', 'unknown']) {
    assert.equal(host.remotePushPayload('turn-settled', {}).silent, undefined)
    assert.equal((await host.remoteQuestions())[0].silent, undefined)
  }
  agent = null
  idle = 'active'
  focused = false
  assert.equal(host.remotePushPayload('approval', { silent: true }).silent, undefined, '切到其它软件后恢复提醒，忽略载荷里的静默标记')
  const projectedRunner = host.remotePushPayload('runners', [{ ...runner, taskId: 'task-A' }])
  assert.equal(projectedRunner[0].taskId, 'task-A')
  assert.equal(host.remotePushPayload('state', { ...state, taskId: 'task-A' }).taskId, 'task-A')
  assert.deepEqual(host.remotePushPayload('turn-settled', { sessionId: 's-branch', taskId: 'task-A', outcome: 'stopped', secret: 'hidden' }),
    { sessionId: 's-branch', taskId: 'task-A', outcome: 'stopped' })
  assert.ok(Array.isArray(projectedRunner), 'runners 事件按数组投影')
  assert.equal(projectedRunner[0].cwd, undefined, 'runners 事件不带绝对 cwd')
  assert.equal(projectedRunner[0].sessionFile, undefined, 'runners 事件不带会话文件路径')
  assert.equal(projectedRunner[0].cwdName, 'private-project', 'runners 事件只留目录名')
  assert.equal(projectedRunner[0].runId, 'r1', 'runners 事件保留运行标识')

  const projectedState = host.remotePushPayload('state', state)
  assert.equal(projectedState.cwd, undefined, 'state 事件不带绝对 cwd')
  assert.equal(projectedState.sessionFile, undefined, 'state 事件不带会话文件路径')
  assert.equal(projectedState.cwdName, 'private-project', 'state 事件只留目录名')
  assert.equal(host.remotePushPayload('state', null), null, '清空会话时 state 投影为 null')

  assert.deepEqual(host.remotePushPayload('notify', { text: '随便一条通知' }), {}, '其它通道不转发正文')
  assert.deepEqual(
    host.remotePushPayload('tool', { sessionId: 's1', args: { command: 'cat secret' }, output: 'token=abc', cwd: 'C:\\Users\\someone' }),
    { sessionId: 's1' },
    'tool 事件只留会话 id，不带参数、输出与目录'
  )
  assert.deepEqual(host.remotePushPayload('approval', { sessionId: 's2', detail: 'rm -rf C:\\work' }), { sessionId: 's2' }, '审批事件不带 detail')

  const settled = host.remotePushPayload('turn-settled', { sessionId: 's-branch', outcome: 'failed', secret: 'C:\\Users\\someone' })
  assert.deepEqual(settled, { sessionId: 's-branch', outcome: 'failed' }, '回合终态只留会话 id 与结果')
  assert.equal(host.remotePushPayload('turn-settled', { outcome: 'unknown' }).outcome, 'completed', '无法识别的终态按完成处理')

  const modelError = host.remotePushPayload('agent-error', {
    message: '服务商拒绝了模型或请求配置',
    text: '400: invalid_request_error',
    source: 'stop-reason',
    traceId: 'should-drop'
  })
  assert.deepEqual(modelError, { message: '服务商拒绝了模型或请求配置', text: '400: invalid_request_error', source: 'stop-reason' }, '模型错误只留说明与原文')

  const stats = host.remotePushPayload('stats', { tokens: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, total: 3 }, cost: 0.5, toolCalls: 4, userMessages: 2, assistantMessages: 3, contextUsage: { tokens: 1000, contextWindow: 8000, percent: 12.5, modelKey: 'secret/model' }, overheadUsage: { input: 9 }, countedUntil: 5 })
  assert.deepEqual(stats, { tokens: 3, cost: 0.5, toolCalls: 4, messages: 5, context: { percent: 12.5, tokens: 1000, window: 8000 } }, 'stats 事件只推手机需要的统计与上下文占用')
  assert.deepEqual(host.remotePushPayload('stats', null), {}, '空统计不带内容')
  const big = { tokens: { total: 1 }, cost: 0, toolCalls: 0, userMessages: 0, assistantMessages: 0, contextUsage: { tokens: 321_000, contextWindow: 1_000_000, percent: 32.1 } }
  assert.deepEqual(host.remoteSessionStats(big, 400_000).context, { percent: 80.25, tokens: 321_000, window: 400_000 }, '自动压缩阈值低于模型窗口时，按阈值算上限，与电脑端一致')
  assert.deepEqual(host.remoteSessionStats({ ...big, contextUsage: { tokens: 100_000, contextWindow: 200_000, percent: 50 } }, 400_000).context, { percent: 50, tokens: 100_000, window: 200_000 }, '阈值高于模型窗口时用模型窗口')
  assert.deepEqual(host.remoteSessionStats({ ...big, contextUsage: { tokens: null, contextWindow: 1_000_000, percent: null } }, 400_000).context, { percent: null, tokens: null, window: 400_000 }, '压缩后未测量时只给上限')
  const changes = host.remoteSessionChanges({ ok: true, branch: 'main', added: 7, removed: 2, truncated: false, files: [{ x: '.', y: 'M', path: 'a.ts', untracked: false, ignored: false, unmerged: false, added: 5, removed: 2, staged: false, unstaged: true }, { x: '?', y: '?', path: 'b.ts', untracked: true, ignored: false, unmerged: false, staged: false, unstaged: true }, { x: 'D', y: '.', path: 'c.ts', untracked: false, ignored: false, unmerged: false, staged: true, unstaged: false }] })
  assert.deepEqual(changes.files.map((file) => file.status), ['M', '?', 'D'], '更改文件只留状态字母')
  assert.equal(changes.total, 3, '更改总数')
  assert.equal(host.remoteSessionChanges({ ok: false, branch: null, files: [], truncated: false }), null, '读取失败不带更改')
  const many = host.remoteSessionChanges({ ok: true, branch: null, truncated: false, files: Array.from({ length: 90 }, (_, index) => ({ x: '.', y: 'M', path: `f${index}`, untracked: false, ignored: false, unmerged: false, staged: false, unstaged: true })) })
  assert.equal(many.files.length, 40, '更改文件条数有上限')
  assert.equal(many.truncated, true, '超出上限标记截断')

  const stopped = []
  const runs = [{ id: 'sub-1', parentSessionId: 's1', status: 'running' }, { id: 'sub-2', parentSessionId: 's1', status: 'done' }, { id: 'sub-3', parentSessionId: 's9', status: 'running' }]
  const stopper = async (id) => { stopped.push(id); return { ok: true } }
  assert.equal((await host.remoteStopSubagent('s1', 'sub-1', runs, stopper)).ok, true, '运行中的子代理可以停止')
  assert.equal((await host.remoteStopSubagent('s1', 'sub-3', runs, stopper)).status, 404, '不能停止别的会话的子代理')
  assert.equal((await host.remoteStopSubagent('s1', 'sub-2', runs, stopper)).status, 409, '已结束的子代理不再停止')
  assert.deepEqual(stopped, ['sub-1'], '只停止了目标子代理')

  const archiveRunning = await host.remoteSetSessionFlag('s-branch', { archived: true })
  assert.equal(archiveRunning.status, 409, '运行中的会话不能归档')
  assert.equal((await host.remoteSetSessionFlag('missing', { pinned: true })).status, 404, '置顶不存在的会话返回 404')
  assert.equal((await host.remoteDeleteSession('missing')).status, 404, '删除不存在的会话返回 404')
  assert.equal((await host.remoteSwitchBranch('s-branch', 'main')).status, 409, '运行中的会话不能切换分支')
  assert.deepEqual((await host.remoteSearch('   ')).data, { hits: [] }, '空查询不搜索')
  const found = await host.remoteSearch('  第一句话  ')
  assert.ok(found.ok && found.data.hits.some((hit) => hit.sessionId === 's-branch' && hit.matches >= 1 && typeof hit.snippet === 'string' && !('path' in hit)), '远程搜索按会话内容命中，只回会话 id 与片段，不带文件路径')
  assert.deepEqual((await host.remoteSearch('完全不存在的词语abcxyz')).data, { hits: [] }, '没有命中返回空列表')
  assert.equal(host.remoteSessionSummary({ id: 'p', title: 't', path: 'x', cwd: 'C:\a', pinned: true, archivedAt: 5, createdAt: 1, updatedAt: 2, messageCount: 0 }).pinned, true, '会话摘要带置顶标记')
  assert.equal(host.remoteSessionState({ ...state, pendingModelChange: { previousThinkingLevel: 'off' } }).pendingModelChange, true, '状态只带「有待生效的切换」标记')

  const summary = host.remoteSessionSummary({
    id: 's-branch',
    title: '分支会话',
    path: 'C:\\Users\\someone\\sessions\\s-branch.jsonl',
    cwd: 'C:\\Users\\someone\\private-project',
    parentSession: 'C:\\Users\\someone\\sessions\\s-parent.jsonl',
    branchOrigin: '用户提出的那句话'.repeat(40),
    projectCandidates: ['p1', 'p2'],
    createdAt: 1,
    updatedAt: 2,
    messageCount: 2
  })
  assert.equal(summary.path, undefined, '会话摘要不带会话文件路径')
  assert.equal(summary.parentSession, undefined, '会话摘要不带父会话路径')
  assert.equal(summary.projectCandidates, undefined, '会话摘要不带项目候选 id 列表')
  assert.equal(summary.parentSessionId, 's-parent', '父子关系只留会话 id')
  assert.equal(summary.projectCandidateCount, 2, '项目候选只留数量')
  assert.ok(summary.branchOriginTitle.length <= 120, '分叉来源文案有长度上限')
  assert.equal(summary.cwdName, 'private-project', '会话摘要只留目录名')
  assert.equal(summary.cwd, undefined, '会话摘要不带工作目录绝对路径')

  const cached = await Promise.all([host.remoteHistory('s-branch', 10), host.remoteHistory('s-branch', 10)])
  assert.equal(cached[0].ok, true, '远程历史能按稳定 id 读取')
  assert.equal(cached[0].data.truncated, true, '历史截断标记是布尔值')
  assert.equal(cached[0].data.truncatedBytes, 4096, '历史截断字节数单独给出')
  assert.equal(cached[1].data.truncated, true, '缓存命中的历史也返回布尔截断标记')

  const planLog = join(root, 'yan', 'task-plans', 's-branch.jsonl')
  await mkdir(join(root, 'yan', 'task-plans'), { recursive: true })
  const planRecord = (text) => JSON.stringify({ id: `p-${text}`, round: 1, at: new Date(0).toISOString(), data: { todos: [{ text, done: false }] } }) + '\n'
  await writeFile(planLog, planRecord('写测试'), 'utf8')
  const fsPromises = (await import('node:fs/promises')).default
  const { syncBuiltinESMExports } = await import('node:module')
  const realOpen = fsPromises.open
  const realReadFile = fsPromises.readFile
  let sessionOpens = 0
  let logReads = 0
  fsPromises.open = (path, ...rest) => {
    if (String(path) === sessionFile) sessionOpens += 1
    return realOpen(path, ...rest)
  }
  fsPromises.readFile = (path, ...rest) => {
    if (String(path) === planLog) logReads += 1
    return realReadFile(path, ...rest)
  }
  syncBuiltinESMExports()
  try {
    const first = await host.remoteHistory('s-branch', 10)
    assert.equal(first.data.plan?.todos[0]?.text, '写测试', '远程历史带出任务计划')
    assert.equal(first.data.plan.stale, false, '计划轮次与用户提问数一致时不算过期')
    assert.equal(logReads, 1, '任务日志出现后重新读取')
    assert.equal(sessionOpens, 0, '会话文件没变时轻量索引不重读')
    const again = await Promise.all([host.remoteHistory('s-branch', 10), host.remoteHistory('s-branch', 10)])
    assert.deepEqual(again.map((item) => item.data.plan), [first.data.plan, first.data.plan], '版本未变时复用计划')
    assert.equal(logReads, 1, '会话与任务日志都没变时不再读任务日志')
    await writeFile(planLog, planRecord('写测试') + planRecord('跑类型检查'), 'utf8')
    const logged = await host.remoteHistory('s-branch', 10)
    assert.equal(logged.data.plan?.todos[0]?.text, '跑类型检查', '任务日志变化后重新取最新计划')
    const background = await host.remoteHistory('s-branch', 1, undefined, undefined, false, true)
    assert.deepEqual(background.data, { plan: logged.data.plan }, '只取该会话的详细计划，不返回消息、队列、状态或已读凭据')
    assert.deepEqual(host.remotePushPayload('todos', logged.data.plan.todos), {}, '计划变更广播不带正文')
    assert.equal(logReads, 2, '任务日志变化后只多读一次')
    await writeFile(sessionFile, readFileSync(sessionFile, 'utf8') + JSON.stringify({ type: 'message', id: 'm3', message: { role: 'user', content: '下一轮' } }) + '\n', 'utf8')
    const appended = await host.remoteHistory('s-branch', 10)
    assert.equal(appended.data.plan?.stale, true, '会话追加新提问后计划标为过期')
    assert.equal(sessionOpens, 1, '会话追加后轻量索引只打开一次')
  } finally {
    fsPromises.open = realOpen
    fsPromises.readFile = realReadFile
    syncBuiltinESMExports()
  }

  const accessSource = readFileSync('src/main/remote-access.ts', 'utf8')
  assert.ok(/publish\(message: MainPush\)[\s\S]{0,200}remotePushPayload\(message\.ch/.test(accessSource), '远程广播前先投影载荷')
  assert.ok(/new RemotePushCoalescer\(\(message\) => this\.deliver\(message\)\)/.test(accessSource), '远程广播先过合并器')
  assert.ok(/\bdispose\(\)/.test(accessSource), '停止远程访问时丢弃未发出的快照')

  console.log('remote-push: 远程事件与摘要降敏、历史截断口径通过')
} finally {
  disposeSessionSearch?.()
  await rm(root, { recursive: true, force: true })
}
