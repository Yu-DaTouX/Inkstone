import './lib/test-isolate.mjs'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { agentTestBuildOptions } from './lib/agent-test-bundle.mjs'
import { runSuite, sleep, waitFor } from './lib/test-suite.mjs'

// 与真实 pi 同序：prompt 先压缩（finish.txt 出现或收到 abort 才结束），压完才回执并开跑；
// 压缩中收到 abort 时照样回执，随后这一轮以 aborted 收尾。
const FAKE_PI = `
import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
const dir = import.meta.dirname
let compacting = null, running = false
const out = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n')
const reply = (frame, data = {}) => out({ type: 'response', id: frame.id, command: frame.type, success: true, data })
const settle = (aborted) => { running = false; out({ type: 'agent_end' }); out({ type: 'agent_settled', aborted }) }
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
    appendFileSync(join(dir, 'commands.txt'), line + '\\n')
    if (frame.type === 'get_state') reply(frame, { sessionId: 's1', isStreaming: running, isCompacting: !!compacting })
    else if (frame.type === 'prompt') {
      out({ type: 'compaction_start', reason: 'threshold' })
      const end = (aborted) => {
        clearInterval(compacting)
        compacting = null
        out({ type: 'compaction_end', reason: 'threshold', aborted, ...(aborted ? {} : { result: { summary: 's' } }) })
        running = true
        out({ type: 'agent_start' })
        reply(frame, { disposition: 'started' })
        out({ type: 'message_start', message: { role: 'user', content: frame.message, timestamp: Date.now() } })
        if (aborted) settle(true)
        else appendFileSync(join(dir, 'model.txt'), 'request\\n')
      }
      compacting = setInterval(() => { if (existsSync(join(dir, 'finish.txt'))) end(false) }, 10)
      compacting.end = end
    } else if (frame.type === 'abort') {
      if (compacting) compacting.end(true)
      else if (running) settle(true)
      reply(frame)
    } else reply(frame)
  }
})
process.stdin.on('end', () => process.exit(0))
`

// 命令的 30 秒时限按 300 毫秒走
const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (run, ms, ...args) => realSetTimeout(run, ms === 30_000 ? 300 : ms, ...args)

await runSuite(import.meta.url, async (ok, _compile, { compileInline, tempDir }) => {
  const { AgentController } = await compileInline("export { AgentController } from './src/main/agent'", agentTestBuildOptions)
  const launch = async () => {
    const cwd = await tempDir('yan-send-compacting-')
    const piBin = join(cwd, 'fake-pi.mjs')
    await writeFile(piBin, FAKE_PI)
    const pushes = []
    const agent = new AgentController({ cwd, piBin, push: (message) => pushes.push(message) })
    agent.maybeGenerateTitle = async () => null
    const started = await agent.start()
    ok(started.ok, '假 pi 启动成功', started.error)
    const read = (name) => readFile(join(cwd, name), 'utf8').catch(() => '')
    return { agent, pushes, finish: () => appendFile(join(cwd, 'finish.txt'), 'x'), modelRequests: async () => (await read('model.txt')).split('\n').filter(Boolean).length }
  }

  {
    const { agent, finish, modelRequests } = await launch()
    const sending = agent.send('只发一次').catch((error) => ({ ok: false, error: error.message }))
    ok(await waitFor(() => agent.getState()?.isCompacting), '发送后先压缩')
    await sleep(900)
    await finish()
    const sent = await sending
    ok(sent.ok, '压缩比命令时限长时，仍等到真正开跑再报成功', sent.error)
    ok(await modelRequests() === 1, '消息只跑一次')
    await agent.stop()
  }
  {
    const { agent, pushes, modelRequests } = await launch()
    const sending = agent.send('发出后马上停').catch((error) => ({ ok: false, error: error.message }))
    await waitFor(() => agent.getState()?.isCompacting)
    const second = agent.send('压缩时又发一条').catch((error) => ({ ok: false, error: error.message }))
    const stopped = await Promise.race([agent.abort(), sleep(200).then(() => 'timeout')])
    ok(stopped !== 'timeout' && !stopped.error, '发送前的压缩还在做时，点停止马上停', JSON.stringify(stopped))
    await sending
    ok((await second).ok === false, '停止前排在后面的那条退回草稿，不会接着开跑')
    ok(await modelRequests() === 0 && !agent.getState().isStreaming && !agent.getState().isAgentRunning, '停住后没有再请求模型')
    ok(!pushes.some((message) => message.ch === 'agent-error'), '用户自己点的停止不报错')
    await agent.stop()
  }
})
