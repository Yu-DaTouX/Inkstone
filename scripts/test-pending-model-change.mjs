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
const native = { sessionId: 'one', sessionName: 'Fixture', model: a, thinkingLevel: 'low', availableThinkingLevels: levels, isStreaming: true }
const runtimeConfigs = []
const calls = []
const events = []
const prompts = []
const agent = new AgentController({ cwd: root, push: (event) => events.push(event) })
agent.agentRunning = true
agent.refreshStats = async () => {}
agent.rpc = { command: async (type, payload) => {
  calls.push(type)
  if (type === 'set_model') {
    if (payload.modelId === 'missing') return { success: false, error: 'switch failed' }
    native.model = payload.modelId === 'a' ? a : b
  }
  if (type === 'set_thinking_level') native.thinkingLevel = payload.level
  if (type === 'set_runtime_config') runtimeConfigs.push(payload)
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
    : {}
  return { success: true, data }
} }
agent.setStateFrom(native)
let checks = 0
const check = (name, condition) => { assert.ok(condition, name); checks++; console.log('PASS', name) }
await agent.setThinking('medium')
check('运行中改档立即交给 pi（下一次请求起生效）', native.thinkingLevel === 'medium' && agent.getState().thinkingLevel === 'medium')
check('运行中改档提示保留原档位', agent.getState().pendingModelChange?.previousThinkingLevel === 'low')
await agent.setModel('fixture', 'b')
check('运行中改模型立即交给 pi', native.model.id === 'b' && agent.getState().model?.id === 'b')
check('再改模型时提示保留最初的模型与档位', agent.getState().pendingModelChange?.previousModel?.id === 'a' && agent.getState().pendingModelChange.previousThinkingLevel === 'low')
await agent.refreshState()
check('原生刷新不清除提示', !!agent.getState().pendingModelChange && agent.getState().model?.id === 'b')
await agent.setModel('fixture', 'a')
check('还原模型仍保留尚未还原的档位提示', !!agent.getState().pendingModelChange)
await agent.setThinking('low')
check('模型和档位均还原后取消提示', !agent.getState().pendingModelChange && native.model.id === 'a' && native.thinkingLevel === 'low')
const failure = await agent.setModel('fixture', 'missing')
check('失败选择不制造提示也不改 pi', !failure.ok && !agent.getState().pendingModelChange && native.model.id === 'a')
await agent.setThinking('high')
check('工具执行间隙改档立即生效', native.thinkingLevel === 'high' && !!agent.getState().pendingModelChange)
agent.handleEvent({ type: 'turn_start' })
check('下一次模型请求开始即清除提示', !agent.getState().pendingModelChange)
await agent.setModel('fixture', 'b')
agent.handleEvent({ type: 'agent_end', willRetry: true })
check('运行结束将重试时保留提示（重试请求用新模型）', !!agent.getState().pendingModelChange)
agent.handleEvent({ type: 'agent_end', willRetry: false })
check('运行结束后清除提示', !agent.getState().pendingModelChange && native.model.id === 'b')
check('不再经 set_runtime_config 交待切换目标给 pi', !runtimeConfigs.some((payload) => 'pendingModelSwitch' in (payload ?? {})))
agent.agentRunning = false
native.isStreaming = false
await agent.refreshState()
await agent.setThinking('medium')
check('空闲时切换直接生效，不显示提示', native.thinkingLevel === 'medium' && !agent.getState().pendingModelChange)
const idleCycle = await agent.cycleModel()
check('空闲时快捷键切模型直接生效', idleCycle.ok && native.model.id === 'a' && !agent.getState().pendingModelChange)
agent.bash = { msgId: 'bash-1', reqId: 'bash-1', output: '' }
await agent.setThinking('high')
check('只有 ! 命令在跑时切换直接生效且不显示提示', native.thinkingLevel === 'high' && !agent.getState().pendingModelChange)
agent.bash = null
await agent.setThinking('medium')
calls.length = 0
const sent = await agent.send('hello')
check('空闲发送不再补切模型或档位', sent.ok && prompts.length === 1 && !calls.includes('set_model') && !calls.includes('set_thinking_level'))
agent.agentRunning = true
const cycled = await agent.cycleModel()
check('运行中快捷键切模型立即交给 pi', cycled.ok && cycled.to === 'Model B' && native.model.id === 'b' && agent.getState().model?.id === 'b' && agent.getState().pendingModelChange?.previousModel?.id === 'a')
const thought = await agent.cycleThinking()
check('运行中快捷键切思考档立即交给 pi', thought.ok && thought.to === 'high' && native.thinkingLevel === 'high' && agent.getState().pendingModelChange?.previousThinkingLevel === 'medium')
const cycledBack = await agent.cycleModelBack()
check('运行中快捷键可继续循环', cycledBack.ok && cycledBack.to === 'Model A' && native.model.id === 'a')
native.sessionId = 'two'
agent.setStateFrom(native)
check('提示不泄漏到另一会话', !agent.getState().pendingModelChange)
await agent.setThinking('low')
check('另一会话运行中切换同样立即生效', native.thinkingLevel === 'low' && !!agent.getState().pendingModelChange)
agent.resetSessionScope()
check('重置会话作用域清除提示', !agent.getState().pendingModelChange)
check('状态事件携带提示供后台会话同步', events.some(event => event.ch === 'state' && event.payload.pendingModelChange))
await rm(root, { recursive: true, force: true })
console.log(`pending-model-change: ${checks} checks passed`)
