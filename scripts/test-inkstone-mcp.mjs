import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { exec, execFile } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { buildMcp } from './build-mcp.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite, waitFor } from './lib/test-suite.mjs'

// 真的 RemoteAccess（配对、设备令牌、加密隧道、权限拦截）+ 打包好的 MCP 单文件 + 真的 MCP 客户端；
// 只有砚里面的会话是假的。全程经加密隧道，和用户电脑上走的是同一条路
const run = promisify(execFile)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

async function freePort(host) {
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, host, resolve))
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  return port
}

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const S = await compileInline(`
    export { RemoteAccess } from './src/main/remote-access'
    export { AGENT_ACTIONS, REMOTE_ACTIONS, remoteAction } from './src/main/remote-actions'
    export { remoteApprovalQuestion } from './src/main/remote-approval'
    export { chooseModel, createTools, TOOLS } from './src/main/inkstone-mcp/tools'
    export { prepareFiles, sameComputer } from './src/main/inkstone-mcp/files'
    export { createClient, nodeTunnelEnv } from './src/main/inkstone-mcp/connection'
    export { agentNameOf } from './src/main/inkstone-mcp/agent-name'
  `, { electron: true })

  await withTestDir('inkstone-mcp-', async (dir) => {
    const bundle = join(dir, 'inkstone-mcp.mjs')
    await buildMcp(bundle)
    const connection = join(dir, 'home', 'connection.json')
    const env = { ...process.env, INKSTONE_MCP_CONNECTION: connection, INKSTONE_MCP_HOME: join(dir, 'home') }
    delete env.WSL_DISTRO_NAME

    // 假会话：发了消息先跑一会儿，再停下
    const calls = []
    const models = [
      { id: 'opus', provider: 'anthropic', name: 'Opus', reasoning: true, input: ['text', 'image'], contextWindow: 200000 },
      { id: 'opus', provider: 'proxy', name: 'Opus（代理）' },
      { id: 'gpt-x', provider: 'openai', name: 'GPT X' }
    ]
    const sessions = [{ id: 's-1', title: '修登录', projectId: 'p-1', cwdName: 'web', updatedAt: 1_790_000_000_000 }]
    const messages = [
      { id: 'n', role: 'user', text: '<internal>', hostNotice: true },
      { id: 'u', role: 'user', text: '修一下登录' },
      { id: 'a', role: 'assistant', text: '修好了', toolCalls: [{ name: 'bash', status: 'ok' }, { name: 'edit', status: 'error' }], artifacts: [{ id: 'art-1', filename: '图.png', mediaType: 'image/png', bytes: PNG.length }] }
    ]
    const digest = 'a'.repeat(64)
    let runner = null
    let questions = []
    let queue
    let running = 0
    let sendFailure = null
    let heldSend
    const approval = S.remoteApprovalQuestion({ id: '00000000-0000-4000-8000-000000000001', sessionId: 's-1', runId: 'r1', kind: 'danger', tool: 'bash', title: '删除目录', detail: 'rm -rf build', reasons: ['危险'], cwd: dir, canRemember: false, createdAt: Date.now() })
    const answered = []
    const old = Array.from({ length: 900 }, (_, i) => ({ id: `old-${i}`, title: `旧会话 ${i}`, projectId: 'p-2', cwdName: 'old', updatedAt: 1_700_000_000_000 - i, messageCount: 4, ...(i % 2 ? { archivedAt: 1_700_000_000_000 } : {}) }))
    let reviewing = []
    let receipts = []
    const roles = []
    const artifact = join(dir, 'artifact.png')
    await writeFile(artifact, PNG)
    const handlers = {
      async snapshot() {
        if (runner?.running && running-- <= 0) runner = { ...runner, running: false }
        return { projects: [{ id: 'p-1', name: '网站', cwd: join(dir, 'web') }], currentProjectId: 'p-1', agent: { runners: runner ? [runner] : [] }, sessions }
      },
      async search(q) { return { ok: true, data: { hits: q === '登录' ? [] : [{ sessionId: 's-1', snippet: `…${q}…`, matches: 1 }] } } },
      async history(sessionId, limit, before) {
        calls.push({ action: 'history', limit, before })
        return { ok: true, data: { session: sessions.find((s) => s.id === sessionId), messages: messages.slice(-limit), plan: { todos: [{ text: '改代码', done: true }, { text: '跑测试', done: false, status: 'running' }], stale: false }, ...(queue ? { queue } : {}), hasMore: !before, nextBefore: 'u' } }
      },
      async models() { return { ok: true, data: { models, current: models[0], favorites: [{ provider: 'openai', id: 'gpt-x' }], thinking: { level: 'low', levels: ['low', 'high'] }, pending: false } } },
      async subagents() { return { ok: true, data: { runs: [{ id: 'sub-1', title: '查资料', status: 'running', latestActivity: '搜索中' }] } } },
      async jobs() { return { ok: true, data: { jobs: [{ id: 'j', command: 'npm run dev', state: 'running', live: true, startedAt: 1, output: 'ready' }] } } },
      async insight() { return { ok: true, data: { stats: null, changes: { branch: 'main', added: 3, removed: 1, total: 1, files: [], truncated: false } } } },
      async diff() { return { ok: true, data: { branch: 'main', added: 1, removed: 0, total: 1, truncated: false, files: [{ path: 'a.ts', status: 'M', patch: '@@\n+甲' }] } } },
      async preferences() { return { ok: true, data: { permissionMode: 'open' } } },
      async sessions(limit) { return { ok: true, data: { sessions: [...sessions, ...old].slice(0, limit) } } },
      async approvals() { return { ok: true, data: { reviewing, receipts } } },
      async sessionFlags(sessionId, flags) { calls.push({ action: 'flags', sessionId, ...flags }); return sessionId === 'busy' ? { ok: false, status: 409, error: '会话正在运行，不能归档' } : { ok: true, data: {} } },
      async questions() { return questions },
      async answer(questionId, answer) { answered.push({ questionId, answer }); questions = []; return { ok: true, data: { questionId } } },
      async humanApproval() { answered.push('APPROVED'); return { ok: true, data: {} } },
      async deleteSession() { calls.push({ action: 'delete' }); return { ok: true, data: {} } },
      async queue(sessionId, op) { calls.push({ action: 'queue', op }); return { ok: true, data: {} } },
      async artifact(sessionId, id, program) { roles.push(program); return id === 'art-1' ? { path: artifact, mediaType: 'image/png', bytes: PNG.length, filename: '..\\..\\图 <1>.png' } : { ok: false, status: 404, error: '找不到成果' } },
      async command(command) {
        calls.push(command)
        if (command.action === 'new') { sessions.push({ id: 's-new', title: '', projectId: command.projectId }); return { ok: true, data: { ok: true, sessionId: 's-new', runId: 'r2' } } }
        if (command.action === 'send') {
          if (sendFailure) return sendFailure
          if (heldSend) { heldSend.arrived.resolve(); await heldSend.release.promise }
          if (!runner?.running) { runner = { runId: 'r1', taskId: 't-1', sessionId: command.sessionId, running: true, model: models[0], thinkingLevel: 'low' }; running = 2 }
        }
        if (command.action === 'thinking') return { ok: true, data: { level: command.level } }
        if (command.action === 'model') return { ok: true, data: { pending: runner?.running === true } }
        return { ok: true, data: { runId: 'r1' } }
      }
    }
    const port = await freePort('127.0.0.1')
    const access = new S.RemoteAccess(join(dir, 'data'), handlers, () => undefined, { staticDir: dir, ssh: { platform: 'linux' } })
    const cli = (...args) => run(process.execPath, [bundle, ...args], { env, windowsHide: true }).then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }))
    const transport = new StdioClientTransport({ command: process.execPath, args: [bundle], env, stderr: 'pipe' })
    const client = new Client({ name: 'test', version: '1' })
    const use = async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args })
      return { error: result.isError === true, data: JSON.parse(result.content[0].text), content: result.content }
    }
    try {
      await client.connect(transport)
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((t) => t.name), S.TOOLS.map((t) => t.name))
      ok(tools.every((t) => t.inputSchema.additionalProperties === false) && client.getInstructions().includes('needs_user'), `MCP 客户端连上打包好的单文件，列出 ${tools.length} 个工具`)
      const unpaired = await use('inkstone_overview')
      ok(unpaired.error && unpaired.data.code === 'not_paired', '没配对时工具说清楚怎么配对，进程不退出')

      const bad = await cli('pair', 'https://example.com/')
      ok(bad.code === 1 && /配对链接|pairing link/.test(bad.stderr), '不是配对链接就不配')
      await access.apply({ enabled: true, bind: 'loopback', port, directUrl: `http://127.0.0.1:${port}` })
      await access.relayPair()
      const { link } = (await access.status()).relay.pairing
      const paired = await cli('pair', link)
      const token = JSON.parse(await readFile(connection, 'utf8')).token
      ok(paired.code === 0 && paired.stdout.includes(hostname()) && !paired.stdout.includes(token), '命令行用配对链接配对，不打印令牌', JSON.stringify(paired))
      ok((await cli('pair', link)).code === 1, '配对链接只能用一次')
      const [device] = await access.devices.list()
      ok(device.agent === true && device.name === `MCP · ${hostname()}` && !!device.tunnelClientId, '砚的设备列表里记成程序设备，走加密隧道')

      const overview = await use('inkstone_overview')
      ok(overview.data.approvals === 'off', '砚设成全部放开时，Agent 看得到任务不会弹批准')
      ok(!overview.error && overview.data.same_computer === true && overview.data.projects[0].current && overview.data.recent_sessions[0].session_id === 's-1', '配对后不用重启 MCP 就能看总览', JSON.stringify(overview.data))
      ok((await use('inkstone_sessions', { query: '登录' })).data.total === 1 && (await use('inkstone_sessions', { query: '别的' })).data.sessions[0].snippet === '…别的…', '按标题和正文找会话')
      const listed = (await use('inkstone_models')).data
      ok(listed.current === 'anthropic/opus' && listed.thinking_levels.join() === 'low,high' && listed.models[2].favorite, '列出模型和思考档位')
      const few = models.splice(0)
      const many = Array.from({ length: 700 }, (_, i) => ({ id: `vendor-${i % 40}/some-long-model-name-${i}`, provider: `provider-${i % 8}`, name: `Some Long Model ${i}`, reasoning: true, input: ['text', 'image'], contextWindow: 200000 }))
      models.push(...few, ...many)
      const long = (await use('inkstone_models')).data
      const longText = JSON.stringify(long)
      ok(longText.length < 40_000 && long.total === 703 && many.every((m) => long.providers[m.provider].includes(m.id)) && long.favorites[0] === 'openai/gpt-x' && !long.not_shown, '七百个模型也一次放得下，一个不漏', String(longText.length))
      const picked = (await use('inkstone_models', { query: 'provider-3 name-699' })).data
      const hit = (await use('inkstone_models', { query: 'Model 698' })).data
      ok(picked.total === 1 && picked.models[0].model === 'provider-3/vendor-19/some-long-model-name-699' && picked.models[0].thinking && hit.models.length === 1, '按关键词查到单个模型的详情')
      models.push(...Array.from({ length: 3000 }, (_, i) => ({ id: `extra-model-${i}`, provider: 'huge' })))
      const over = (await use('inkstone_models')).data
      ok(JSON.stringify(over).length < 40_000 && Object.values(over.providers).flat().length + Object.values(over.not_shown).reduce((a, b) => a + b, 0) === 3703 && over.providers.openai.length === 1, '实在太多时写明每家还差几个')
      models.splice(0, models.length, ...few)

      // 发任务：新会话 + 模型 + 思考档位 + 文件
      const note = join(dir, '说明.txt')
      const picture = join(dir, '截图.png')
      await Promise.all([writeFile(note, '你好'), writeFile(picture, PNG)])
      calls.length = 0
      const sent = await use('inkstone_send', { text: '照着做', project_id: 'p-1', model: 'gpt x', thinking_level: 'high', files: [note, picture], wait_seconds: 30 })
      const actions = calls.filter((c) => c.action !== 'history')
      assert.deepEqual(actions.map((c) => c.action), ['new', 'model', 'thinking', 'send'])
      ok(actions[0].projectId === 'p-1' && actions[1].provider === 'openai' && actions[2].level === 'high' && actions[3].sessionId === 's-new', '新会话先设好模型和思考档位，再发任务')
      ok(actions[3].images.length === 1 && actions[3].text.startsWith('照着做') && actions[3].text.includes(note) && sent.data.files.map((f) => f.as).join() === 'path,image', '同一台电脑：图片直接附上，其他文件给路径', actions[3].text)
      ok(sent.data.new_session && sent.data.delivered === 'started' && sent.data.progress.state === 'done' && sent.data.progress.messages.at(-1).text === '修好了', '等到跑完再带回结果', JSON.stringify(sent.data))

      calls.length = 0
      ok((await use('inkstone_send', { text: 'x', files: [join(dir, '没有.txt')] })).data.code === 'bad_file' && !calls.length, '文件找不到时不建会话也不发')
      const secret = join(dir, '.env')
      await writeFile(secret, 'KEY=1')
      const disguised = join(dir, 'readme.txt')
      const linked = await symlink(secret, disguised).then(() => true, () => false)
      ok((await use('inkstone_send', { text: 'x', files: [secret] })).data.code === 'secret_file' && (!linked || (await use('inkstone_send', { text: 'x', files: [disguised] })).data.code === 'secret_file') && !calls.length, '密钥文件不转发，换个链接名也不行')
      const ambiguous = await use('inkstone_set_model', { session_id: 's-1', model: 'opus' })
      ok(ambiguous.error && ambiguous.data.error.includes('proxy/opus'), '模型名对上多个时列出来，不乱选')

      // 插话与排队
      runner = { runId: 'r1', taskId: 't-1', sessionId: 's-1', running: true }
      running = 1000
      calls.length = 0
      const steered = await use('inkstone_send', { session_id: 's-1', text: '先看日志', delivery: 'steer' })
      const queued = await use('inkstone_send', { session_id: 's-1', text: '然后写文档' })
      ok(steered.data.delivered === 'steered' && queued.data.delivered === 'queued' && calls.map((c) => c.mode).join() === 'steer,followUp', '运行中可选插话或排队，默认排队')
      queue = { steering: [], followUp: ['然后写文档'], items: { steering: [], followUp: [{ id: 'q-1', text: '然后写文档', digest }] } }
      const busy = (await use('inkstone_progress', { session_id: 's-1' })).data
      ok(busy.state === 'running' && busy.queue[0].item_id === 'q-1' && busy.plan[1].status === 'running' && busy.subagents[0].latest === '搜索中' && busy.background_jobs[0].command === 'npm run dev' && busy.changes.files === 1, '进度带计划、排队、子 Agent、后台任务和改动', JSON.stringify(busy))
      ok(!busy.messages.some((m) => m.text?.includes('internal')) && busy.messages.at(-1).tools.join() === 'bash,edit (error)' && busy.messages.at(-1).files[0].file_id === 'art-1', '进度里没有内部通知，产出的文件带 id')
      calls.length = 0
      await use('inkstone_queue', { session_id: 's-1', item_id: 'q-1', action: 'steer' })
      ok(calls.at(-1).op.op === 'steer' && calls.at(-1).op.expect === digest, '排队的消息可以改成插话，带着内容摘要防止改错')
      ok((await use('inkstone_queue', { session_id: 's-1', item_id: 'q-9', action: 'remove' })).data.code === 'queue_changed', '已经送出的排队消息改不了')
      ok((await use('inkstone_set_model', { session_id: 's-1', thinking_level: 'high', model: 'openai/gpt-x' })).data.pending === true, '运行中换模型标明还没生效')
      calls.length = 0
      ok((await use('inkstone_stop', { session_id: 's-1' })).data.stopped && calls[0].runId === 'r1' && calls[0].taskId === 't-1', '停止只停这个会话的当前任务')

      // 提问可以答，审批不行
      questions = [{ id: 'q-ask', sessionId: 's-1', runId: 'r1', method: 'select', title: '用哪个库？', message: '', options: ['A', 'B'], sensitive: false, deadline: 0 }]
      ok((await use('inkstone_progress', { session_id: 's-1', wait_seconds: 30 })).data.state === 'asking', '等待时遇到提问马上回来')
      ok((await use('inkstone_answer', { question_id: 'q-ask', value: 'C' })).error && !answered.length, '选项外的回答被拦下')
      await use('inkstone_answer', { question_id: 'q-ask', value: 'B' })
      assert.deepEqual(answered, [{ questionId: 'q-ask', answer: { value: 'B' } }])
      ok(true, '普通提问可以回答')
      answered.length = 0
      const confirm = { id: 'q-confirm', sessionId: 's-1', runId: 'r1', method: 'confirm', title: '排序', message: '按名称排序？', sensitive: false, deadline: 0 }
      const native = { ...confirm, id: 'q-native', title: '信任项目', message: '是否信任这个项目？', sensitive: true, approvalDigest: digest }
      questions = [native]
      const protectedCard = (await use('inkstone_progress', { session_id: 's-1' })).data.questions[0]
      ok(protectedCard.needs_user && protectedCard.title === native.title && protectedCard.message === native.message, '非秘密授权保留标题和正文，只有用户能决定')
      ok((await use('inkstone_answer', { question_id: native.id, confirmed: true })).data.code === 'human_only' && !answered.length, '原生确认不能代答')
      questions = [confirm]
      ok((await use('inkstone_progress', { session_id: 's-1' })).data.state === 'asking', '普通扩展确认可答')
      await use('inkstone_answer', { question_id: confirm.id, confirmed: true })
      assert.deepEqual(answered, [{ questionId: confirm.id, answer: { confirmed: true } }])
      answered.length = 0
      questions = [approval]
      const waiting = (await use('inkstone_progress', { session_id: 's-1' })).data
      ok(waiting.state === 'needs_user' && waiting.questions[0].needs_user && !JSON.stringify(waiting).includes(approval.approvalDigest), '危险操作标成要用户处理，不给批准用的摘要')
      const card = waiting.questions[0]
      ok(card.approval === 'danger' && card.tool === 'bash' && card.wants_to === 'rm -rf build' && card.why_flagged[0] === '危险' && card.if_unanswered && card.expires_at, '审批卡的内容拆开给：要做什么、为什么拦、等到几点、没人理会怎样', JSON.stringify(card))
      const elsewhere = (await use('inkstone_progress', { session_id: 's-new' })).data
      ok(elsewhere.also_waiting[0].session_id === 's-1' && elsewhere.also_waiting[0].needs_user && elsewhere.state !== 'needs_user', '看一个会话时，别的会话在等人也会带上')
      ok((await use('inkstone_answer', { question_id: approval.id, confirmed: true })).data.code === 'human_only' && !answered.length, 'MCP 不能批准危险操作')

      // 绕开 MCP 直接拿令牌调接口也批不了
      const raw = S.createClient(connection)
      const refused = async (action, args) => raw.call(action, args).then(() => 'ok', (e) => `${e.status} ${e.code}`)
      const secretQuestion = { id: 'q-secret', runId: 'r1', sessionId: 's-1', method: 'input', title: 'fixture-private', message: 'fixture-private', sensitive: true, placeholder: 'fixture-private', form: [{ kind: 'secret', name: 'fixture-private' }], deadline: 0, approvalDigest: digest }
      questions = [approval, secretQuestion]
      const cards = (await raw.call('questions', {})).questions
      const hidden = JSON.stringify([cards, (await use('inkstone_overview')).data, (await use('inkstone_progress', { session_id: 's-1' })).data])
      ok(cards.length === 2 && cards[1].sensitive && !hidden.includes('fixture-private') && cards.every(q => !q.approvalDigest), '程序设备连原始接口也只取敏感提问的待办标记，不取内容或批准摘要')
      const attempts = await Promise.all([
        refused('question.answer', { questionId: approval.id, answer: { confirmed: true } }),
        refused('question.answer', { questionId: secretQuestion.id, answer: { cancelled: true } }),
        refused('question.approval', { questionId: approval.id, sessionId: 's-1', runId: 'r1', digest: approval.approvalDigest, confirmed: true }),
        refused('question.protected', { questionId: 'q', sessionId: 's-1', runId: 'r1', digest, kind: 'input', value: 'x' }),
        refused('session.delete', { sessionId: 's-1', confirm: true }),
        refused('subagent.review', { sessionId: 's-1', runId: 'sub-1', action: 'merge', confirm: true }),
        refused('device.sshKey', { publicKey: 'ssh-ed25519 AAAA' }),
        refused('preferences.get', {}),
        refused('preferences.set', { permissionMode: 'off' }),
        refused('subagent.review', { sessionId: 's-1', runId: 'sub-1', action: 'discard', confirm: true }),
        refused('desktop.call', {}),
        refused('voice.transcribe', {})
      ])
      for (const name of ['account.switch', 'quota.reset', 'device.revokeOther']) {
        assert.match(await refused(name, {}), /^403 human_only|^404 unknown_action/)
      }
      assert.deepEqual(S.remoteAction('device.revoke').parse({ deviceId: 'other' }), {})
      raw.close()
      ok(attempts.every((r) => r === '403 human_only') && !answered.length && !calls.some((c) => c.action === 'delete'), '拿着程序设备的令牌直接调接口，砚也拒绝批准、删除、合并、改权限和交 SSH 公钥', attempts.join())
      ok([...S.AGENT_ACTIONS].every((name) => Object.hasOwn(S.REMOTE_ACTIONS, name)), '放行名单里的动作都存在')
      questions = []

      // 审批的下文、出错和停止都要看得到
      reviewing = [{ tool: 'bash', title: '删除目录', detail: 'rm -rf build', reasons: ['危险'] }]
      receipts = [{ id: 'r', toolCallId: 't', kind: 'danger', tool: 'bash', title: '删除目录', choice: 'deny', reviewer: 'model', feedback: '没有要求删除', askedAt: 1, at: Date.now() }]
      const reviewed = (await use('inkstone_progress', { session_id: 's-1' })).data
      ok(reviewed.model_reviewing[0].detail === 'rm -rf build' && reviewed.approvals_decided[0].result === 'denied' && reviewed.approvals_decided[0].decided_by === 'model_review' && reviewed.approvals_decided[0].reason === '没有要求删除', '没人处理的审批交给模型后，过程和结论都报回来')
      reviewing = []; receipts = []
      runner = null
      messages.push({ id: 'e', role: 'assistant', text: '', error: '余额不足', toolCalls: [{ name: 'bash', status: 'error', output: 'exit 1: 没有权限' }, { name: 'bash', status: 'error', denied: true, output: '用户拒绝' }], turnTiming: { terminalReason: 'failed' } })
      const broken = (await use('inkstone_progress', { session_id: 's-1' })).data
      const last = broken.messages.at(-1)
      ok(broken.state === 'failed' && last.error === '余额不足' && last.tool_problems[0].output.includes('没有权限') && last.tool_problems[1].result === 'denied', '出错时带回原因和失败的那一步', JSON.stringify(broken))
      messages.push({ id: 'x', role: 'assistant', text: '写到一半', turnTiming: { terminalReason: 'stopped' } })
      ok((await use('inkstone_progress', { session_id: 's-1' })).data.state === 'stopped', '被停止的不当成做完')
      messages.splice(3)
      calls.length = 0

      // 历史会话
      const older = (await use('inkstone_sessions', { project_id: 'p-2', archived: 'exclude', limit: 100, offset: 400 })).data
      ok(older.total === 450 && older.sessions.length === 50 && !older.next_offset && older.sessions.every((s) => !s.archived), '几百个以前的旧会话也翻得到，能只看没归档的')
      ok((await use('inkstone_sessions', { query: '旧会话 899' })).data.sessions.some((s) => s.session_id === 'old-899'), '按标题找得到最老的会话')
      calls.length = 0
      const tidied = (await use('inkstone_manage_sessions', { session_ids: ['old-1', 'busy', 'old-1'], archived: true, pinned: false })).data
      ok(tidied.results.length === 2 && tidied.results[0].ok && !tidied.results[1].ok && tidied.results[1].error.includes('正在运行') && calls.filter((c) => c.action === 'flags').length === 2, '批量归档：一个不成不影响其余，并说明哪个没成')
      ok((await use('inkstone_manage_sessions', { session_ids: ['old-1'], title: '新名字' })).data.results[0].ok && calls.some((c) => c.action === 'rename' && c.sessionId === 'old-1' && c.name === '新名字'), '给历史会话改名')
      ok((await use('inkstone_manage_sessions', { session_ids: ['a', 'b'], title: '同名' })).error && (await use('inkstone_manage_sessions', { session_ids: ['a'] })).error, '一次只给一个会话改名；什么都不改时报错')
      ok(!S.TOOLS.some((t) => /delete/i.test(t.name)) && !JSON.stringify([S.TOOLS, client.getInstructions()]).includes('Claude'), '没有删除会话的工具；说明里不绑定某一家 Agent')

      Object.assign(old[3], { messageCount: -1 })
      const counted = (await use('inkstone_sessions', { query: '旧会话 3', limit: 50 })).data.sessions
      ok(counted.some((s) => s.session_id === 'old-3' && !('messages' in s)) && counted.some((s) => s.messages === 4), '太大没数条数的会话不写条数，不会显示 -1', JSON.stringify(counted.slice(0, 2)))

      // 几个 Agent 同时用：来源、各自配对、同一份配对同时连
      const named = (given, client) => S.agentNameOf(given, client)
      ok(named(undefined, { name: 'claude-code' }) === 'Claude' && named(undefined, { name: 'codex-mcp-client', title: 'Codex' }) === 'ChatGPT' && named(undefined, { name: 'openai-mcp' }) === 'ChatGPT' && named(undefined, { name: 'Muse Agent' }) === 'Muse' &&
        named(undefined, { name: 'museum-app' }) === 'museum-app' && named('codex', { name: 'x' }) === 'ChatGPT' && named('work-claude', { name: 'claude-code' }) === 'work-claude' && named(undefined, undefined) === 'MCP' &&
        !/[<>"\n]/.test(named(undefined, { name: 'a"<b>\nc' })), '客户端自报的名字对应成 Claude、ChatGPT、Muse，没见过的照它自己的叫法')
      ok(calls.length >= 0 && (await use('inkstone_send', { session_id: 's-1', text: '来源' })) && calls.find((c) => c.action === 'send' && c.text === '来源').agent === 'test', '发出去的消息带着来源')
      await access.relayPair()
      ok((await cli('pair', (await access.status()).relay.pairing.link, '--as', 'codex')).code === 0 && (await access.devices.list()).some((d) => d.name === `codex · ${hostname()}` && d.agent), '用 --as 单独配一份，设备列表里分得清')
      ok((await cli('check', '--as', '../x')).code === 1 && (await cli('check', '--as')).code === 1, '名字不能带路径')
      const connect = async (name, args, protocol) => {
        const other = new Client({ name, version: '1' }, protocol ? { versionNegotiation: { mode: { pin: protocol } } } : {})
        await other.connect(new StdioClientTransport({ command: process.execPath, args: [bundle, ...args], env, stderr: 'pipe' }))
        return other
      }
      const others = await Promise.all([connect('claude-code', []), connect('whatever', ['--as', 'codex']), connect('Muse', []), connect('claude-code', [], '2026-07-28'), connect('codex-mcp-client', [], '2026-07-28')])
      try {
        calls.length = 0
        const replies = await Promise.all([client, ...others].flatMap((c, i) => [0, 1].map((n) => c.callTool({ name: 'inkstone_send', arguments: { session_id: 's-1', text: `同时 ${i}${n}` } }))))
        ok(replies.every((r) => !r.isError) && ['test', 'Claude', 'ChatGPT', 'Muse', 'Claude', 'ChatGPT'].every((agent, i) => calls.filter((c) => c.action === 'send' && c.agent === agent && c.text.startsWith(`同时 ${i}`)).length === 2), '六个客户端同时用（五个共用一份配对、两个走不握手的新版协议），互不掉线，来源各是各的', JSON.stringify(replies.map((r) => r.content[0].text)).slice(0, 400))
        ok(others[3].getNegotiatedProtocolVersion() === '2026-07-28' && others[0].getNegotiatedProtocolVersion() !== '2026-07-28', '新旧两版协议都真的走到了')
        await access.devices.revoke((await access.devices.list()).find((d) => d.name.startsWith('codex')).id)
        ok(JSON.parse((await others[1].callTool({ name: 'inkstone_overview', arguments: {} })).content[0].text).code === 'unauthorized' && !(await use('inkstone_overview')).error, '单独撤销一个，不影响别的')
      } finally {
        await Promise.all(others.map((c) => c.close().catch(() => undefined)))
      }

      // 早先按普通设备配对的，一连上就改按程序设备限制
      const plain = access.devices.startPairing()
      const plainPair = await access.devices.pair(plain.code, '旧 MCP')
      const viaPlain = (action, body) => fetch(`http://127.0.0.1:${port}/remote/v1/call/${action}`, { method: 'POST', headers: { authorization: `Bearer ${plainPair.token}`, 'content-type': 'application/json', 'x-yan-remote-version': '3', 'idempotency-key': `old-${action}-1` }, body: JSON.stringify(body) }).then((r) => r.status)
      const statuses = [await viaPlain('usage', {}), await viaPlain('info', { agent: true }), await viaPlain('usage', {})]
      ok(statuses[0] !== 403 && statuses[1] === 200 && statuses[2] === 403, '不用重新配对，砚也开始拒绝它替人批准', statuses.join())
      const early = await access.devices.pair(access.devices.startPairing().code, '更早的 MCP')
      const earlyFile = join(dir, 'early.json')
      await writeFile(earlyFile, JSON.stringify({ ...JSON.parse(await readFile(connection, 'utf8')), token: early.token }))
      const earlyCheck = await run(process.execPath, [bundle, 'check'], { env: { ...env, INKSTONE_MCP_CONNECTION: earlyFile }, windowsHide: true })
      ok(/已连上|Connected to/.test(earlyCheck.stdout) && !/还不认|does not know/.test(earlyCheck.stdout), '早先配对的跑 check，不会误说砚不认程序设备', earlyCheck.stdout)

      // 手机仍按原样批准
      const phone = access.devices.startPairing()
      const phonePair = await access.devices.pair(phone.code, '手机')
      const viaHttp = await fetch(`http://127.0.0.1:${port}/remote/v1/call/question.approval`, { method: 'POST', headers: { authorization: `Bearer ${phonePair.token}`, 'content-type': 'application/json', 'x-yan-remote-version': '3', 'idempotency-key': 'phone-approval-1' }, body: JSON.stringify({ questionId: approval.id, sessionId: 's-1', runId: 'r1', digest: approval.approvalDigest, confirmed: true }) })
      ok(viaHttp.status === 200 && answered.join() === 'APPROVED' && phonePair.device.agent === undefined, '普通配对的手机照常批准')

      const endpoint = `http://127.0.0.1:${port}/remote/v1/sessions/s-1/artifacts/art-1`
      const response = await fetch(endpoint, { headers: { authorization: 'Bearer ' + phonePair.token, 'x-yan-remote-version': '3' } })
      assert.equal(response.status, 200)
      await response.arrayBuffer()

      // 读改动、历史、取文件
      ok((await use('inkstone_changes', { session_id: 's-1' })).data.files[0].patch.includes('甲'), '看会话改了什么')
      const page = (await use('inkstone_history', { session_id: 's-1', limit: 2 })).data
      ok(page.next_before === 'u' && page.messages.length === 2 && !(await use('inkstone_history', { session_id: 's-1', before: 'u' })).data.next_before, '历史可以往前翻页')
      const saveDir = join(dir, '取回')
      const first = await use('inkstone_get_file', { session_id: 's-1', file_id: 'art-1', save_dir: saveDir })
      assert.deepEqual(roles, [false, true], '成果路由以认证设备区分手机和程序')
      const second = await use('inkstone_get_file', { session_id: 's-1', file_id: 'art-1', save_dir: saveDir })
      ok(first.data.saved_to === join(saveDir, '图 _1_.png') && second.data.saved_to === join(saveDir, '图 _1_ (1).png') && first.content[1].type === 'image' && (await readFile(first.data.saved_to)).equals(PNG), '取回文件只落在指定目录、不覆盖，图片直接能看', JSON.stringify([first.data, second.data]))
      ok((await use('inkstone_get_file', { session_id: 's-1', file_id: 'nope', save_dir: saveDir })).data.error === '找不到成果', '取不到文件时带回砚的原话')

      // 送达结果不明时给出重试用的编号
      sendFailure = { ok: false, status: 503, error: '落盘失败' }
      const unsure = await use('inkstone_send', { session_id: 's-1', text: '再来一次' })
      sendFailure = null
      calls.length = 0
      ok(unsure.data.sent === 'unknown' && unsure.data.request_id && (await use('inkstone_send', { session_id: 's-1', text: '再来一次', request_id: unsure.data.request_id })).data.sent === 'unknown' && !calls.some((c) => c.action === 'send'), '结果不明时用同一编号重试，不会执行两次')
      sendFailure = { ok: false, status: 409, error: '同一目录正忙' }
      const failed = await use('inkstone_send', { text: '新任务' })
      sendFailure = null
      ok(failed.data.sent === false && failed.data.session_id === 's-new' && failed.data.error === '同一目录正忙', '建好会话但没发出去时，说明没发并给出会话 id')

      // 用相同配对切换地址，旧请求已送达但回执还没有返回。
      const changedFile = join(dir, 'changed.json')
      const saved = JSON.parse(await readFile(connection, 'utf8'))
      const save = () => writeFile(changedFile, JSON.stringify(saved))
      await save()
      const env2 = S.nodeTunnelEnv(), dials = []
      let rejectDial = false
      const changed = S.createClient(changedFile, { ...env2, openSocket(url) {
        dials.push(url)
        if (rejectDial) throw new Error('fixture: offline')
        return env2.openSocket(url)
      } })
      const call = S.createTools(changed)
      try {
        heldSend = { arrived: Promise.withResolvers(), release: Promise.withResolvers() }
        const sending = call('inkstone_send', { session_id: 's-1', text: '地址切换在途' }, { agent: 'test' })
        await heldSend.arrived.promise
        saved.relay.join = 'wss://127.0.0.1:1/join'
        await save()
        await changed.call('info', { agent: true })
        assert.equal(dials.length, 2, '同一令牌改中继地址也要重连')
        const interrupted = JSON.parse((await sending).content[0].text)
        assert.equal(interrupted.sent, 'unknown')
        assert.ok(interrupted.request_id)
        heldSend.release.resolve()
        heldSend = null
        await changed.call('info', { agent: true })
        assert.equal(dials.length, 2, '相同配置复用新连接')
        saved.relay.direct.push('ws://127.0.0.1:1/remote/v1/tunnel')
        await save()
        await changed.call('info', { agent: true })
        assert.ok(dials.length > 2, '直连候选地址变化后重拨')
        assert.equal(calls.filter(c => c.text === '地址切换在途').length, 1)
        ok(true, '旧隧道在途发送返回未知结果和原编号，不向新连接重投')
        for (const key of ['hostKey', 'clientKey']) {
          const original = saved.relay[key]
          saved.relay[key] = Buffer.alloc(32, 1).toString('base64url')
          await save()
          rejectDial = true
          const count = dials.length
          await assert.rejects(changed.call('info', { agent: true }))
          assert.ok(dials.length > count, key + ' 改变后不复用旧隧道')
          rejectDial = false
          saved.relay[key] = original
          await save()
          await changed.call('info', { agent: true })
        }
      } finally {
        heldSend?.release.resolve()
        heldSend = null
        changed.close()
      }

      // 后台等待：照抄返回的命令，在真的壳里跑，做完或要人时进程退出
      runner = null
      queue = undefined
      messages.push({ id: 'old', role: 'assistant', text: '上一轮的旧回复', timestamp: Date.now() - 60_000, turnTiming: { terminalReason: 'completed' } })
      const spaced = join(dir, '张 三', 'inkstone-mcp.mjs')
      await mkdir(join(dir, '张 三'))
      await buildMcp(spaced)
      const spacedClient = new Client({ name: 'test', version: '1' })
      await spacedClient.connect(new StdioClientTransport({ command: process.execPath, args: [spaced], env, stderr: 'pipe' }))
      const shellEnv = { ...process.env }
      delete shellEnv.INKSTONE_MCP_CONNECTION
      delete shellEnv.INKSTONE_MCP_HOME
      const inShell = (command, shell) => new Promise((resolve) => exec(command, { env: shellEnv, windowsHide: true, ...(shell ? { shell } : {}) }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })))
      const assign = async (text) => JSON.parse((await spacedClient.callTool({ name: 'inkstone_send', arguments: { session_id: 's-1', text } })).content[0].text)
      try {
        const given = await assign('后台跑')
        assert.match(given.wait_command, /^\S+ .*张 三.* wait s-1@\d+$/)
        const waited = inShell(given.wait_command)
        setTimeout(() => messages.push({ id: 'new', role: 'assistant', text: '新的结果', timestamp: Date.now(), turnTiming: { terminalReason: 'completed' } }), 500)
        const woke = await waited
        const report = JSON.parse(woke.stdout)
        ok(woke.code === 0 && report.reason === 'finished' && report.sessions[0].state === 'done' && report.sessions[0].last_reply === '新的结果' && !woke.stdout.includes(token), '返回的等待命令照抄就能跑（带空格和中文的路径），做完时退出并带回新回复', JSON.stringify([given, woke]))
        if (process.platform === 'win32') {
          const power = await inShell(given.wait_command_powershell ?? given.wait_command, 'powershell.exe')
          ok(power.code === 0 && JSON.parse(power.stdout).reason === 'finished', '同一条命令在 PowerShell 里也能跑', JSON.stringify(power))
        }
        runner = { runId: 'r1', taskId: 't-1', sessionId: 's-1', running: true }
        running = 1000
        const asking = inShell((await assign('会问人')).wait_command)
        setTimeout(() => { questions = [approval] }, 500)
        const asked = JSON.parse((await asking).stdout)
        ok(asked.reason === 'needs_someone' && asked.sessions[0].state === 'needs_user' && asked.sessions[0].questions[0].needs_user && !JSON.stringify(asked).includes('rm -rf'), '等人处理时马上退出，只说有什么在等，不带命令正文', JSON.stringify(asked))
        const missing = await cli('wait', 'no-such', 's-1')
        ok((await cli('wait')).code === 1 && (await cli('wait', 's-1;x')).code === 1 && missing.code === 0, '等待命令的参数写错时说明并退出')
      } finally {
        questions = []
        runner = null
        messages.splice(3)
        await spacedClient.close().catch(() => undefined)
      }

      // 断线重连、撤销
      const checked = await cli('check')
      ok(checked.code === 0 && /已连上|Connected to/.test(checked.stdout) && !/还不认|does not know/.test(checked.stdout), 'check 命令能报告连接')
      await access.apply({ enabled: false, bind: 'loopback', port })
      ok((await use('inkstone_overview')).data.code === 'offline', '砚关了手机接入时报连不上')
      await access.apply({ enabled: true, bind: 'loopback', port, directUrl: `http://127.0.0.1:${port}` })
      ok(await waitFor(async () => !(await use('inkstone_overview')).error, 8000, 200), '恢复后自动重连')
      // 底层 socket 已关，但 close 事件尚未抵达 RelayTunnel；下一次写会先抛 socket closed。
      const tunnelEnv = S.nodeTunnelEnv()
      let socket
      const delayed = S.createClient(connection, { ...tunnelEnv, openSocket: url => (socket = tunnelEnv.openSocket(url)) })
      const delayedTools = S.createTools(delayed)
      try {
        await delayed.call('info', { agent: true })
        socket.onclose = socket.onerror = () => {}
        socket.close()
        await access.revoke(device.id)
        const revoked = await use('inkstone_overview')
        ok(revoked.error && revoked.data.code === 'unauthorized' && revoked.data.hint, '在砚里撤销后马上失效，并提示重新配对', JSON.stringify(revoked.data))
        const result = await delayedTools('inkstone_overview', {}, { agent: 'test' })
        const data = JSON.parse(result.content[0].text)
        ok(result.isError && data.code === 'unauthorized' && data.hint, '关闭通知落后于写失败，重连被拒也要提示重新配对', JSON.stringify(data))
      } finally {
        delayed.close()
      }

      // 另一台电脑：文本贴进消息，二进制不发
      const remote = await S.prepareFiles('看', [note], false)
      ok(remote.text.includes('```\n你好\n```') && remote.sent[0].as === 'text' && !remote.text.includes(dir), '砚在别的电脑上时，小文本文件贴进消息')
      const binary = join(dir, 'a.zip')
      await writeFile(binary, Buffer.from([80, 75, 0, 1]))
      await assert.rejects(S.prepareFiles('看', [binary], false), { code: 'bad_file' })
      await assert.rejects(S.prepareFiles('看', ['说明.txt'], true), { code: 'bad_file' })
      ok(!S.sameComputer(hostname(), { WSL_DISTRO_NAME: 'Ubuntu' }) && S.sameComputer(hostname(), {}), 'WSL 里的路径不当成同一台电脑；二进制和相对路径被拒绝')
    } finally {
      await client.close().catch(() => undefined)
      await access.stop()
    }
  })
})
