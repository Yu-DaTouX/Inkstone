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
})
