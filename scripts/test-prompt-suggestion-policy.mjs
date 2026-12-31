import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createPromptSuggestion } from '../resources/pi-extensions/prompt-suggestion.js'
import { predictionUsage, recordPredictionMetric } from '../resources/pi-extensions/prompt-suggestion-metrics.js'

const tick = () => new Promise(resolve => setImmediate(resolve))
const answer = { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '主回答不应写日志' }] }
const model = { provider: 'openai-codex', id: 'gpt-6.3-astra', api: 'openai-codex-responses', compat: { supportsMidConvoEffort: true } }
const failure = errorMessage => ({ stopReason: 'error', errorMessage })
const reply = text => ({ stopReason: 'stop', content: [{ type: 'text', text }], usage: { input: 10, cacheRead: 80, cacheWrite: 10, cacheWrite1h: 5, output: 6 } })
function harness() {
  const metrics = [], calls = [], shown = []
  const s = createPromptSuggestion({ enabled: () => true, onMetric: m => metrics.push(m) })
  let result
  const ctx = {
    model: { ...model },
    sessionManager: { getSessionId: () => 'private-session' },
    ui: { setStatus: (_, text) => { if (text) shown.push(text) } },
    modelRegistry: { complete: async (_model, _context, options) => {
      const body = options.onPayload()
      calls.push(body.input.findLast(item => item.type === 'configuration_update')?.reasoning.effort ?? body.reasoning.effort)
      return result
    } }
  }
  const start = async value => {
    result = value
    s.onAgentStart({}, ctx)
    s.onRequest({ payload: { input: [{ role: 'user', content: 'private-question' }], reasoning: { effort: 'high' } } }, ctx)
    await s.onMessageEnd({ message: answer }, ctx)
    await tick()
  }
  const end = async () => { await s.onAgentEnd({ messages: [answer] }, ctx); await tick() }
  const run = async value => { await start(value); await end() }
  return { ctx, s, metrics, calls, shown, start, end, run }
}

