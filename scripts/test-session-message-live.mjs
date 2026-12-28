import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { bundledPiRuntimeForTest } from './lib/pi-runtime-location.mjs'
import { electronStub, sleep } from './lib/test-suite.mjs'

const piRuntime = bundledPiRuntimeForTest('会话互发消息实测')
if (!piRuntime) process.exit(0)

let checks = 0
const ok = (value, label, detail) => { assert.ok(value, detail === undefined ? label : `${label} ← ${JSON.stringify(detail)}`); checks++; console.log(`  ✓ ${label}`) }
const waitFor = async (condition, label, timeoutMs = 30_000) => {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) { const value = await condition(); if (value) return value; await sleep(50) }
  throw new Error('超时：' + label)
}
const textOf = (content) => typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('')

const root = await mkdtemp(join(tmpdir(), 'inkstone-session-message-live-'))
let command = null
const toolResults = []
const model = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    const { messages = [] } = JSON.parse(body)
    const last = messages.at(-1)
    const text = textOf(last?.content)
    const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 0, model: 'model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
    const say = (content) => chunk({ role: 'assistant', content }) + chunk({}, 'stop')
    let out
    if (last?.role === 'tool') {
      toolResults.push(text)
      out = say('已经发过去了。')
    } else if (text.startsWith('运行命令')) {
      out = chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call-${toolResults.length}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command }) } }] }) + chunk({}, 'tool_calls')
    } else if (text.includes('kind="reply"')) out = say('收到对方的结论。')
    else if (text.includes('<session-message')) out = say('对方结论：改了 LoginForm.tsx。')
    else out = say('好的。')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`${out}data: [DONE]\n\n`)
  })
})

