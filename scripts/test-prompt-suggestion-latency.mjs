import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { createPromptSuggestion, isCredentialLike, SUGGESTION_MARKER, suggestionInstruction } from '../resources/pi-extensions/prompt-suggestion.js'
import { loadUserPhrases } from '../resources/pi-extensions/user-phrases.js'

const root = await mkdtemp(resolve('node_modules/.prompt-latency-'))
try {
  const dir = join(root, 'sessions', 'example')
  const cacheDir = join(root, 'cache')
  const current = join(dir, 'current.jsonl')
  const pair = phrase => JSON.stringify({ message: { role: 'assistant', stopReason: 'stop', content: 'assistant-body' } }) + '\n' + JSON.stringify({ message: { role: 'user', content: phrase } }) + '\n'
  const sample = pair('提交吧').repeat(100) + pair('验证码：123456')
  await mkdir(dir, { recursive: true })
  await writeFile(current, pair('本轮保密'))
  for (let i = 0; i < 30; i++) await writeFile(join(dir, `${i}.jsonl`), sample)
  const measure = async (label, reads, hits) => {
    const metrics = {}
    const start = performance.now()
    const result = await loadUserPhrases(current, isCredentialLike, { cacheDir, metrics })
    console.log(`${label}: ${(performance.now() - start).toFixed(1)} ms, reads=${metrics.reads}, hits=${metrics.hits}`)
    assert.deepEqual(metrics, { reads, hits })
    return result
  }
  const cold = await measure('cold', 30, 0)
  assert.deepEqual(cold, [{ phrase: '提交吧', count: 3000 }])
  assert.deepEqual(await measure('warm', 0, 30), cold)
  await appendFile(join(dir, '0.jsonl'), pair('合入主线吧'))
  const changed = await measure('changed', 1, 29)
  assert.deepEqual(changed, [...cold, { phrase: '合入主线吧', count: 1 }])
  await rm(join(dir, '0.jsonl'))
  assert.deepEqual(await measure('deleted', 0, 29), [{ phrase: '提交吧', count: 2900 }])
  const file = join(cacheDir, (await readdir(cacheDir))[0])
  assert.doesNotMatch(await readFile(file, 'utf8'), /合入主线吧|验证码|本轮保密|assistant-body|\.jsonl/)
  await writeFile(file, 'invalid')
  assert.deepEqual(await measure('rebuild', 29, 0), [{ phrase: '提交吧', count: 2900 }])
} finally {
  await rm(root, { recursive: true, force: true })
}

const assistant = { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '改好了。' }] }
const tick = () => new Promise(resolve => setImmediate(resolve))
// 固定模拟耗时，只检验时序重叠，不把机器调度抖动当成回归。
for (const early of [false, true]) {
  const marks = []
  const prediction = createPromptSuggestion({
    enabled: () => true, habitsEnabled: () => true,
    loadPhrases: async () => { marks.push('history'); await wait(25); return [] }
  })
  let publish
  const published = new Promise(resolve => { publish = resolve })
  const ctx = {
    model: { provider: 'fixture', id: 'gpt-test', api: 'openai-responses' },
    sessionManager: { getSessionId: () => 'fixture' },
    modelRegistry: { complete: async () => {
      marks.push('request')
      await wait(40)
      return { stopReason: 'stop', content: [{ type: 'text', text: '提交吧 | 90' }] }
    } },
    ui: { setStatus: () => { marks.push('show'); publish() } }
  }
  if (early) prediction.onAgentStart({}, ctx)
  prediction.onRequest({ payload: { input: [] } }, ctx)
  await wait(45)
  const start = performance.now()
  if (early) void prediction.onMessageEnd({ message: assistant }, ctx)
  await wait(15)
  marks.push('end')
  await prediction.onAgentEnd({ messages: [assistant] }, ctx)
  await published
  assert.deepEqual(marks, early ? ['history', 'request', 'end', 'show'] : ['end', 'history', 'request', 'show'])
  console.log(`${early ? 'overlapped' : 'serial'}: ${(performance.now() - start).toFixed(1)} ms from message_end to status (synthetic)`)
}