for (const message of ['unsupported tool type', 'invalid parameter: tools; reasoning.effort: low', 'unsupported tool type with reasoning.effort=low', 'reasoning.summary is not supported', 'HTTP 429: unsupported value: reasoning.effort', 'HTTP 503: invalid parameter: reasoning.effort']) {
  const h = harness()
  await h.run(failure(message))
  assert.equal(h.metrics[0].outcome, 'error', message)
  await h.run(reply('提交吧'))
  assert.deepEqual(h.calls, ['low', 'low'], message)
}
for (const message of ["Unsupported value: 'reasoning.effort'", "reasoning.effort 'low' is not supported", "Invalid value: 'configuration_update'"]) {
  const h = harness()
  await h.run(failure(message))
  assert.equal(h.metrics[0].outcome, 'effort_rejected', message)
  await h.run(reply('NONE'))
  h.ctx.model = { ...model, provider: 'another' }
  await h.run(reply('NONE'))
  h.ctx.model = { ...model, id: 'gpt-6.2-sol' }
  await h.run(reply('NONE'))
  h.ctx.model = { ...model, api: 'openai-responses' }
  await h.run(reply('NONE'))
  h.ctx.model = { ...model }
  await h.run(reply('NONE'))
  assert.deepEqual(h.calls, ['low', 'high', 'low', 'low', 'low', 'high'])
}
{
  const h = harness()
  for (let i = 0; i < 5; i++) await h.run(failure('offline'))
  assert.equal(h.metrics.at(-1).outcome, 'cooldown')
  assert.equal(h.metrics.at(-1).requestMs, null)
  h.ctx.model = { ...model, provider: 'another' }
  await h.run(reply('提交吧'))
  assert.equal(h.metrics.at(-1).outcome, 'published')
}
{
  const h = harness()
  let release
  await h.run(new Promise(resolve => { release = resolve }))
  await h.start(reply('新建议'))
  assert.deepEqual(h.shown, [])
  release(failure('Unsupported value: reasoning.effort'))
  await tick()
  await h.end()
  await h.run(reply('NONE'))
  assert.deepEqual(h.shown, ['新建议'])
  assert.deepEqual(h.calls, ['low', 'low', 'low'])
  assert.deepEqual(h.metrics.map(m => [m.turn, m.outcome]), [[1, 'cancelled'], [2, 'published'], [3, 'none']])
  assert.equal(h.s.state().lowerReasoningWorks, true)
}
{
  const h = harness()
  for (const text of ['NONE', 'NONE', '为什么命中率下降了？', '修复一下这个问题', '先看看预览', 'NONE']) {
    await h.run(reply(text))
  }
  assert.deepEqual(h.shown, ['为什么命中率下降了？', '修复一下这个问题', '先看看预览'])
  assert.deepEqual(h.metrics.map(m => m.outcome), ['none', 'none', 'published', 'published', 'published', 'none'])
  assert.equal(h.calls.length, 6, '不为弃答额外重试，也不因连续弃答跳过后续回合')
}
{
  const h = harness()
  await h.run(reply('提交吧'))
  await h.run(reply('谢谢'))
  await h.run(failure('private-error'))
  assert.deepEqual(h.metrics.map(m => m.outcome), ['published', 'filtered', 'error'])
  const metric = h.metrics[0]
  assert.equal(metric.usage.cacheHitRate, 0.8)
  assert.equal(predictionUsage({ input: 0, cacheRead: 0 }).cacheHitRate, null)
  assert.equal(predictionUsage({ input: 10 }).cacheHitRate, null)
  assert.equal(predictionUsage({ input: 10, cacheRead: 0 }).cacheHitRate, 0)
  assert.ok(metric.prepareMs >= 0 && metric.requestMs >= 0 && metric.totalMs >= metric.requestMs)
  const prior = process.env.YAN_DATA_DIR
  const dir = await mkdtemp(resolve(prior, '.suggestion-metrics-'))
  try {
    process.env.YAN_DATA_DIR = dir

    {
      const settings = join(dir, 'desktop.json')
      const { ctx, calls } = harness()
      const suggestion = createPromptSuggestion({ onMetric: () => {} })
      async function predict() {
        suggestion.onAgentStart({}, ctx)
        suggestion.onRequest({ payload: { input: [{ role: 'user', content: 'fixture' }], reasoning: { effort: 'high' } } }, ctx)
        await suggestion.onMessageEnd({ message: answer }, ctx)
        await tick()
      }
      await writeFile(settings, JSON.stringify({ promptSuggestions: false }))
      await predict()
      assert.equal(calls.length, 0)
      await writeFile(settings, '{"promptSuggestions":fal')
      await predict()
      assert.equal(calls.length, 0, '桌面设置截断时不应重新发起用户已关闭的预测')
    }
    const path = join(dir, 'cache', 'prompt-suggestion', 'metrics.jsonl')
    for (const m of h.metrics) await recordPredictionMetric(m)
    const raw = await readFile(path, 'utf8')
    assert.doesNotMatch(raw, /private-|提交吧|主回答|谢谢/)
    const log = raw.trim().split('\n').map(row => JSON.parse(row))
    assert.equal(log.length, 3)
    assert.equal(log[0].cacheHitRate, 0.8)
    assert.equal(log.at(-1).cacheHitRate, null)
    await writeFile(path, 'x'.repeat(512 * 1024))
    await recordPredictionMetric(metric)
    assert.equal((await stat(`${path}.1`)).size, 512 * 1024)
    assert.equal(JSON.parse(await readFile(path, 'utf8')).outcome, 'published')
  } finally {
    if (prior === undefined) delete process.env.YAN_DATA_DIR
    else process.env.YAN_DATA_DIR = prior
    await rm(dir, { recursive: true, force: true })
  }
}
console.log('预测降档隔离、冷却、回合归属、用量统计和日志轮转通过（离线）')
