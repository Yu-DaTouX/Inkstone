import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { deferred, runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _, { tempDir, compileInline }) => {
  const root = await tempDir()
  const { AgentController, RunnerRegistry } = await compileInline(`
    export { AgentController } from './src/main/agent'
    export { RunnerRegistry } from './src/main/runners'
  `, { electron: true, external: ['@modelcontextprotocol/*'] })
  const pending = deferred()
  const calls = []
  const registry = new RunnerRegistry({ limit: 2, createAgent() {
    const ctl = new AgentController({ cwd: root, push: () => {} })
    ctl.start = async ({ sessionFile }) => {
      const sessionId = sessionFile === join(root, 'a.jsonl') ? 'a' : 'b'
      ctl.state = { sessionId, sessionFile, cwd: root }
      return { ok: true, openedSessionFile: sessionFile }
    }
    ctl.getConn = () => ({ state: 'ready' })
    ctl.refreshState = async () => {}
    ctl.rpc = {
      running: true,
      command: async type => {
        calls.push([ctl.state.sessionId, type])
        if (type === 'compact') return pending.promise
        if (type === 'abort') {
          ctl.handleEvent({ type: 'message_start', message: { role: 'user', content: '已执行' } })
        }
        return { success: true }
      },
      close: async () => {
        calls.push([ctl.state.sessionId, 'close'])
        ctl.rpc.running = false
        if (ctl.state.sessionId === 'a') pending.reject(new Error('RPC closed'))
      }
    }
    return ctl
  } })
  const select = id => registry.select({ cwd: root, sessionFile: join(root, `${id}.jsonl`) })
  try {
    const a = await select('a')
    assert.ok(a.ok, a.error)
    const original = registry.active()
    const compact = original.compact()
    // pi 还没发 compaction_start，状态快照看似空闲。
    const b = await select('b')
    ok(b.ok && b.id !== a.id && registry.active().getState().sessionId === 'b' && original.getState().sessionId === 'a',
      '压缩命令已发、开始帧未到时，切会话另开实例而非复用旧会话')
    original.handleEvent({ type: 'compaction_start', reason: 'manual' })
    original.handleEvent({ type: 'queue_update', steering: ['已执行'], followUp: ['保留', '保留'] })
    await registry.stopAll()
    const result = await compact
    const events = calls.filter(([session]) => session === 'a').map(([, type]) => type)
    ok(!result.ok && result.error === 'RPC closed' && !original.hasSessionOperationInFlight() &&
      events.includes('abort') && events.indexOf('abort') < events.indexOf('close'), '退出先中止后台压缩，再关闭 RPC，未回执的压缩不报成功或占忙')
  } finally {
    await registry.stopAll()
  }

  const restored = []
  for (const sessionId of ['b', 'a', 'a']) {
    const ctl = new AgentController({ cwd: root, push: event => {
      if (event.ch === 'queue-reclaimed') restored.push({ recipient: sessionId, ...event.payload })
    } })
    ctl.state = { sessionId, cwd: root }
    await ctl.reclaimSavedQueue()
  }
  ok(restored.length === 1 && restored[0].recipient === 'a' && restored[0].sessionId === 'a' && !restored[0].steering.length &&
    restored[0].followUp.length === 2 && restored[0].followUp.every(text => text === '保留'), '重启只向原会话恢复一次：剔除退出中已执行项，保留两条同文草稿')
})
