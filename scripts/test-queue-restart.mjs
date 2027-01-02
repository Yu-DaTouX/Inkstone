import './lib/test-isolate.mjs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { agentTestBuildOptions } from './lib/agent-test-bundle.mjs'
import { runSuite, sleep, waitFor } from './lib/test-suite.mjs'

// 够用的 pi：第一条 prompt 开始跑且不结束，后面的进排队；收到的命令都记下来
const FAKE_PI = `
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
const sessionFile = process.argv[process.argv.indexOf('--session') + 1]
let running = false
const followUp = []
const out = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n')
const reply = (frame, data = {}) => out({ type: 'response', id: frame.id, command: frame.type, success: true, data })
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (part) => {
  buffer += part
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (!line.trim()) continue
    const frame = JSON.parse(line)
    appendFileSync(join(import.meta.dirname, 'commands.txt'), JSON.stringify({ pid: process.pid, type: frame.type, message: frame.message }) + '\\n')
    if (frame.type === 'get_state') reply(frame, { sessionId: 's1', sessionFile, isStreaming: running, pendingMessageCount: followUp.length })
    else if (frame.type === 'prompt' && !running) { running = true; out({ type: 'agent_start' }); reply(frame, { disposition: 'started' }) }
    else if (frame.type === 'prompt' || frame.type === 'follow_up') {
      followUp.push(frame.message)
      out({ type: 'queue_update', steering: [], followUp })
      reply(frame, { disposition: 'queued' })
    } else reply(frame)
  }
})
process.stdin.on('end', () => process.exit(0))
`

await runSuite(import.meta.url, async (ok, _compile, { compileInline, tempDir }) => {
  const { AgentController, RunnerRegistry } = await compileInline(
    "export { AgentController } from './src/main/agent'; export { RunnerRegistry } from './src/main/runners'",
    agentTestBuildOptions
  )
  const cwd = await tempDir('yan-queue-restart-')
  const piBin = join(cwd, 'fake-pi.mjs')
  await writeFile(piBin, FAKE_PI)
  const sessionFile = join(cwd, 'sessions', 's1.jsonl')
  await mkdir(join(cwd, 'sessions'))
  await writeFile(sessionFile, `${JSON.stringify({ type: 'session', version: 3, id: 's1', timestamp: new Date().toISOString(), cwd })}\n`)

  const pushes = []
  const registry = new RunnerRegistry({ createAgent: () => {
    const agent = new AgentController({ cwd, piBin, push: (message) => pushes.push(message) })
    agent.maybeGenerateTitle = async () => null
    return agent
  } })
  try {
    const opened = await registry.select({ cwd, sessionFile })
    ok(opened.ok, '打开会话', opened.error)
    const crashed = registry.agentOf(opened.id)
    ok((await crashed.send('第一条')).ok && (await crashed.send('排着队的')).ok, '一条在跑，一条排队')
    await crashed.queue.written
    crashed.rpc.child.kill('SIGKILL')
    ok(await waitFor(() => crashed.getConn().state === 'exited'), 'pi 崩溃')

    // 别的会话还在跑时点「重启」，只单独重启这一条
    pushes.length = 0
    const restarted = await registry.restartOne(opened.id)
    ok(restarted.ok, '单独重启崩溃的会话', restarted.error)
    const agent = registry.agentOf(opened.id)
    const drafts = pushes.filter((message) => message.ch === 'queue-reclaimed')
    ok(agent.queueSnapshot().followUp.join() === '排着队的', '排队消息还在队列里')
    ok(drafts.length === 0, '不再同时退回输入框，否则会发两遍', JSON.stringify(drafts))
    const sent = (await readFile(join(cwd, 'commands.txt'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
      .filter((command) => command.pid === agent.rpc.child.pid && command.message)
    ok(sent.length === 1 && sent[0].message === '排着队的', '新进程只收到一份', JSON.stringify(sent))
  } finally {
    await registry.stopAll()
  }

  {
    // 整个砚重开时没有旧队列可接，仍按存盘的退回输入框
    pushes.length = 0
    const fresh = new RunnerRegistry({ createAgent: () => {
      const agent = new AgentController({ cwd, piBin, push: (message) => pushes.push(message) })
      agent.maybeGenerateTitle = async () => null
      return agent
    } })
    await fresh.select({ cwd, sessionFile })
    const drafts = pushes.filter((message) => message.ch === 'queue-reclaimed')
    ok(drafts.length === 1 && drafts[0].payload.followUp.join() === '排着队的' && fresh.active().queue.isEmpty(), '重开砚后退回输入框，只有这一份')
    await fresh.stopAll()
  }

  {
    // 换进程载入会话时，新进程要等启动完才登记；登记前的推送主进程不转发（index.ts 的 createAgent）
    const delivered = []
    const host = new RunnerRegistry({ createAgent: (id) => {
      const agent = new AgentController({ cwd, piBin, push: (message) => { if (host.agentOf(id) === agent) delivered.push(message) } })
      agent.maybeGenerateTitle = async () => null
      return agent
    } })
    const opened = await host.select({ cwd, sessionFile })
    const crashed = host.agentOf(opened.id)
    await crashed.send('又一条')
    ok((await crashed.send('崩溃前排着队的')).ok, '又排了一条')
    await crashed.queue.written
    crashed.rpc.child.kill('SIGKILL')
    await waitFor(() => crashed.getConn().state === 'exited')
    delivered.length = 0
    const back = await host.select({ cwd, sessionFile })
    ok(back.ok && back.via === 'reuse' && host.active() !== crashed, '再点开崩溃的会话，换新进程载入', back.error)
    const drafts = delivered.filter((message) => message.ch === 'queue-reclaimed')
    ok(drafts.length === 1 && drafts[0].payload.followUp.join() === '崩溃前排着队的', '排队消息退回输入框，没有丢', JSON.stringify(drafts))
    await sleep(50)
    const stored = await readdir(join(process.env.YAN_DATA_DIR, 'queue-recovery'))
    ok(!stored.includes('s1.json'), '退回后存盘的那份已收走；砚这时被强杀，下次不会再退回一遍', stored.join())
    await host.stopAll()
  }
})