let registry
let outDir
try {
  const dirs = Object.fromEntries(['pi', 'data', 'sessions', 'ops', 'bin', 'proj-a', 'proj-b'].map((name) => [name, join(root, name)]))
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true })
  for (const key of Object.keys(process.env)) {
    if (/API_KEY$|AUTH_TOKEN$|ACCESS_TOKEN$|^ANTHROPIC_|^CLAUDE_CODE_OAUTH_TOKEN$|^YAN_|^PI_SESSION_|^PI_MODEL$|^PI_PROVIDER$/.test(key)) delete process.env[key]
  }
  delete process.env.ELECTRON_RUN_AS_NODE
  Object.assign(process.env, { YAN_PI_DIR: dirs.pi, PI_CODING_AGENT_DIR: dirs.pi, YAN_DATA_DIR: dirs.data, YAN_SESSIONS_DIR: dirs.sessions })
  await new Promise((done) => model.listen(0, '127.0.0.1', done))
  await writeFile(join(dirs.pi, 'auth.json'), '{}')
  await writeFile(join(dirs.pi, 'settings.json'), JSON.stringify({ packages: [], defaultProvider: 'fixture', defaultModel: 'model', defaultThinkingLevel: 'off', retry: { enabled: false }, compaction: { enabled: false } }))
  await writeFile(join(dirs.pi, 'models.json'), JSON.stringify({
    providers: { fixture: { baseUrl: `http://127.0.0.1:${model.address().port}/v1`, api: 'openai-completions', apiKey: 'local', models: [{ id: 'model', name: 'model', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 4096 }] } }
  }))

  outDir = await mkdtemp(resolve('node_modules/.inkstone-session-message-live-'))
  const outfile = join(outDir, 'host.mjs')
  await build({
    stdin: { contents: "export { AgentController } from './src/main/agent'\nexport { RunnerRegistry } from './src/main/runners'\nexport { createSessionMessages } from './src/main/session-messages'\nexport { parseSessionMessage } from './src/shared/session-message'", resolveDir: process.cwd(), loader: 'ts' },
    outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent', plugins: [electronStub()]
  })
  const { AgentController, RunnerRegistry, createSessionMessages, parseSessionMessage } = await import(pathToFileURL(outfile).href)

  const summaries = () => registry.statuses().filter((item) => item.sessionId).map((item) => ({ id: item.sessionId, path: item.sessionFile, title: item.cwd.endsWith('proj-a') ? '改登录接口' : '整理登录表单', cwd: item.cwd, updatedAt: Date.now() }))
  const asked = []
  const messages = createSessionMessages({
    live: () => registry,
    sessions: async () => summaries(),
    resolve: async (id) => { const summary = summaries().find((item) => item.id === id); return summary ? { ok: true, summary } : { ok: false, error: '没有这个会话' } },
    open: async () => ({ ok: false, error: '不该走到这里' }),
    snapshot: async () => ({ ok: false }),
    ask: async (input) => { asked.push(input); return { choice: 'once' } },
    permissionMode: async () => 'danger',
    antigravityMode: () => undefined,
    grants: () => [],
    runningSubagents: () => false,
    projectName: async () => undefined,
    cwdKey: (cwd) => cwd.toLowerCase(),
    manual: true
  })
  registry = new RunnerRegistry({
    limit: 3,
    createAgent: (id, cwd, generation) => {
      const agent = new AgentController({
        cwd, piBin: join(piRuntime, 'dist/bundle/cli.js'), push: () => {}, sessionMessenger: messages, userSpoke: (sessionId) => messages.mailbox.userSpoke(sessionId),
        capability: { sessionId: id, projectId: 'p1', opsDir: dirs.ops, binDir: join(dirs.bin, id), devResourcesDir: resolve('resources') }
      })
      agent.maybeGenerateTitle = async () => null
      agent.setRunnerGeneration?.(generation)
      return agent
    },
    onChanged: () => {}
  })
  const start = async (cwd, text) => {
    const selected = await registry.select({ cwd, scope: 'global' })
    ok(selected.ok, `真实 pi 实例启动：${cwd.slice(-6)}`, selected)
    const agent = registry.agentOf(selected.id)
    await agent.send(text)
    await waitFor(() => agent.getState()?.sessionId && !agent.getState().isAgentRunning && agent.getState().sessionFile, '首轮结束')
    return { agent, sessionId: agent.getState().sessionId }
  }
  const a = await start(dirs['proj-a'], '先看一下登录接口')
  const b = await start(dirs['proj-b'], '先看一下登录表单')
  const letters = async (agent) => (await agent.getMessages()).filter((item) => item.role === 'user').map((item) => parseSessionMessage(item.text)).filter(Boolean)
  const settle = (condition, label) => waitFor(async () => { messages.mailbox.tick(); await messages.mailbox.settled(); return condition() }, label)

  command = `yan session send --id ${b.sessionId} --text '接口多了 "deviceId"，表单一起传'`
  await a.agent.send('运行命令：告诉整理表单的会话')
  await waitFor(() => toolResults.length === 1, '命令返回')
  ok(/"status":"started"/.test(toolResults[0]) && asked.length === 1 && asked[0].kind === 'message', '模型在 A 里运行 yan session send，批准后送达', toolResults[0])
  const [letter] = await waitFor(async () => { const list = await letters(b.agent); return list.length ? list : null }, 'B 收到消息')
  ok(letter.kind === 'message' && letter.sessionId === a.sessionId && letter.title === '改登录接口' && letter.body === '接口多了 "deviceId"，表单一起传', 'B 的会话记录里读得回来源与原文', letter)
  ok((await b.agent.getMessages()).some((item) => item.role === 'user' && item.text.includes('<sender-user-words>\n[1] 先看一下登录接口\n[2] 运行命令：告诉整理表单的会话')), 'B 看得到用户在 A 里的原话')
  const [reply] = await settle(async () => { const list = await letters(a.agent); return list.length ? list : null }, 'A 收到回执')
  ok(reply.kind === 'reply' && reply.re === letter.id && reply.status === 'done' && reply.body === '对方结论：改了 LoginForm.tsx。', 'B 的最后结论自动送回 A，并开启 A 的新一轮', reply)
  await waitFor(async () => (await a.agent.getMessages()).at(-1)?.text === '收到对方的结论。', 'A 据回执继续')
  await settle(() => !messages.mailbox.protects(a.sessionId), '信箱清空')
  ok((await letters(a.agent)).length === 1 && (await letters(b.agent)).length === 1, '两边各只有一条，没有来回循环')

  command = `yan session send --id ${a.sessionId} --text '转回去'`
  const sender = { sessionId: a.sessionId, title: '改登录接口' }
  await messages.mailbox.post({ from: sender, to: { sessionId: b.sessionId, title: '整理登录表单' }, text: '运行命令试试转发', hop: 1, senderWords: ['用户原话'] })
  await waitFor(async () => (await letters(b.agent)).length === 2 && !b.agent.getState().isAgentRunning, 'B 处理第二条')
  await assert.rejects(
    () => b.agent.runCapabilityCommand('session.send', { id: a.sessionId, text: '转回去' }),
    (error) => error.code === 'session_send_not_user_turn'
  )
  ok(asked.length === 1, '被消息触发的一轮不能再发消息，也不会弹批准卡')
  const second = (await letters(b.agent))[1]
  ok(messages.senders(b.sessionId, [second.id])[0]?.words[0] === '用户原话', '按来信编号取得到发送方用户原话')
  messages.mailbox.dispose()
  console.log(`session-message-live: ${checks} 项通过（真实随包 pi + 回环模型，不调外部模型）`)
} finally {
  await registry?.stopAll().catch(() => undefined)
  model.close()
  if (outDir) await rm(outDir, { recursive: true, force: true }).catch(() => undefined)
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined)
}
