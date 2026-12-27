import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mock } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { callHostTool } from '../resources/pi-extensions/host-tool-call.js'
import { createQuestionTool } from '../resources/pi-extensions/question.js'

const dir = await mkdtemp(resolve('node_modules/.inkstone-question-timeout-'))
try {
  const file = join(dir, 'question.mjs')
  await build({ stdin: { contents: `export * from './src/main/ui-requests'; export { CapabilityServer } from './src/main/capability-server'; export * from './src/shared/ui-timeout'; export * from './src/renderer/src/state/session-runtime'; export { consumeQuestionPush } from './src/renderer/src/state/push-consumers'`, resolveDir: process.cwd() }, outfile: file, bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent' })
  const { UiRequests, CapabilityServer, UI_TIMEOUT_HARD, reduceSessionRuntime, consumeQuestionPush } = await import(pathToFileURL(file).href)
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const events = [], pi = []
  const ui = new UiRequests({ push: (event) => events.push(event), respondToPi: (response) => pi.push(response) })
  const ask = () => {
    const result = ui.requestHostUi({ method: 'input', title: 'question', message: 'test', timeout: 100 }).catch((error) => error)
    return { id: events.at(-1).payload.id, result }
  }
  for (const action of ['answer', 'extend', 'start']) {
    const paused = new UiRequests({ push() {}, respondToPi: () => false })
    const result = paused.requestHostUi({ method: 'select', purpose: 'approval', message: 'approve?', options: ['Allow', 'Deny'], timeout: 100 }).catch(error => error)
    const id = paused.pendingUiRequests()[0].id
    if (action !== 'start') paused.startHostUiTimer(id)
    mock.timers.setTime(Date.now() + (action === 'start' ? UI_TIMEOUT_HARD : 100))
    const late = action === 'answer' ? await paused.respondUi({ id, confirmed: true })
      : action === 'extend' ? paused.extendHostUi(id) : paused.startHostUiTimer(id)
    assert.equal(late.ok, false, '定时器尚未执行也不能在审批过期后操作：' + action)
    assert.equal((await result).code, 'question_timeout')
    assert.equal(paused.pendingUiRequests().length, 0)
  }
  const first = ask(), second = ask()
  ui.startHostUiTimer(first.id)
  mock.timers.tick(100)
  assert.equal((await first.result).code, 'question_timeout')
  const expired = events.at(-1)
  assert.deepEqual(expired, { ch: 'ui-resolved', payload: { id: first.id, by: 'timeout' } })
  assert.deepEqual(ui.pendingUiRequests().map((q) => q.id), [second.id])
  assert.equal(ui.payloads.has(first.id), false)
  ui.respondUi({ id: first.id, value: 'late' })
  assert.equal(pi.length, 0)

  const pendingQuestions = events.filter((e) => e.ch === 'ui-request').map((e) => e.payload)
  let patch
  consumeQuestionPush(expired, { uiRequests: pendingQuestions }, { set: (value) => { patch = value } })
  assert.deepEqual(patch.uiRequests.map((q) => q.id), [second.id])
  const runtime = { sessionId: 'A', runId: 'rA', generation: 1 }
  let cache = {}
  for (const question of pendingQuestions) cache = reduceSessionRuntime(cache, runtime, { ch: 'ui-request', payload: question })
  cache = reduceSessionRuntime(cache, runtime, expired)
  cache = reduceSessionRuntime(cache, runtime, { ch: 'todos', payload: [] })
  assert.deepEqual(cache.A.uiRequests.map((q) => q.id), [second.id])

  mock.timers.tick(UI_TIMEOUT_HARD)
  assert.equal((await second.result).code, 'question_timeout')
  assert.equal(ui.pendingUiRequests().length, 0)
  assert.equal(events.filter((e) => e.ch === 'ui-resolved' && e.payload.id === first.id).length, 1)
  assert.equal(events.at(-1).payload.id, second.id)
  consumeQuestionPush(events.at(-1), patch, { set: (value) => { patch = value } })
  assert.equal(patch.uiRequests.length, 0)

  const third = ask()
  ui.startHostUiTimer(third.id)
  ui.extendHostUi(third.id, 1000)
  mock.timers.tick(100)
  assert.equal(ui.pending.has(third.id), true)
  ui.respondUi({ id: third.id, value: 'answer' })
  assert.deepEqual(await third.result, { id: third.id, value: 'answer' })
  mock.timers.tick(UI_TIMEOUT_HARD * 2)
  assert.equal(events.filter((e) => e.ch === 'ui-resolved' && e.payload.id === third.id).length, 1)
  assert.equal(events.at(-1).payload.by, 'desktop')
  const bus = new EventEmitter()
  const toolUi = new UiRequests({ push: (event) => bus.emit(event.ch, event.payload), respondToPi: () => false })
  const server = new CapabilityServer({
    opsDir: join(dir, 'ops'),
    toolBacked: { 'question.ask': 'Use the question tool' },
    handlers: { async run(_command, params, _ctx, signal) {
      const response = await toolUi.requestHostUi({ method: 'input', message: params.question, timeout: 100, signal })
      return { summary: {}, data: { question: params.question, answer: response.value, cancelled: response.cancelled } }
    } }
  })
  const fetch = globalThis.fetch
  try {
    const { url, token, toolToken } = await server.start({ sessionId: 's', projectId: 'p' })
    const env = { YAN_RUNNER_ID: 'test', YAN_CLI_URL: url, YAN_CLI_TOKEN: token, YAN_TOOL_TOKEN: toolToken, YAN_SESSION_ID: 's', YAN_PROJECT_ID: 'p' }
    const tool = createQuestionTool((args) => callHostTool({ ...args, env }))
    const transportDeadline = new AbortController()
    globalThis.fetch = (url, options) => fetch(url, { ...options, signal: transportDeadline.signal })

    const open = async (signal) => {
      const raised = once(bus, 'ui-request')
      const result = tool.execute('call', { question: 'Q?' }, signal)
      const [{ id }] = await Promise.race([raised, result.then((value) => assert.fail(value.content[0].text))])
      return { id, result }
    }
    const waiting = await open()
    toolUi.startHostUiTimer(waiting.id)
    transportDeadline.abort(new DOMException('Headers deadline exceeded', 'TimeoutError'))
    mock.timers.tick(100)
    const timeout = await waiting.result
    assert.equal(timeout.isError, undefined, timeout.content[0].text)
    assert.equal(timeout.details.timedOut, true)
    assert.match(timeout.content[0].text, /No answer before the question timed out/)

    const answered = await open()
    await toolUi.respondUi({ id: answered.id, value: 'yes' })
    assert.equal((await answered.result).content[0].text, 'Answer: yes')

    const controller = new AbortController()
    const cancelling = await open(controller.signal)
    const resolved = once(bus, 'ui-resolved')
    controller.abort()
    const cancelled = await cancelling.result
    assert.equal(cancelled.isError, undefined)
    assert.equal(cancelled.details.cancelled, true)
    assert.equal((await resolved)[0].id, cancelling.id)
    assert.equal(toolUi.pendingUiRequests().length, 0)
  } finally {
    globalThis.fetch = fetch
    server.stop()
  }
  console.log('question-timeout: card lifecycle and question-tool transport checks passed')
} finally {
  mock.timers.reset()
  await rm(dir, { recursive: true, force: true })
}