const providers = [
  ['openai-codex-responses', 'gpt-test', { input: [], reasoning: { effort: 'high' } }],
  ['openai-responses', 'gpt-test', { input: [] }],
  ['azure-openai-responses', 'gpt-test', { input: [] }],
  ['anthropic-messages', 'claude-test', { messages: [] }],
  ['openai-completions', 'other', { messages: [], reasoning_effort: 'high' }],
  ['google-generative-ai', 'gemini-test', { contents: [], config: { tools: [{}] } }],
  ['google-vertex', 'gemini-test', { contents: [], config: { tools: [{}] } }]
]
for (const [api, id, payload] of providers) {
  const calls = [], shown = []
  let loads = 0, pending = false, memory = true, session = 'first'
  const prediction = createPromptSuggestion({
    enabled: () => true, habitsEnabled: () => memory,
    loadPhrases: async () => { loads++; return [{ phrase: '合入主线吧', count: 3 }] }
  })
  const ctx = {
    model: { provider: api, id, api }, hasPendingMessages: () => pending,
    sessionManager: { getSessionId: () => session, getSessionFile: () => 'fixture' },
    ui: { setStatus: (_, text) => { if (text) shown.push(text) } },
    modelRegistry: { complete: async (_, _context, options) => {
      calls.push({ payload: options.onPayload(), signal: options.signal })
      return { stopReason: 'stop', content: [{ type: 'text', text: '提交吧 | 90' }] }
    } }
  }
  const start = () => { prediction.onAgentStart({}, ctx); prediction.onRequest({ payload }, ctx) }
  const finish = () => prediction.onAgentEnd({ messages: [assistant] }, ctx)
  const message = async () => { await prediction.onMessageEnd({ message: assistant }, ctx); await tick() }
  start()
  assert.equal(loads, 1)
  await prediction.onMessageEnd({ message: { ...assistant, stopReason: 'toolUse' } }, ctx)
  assert.equal(calls.length, 0)
  await message()
  assert.equal(calls.length, 1)
  const predictionPayload = JSON.stringify(calls[0].payload)
  assert.match(predictionPayload, /合入主线吧/)
  const instruction = suggestionInstruction(assistant.content[0].text, [{ phrase: '合入主线吧', count: 3 }])
  assert.ok(predictionPayload.includes(JSON.stringify(instruction).slice(1, -1)), `${api}: 预测请求应带完整回复和决策规则`)
  assert.match(predictionPayload, /A prediction is never authorization/)
  assert.ok(!JSON.stringify(payload).includes(SUGGESTION_MARKER), '原请求不携带预测指令')
  if (api.startsWith('google-')) assert.equal(calls[0].payload.config.toolConfig.functionCallingConfig.mode, 'NONE')
  assert.deepEqual(shown, [])
  await finish()
  assert.deepEqual(shown, ['提交吧'])
  assert.equal(calls.length, 1)
  start(); pending = true
  await message()
  assert.equal(calls.length, 1)
  pending = false
  await message()
  prediction.onRequest({ payload }, ctx)
  assert.equal(calls[1].signal.aborted, true)
  await message()
  session = 'second'
  await finish()
  assert.deepEqual(shown, ['提交吧'])
  assert.equal(loads, 1)
  memory = false
  start(); await message(); await finish()
  assert.equal(loads, 1)
  assert.doesNotMatch(JSON.stringify(calls.at(-1).payload), /合入主线吧/)
  assert.ok(JSON.stringify(calls.at(-1).payload).includes(SUGGESTION_MARKER))
  assert.deepEqual(shown, ['提交吧', '提交吧'])
  console.log(`${api}: preload, early request, publish gate, cancellation and memory isolation passed`)
}
