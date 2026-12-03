import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { appendInstruction } from '../resources/pi-extensions/payload-instruction.js'
import { selectedPiRuntime } from './lib/pi-runtime-location.mjs'

{
  const payload = { model: 'gpt-6', input: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', name: 'read' }], prompt_cache_key: 'k' }
  const next = appendInstruction('openai-responses', payload, '写摘要', 9_000)
  assert.equal(next.input.length, 2)
  assert.equal(next.tool_choice, 'none')
  assert.equal(next.max_output_tokens, 9_000)
  assert.equal(next.prompt_cache_key, 'k')

  const codex = appendInstruction('openai-codex-responses', payload, '写摘要', 9_000)
  assert.equal('max_output_tokens' in codex, false)
  assert.equal(codex.tool_choice, 'none')

  const anthropic = appendInstruction('anthropic-messages', { messages: [{ role: 'user', content: 'hi' }, { role: 'system', content: 'effort' }], tools: [{}], thinking: { type: 'enabled', budget_tokens: 4_000 } }, '写摘要', 9_000)
  assert.deepEqual(anthropic.tool_choice, { type: 'none' })
  assert.equal(anthropic.max_tokens, 13_000)
  assert.equal(anthropic.messages[1].role, 'system')
  assert.equal(anthropic.messages[0].content.at(-1).text, '写摘要')

  const completions = appendInstruction('openai-completions', { messages: [{ role: 'user', content: 'hi' }], tools: [{}], max_completion_tokens: 100 }, '写摘要', 9_000)
  assert.equal(completions.max_completion_tokens, 9_000)
  assert.equal(completions.tool_choice, 'none')

  const gemini = appendInstruction('google-generative-ai', { model: 'gemini-4-neon', contents: [{ role: 'user', parts: [{ text: 'hi' }] }, { role: 'model', parts: [{ text: 'ok' }] }], config: { systemInstruction: 'sys', tools: [{ functionDeclarations: [{ name: 'read' }] }] } }, '写摘要', 9_000)
  assert.equal(gemini.contents.length, 3)
  assert.equal(gemini.config.maxOutputTokens, 9_000)
  assert.deepEqual(gemini.config.toolConfig, { functionCallingConfig: { mode: 'NONE' } })
  assert.equal(gemini.config.systemInstruction, 'sys')

  const vertex = appendInstruction('google-vertex', { model: 'gemini-4-neon', contents: [{ role: 'user', parts: [{ text: 'hi' }] }], config: {} }, '写摘要', 8_000)
  assert.equal(vertex.contents.length, 1)
  assert.equal(vertex.contents[0].parts.length, 2)

  assert.equal(appendInstruction('unknown-api', { contents: [] }, 'x', 1), null)
}

const requests = []
const server = createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = JSON.parse(raw)
    requests.push(body)
    const lastText = JSON.stringify(body.messages?.at(-1)?.content ?? '')
    const reply = lastText.includes('Stop here. Do not call any tool')
      ? '## Goal\n验证原生快速压缩\n\n## Progress\n### Done\n- [x] 完成记录'
      : '好的，已收到并记录。'
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const chunk1 = { id: 'chatcmpl_1', object: 'chat.completion.chunk', created: 0, model: 'model', choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }] }
    const chunk2 = { id: 'chatcmpl_1', object: 'chat.completion.chunk', created: 0, model: 'model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12_000, completion_tokens: 30, total_tokens: 12_030 } }
    res.write(`data: ${JSON.stringify(chunk1)}\n\n`)
    res.write(`data: ${JSON.stringify(chunk2)}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  })
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const { port } = server.address()

const root = mkdtempSync(join(tmpdir(), 'yan-native-fast-compact-'))
const piDir = join(root, 'pi')
const sessionsDir = join(root, 'sessions')
const cwd = join(root, 'cwd')
mkdirSync(piDir, { recursive: true })
mkdirSync(sessionsDir, { recursive: true })
mkdirSync(cwd, { recursive: true })
writeFileSync(join(piDir, 'models.json'), JSON.stringify({
  providers: {
    fixture: {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      api: 'openai-completions',
      apiKey: 'local',
      models: [{ id: 'model', name: 'model', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200_000, maxTokens: 16_000 }]
    }
  }
}))
writeFileSync(join(piDir, 'settings.json'), JSON.stringify({
  defaultProvider: 'fixture',
  defaultModel: 'model',
  defaultThinkingLevel: 'off',
  retry: { enabled: false },
  compaction: { enabled: true, keepRecentTokens: 1 },
  cacheWarming: 'off'
}))

const cli = join(selectedPiRuntime(resolve('resources/pi-runtime')), 'dist', 'bundle', 'cli.js')
const child = spawn(process.execPath, [cli, '--mode', 'rpc', '--no-extensions', '--no-skills', '--no-prompt-templates', '--session-dir', sessionsDir], {
  cwd,
  env: {
    ...process.env,
    HTTP_PROXY: '',
    HTTPS_PROXY: '',
    http_proxy: '',
    https_proxy: '',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
    ELECTRON_RUN_AS_NODE: '1',
    PI_CODING_AGENT_DIR: piDir,
    PI_OFFLINE: '1',
    PI_COMPACTION_STRATEGY: 'fast',
    PI_COMPACTION_MAX_TOKENS: '400000',
    PI_COMPACTION_WINDOW_RATIO: '0.9'
  },
  windowsHide: true
})

let buf = ''
let seq = 0
const pending = new Map()
const events = []
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buf += chunk
  let at
  while ((at = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, at).replace(/\r$/, '')
    buf = buf.slice(at + 1)
    if (!line.trim()) continue
    let frame
    try { frame = JSON.parse(line) } catch { continue }
    if (frame.type === 'response' && pending.has(frame.id)) {
      pending.get(frame.id)(frame)
      pending.delete(frame.id)
    } else events.push(frame)
  }
})
const send = (type, payload = {}) => new Promise((done, fail) => {
  const id = `cc-${++seq}`
  const timer = setTimeout(() => { pending.delete(id); fail(new Error(`${type} timed out`)) }, 30000)
  pending.set(id, (frame) => { clearTimeout(timer); done(frame) })
  child.stdin.write(`${JSON.stringify({ id, type, ...payload })}\n`)
})

try {
  const st = await send('get_state')
  assert.equal(st.success, true)

  for (const text of ['第一条：记住密钥 sk-1234567890abcdefghij 和目标。', `第二条：补充详情 ${'详情记录。'.repeat(200)}`]) {
    const before = events.length
    const r = await send('prompt', { message: text })
    assert.equal(r.success, true)
    const end = Date.now() + 30000
    while (!events.slice(before).some((e) => e.type === 'agent_end') && Date.now() < end) {
      await new Promise((done) => setTimeout(done, 20))
    }
  }

  const compactRes = await send('compact')
  assert.equal(compactRes.success, true, `native fast compact failed: ${compactRes.error}`)
  assert.equal(compactRes.data?.details?.path, 'prefix', '原生 fast 压缩命中 prefix 缓存快速路径')
  assert.ok(compactRes.data?.summary?.includes('<history-snapshot>'), '摘要包含历史快照指针')
  assert.ok(compactRes.data?.summary?.includes('<user-messages>'), '摘要包含用户原话块')
  assert.ok(compactRes.data?.summary?.includes('<user-language>'), '摘要包含用户语言块')

  const sessionFiles = readdirSync(sessionsDir, { recursive: true }).filter((f) => String(f).endsWith('.jsonl'))
  assert.ok(sessionFiles.length >= 1)
  const historyPath = `${join(sessionsDir, String(sessionFiles[0]))}.history.txt`
  assert.ok(existsSync(historyPath), '已写出 .history.txt 原文归档')
  const historyBody = readFileSync(historyPath, 'utf8')
  assert.ok(historyBody.includes('=== compaction 1 '), '原文归档带压缩序号头')
  assert.ok(historyBody.includes('sk-[REDACTED]') && !historyBody.includes('sk-1234567890abcdefghij'), '原文归档已脱敏密钥')
  assert.ok(requests.every((req) => req.tool_choice !== 'none'), '快速路径前缀请求不再改动 tool_choice')
} finally {
  child.kill()
  server.close()
  await new Promise((done) => setTimeout(done, 150))
  rmSync(root, { recursive: true, force: true })
}

console.log('context-compact 测试通过')
