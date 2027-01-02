import './lib/test-isolate.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite, sleep, waitFor } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _, { tempDir, compileInline }) => {
  const { PiRpc, AgentController, createSubagentNotifier, createWorkflowNotifier } = await compileInline(`
    export { PiRpc } from './src/main/protocol'
    export { AgentController } from './src/main/agent'
    export { createSubagentNotifier } from './src/main/subagent-notify'
    export { createWorkflowNotifier } from './src/main/workflows/notice'
  `, { electron: true, external: ['@modelcontextprotocol/*'] })

  // pi 收下 prompt 后先压缩上下文，压缩完才回执；压缩比宿主等回执的时间长
  const boot = async (name) => {
    const root = await tempDir()
    const cli = join(root, 'slow-pi.mjs')
    await writeFile(cli, `
      import { appendFileSync } from 'node:fs'
      import { createInterface } from 'node:readline'
      const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
      let running = false
      let first = true
      createInterface({ input: process.stdin }).on('line', line => {
        const { id, type, message } = JSON.parse(line)
        if (type === 'get_state') return out({ id, type: 'response', command: type, success: true, data: { sessionId: 's1', isStreaming: running, isAgentRunning: running } })
        if (type !== 'prompt') return out({ id, type: 'response', command: type, success: true, data: {} })
        appendFileSync('prompts', JSON.stringify(message) + '\\n')
        const delay = first ? 900 : 0
        first = false
        setTimeout(() => {
          running = true
          out({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } })
          out({ type: 'agent_start' })
          const user = { role: 'user', content: [{ type: 'text', text: message }], timestamp: Date.now() }
          out({ type: 'message_start', message: user })
          out({ type: 'message_end', message: user })
          const reply = { role: 'assistant', content: [{ type: 'text', text: '收到' }], stopReason: 'stop', timestamp: Date.now() }
          out({ type: 'message_start', message: reply })
          out({ type: 'message_end', message: reply })
          out({ type: 'agent_end', messages: [user, reply] })
          running = false
          out({ type: 'agent_settled' })
        }, delay)
      })
    `)
    const rpc = new PiRpc({ cwd: root, piBin: cli })
    const command = rpc.command.bind(rpc)
    rpc.command = (type, payload, opts) => command(type, payload, type === 'prompt' ? { ...opts, timeoutMs: 300 } : opts)
    const ctl = new AgentController({ cwd: root, push: () => {} })
    ctl.state = { sessionId: 's1', cwd: root }
    ctl.rpc = rpc
    rpc.on('event', (event) => ctl.handleEvent(event))
    rpc.spawn()
    return { ctl, prompts: async () => (await readFile(join(root, 'prompts'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) }
  }

  {
    const { ctl, prompts } = await boot()
    try {
      const notify = createSubagentNotifier({ enabled: () => true, find: () => ctl, runningSiblings: () => 0 })
      notify({ id: 'sub-0000a001', task: '查资料', status: 'done', endReason: 'completed', startedAt: 1, endedAt: Date.now(), isolation: 'shared-cwd', parentSessionId: 's1', transcript: [], review: 'none', result: { summary: '查完了', fullText: '查完了' } })
      ok(await waitFor(async () => (await prompts()).length === 1, 6000), '子代理完成通知送进主会话')
      // index.ts 在每次会话状态变化时都会 retry
      for (let i = 0; i < 20; i += 1) { await sleep(100); notify.retry() }
      ok((await prompts()).length === 1, 'pi 回执超时但已经收下：不重复唤醒主会话', `送了 ${(await prompts()).length} 次`)
    } finally {
      await ctl.stop()
    }
  }

  {
    const { ctl, prompts } = await boot()
    const log = []
    const notifier = createWorkflowNotifier({
      keyOf: (item) => item.id, sessionOf: () => 's1', find: () => ctl, pollMs: 50,
      build: async (item) => `[砚宿主通知：工作流已完成 · ${item.id}]\n结果`,
      claim: async () => { log.push('claim') }, release: () => { log.push('release') }, delivered: () => { log.push('delivered') }
    })
    try {
      notifier.notify({ id: 'wf-1' })
      ok(await waitFor(async () => (await prompts()).length === 1, 6000), '工作流完成通知送进主会话')
      await sleep(2000)
      ok((await prompts()).length === 1, '工作流通知同样不重复唤醒', `送了 ${(await prompts()).length} 次`)
      ok(notifier.pending() === 0 && log.join() === 'claim,delivered', '在转录里看到后记为已送达，期间不撤销「已通知」', log.join())
    } finally {
      notifier.cancel('wf-1')
      await ctl.stop()
    }
  }

  {
    const { ctl, prompts } = await boot()
    try {
      void ctl.terminalNotices.deliver('[砚宿主通知：后台终端命令已结束]\n退出码 0', () => true, true)
      ok(await waitFor(async () => (await prompts()).length === 1, 6000), '后台终端通知送进主会话')
      await sleep(4500)
      ok((await prompts()).length === 1 && !ctl.hasPendingTerminalWork(), '后台终端通知同样不重复唤醒', `送了 ${(await prompts()).length} 次`)
    } finally {
      await ctl.stop()
    }
  }

  {
    // 真没送到（转录里一直没有）：过了宽限期照旧重发，不丢结果
    let clock = 1_000_000
    const sent = []
    const target = { getState: () => ({}), noticeSeen: () => false, send: async (text) => { sent.push(text); if (sent.length === 1) throw new Error('pi 子进程已退出'); return { ok: true } } }
    const notify = createSubagentNotifier({ enabled: () => true, find: () => target, runningSiblings: () => 0, now: () => clock })
    notify({ id: 'sub-0000a002', task: '查资料', status: 'done', endReason: 'completed', startedAt: 1, endedAt: 2, isolation: 'shared-cwd', parentSessionId: 's1', transcript: [], review: 'none' })
    ok(await waitFor(() => sent.length === 1, 6000), '第一次发送断连')
    await sleep(50)
    notify.retry()
    await sleep(50)
    ok(sent.length === 1, '宽限期内只等转录，不重发')
    clock += 5 * 60_000
    notify.retry()
    ok(await waitFor(() => sent.length === 2, 1000), '过了宽限期仍没出现：重发，结果不丢')
  }
})
