#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { importTestOutput } from './lib/test-bundle.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'

const root = await mkdtemp(join(tmpdir(), 'yan-async-owner-'))
process.env.YAN_DATA_DIR = join(root, 'data')
process.env.YAN_PI_DIR = join(root, 'pi')
process.env.YAN_ATTACHMENTS_DIR = join(root, 'attachments')

const outfile = join(process.cwd(), 'out', 'test', 'agent-async-owner.mjs')
await mkdir(dirname(outfile), { recursive: true })
const { AgentController, createRunsHost, remotePushPayload } = await importTestOutput({
  stdin: {
    contents: "export { AgentController } from './src/main/agent'; export { createRunsHost } from './src/main/runs-host'; export { remotePushPayload } from './src/main/remote-host'",
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  outfile,
  external: ['@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/*'],
  plugins: [testModulePlugin('async-owner-electron-boundary', {
    namespace: "owner-electron",
    imports: [[/^electron$/, 'electron']],
    load: () => ({
        loader: 'js',
        contents: `
          export class BrowserWindow {}
          export const session = { fromPartition() {} }
          export const app = { getLocale: () => 'zh-CN', getPath: () => process.env.YAN_DATA_DIR, getVersion: () => '0.0.0', isPackaged: false }
          export const nativeImage = { createFromBuffer: () => ({ isEmpty: () => true, resize: () => ({}) }) }
          export const safeStorage = { isEncryptionAvailable: () => false }
        `
      })
  })],
  logLevel: 'silent'
})

const { ok: check, count: checks } = createCountingAssertions("✓ ")
const deferred = () => {
  let release
  const promise = new Promise((resolve) => { release = resolve })
  return { promise, release }
}
const file = join(root, 's.jsonl')
const stateData = (extra = {}) => ({ sessionId: 's', sessionFile: file, cwd: process.cwd(), isStreaming: false, isCompacting: false, ...extra })

function controller({ commands, observeRun } = {}) {
  const pushed = []
  const ctl = new AgentController({ push: (event) => pushed.push(event), cwd: process.cwd(), ...(observeRun ? { observeRun } : {}) })
  ctl.state = { sessionId: 's', sessionFile: file, cwd: process.cwd(), isStreaming: false, isCompacting: false }
  ctl.capabilityOpts = { runnerGeneration: 1 }
  ctl.messages = [{ id: 'history:0', role: 'user', text: '旧内容', createdAt: 0 }]
  ctl.refreshTodos = async () => {}
  ctl.maybeGenerateTitle = async () => {}
  ctl.reclaimSavedQueue = async () => {}
  ctl.pushQuestionLog = () => {}
  ctl.pushApprovalLog = () => {}
  const rpc = {
    running: true,
    close: async () => {},
    command: async (type, payload) => commands?.[type] ? commands[type](payload) : { success: true, data: stateData() }
  }
  ctl.rpc = rpc
  return { ctl, pushed, rpc }
}
const channels = (pushed, ch) => pushed.filter((event) => event.ch === ch)

console.log('--- hydrate：get_state 在途时代次变化 ---')
{
  const gate = deferred()
  const { ctl, pushed } = controller({ commands: { get_state: async () => { await gate.promise; return { success: true, data: stateData({ sessionName: '新名字' }) } } } })
  ctl.readHistoryOf = async () => { throw new Error('不应读取历史') }
  const pending = ctl.hydrate()
  ctl.capabilityOpts.runnerGeneration = 2
  gate.release()
  const result = await pending
  check(result.ok === false && result.changed === true, '代次变化后 hydrate 以被取代结束')
  check(ctl.state.sessionName === undefined && channels(pushed, 'state').length === 0, '旧响应不写状态、不推 state')
  check(ctl.messages[0]?.text === '旧内容' && channels(pushed, 'sync').length + channels(pushed, 'sync-delta').length === 0, '旧响应不改消息、不推同步')
}

console.log('--- hydrate：get_state 在途时 rpc 被替换 ---')
{
  const gate = deferred()
  const { ctl, pushed } = controller({ commands: { get_state: async () => { await gate.promise; return { success: true, data: stateData({ sessionName: '旧 rpc' }) } } } })
  const pending = ctl.hydrate({ sessionId: 's', sessionFile: file })
  ctl.rpc = { running: true, command: async () => ({ success: true, data: stateData() }) }
  gate.release()
  const result = await pending
  check(result.ok === false && ctl.state.sessionName === undefined && channels(pushed, 'state').length === 0, 'rpc 已替换：旧响应被丢弃')
}

console.log('--- hydrate：get_messages 延迟返回后代次变化 ---')
{
  const gate = deferred()
  const { ctl, pushed } = controller({
    commands: {
      get_messages: async () => { await gate.promise; return { success: true, data: { messages: [{ role: 'user', content: '旧 rpc 的消息', timestamp: 1 }] } } }
    }
  })
  ctl.readHistoryOf = async () => null
  const pending = ctl.hydrate()
  await new Promise((resolve) => setImmediate(resolve))
  ctl.capabilityOpts.runnerGeneration = 2
  gate.release()
  const result = await pending
  check(result.ok === false && result.changed === true, '消息读取返回时代次已变：被取代')
  check(ctl.messages[0]?.text === '旧内容', '旧消息不写入当前运行实例')
  check(channels(pushed, 'sync').length + channels(pushed, 'sync-delta').length === 0 && channels(pushed, 'stats').length === 0, '不推同步也不推统计')
}

console.log('--- hydrate：读历史后会话已切走 ---')
{
  const gate = deferred()
  const { ctl, pushed } = controller()
  ctl.readHistoryOf = async () => {
    await gate.promise
    return { messages: [{ id: 'history:1', role: 'user', text: 'a 的历史', createdAt: 1 }], total: 1, truncated: 0, bytes: 1 }
  }
  const pending = ctl.hydrate()
  await new Promise((resolve) => setImmediate(resolve))
  ctl.state = { ...ctl.state, sessionId: 'other', sessionFile: join(root, 'other.jsonl') }
  gate.release()
  const result = await pending
  check(result.ok === false && ctl.messages[0]?.text === '旧内容', '没有 expected 时会话被切走同样不回填')
  check(channels(pushed, 'sync').length + channels(pushed, 'sync-delta').length === 0, '不推旧会话同步')
}

console.log('--- hydrate：统计在途时代次变化 ---')
{
  const gate = deferred()
  const { ctl, pushed } = controller({
    commands: {
      get_session_stats: async () => { await gate.promise; return { success: true, data: { tokens: { input: 1, output: 1, total: 2 }, cost: 0 } } }
    }
  })
  ctl.readHistoryOf = async () => ({ messages: [{ id: 'history:1', role: 'user', text: '新历史', createdAt: 1 }], total: 1, truncated: 0, bytes: 1 })
  const pending = ctl.hydrate()
  await new Promise((resolve) => setTimeout(resolve, 20))
  ctl.capabilityOpts.runnerGeneration = 2
  gate.release()
  await pending
  check(channels(pushed, 'stats').length === 0, '统计返回时代次已变：不推 stats')
}

console.log('--- hydrate：归属不变时照常提交 ---')
{
  const { ctl, pushed } = controller()
  ctl.readHistoryOf = async () => ({ messages: [{ id: 'history:1', role: 'user', text: '新历史', createdAt: 1 }], total: 1, truncated: 0, bytes: 1 })
  const result = await ctl.hydrate({ sessionId: 's', sessionFile: file })
  check(result.ok === true && ctl.messages[0]?.text === '新历史', '归属不变：一次性提交新历史')
  check(channels(pushed, 'sync').length + channels(pushed, 'sync-delta').length > 0, '归属不变：推送同步')
}

console.log('--- refreshState：返回时代次或 rpc 变化 ---')
{
  const gate = deferred()
  const { ctl, pushed } = controller({ commands: { get_state: async () => { await gate.promise; return { success: true, data: stateData({ sessionName: '旧代次' }) } } } })
  const pending = ctl.refreshState()
  ctl.capabilityOpts.runnerGeneration = 2
  gate.release()
  await pending
  check(ctl.state.sessionName === undefined && channels(pushed, 'state').length === 0, 'refreshState 代次变化后不写状态不推送')
}
{
  const gate = deferred()
  const { ctl, pushed } = controller({ commands: { get_state: async () => { await gate.promise; return { success: true, data: stateData({ sessionName: '旧 rpc' }) } } } })
  const pending = ctl.refreshState()
  ctl.rpc = { running: true, command: async () => ({ success: true, data: stateData() }) }
  gate.release()
  await pending
  check(ctl.state.sessionName === undefined && channels(pushed, 'state').length === 0, 'refreshState rpc 替换后不写状态不推送')
}

console.log('--- refreshStats：同会话替换运行实例 ---')
{
  const gate = deferred()
  const { ctl, pushed } = controller({
    commands: { get_session_stats: async () => { await gate.promise; return { success: true, data: { tokens: { input: 1, output: 1, total: 2 }, cost: 0 } } } }
  })
  const pending = ctl.refreshStats()
  ctl.rpc = { running: true, command: async () => ({ success: true, data: {} }) }
  gate.release()
  check(await pending === null && channels(pushed, 'stats').length === 0, '旧进程的统计不覆盖新运行实例')
}

console.log('--- refreshStats：使用内核已聚合的开销，无需读会话条目 ---')
{
  const overheadUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const { ctl, pushed } = controller({
    commands: { get_session_stats: async () => ({ success: true, data: { tokens: { input: 1, output: 1, total: 2 }, cost: 0, overheadUsage } }) }
  })
  let reads = 0
  ctl.sessionEntriesLite = async () => { reads++; return [] }
  const stats = await ctl.refreshStats()
  check(stats?.overheadUsage === overheadUsage && reads === 0 && channels(pushed, 'stats').length === 1, '原生开销为零也不再扫描历史')
}

console.log('--- refreshStateWithThinkingLevels：多段等待后核对归属 ---')
{
  const gate = deferred()
  let calls = 0
  const { ctl, pushed } = controller({
    commands: {
      get_state: async () => { calls += 1; if (calls === 2) await gate.promise; return { success: true, data: stateData({ sessionName: `第 ${calls} 次` }) } },
      get_available_thinking_levels: async () => ({ success: true, data: { levels: ['off'] } })
    }
  })
  const pending = ctl.refreshStateWithThinkingLevels()
  await new Promise((resolve) => setTimeout(resolve, 20))
  ctl.capabilityOpts.runnerGeneration = 2
  gate.release()
  await pending
  check(ctl.state.sessionName === undefined && channels(pushed, 'state').length === 0, '第二次 get_state 返回时代次已变：不写不推')
}
{
  const { ctl, pushed } = controller({
    commands: {
      get_state: async () => ({ success: true, data: stateData({ sessionName: '正常' }) }),
      get_available_thinking_levels: async () => ({ success: true, data: { levels: ['off'] } })
    }
  })
  await ctl.refreshStateWithThinkingLevels()
  check(ctl.state.sessionName === '正常' && channels(pushed, 'state').length === 1, '归属不变：正常写状态')
}

console.log('--- 思考档位：瞬时失败、明确空列表和迟到回执 ---')
{
  const model = { provider: 'fixture', id: 'astra', reasoning: true }
  const gate = deferred()
  let response = { success: false }
  const { ctl, pushed } = controller({ commands: {
    get_state: async () => ({ success: true, data: stateData({ model }) }),
    get_available_thinking_levels: async () => { await gate.promise; return response }
  } })
  ctl.setStateFrom(stateData({ model, thinkingLevel: 'high', availableThinkingLevels: ['off', 'high'] }))
  gate.release()
  check((await ctl.listThinkingLevels()).join(',') === 'off,high' && ctl.state.thinkingLevelsStatus === 'known' && ctl.state.thinkingLevel === 'high', '查询暂时失败不清除同模型已确认的可选档和选中值')
  ctl.setStateFrom(stateData({ model, thinkingLevel: 'high', availableThinkingLevels: undefined }))
  check(ctl.state.availableThinkingLevels.join(',') === 'off,high', '字段暂缺时沿用同模型的已知档位')
  response = { success: true, data: { levels: [] } }
  await ctl.listThinkingLevels()
  check(ctl.state.thinkingLevelsStatus === 'unsupported' && !ctl.state.availableThinkingLevels.length, '明确空列表仍替换旧档位')
  response = { success: true, data: { levels: ['old'] } }
  const pending = ctl.listThinkingLevels()
  ctl.capabilityOpts.runnerGeneration++
  const before = pushed.length
  await pending
  check(pushed.length === before && !ctl.state.availableThinkingLevels.length, '旧运行实例的回执不能覆盖当前档位')
}

console.log('--- 同一组 pi 信号：桌面、远程投影与后台结算一致 ---')
{
  const host = await createRunsHost({ root: join(root, 'outcomes'), push: () => {} })
  const { ctl, pushed } = controller({ observeRun: host.observerFor({ runnerId: 'r1', generation: 1 }) })
  ctl.refreshState = ctl.refreshStats = ctl.attachLiveEntryIds = async () => {}
  const emit = (type, payload = {}) => ctl.handleEvent({ type, ...payload })
  for (const [terminal, aborted, outcome, phase] of [
    ['completed', false, 'completed', 'done'],
    ['completed', true, 'failed', 'failed'],
    ['stopped', false, 'stopped', 'stopped'],
    ['stopped', true, 'stopped', 'stopped'],
    ['failed', false, 'failed', 'failed']
  ]) {
    emit('agent_start')
    const taskId = ctl.state.taskId
    const deadline = Date.now() + 5000
    const current = () => host.snapshot().runs.find(r => r.taskId === taskId)
    while (!current() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    if (outcome === 'completed') {
      emit('agent_end', { willRetry: true })
      emit('auto_retry_start', { attempt: 1, maxAttempts: 2 })
      emit('agent_start')
      emit('compaction_start')
      emit('compaction_end')
      host.observeApproval({ id: 'pending', sessionId: 's', title: 'confirm', kind: 'danger' })
      ctl.cancelApprovals = () => host.resolveApproval('pending')
    }
    ctl.turn.terminal = terminal
    emit('agent_end', { willRetry: false })
    emit('agent_settled', { aborted })
    emit('agent_settled', { aborted })
    const events = channels(pushed, 'turn-settled').filter(m => m.payload.taskId === taskId)
    const remote = remotePushPayload('turn-settled', events[0]?.payload)
    check(events.length === 1 && events[0].payload.outcome === outcome && remote.outcome === outcome &&
      remote.taskId === taskId && current()?.phase.kind === phase,
      `终态 ${terminal}, aborted=${aborted}：桌面和远程 ${outcome}，后台 ${phase}，只结算一次（实际 ${current()?.phase.kind}）`)
  }
  await host.dispose()
}

console.log('--- stop：经运行观察器补发 host 终态 ---')
{
  const signals = []
  const { ctl } = controller({ observeRun: (ctx, signal) => signals.push({ ctx, signal }) })
  ctl.agentRunning = false
  await ctl.stop()
  const stopped = signals.filter((item) => item.signal.type === 'stopped')
  check(stopped.length === 1 && stopped[0].signal.by === 'host' && stopped[0].ctx.sessionId === 's', 'stop 在 rpc 置空前发一次 {stopped, host}')
}
{
  const runRoot = join(root, 'runs')
  const host = await createRunsHost({ root: runRoot, push: () => {}, newRunId: () => 'run-owner-1' })
  const { ctl } = controller({ observeRun: host.observerFor({ generation: 1 }) })
  ctl.agentRunning = false
  const observe = host.observerFor({ generation: 1 })
  observe({ sessionId: 's' }, { type: 'agent-start' })
  const started = Date.now()
  while (host.snapshot().runs.length === 0 && Date.now() - started < 5000) await new Promise((resolve) => setTimeout(resolve, 10))
  check(host.snapshot().runs.some((run) => run.phase.kind === 'running'), '前置：登记了一条运行中的 run')
  await ctl.stop()
  const runs = host.snapshot().runs
  check(runs.length === 1 && runs.every((run) => ['done', 'stopped', 'failed'].includes(run.phase.kind)), 'stop 后 RunRegistry 没有非终态条目')
  await host.dispose()
}

await rm(root, { recursive: true, force: true })
console.log(`\n异步归属与停止终态：${checks()} 项通过`)
