import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { createSessionIndex } = await compile('src/main/session-index.ts')
  const { createSessionMessages } = await compile('src/main/session-messages.ts', { electron: true, packages: 'external' })
  const { runSessionMessageCommand } = await compile('src/main/agent-commands/session-message.ts', { electron: true, packages: 'external' })
  const { buildAgentMessage } = await compile('src/shared/session-message.ts')
  const { classifyLink } = await compile('src/shared/links.ts')

  const base = await mkdtemp(join(tmpdir(), 'history-search-'))
  const sessionsDir = join(base, 'sessions')
  const indexFile = join(base, 'session-index.db')
  await mkdir(sessionsDir, { recursive: true })

  const msg = (id, parentId, role, text, ts = '2026-12-20T03:00:00.000Z') =>
    JSON.stringify({ type: 'message', id, parentId, timestamp: ts, message: { role, content: [{ type: 'text', text }] } })
  const toolRes = (id, parentId, toolName, text, isError = false, ts = '2026-12-20T03:00:05.000Z') =>
    JSON.stringify({ type: 'message', id, parentId, timestamp: ts, message: { role: 'toolResult', toolCallId: `tc-${id}`, toolName, isError, content: [{ type: 'text', text }] } })
  const writeSession = (file, id, cwd, lines) =>
    writeFile(file, [JSON.stringify({ type: 'session', id, cwd }), ...lines].join('\n') + '\n')

  try {
    const fCurrent = join(sessionsDir, 'current.jsonl')
    const fArchived = join(sessionsDir, 'archived.jsonl')
    const fChain1 = join(sessionsDir, 'chain-1.jsonl')
    const fChain2 = join(sessionsDir, 'chain-2.jsonl')
    const fPrivate = join(sessionsDir, 'private.jsonl')
    const fExternal = join(sessionsDir, 'external.jsonl')

    await writeSession(fCurrent, 's-current', 'C:/proj-a', [
      msg('u1', null, 'user', '断线重连 退避 策略测试'),
      msg('a1', 'u1', 'assistant', '当前会话自身不应出现在搜索结果里')
    ])

    await writeSession(fArchived, 's-archived', 'C:/proj-a', [
      msg('u1', null, 'user', '网页远程端断线重连怎么修的', '2026-12-10T04:00:00.000Z'),
      msg('a1', 'u1', 'assistant', '加了指数退避和心跳超时，断线重连速度从 30 秒降到 2 秒', '2026-12-10T04:01:00.000Z'),
      toolRes('tr1', 'a1', 'bash', 'npm test ok; token=sk-secret1234567890abcdef', false, '2026-12-10T04:01:05.000Z'),
      msg('u2', 'tr1', 'user', '好，顺便把重连按钮也改亮一点', '2026-12-10T04:02:00.000Z'),
      // 平行分叉分支（相同 parentId=u1，不应串入 a1 的下游读取）
      msg('a1-fork', 'u1', 'assistant', '这是被切走的平行分叉内容，不应出现在主分支窗口里', '2026-12-10T04:00:30.000Z'),
      // 相同时间戳和正文的分叉重复消息
      msg('u1-dup', null, 'user', '网页远程端断线重连怎么修的', '2026-12-10T04:00:00.000Z')
    ])

    await writeSession(fChain1, 's-chain-1', 'C:/proj-b', [
      msg('c1', null, 'user', '讨论 WebSocket 断线重连 方案第一段', '2026-12-12T04:00:00.000Z'),
      msg('c2', 'c1', 'assistant', '第一段结论：保留队列', '2026-12-12T04:01:00.000Z')
    ])
    await writeSession(fChain2, 's-chain-2', 'C:/proj-b', [
      msg('c3', null, 'user', '继续讨论 断线重连 第二段收尾', '2026-12-13T04:00:00.000Z'),
      msg('c4', 'c3', 'assistant', '第二段已验证通过', '2026-12-13T04:01:00.000Z')
    ])

    await writeSession(fPrivate, 's-private', 'C:/proj-secret', [
      msg('p1', null, 'user', '机密项目的 断线重连 内部实现细节', '2026-12-15T04:00:00.000Z')
    ])

    const agentPrompt = buildAgentMessage('Claude', '外部交代：查一下 断线重连 日志', 'ext-1')
    await writeSession(fExternal, 's-external', 'C:/proj-b', [
      msg('e1', null, 'user', agentPrompt, '2026-12-18T04:00:00.000Z'),
      msg('e2', 'e1', 'assistant', '外部任务处理完成', '2026-12-18T04:01:00.000Z')
    ])

    const index = createSessionIndex({ sessionsDir, indexFile })
    const summaries = [
      { id: 's-current', title: '当前会话', path: fCurrent, cwd: 'C:/proj-a', projectId: 'proj-a', updatedAt: Date.parse('2026-12-20T03:00:00.000Z') },
      { id: 's-archived', title: '网页远程端断线重连', path: fArchived, cwd: 'C:/proj-a', projectId: 'proj-a', archivedAt: Date.parse('2026-12-11T00:00:00.000Z'), updatedAt: Date.parse('2026-12-10T04:02:00.000Z') },
      { id: 's-chain-2', title: '跨段断线重连讨论', path: fChain2, cwd: 'C:/proj-b', projectId: 'proj-b', updatedAt: Date.parse('2026-12-13T04:01:00.000Z') },
      { id: 's-private', title: '私密项目会话', path: fPrivate, cwd: 'C:/proj-secret', projectId: 'proj-secret', updatedAt: Date.parse('2026-12-15T04:00:00.000Z') },
      { id: 's-external', title: '外部 Agent 任务', path: fExternal, cwd: 'C:/proj-b', projectId: 'proj-b', updatedAt: Date.parse('2026-12-18T04:01:00.000Z') }
    ]

    let historyEnabled = true
    let excludedProjects = ['proj-secret']
    const messenger = createSessionMessages({
      live: () => null,
      sessions: async () => summaries,
      resolve: async (id) => {
        const hit = summaries.find((s) => s.id === id)
        return hit ? { ok: true, summary: hit } : { ok: false, error: 'not found' }
      },
      open: async () => ({ ok: false, error: 'unused' }),
      snapshot: async (path) => ({ ok: true, path, messages: 2 }),
      ask: async () => null,
      permissionMode: async () => 'danger',
      antigravityMode: () => undefined,
      grants: () => [],
      runningSubagents: () => false,
      projectName: async (id) => ({ 'proj-a': 'Inkstone', 'proj-b': 'OtherApp', 'proj-secret': 'SecretProj' }[id]),
      cwdKey: (cwd) => cwd.toLowerCase(),
      historySearchEnabled: async () => historyEnabled,
      historySearchExcludedProjects: async () => excludedProjects,
      searchIndex: (opts) => index.searchMessages(opts),
      chainPaths: async (p) => (p === fChain2 ? [fChain1, fChain2] : [p])
    })

    const makeHost = (sessionId = 's-current', cwd = 'C:/proj-a') => ({
      cwd: () => cwd,
      session: () => ({ sessionId }),
      approvalOwner: () => ({ kind: 'window', id: 1 }),
      releaseBeforeAsking: async () => undefined,
      sessionMessenger: () => messenger
    })

    // 1. 归档命中、当前项目加分、当前会话排除、单向项目排除、接续链合并、分叉去重、外部 Agent 排后
    const t0 = Date.now()
    const res = await runSessionMessageCommand(makeHost(), 'session.search', { query: '断线重连' })
    const elapsedMs = Date.now() - t0
    const data = res.data
    ok(!data.widened && data.results.length === 3, '跨项目默认命中归档、接续链与外部会话，自动排除当前会话与被排除项目', JSON.stringify(data.results.map((r) => r.id)))
    ok(data.results[0].id === 's-archived' && data.results[0].archived === true, '当前项目（含归档）加分排第一并标明 archived', JSON.stringify(data.results[0]))
    ok(data.results[0].hits.filter((h) => h.excerpt.includes('网页远程端断线重连')).length === 1, '分叉出来的相同消息只算一次')
    ok(data.results[0].hits[0].link === `inkstone-session:s-archived#${data.results[0].hits[0].message}`, '出处链接格式为 inkstone-session:<id>#<msg>')
    ok(data.results.some((r) => r.id === 's-chain-2' && r.hits.length === 2), '接续两段会话合并成代表会话一条，包含两段命中')
    const extGroup = data.results.find((r) => r.id === 's-external')
    ok(extGroup?.hits[0]?.from === 'agent' && extGroup.hits[0].sender === 'Claude' && data.results.at(-1).id === 's-external', '外部 Agent 消息标明来源并排在后面')
    ok(elapsedMs < 1000, `索引检索快速完成（${elapsedMs}ms）`)

    // 2. 单向排除：被排除项目内部仍能查到自己
    const insidePrivate = await runSessionMessageCommand(makeHost('s-other-in-secret', 'C:/proj-secret'), 'session.search', { query: '机密项目' })
    // 未登记会话默认按 cwd 匹配 proj-secret 不在 ownProject，换用同 projectId 的会话验证
    summaries.push({ id: 's-secret-2', title: '私密会话2', path: join(sessionsDir, 'none.jsonl'), cwd: 'C:/proj-secret', projectId: 'proj-secret', updatedAt: Date.now() })
    const ownSecret = await runSessionMessageCommand(makeHost('s-secret-2', 'C:/proj-secret'), 'session.search', { query: '机密项目' })
    ok(ownSecret.data.results.some((r) => r.id === 's-private'), '被排除项目在本项目内仍可查到自己（单向隔离）')
    ok(!insidePrivate.data.results.some((r) => r.id === 's-private'), '其他项目查不到被排除项目')

    // 3. 放宽搜索（AND 无结果时自动放宽到 OR 并设 widened: true）
    const widened = await runSessionMessageCommand(makeHost(), 'session.search', { query: '断线重连 火星飞船' })
    ok(widened.data.widened === true && widened.data.results.length >= 1, '全词不命中时自动放宽到任一词并返回 widened: true')

    // 4. 没找到时返回空并附诚实提示
    const miss = await runSessionMessageCommand(makeHost(), 'session.search', { query: '量子纠缠咖啡机' })
    ok(miss.data.results.length === 0 && String(miss.summary.message).includes('没找到'), '没找到时返回空结果并提示只能说明搜了哪些词')

    // 5. 年度总结不把外部 Agent 算作用户本人发言
    const recap = await index.recap(2026)
    ok(recap && !JSON.stringify(recap).includes('外部交代'), '索引升级 v3 后年度总结不再把外部 Agent 消息计为用户发言')

    // 6. yan session read --around：沿 parentId 分支读取、不串分叉、工具默认只列名与成败、--tools 脱敏、跨段翻页
    const around = await runSessionMessageCommand(makeHost(), 'session.read', { id: 's-archived', around: 'a1', window: 2 })
    const msgs = around.data.messages
    ok(msgs.some((m) => m.message === 'u1') && msgs.some((m) => m.message === 'a1') && msgs.some((m) => m.message === 'u2'), 'read --around 按分支取前后窗口')
    ok(!msgs.some((m) => m.message === 'a1-fork'), '沿 parentId 读取不会串进平行分叉')
    const a1Turn = msgs.find((m) => m.message === 'a1')
    ok(a1Turn?.tools?.[0]?.name === 'bash' && a1Turn.tools[0].ok === true && a1Turn.tools[0].output === undefined, '默认不带工具输出正文，只列工具名和成败')

    const aroundWithTools = await runSessionMessageCommand(makeHost(), 'session.read', { id: 's-archived', around: 'a1', window: 2, tools: true })
    const a1Tools = aroundWithTools.data.messages.find((m) => m.message === 'a1')?.tools?.[0]
    ok(Boolean(a1Tools?.output) && !a1Tools.output.includes('sk-secret1234567890abcdef'), '加 --tools 返回工具输出并按现有规则遮蔽密钥', a1Tools?.output)

    // 跨接续段翻页
    const page1 = await runSessionMessageCommand(makeHost(), 'session.read', { id: 's-chain-2', around: 'c2', window: 1 })
    ok(page1.data.nextMessage === 'c4' && page1.data.hasMoreAfter === true, '跨接续段支持前后翻页编号', JSON.stringify({ prev: page1.data.prevMessage, next: page1.data.nextMessage }))

    // 7. 开关关闭时只拦历史搜索/分段读，不误伤整份 session.read（协作互发消息）
    historyEnabled = false
    await assert.rejects(runSessionMessageCommand(makeHost(), 'session.search', { query: '断线重连' }), /关闭/)
    await assert.rejects(runSessionMessageCommand(makeHost(), 'session.read', { id: 's-archived', around: 'a1' }), /关闭/)
    const whole = await runSessionMessageCommand(makeHost(), 'session.read', { id: 's-archived' })
    ok(whole.data.path === fArchived, '关闭查阅历史会话不影响现有 yan session read 整份快照导出')

    // 被排除的项目：列表和整份读取同样拦住，与历史搜索开关无关；本项目内不受影响
    const ids = async (host) => (await runSessionMessageCommand(host, 'session.list', { all: true })).data.sessions.map((s) => s.id)
    const inSecret = makeHost('s-secret-2', 'C:/proj-secret')
    ok(!(await ids(makeHost())).some((id) => ['s-private', 's-secret-2'].includes(id)) && (await ids(makeHost())).includes('s-external'), '其他项目列全部会话时看不到被排除项目')
    await assert.rejects(runSessionMessageCommand(makeHost(), 'session.read', { id: 's-private' }), /不让其他项目查到/)
    ok((await ids(inSecret)).includes('s-private') && (await runSessionMessageCommand(inSecret, 'session.read', { id: 's-private' })).data.path === fPrivate, '被排除项目自己的会话仍能列出和读取整份')

    // 8. inkstone-session: 出处链接解析与白名单校验
    const validLink = classifyLink('inkstone-session:s-archived#a1')
    const invalidLink = classifyLink('inkstone-session:../bad/path#a1')
    ok(validLink.kind === 'session' && validLink.sessionId === 's-archived' && validLink.entryId === 'a1', '正确识别合法 inkstone-session 出处链接')
    ok(invalidLink.kind === 'invalid', '非法字符的 inkstone-session 链接被拦截')

    // 9. 片段先遮蔽再截取：命中词紧挨着很长的密钥时，密钥前缀落在片段外也不能露出后半截
    const longSecrets = {
      甲词: 'sk-ant-api03-' + 'Q7x9'.repeat(40),
      乙词: 'Bearer eyJ' + 'k3J9'.repeat(50),
      丙词: '-----BEGIN PRIVATE KEY-----\n' + ('MIIEvQ'.repeat(10) + '\n').repeat(50) + '-----END PRIVATE KEY-----'
    }
    const leaks = (value) => /(Q7x9){3}|(k3J9){3}|(MIIEvQ){3}/.test(JSON.stringify(value))
    const fSecret = join(sessionsDir, 'secrets.jsonl')
    await writeSession(fSecret, 's-keys', 'C:/proj-b', Object.entries(longSecrets).map(([word, secret], i) => msg('k' + i, i ? 'k' + (i - 1) : null, 'user', `${secret} 配置好了 ${word}`)))
    summaries.push({ id: 's-keys', title: '配置', path: fSecret, cwd: 'C:/proj-b', projectId: 'proj-b', updatedAt: Date.now() })
    historyEnabled = true
    for (const word of Object.keys(longSecrets)) {
      const found = await runSessionMessageCommand(makeHost(), 'session.search', { query: word })
      const hit = found.data.results[0]?.hits[0]
      ok(hit?.excerpt.includes(word) && !leaks(found), `搜「${word}」的片段不露出旁边的密钥`, hit?.excerpt)
    }
    const keyTurns = await runSessionMessageCommand(makeHost(), 'session.read', { id: 's-keys', around: 'k1', window: 5 })
    ok(keyTurns.data.messages.length === 3 && !leaks(keyTurns), '分段读取同样遮蔽私钥与令牌')

    // 超长工具输出（含几十 KB 重复串）分段读取不卡顿且仍截断遮蔽
    const fHugeTool = join(sessionsDir, 'huge-tool.jsonl')
    await writeSession(fHugeTool, 's-huge', 'C:/proj-b', [
      msg('h1', null, 'user', '跑一下构建'),
      msg('h2', 'h1', 'assistant', '正在构建'),
      toolRes('ht1', 'h2', 'bash', 'sk-huge1234567890abcdef ' + 'A'.repeat(200_000), false)
    ])
    summaries.push({ id: 's-huge', title: '超长日志', path: fHugeTool, cwd: 'C:/proj-b', projectId: 'proj-b', updatedAt: Date.now() })
    const tHuge = Date.now()
    const hugeRes = await runSessionMessageCommand(makeHost(), 'session.read', { id: 's-huge', around: 'h2', window: 2, tools: true })
    const hugeOut = hugeRes.data.messages.find((m) => m.message === 'h2')?.tools?.[0]?.output ?? ''
    ok(Date.now() - tHuge < 1000 && hugeOut.length <= 1500 && !hugeOut.includes('sk-huge1234567890abcdef'), '超长工具输出前置限长后再遮蔽，不卡顿且不漏密钥')

    // 被排除项目同样拦截 yan session send
    const sendLiveMessenger = createSessionMessages({
      live: () => ({
        statuses: () => [{ runId: 'r-cur', sessionId: 's-current', running: true, waiting: false, generation: 1 }],
        agentOf: () => ({ running: true, getState: () => ({}), getMessages: async () => [], send: async () => ({ ok: true }), holdsNotices: () => false, hasLocalModelActivity: () => false, hasRunningBash: () => false, sshAllowed: () => [] })
      }),
      sessions: async () => summaries,
      resolve: async (id) => {
        const hit = summaries.find((s) => s.id === id)
        return hit ? { ok: true, summary: hit } : { ok: false, error: 'not found' }
      },
      open: async () => ({ ok: false, error: 'unused' }),
      snapshot: async (path) => ({ ok: true, path, messages: 2 }),
      ask: async () => ({ choice: 'allow' }),
      permissionMode: async () => 'danger',
      antigravityMode: () => undefined,
      grants: () => [],
      runningSubagents: () => false,
      projectName: async (id) => id,
      cwdKey: (cwd) => cwd.toLowerCase(),
      historySearchExcludedProjects: async () => ['proj-secret']
    })
    await assert.rejects(
      runSessionMessageCommand({ ...makeHost(), sessionMessenger: () => sendLiveMessenger }, 'session.send', { id: 's-private', text: '跨项目探查' }),
      /不让其他项目查到/
    )
    ok(true, '「不让其他项目查到」同样拦截跨项目的 yan session send')

    // 10. 筛选先于截断：长会话、高频词、大量无关会话都不能把符合条件的结果挤掉
    const add = async (id, lines, extra = {}) => {
      const path = join(sessionsDir, id + '.jsonl')
      await writeSession(path, id, 'C:/proj-b', lines)
      summaries.push({ id, title: id, path, cwd: 'C:/proj-b', projectId: 'proj-b', updatedAt: Date.now(), ...extra })
    }
    await add('s-long', [
      msg('q', null, 'user', '灰度发布为什么失败', '2026-11-02T03:00:00.000Z'),
      ...Array.from({ length: 60 }, (_, i) => msg('r' + i, 'q', 'assistant', '灰度发布进度说明 ' + i, '2026-12-01T03:00:00.000Z'))
    ])
    const said = await runSessionMessageCommand(makeHost(), 'session.search', { query: '灰度发布', from: 'user' })
    ok(said.data.results[0]?.hits[0]?.message === 'q', '长会话里助手说得再多，--from user 仍能找到用户那句')
    const earlier = await runSessionMessageCommand(makeHost(), 'session.search', { query: '灰度发布', before: '2026-11-30' })
    ok(earlier.data.results[0]?.hits.map((h) => h.message).join() === 'q', '按日期筛选时，较新的命中不会挤掉较早的')

    for (let f = 0; f < 5; f++) await add('s-noise-' + f, Array.from({ length: 1000 }, (_, i) => msg('n' + i, null, 'assistant', '修复 常规记录 ' + i)))
    await index.refresh()
    await add('s-newest', [msg('z', null, 'user', '修复 输入法候选框')])
    const rare = await runSessionMessageCommand(makeHost(), 'session.search', { query: '修复 候选框' })
    ok(!rare.data.widened && rare.data.results[0]?.id === 's-newest', '高频词命中超过 4000 条时，新会话仍能同时命中两个词')
    const inNewest = await runSessionMessageCommand(makeHost(), 'session.search', { query: '修复', session: 's-newest' })
    ok(inNewest.data.results[0]?.hits[0]?.message === 'z', '指定会话搜高频词能找到')

    for (let f = 0; f < 90; f++) await writeSession(join(sessionsDir, 'unlisted-' + f + '.jsonl'), 'unlisted-' + f, 'C:/x', [msg('h', null, 'user', '独特旧词甲 独特旧词甲')])
    await add('s-oldest', [msg('o', null, 'user', '独特旧词甲')])
    await utimes(join(sessionsDir, 's-oldest.jsonl'), 1e9, 1e9)
    const oldest = await runSessionMessageCommand(makeHost(), 'session.search', { query: '独特旧词甲' })
    ok(oldest.data.results.map((r) => r.id).join() === 's-oldest', '列表外的会话文件不占名额，很老的会话也能搜到', JSON.stringify(oldest.data.results.map((r) => r.id)))

    const wiring = await readFile(new URL('../src/main/index.ts', import.meta.url), 'utf8')
    const messengerDeps = wiring.slice(wiring.indexOf('createSessionMessages({'), wiring.indexOf('snapshot: (path, title)'))
    const organizerDeps = wiring.slice(wiring.indexOf('new MemoryOrganizer({'), wiring.indexOf('checkQuota: (provider)'))
    ok([messengerDeps, organizerDeps].every((part) => part.includes('remoteSessions(Number.MAX_SAFE_INTEGER)')), '历史搜索与自动整理都看全部会话，不只最近 500 个')

    const damagedFile = join(sessionsDir, 'damaged.jsonl')
    const quote = '以后每次用中文写修复说明'
    await writeSession(damagedFile, 's-damaged', 'C:/proj-a', [
      msg('before', null, 'user', '保留损坏前的上下文'),
      '{"type":"message","id":"bad","message":',
      msg('after', 'before', 'user', quote)
    ])
    summaries.push({ id: 's-damaged', title: '部分损坏', path: damagedFile, cwd: 'C:/proj-a', projectId: 'proj-a', updatedAt: Date.now() })
    const original = await readFile(damagedFile, 'utf8')
    const found = await runSessionMessageCommand(makeHost(), 'session.search', { query: '中文写修复说明' })
    const hit = found.data.results.find(row => row.id === 's-damaged')?.hits[0]
    assert.equal(hit?.message, 'after')
    const window = await runSessionMessageCommand(makeHost(), 'session.read', { id: 's-damaged', around: hit.message, window: 2 })
    const { readSessionMessages, sessionResumeError } = await compile('src/main/session-reader.ts')
    const { verifyUserQuoteInSession } = await compile('src/main/memory/memory-history.ts', { electron: true })
    const { withSessionHeaderCwd } = await compile('src/main/session-move.ts', { electron: true })
    const history = await readSessionMessages(damagedFile)
    assert.equal(history.damaged, 'partial')
    assert.equal(await sessionResumeError(damagedFile), undefined)
    assert.deepEqual(window.data.messages.map(m => m.message), ['before', 'after'])
    assert.deepEqual(history.messages.map(m => m.text), ['保留损坏前的上下文', quote])
    assert.equal((await verifyUserQuoteInSession(damagedFile, quote))?.entryId, hit.message)
    const moved = withSessionHeaderCwd(original, 'C:/proj-b')
    assert.equal(moved.slice(moved.indexOf('\n')), original.slice(original.indexOf('\n')))
    assert.equal(await readFile(damagedFile, 'utf8'), original)
    ok(true, '损坏行后的历史搜索、分支读取与记忆原话指向同一条消息，移动只改头部')

    index.close()
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
