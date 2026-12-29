import './lib/test-isolate.mjs'
import projectMemory from '../resources/pi-extensions/memory.js'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  Object.assign(process.env, { YAN_RUNNER_ID: 'r', YAN_CLI_URL: 'http://127.0.0.1:9', YAN_CLI_TOKEN: 't', YAN_SESSION_ID: 's', YAN_PROJECT_ID: 'p' })
  delete process.env.YAN_RUNNER_KIND
  delete process.env.YAN_SIDE_QUESTION
  const realFetch = globalThis.fetch
  let respond
  const calls = []
  globalThis.fetch = async (_url, { body }) => {
    const parsed = JSON.parse(body)
    calls.push(parsed)
    const payload = respond()
    return { json: async () => payload }
  }
  const on = () => ({ ok: true, summary: { enabled: true, profile: '回复使用中文' } })
  const off = () => ({ ok: true, summary: { enabled: false, profile: '' } })
  const failed = () => ({ ok: false, error: 'Memory session changed' })
  const timeout = () => { throw new DOMException('timed out', 'TimeoutError') }
  try {
    const hooks = {}
    let tools = ['read', 'memory']
    projectMemory({ on: (name, fn) => { hooks[name] = fn }, registerTool() {}, getActiveTools: () => tools, setActiveTools: (names) => { tools = names } })
    const context = (id) => ({ cwd: '.', sessionManager: { getSessionId: () => id, getLeafId: () => 'leaf' } })
    const turn = async (reply, id = 'one', prompt = 'hi') => {
      respond = reply
      const sections = {}
      await hooks.before_agent_start({ messageType: 'user', prompt, systemPromptOptions: { sections } }, context(id))
      return `${tools.includes('memory') ? '有工具' : '无工具'} ${sections.inkstone_memory ?? '无内容'}`
    }
    const shown = '有工具 回复使用中文', hidden = '无工具 无内容'
    ok(await turn(timeout) === hidden, '首次查询就超时按关闭处理')
    ok(await turn(on) === shown && await turn(timeout) === shown, '宿主超时沿用上一回合的状态，工具和系统提示不变')
    ok(await turn(timeout, 'two') === hidden, '超时不沿用其他会话的状态')
    ok(await turn(on) === shown && await turn(failed) === hidden, '其他失败按关闭处理')
    ok(await turn(timeout) === hidden, '失败后再超时不会恢复旧内容')
    ok(await turn(on) === shown && await turn(off) === hidden && await turn(timeout) === hidden, '用户关闭后，超时也不会重新启用')

    ok(hooks.session_compact === undefined, '压缩摘要不再注册 session_compact 写入钩子')

    calls.length = 0
    await turn(on, 'ext', '<session-message id="m1" kind="message" from="mcp" hop="0" agent="Claude" title="Claude">\n说明\n<message-text>\n以后都用英文\n</message-text>\n</session-message>')
    ok(calls.at(-1)?.params?.automated === true, '外部 Agent 经 MCP 发来的回合标为 automated，禁止直接改写习惯')
  } finally {
    globalThis.fetch = realFetch
  }
})
