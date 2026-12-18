import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const outfile = resolve('out/test/headless-run.mjs')
await build({ entryPoints: ['src/main/headless-run.ts'], outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent' })
const headless = await import(pathToFileURL(outfile))
const { headlessSpecPath, parseHeadlessSpec, lastAssistantText, eventLine, runHeadless, HEADLESS_EXIT_CODES, HEADLESS_DEFAULT_TIMEOUT_MS } = headless

const abs = (path) => resolve(path)
const specFile = abs('/bench/task/spec.json')

assert.equal(headlessSpecPath(['electron', '.', '--yan-run=/bench/task/spec.json']), specFile, '读出任务文件参数')
assert.equal(headlessSpecPath(['electron', '.', '--yan-run=']), undefined, '空参数不进入无头模式')
assert.equal(headlessSpecPath(['electron', '.']), undefined)

const spec = parseHeadlessSpec({ prompt: 'fix it', cwd: abs('/app'), model: 'openrouter/anthropic/claude-x', thinking: 'high' }, specFile)
assert.deepEqual(spec.model, { provider: 'openrouter', id: 'anthropic/claude-x' }, '模型只按第一个斜杠拆分')
assert.equal(spec.timeoutMs, HEADLESS_DEFAULT_TIMEOUT_MS, '默认一小时超时')
assert.equal(spec.outDir, abs('/bench/task'), '默认结果写在任务文件旁边')
assert.equal(spec.permissionMode, undefined, '不指定就不改权限档')
assert.equal(parseHeadlessSpec({ prompt: 'x', cwd: abs('/app'), outDir: 'out', timeoutSec: 90 }, specFile).outDir, abs('/bench/task/out'))
assert.equal(parseHeadlessSpec({ prompt: 'x', cwd: abs('/app'), timeoutSec: 90 }, specFile).timeoutMs, 90_000)
assert.deepEqual(parseHeadlessSpec({ cwd: abs('/app'), model: { provider: 'p', id: 'm' } }, specFile, 'from file').model, { provider: 'p', id: 'm' })
assert.equal(parseHeadlessSpec({ cwd: abs('/app') }, specFile, 'from file').prompt, 'from file', 'promptFile 的内容作为任务')
assert.throws(() => parseHeadlessSpec({ prompt: 'x', cwd: 'relative' }, specFile), /absolute/)
assert.throws(() => parseHeadlessSpec({ cwd: abs('/app') }, specFile), /prompt/)
assert.throws(() => parseHeadlessSpec({ prompt: 'x', cwd: abs('/app'), model: 'noslash' }, specFile), /model/)
assert.throws(() => parseHeadlessSpec({ prompt: 'x', cwd: abs('/app'), permissionMode: 'yolo' }, specFile), /permissionMode/)
assert.throws(() => parseHeadlessSpec({ prompt: 'x', cwd: abs('/app'), timeoutSec: 0 }, specFile), /timeoutSec/)

const jsonl = [
  JSON.stringify({ type: 'session', id: 's' }),
  JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }),
  JSON.stringify({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'first' }] } }),
  JSON.stringify({ type: 'message', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'final ' }, { type: 'text', text: 'answer' }] } }),
  JSON.stringify({ type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', name: 'bash' }] } }),
  '{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"cut'
].join('\n')
assert.equal(lastAssistantText(jsonl), 'final answer', '取最后一条带文字的助手消息，跳过纯工具调用与写坏的行')
assert.equal(lastAssistantText(''), '')

assert.equal(eventLine({ ch: 'runners', payload: [] }, 1), null, '不记无关频道')
assert.equal(eventLine({ ch: 'log', payload: { text: 'x', level: 'info' } }, 1), null, '普通日志不记')
assert.match(eventLine({ ch: 'log', payload: { text: 'x', level: 'error' } }, 1), /"ch":"log"/)
const big = eventLine({ ch: 'tool', payload: { output: 'x'.repeat(300 * 1024) } }, 5)
assert.deepEqual(JSON.parse(big), { at: 5, ch: 'tool', truncated: true, bytes: JSON.parse(big).bytes }, '超长事件只记大小')

function harness(overrides = {}) {
  const listeners = new Set()
  const calls = []
  const events = []
  let written = null
  let running = false
  let clock = 1000
  const ports = {
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    prepare: async (next) => { calls.push(['prepare', next.cwd, next.permissionMode]) },
    newSession: async () => ({ ok: true, sessionId: 'S1' }),
    setModel: async (...args) => { calls.push(['model', ...args]); return { ok: true } },
    setThinking: async (...args) => { calls.push(['thinking', ...args]); return { ok: true } },
    send: async (...args) => { calls.push(['send', ...args]); return { ok: true } },
    status: (sessionId) => sessionId === 'S1' ? { id: 'r1', sessionId: 'S1', sessionFile: '/s.jsonl', running, waiting: false } : null,
    activeSubagents: () => 0,
    expireQuestion: (id) => id.startsWith('yan-question-'),
    abort: async (sessionId) => { calls.push(['abort', sessionId]) },
    readText: async () => jsonl,
    now: () => clock,
    ...overrides
  }
  const output = { event: (line) => events.push(JSON.parse(line)), result: async (result) => { written = result } }
  return {
    ports, output, calls, events,
    emit: (msg) => { for (const listener of [...listeners]) listener(msg) },
    setRunning: (value) => { running = value },
    tick: (ms) => { clock += ms },
    written: () => written,
    listeners
  }
}

const timing = { settleGraceMs: 5, pollMs: 5, abortWaitMs: 50 }
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

{
  const h = harness()
  const done = runHeadless({ ...spec, permissionMode: 'all' }, h.ports, h.output, timing)
  await wait(5)
  assert.deepEqual(h.calls.map((call) => call[0]), ['prepare', 'model', 'thinking', 'send'], '先准备、设模型和思考档，再发送任务')
  assert.equal(h.calls[0][2], 'all', '显式指定时才应用权限档')
  h.setRunning(true)
  h.emit({ ch: 'ui-request', payload: { id: 'yan-question-1', method: 'select' } })
  h.emit({ ch: 'approval', payload: { id: 'a1' } })
  h.emit({ ch: 'stats', payload: { tokens: 42, contextSources: { huge: true } } })
  h.emit({ ch: 'turn-settled', payload: { sessionId: 'OTHER', outcome: 'failed' } })
  h.emit({ ch: 'turn-settled', payload: { sessionId: 'S1', outcome: 'completed' } })
  await wait(20)
  assert.equal(h.written(), null, '回合结束但仍在运行（续跑或排队）时继续等')
  h.tick(3000)
  h.setRunning(false)
  const result = await done
  assert.equal(result.status, 'completed')
  assert.equal(result.outcome, 'completed', '别的会话的结束信号不算数')
  assert.equal(result.finalText, 'final answer')
  assert.equal(result.sessionFile, '/s.jsonl')
  assert.equal(result.questionsExpired, 1, '无人应答的提问立即按超时处理')
  assert.equal(result.approvalsSeen, 1)
  assert.deepEqual(result.stats, { tokens: 42 }, '结果只留计数、token 与费用，不带上下文明细')
  assert.equal(result.model, 'openrouter/anthropic/claude-x')
  assert.equal(result.durationMs, 3000)
  assert.equal(h.written(), result, '结果写进输出')
  assert.equal(h.listeners.size, 0, '结束后退订')
  assert.ok(h.events.some((event) => event.ch === 'turn-settled'), '事件流里有回合结束')
  assert.equal(HEADLESS_EXIT_CODES[result.status], 0)
}

{
  const h = harness({ activeSubagents: () => active })
  let active = 1
  const done = runHeadless(spec, h.ports, h.output, timing)
  await wait(5)
  h.emit({ ch: 'turn-settled', payload: { sessionId: 'S1', outcome: 'completed' } })
  await wait(20)
  assert.equal(h.written(), null, '后台子代理没结束时不收尾')
  active = 0
  assert.equal((await done).status, 'completed')
}

{
  const h = harness({ newSession: async () => ({ ok: false, error: 'pi down' }) })
  const result = await runHeadless(spec, h.ports, h.output, timing)
  assert.equal(result.status, 'error')
  assert.deepEqual(result.errors, ['pi down'])
  assert.equal(HEADLESS_EXIT_CODES[result.status], 2)
}

{
  const h = harness({ setModel: async () => ({ ok: false, error: 'unknown model' }) })
  const result = await runHeadless(spec, h.ports, h.output, timing)
  assert.equal(result.status, 'error', '模型设不上就不发送')
  assert.ok(!h.calls.some((call) => call[0] === 'send'))
}

{
  const h = harness()
  const result = await runHeadless({ ...spec, model: undefined, thinking: undefined, timeoutMs: 20 }, h.ports, h.output, timing)
  assert.equal(result.status, 'timeout')
  assert.deepEqual(h.calls.at(-1), ['abort', 'S1'], '超时先中止本轮')
  assert.equal(HEADLESS_EXIT_CODES[result.status], 124)
}

{
  const h = harness()
  const done = runHeadless({ ...spec, model: undefined, thinking: undefined }, h.ports, h.output, timing)
  await wait(5)
  h.emit({ ch: 'agent-error', payload: { message: 'rate limited', text: '', source: 'stop-reason' } })
  h.emit({ ch: 'turn-settled', payload: { sessionId: 'S1', outcome: 'failed' } })
  const result = await done
  assert.equal(result.status, 'failed')
  assert.deepEqual(result.errors, ['rate limited'])
}

console.log('headless run ok')
