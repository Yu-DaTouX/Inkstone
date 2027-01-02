import { runSuite, deferred } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, _compile, { compileInline, tempDir }) => {
  const { AgentController, RunnerRegistry } = await compileInline(
    "export { AgentController } from './src/main/agent'; export { RunnerRegistry } from './src/main/runners'",
    { electron: true, external: ['@modelcontextprotocol/*'] }
  )
  const cwd = await tempDir('inkstone-ownership-')
  const results = []
  for (const kind of ['steering', 'followUp', 'fork']) {
    const gate = deferred(), entered = deferred(), calls = []
    const a = join(cwd, 'a.jsonl'), b = join(cwd, 'b.jsonl')
    let agent
    const registry = new RunnerRegistry({ limit: 1, createAgent: (_id, cwd, generation) => {
      agent = new AgentController({ cwd, push() {} })
      agent.capabilityOpts = { runnerGeneration: generation }
      agent.state = { sessionId: 'A', sessionFile: a, cwd, pendingMessageCount: 0, isAgentRunning: false, isStreaming: false, isCompacting: false }
      agent.conn = 'ready'
      agent.start = async () => ({ ok: true, openedSessionFile: a })
      agent.stop = async () => {}
      agent.rpc = { running: true, command: async type => {
        calls.push(type)
        if (type === 'fork') { entered.resolve(); await gate.promise; return { success: true, data: { cancelled: true } } }
        return { success: false, error: 'unexpected switch' }
      } }
      return agent
    } })
    const first = await registry.select({ cwd, sessionFile: a })
    assert.ok(first.ok)
    let pending
    if (kind === 'fork') {
      pending = agent.fork('entry')
      await entered.promise
    } else {
      agent.queue.state[kind].push({ id: 'queued', text: 'still pending' })
      assert.equal(agent.queueSnapshot()[kind].length, 1)
    }
    const selected = await registry.select({ cwd, sessionFile: b })
    results.push([kind, selected.ok, calls.includes('switch_session'), registry.runtimeOf(first.id)?.generation === first.generation])
    gate.resolve()
    await pending
    await registry.stopAll()
  }
  assert.deepEqual(results, ['steering', 'followUp', 'fork'].map(kind => [kind, false, false, true]))
  ok(true, '队列非空或分叉尚未返回时，不复用旧实例、不推进代次')

  {
    // 同一个 pi 进程正从会话 A 换到会话 B：这时到的消息、改模型都不能送进去，否则落进 B 或直接丢掉
    const gate = deferred(), entered = deferred(), calls = []
    const a = join(cwd, 'c.jsonl'), b = join(cwd, 'd.jsonl')
    let agent, current = 'A'
    const registry = new RunnerRegistry({ limit: 1, createAgent: (_id, cwd, generation) => {
      agent = new AgentController({ cwd, push() {} })
      agent.maybeGenerateTitle = async () => null
      agent.capabilityOpts = { runnerGeneration: generation }
      agent.state = { sessionId: 'A', sessionFile: a, cwd, pendingMessageCount: 0, isAgentRunning: false, isStreaming: false, isCompacting: false }
      agent.conn = 'ready'
      agent.start = async () => ({ ok: true, openedSessionFile: a })
      agent.stop = async () => {}
      agent.rpc = { running: true, command: async type => {
        calls.push(type)
        if (type === 'switch_session') { entered.resolve(); await gate.promise; current = 'B'; return { success: true, data: {} } }
        if (type === 'get_state') return { success: true, data: { sessionId: current, sessionFile: current === 'A' ? a : b } }
        return { success: true, data: {} }
      } }
      return agent
    } })
    await registry.select({ cwd, sessionFile: a })
    const switching = registry.select({ cwd, sessionFile: b })
    await entered.promise
    // 主进程这时仍按会话 A 找得到它，代次也已经是新的
    const status = registry.statuses().find((item) => item.sessionId === 'A')
    const tries = {
      prompt: agent.send('给 A 的消息', undefined, 'followUp', undefined, status.generation),
      steer: agent.steer('给 A 的插话', undefined, status.generation),
      follow_up: agent.followUp('给 A 的排队'),
      bash: agent.runBash('echo A'),
      compact: agent.compact(),
      set_model: agent.setModel('p', 'm'),
      set_thinking_level: agent.setThinking('high')
    }
    await new Promise((done) => setTimeout(done, 50))
    gate.resolve()
    const outcome = {}
    for (const [type, pending] of Object.entries(tries)) outcome[type] = [(await pending.catch(() => ({ ok: false }))).ok, calls.includes(type)]
    assert.ok((await switching).ok && agent.getState().sessionId === 'B')
    assert.deepEqual(outcome, Object.fromEntries(Object.keys(tries).map((type) => [type, [false, false]])))
    ok(true, '进程换会话期间，给原会话的消息、命令和设置一律退回，不会进到新会话')
    ok((await agent.send('给 B 的消息')).ok && calls.includes('prompt'), '换好后照常发送')
    await registry.stopAll()
  }
})
