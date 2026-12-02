import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

await mkdir('.tmp/pending-model-change', { recursive: true })
const root = await mkdtemp(resolve('.tmp/pending-model-change/run-'))
process.env.YAN_DATA_DIR = join(root, 'data')
process.env.YAN_PI_DIR = join(root, 'pi')
const outfile = join(root, 'fixture.mjs')
await build({
  stdin: { contents: "export { AgentController } from './src/main/agent.ts'", resolveDir: process.cwd(), loader: 'ts' },
  outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
  external: ['@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/*'],
  plugins: [{ name: 'electron-fixture', setup(builder) {
    builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }))
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ loader: 'js', contents: `
      export const app = { getPath: () => process.env.YAN_DATA_DIR, getLocale: () => 'zh-CN' }
      export class BrowserWindow {}
      export const session = { fromPartition: () => ({}) }
      export const net = { fetch: globalThis.fetch }
      export const shell = { openExternal: async () => {} }
      export const safeStorage = { isEncryptionAvailable: () => false }
    ` }))
  } }]
})
const { AgentController } = await import(pathToFileURL(outfile).href)
const a = { provider: 'fixture', id: 'a', name: 'Model A', reasoning: true, contextWindow: 100000 }
const b = { ...a, id: 'b', name: 'Model B' }
const levels = ['off', 'minimal', 'low', 'medium', 'high']
const native = { sessionId: 'one', model: a, thinkingLevel: 'low', availableThinkingLevels: levels, isStreaming: true }
let runtimePending = null
const events = []
let failModelSwitch = false
const prompts = []
const agent = new AgentController({ cwd: root, push: (event) => events.push(event) })
agent.agentRunning = true
agent.refreshStats = async () => {}
agent.rpc = { command: async (type, payload) => {
  if (type === 'set_model') {
    if (failModelSwitch || payload.modelId === 'missing') return { success: false, error: 'switch failed' }
    native.model = payload.modelId === 'a' ? a : b
  }
  if (type === 'set_thinking_level') native.thinkingLevel = payload.level
  if (type === 'set_runtime_config' && 'pendingModelSwitch' in (payload ?? {})) {
    runtimePending = payload.pendingModelSwitch
  }
  if (type === 'cycle_model') {
    native.model = native.model.id === 'a' ? b : a
    return { success: true, data: { model: native.model, thinkingLevel: native.thinkingLevel } }
  }
  if (type === 'cycle_thinking_level') {
    native.thinkingLevel = levels[(levels.indexOf(native.thinkingLevel) + 1) % levels.length]
    return { success: true, data: { level: native.thinkingLevel } }
  }
  if (type === 'prompt') prompts.push(payload)
  const data = type === 'get_state' ? { ...native }
    : type === 'get_available_thinking_levels' ? { levels }
    : type === 'get_available_models' ? { models: [a, b] }
    : type === 'set_runtime_config' ? { pendingModelSwitch: runtimePending }
    : {}
  return { success: true, data }
} }
agent.setStateFrom(native)
let checks = 0
const check = (name, condition) => { assert.ok(condition, name); checks++; console.log('PASS', name) }
await agent.setThinking('medium')
check('运行中改档保留原档位', agent.getState().pendingModelChange?.previousThinkingLevel === 'low')
check('运行中改档不立即改 pi', native.thinkingLevel === 'low' && agent.getState().thinkingLevel === 'medium')
await agent.setModel('fixture', 'b')
check('再改模型时保留最初请求的模型与档位', agent.getState().pendingModelChange?.previousModel?.id === 'a' && agent.getState().pendingModelChange.previousThinkingLevel === 'low')
check('运行中改模型不立即改 pi', native.model.id === 'a' && agent.getState().model?.id === 'b')
check('待切换目标通过原生 set_runtime_config RPC 传给 pi', runtimePending?.model?.provider === 'fixture' && runtimePending?.model?.modelId === 'b' && runtimePending?.thinkingLevel === 'medium')
await agent.refreshState()
check('原生刷新不清除待切换提示', !!agent.getState().pendingModelChange && agent.getState().model?.id === 'b')
agent.handleEvent({ type: 'turn_start' })
check('同一用户回合的下一次模型调用不清除提示', !!agent.getState().pendingModelChange)
await agent.setModel('fixture', 'a')
check('还原模型仍保留尚未还原的档位切换', !!agent.getState().pendingModelChange)
await agent.setThinking('low')
check('模型和档位均还原后取消提示并清空原生待切换', !agent.getState().pendingModelChange && runtimePending === null)
const failure = await agent.setModel('fixture', 'missing')
check('失败选择不制造待切换项', !failure.ok && !agent.getState().pendingModelChange)
await agent.setThinking('high')
agent.handleEvent({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'steer' }] } })
check('未收到 pending_model_switch_applied 事件前保留提示', !!agent.getState().pendingModelChange)
native.thinkingLevel = 'high'
runtimePending = null
agent.handleEvent({ type: 'pending_model_switch_applied', target: { thinkingLevel: 'high' }, applied: true })
await new Promise((resolve) => setTimeout(resolve, 20))
check('收到原生 pending_model_switch_applied 后清除提示并同步状态', !agent.getState().pendingModelChange && agent.getState().thinkingLevel === 'high')
await agent.setThinking('medium')
agent.handleEvent({ type: 'agent_end', willRetry: true })
check('运行结束将重试时保留提示', !!agent.getState().pendingModelChange)
native.thinkingLevel = 'medium'
runtimePending = null
agent.handleEvent({ type: 'pending_model_switch_applied', target: { thinkingLevel: 'medium' }, applied: true })
await new Promise((resolve) => setTimeout(resolve, 20))
check('原生生效事件到达后底栏与 pi 一致', !agent.getState().pendingModelChange && agent.getState().thinkingLevel === 'medium')
await agent.setModel('fixture', 'b')
agent.agentRunning = false
native.isStreaming = false
await agent.refreshState()
check('未自动应用时保留到下一条消息前', !!agent.getState().pendingModelChange && native.model.id === 'a')
await agent.applyDeferredModelSwitch()
check('下一条消息发送前应用待切换项', native.model.id === 'b' && !agent.getState().pendingModelChange && runtimePending === null)
await agent.setThinking('medium')
check('空闲时切换直接生效，不显示等待', agent.getState().thinkingLevel === 'medium' && !agent.getState().pendingModelChange)
const idleCycle = await agent.cycleModel()
check('空闲时快捷键切模型直接生效', idleCycle.ok && native.model.id === 'a' && !agent.getState().pendingModelChange)
await agent.cycleModelBack()
agent.agentRunning = true
const cycled = await agent.cycleModel()
check('运行中快捷键切模型延后生效', cycled.ok && cycled.to === 'Model A' && native.model.id === 'b' && agent.getState().model?.id === 'a' && agent.getState().pendingModelChange?.previousModel?.id === 'b')
check('快捷键延后的模型同步给原生 RPC', runtimePending?.model?.modelId === 'a')
const thought = await agent.cycleThinking()
check('运行中快捷键切思考档延后生效', thought.ok && thought.to === 'high' && native.thinkingLevel === 'medium' && agent.getState().thinkingLevel === 'high')
check('快捷键延后的档位与模型一起同步给原生 RPC', runtimePending?.model?.modelId === 'a' && runtimePending?.thinkingLevel === 'high')
const cycledBack = await agent.cycleModelBack()
check('快捷键从待生效目标继续循环', cycledBack.ok && cycledBack.to === 'Model B' && native.model.id === 'b' && agent.getState().model?.id === 'b' && !runtimePending?.model)
for (let i = 0; i < 4; i += 1) await agent.cycleThinking()
check('快捷键循环回原档位后取消待切换', native.thinkingLevel === 'medium' && agent.getState().thinkingLevel === 'medium' && !agent.getState().pendingModelChange && runtimePending === null)
agent.agentRunning = false
agent.agentRunning = true
await agent.setModel('fixture', 'a')
agent.agentRunning = false
native.isStreaming = false
await agent.refreshState()
check('发送前仍有待切换项', !!agent.getState().pendingModelChange)
agent.applyDeferredModelSwitch = async () => ({ ok: false, error: 'switch failed' })
const failedSend = await agent.send('hello')
check('待切换应用失败时不发 prompt、返回失败并保留草稿', !failedSend.ok && /草稿已保留/.test(failedSend.error ?? '') && prompts.length === 0)
check('待切换应用失败后提示仍保留，下一次发送会再试', !!agent.getState().pendingModelChange)
agent.agentRunning = true
await agent.setModel('fixture', 'a')
native.sessionId = 'two'
agent.setStateFrom(native)
check('待切换项不泄漏到另一会话', !agent.getState().pendingModelChange)
await agent.setThinking('high')
agent.resetSessionScope()
check('重置会话作用域清除待切换项', !agent.getState().pendingModelChange)
check('状态事件携带待切换项供后台会话同步', events.some(event => event.ch === 'state' && event.payload.pendingModelChange))
await rm(root, { recursive: true, force: true })
console.log(`pending-model-change: ${checks} checks passed`)
