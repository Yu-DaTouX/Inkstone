import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { WebSocketServer } from 'ws'
import { remoteHostElectronStub } from './lib/electron-test-fixtures.mjs'
import { importTestOutput } from './lib/test-bundle.mjs'

const { setUiLang, PiRemote, piRemoteConfig, PiRemoteDialog, UiRequests, ApprovalBroker, configureRemoteHost, piRemoteTarget } = await importTestOutput({
  stdin: { contents: `export * from './src/main/pi-remote'; export * from './src/main/pi-remote-dialog';
    export { setUiLang } from './src/shared/ui-lang'; export { UiRequests } from './src/main/ui-requests'; export { ApprovalBroker } from './src/main/approval-broker';
    export { configureRemoteHost, piRemoteTarget } from './src/main/remote-host'`, resolveDir: process.cwd(), loader: 'ts' },
  outfile: 'out/test/pi-remote.mjs', external: ['ws'], logLevel: 'silent', plugins: [remoteHostElectronStub()]
})
const sessionId = 'session-test', runId = 'r1'
const config = { enabled: true, trustLocalRelay: true, sessionId, localToken: 'local-test-device-only', port: 7001 }
assert.equal(piRemoteConfig(config).allowPrompts, false)
for (const bad of [{ enabled: false }, { trustLocalRelay: false }, { port: 65536 }, { sessionId: '*' }, { localToken: '' }]) {
  assert.equal(piRemoteConfig({ ...config, ...bad }), undefined)
}
const base = { id: 'yan-question-test', method: 'input', message: 'Example' }
const card = extra => new PiRemoteDialog({ runId, request: { ...base, ...extra } })
for (const extra of [{ purpose: 'approval' }, { nativeConfirmation: 'inline' }, { packageConsentIds: ['private'] }, { sensitive: true },
  { form: [{ kind: 'text' }, { kind: 'secret' }] }, { method: 'confirm' }, { id: 'approval:private' }, { id: 'extension' },
  { method: 'select', options: ['x'.repeat(81)] }, { message: 'x'.repeat(600) }]) {
  const blocked = card(extra)
  assert.equal(blocked.open().answerable, undefined)
  assert.doesNotMatch(JSON.stringify(blocked.open()), /private|Example|secret/)
  for (const action of ['submit', 'allow', 'deny']) assert.equal(blocked.answer({ action, value: 'yes' }), undefined)
}
assert.equal(card({}).matches({ runId: 'r2', request: base }), false)
assert.equal(card({ deadline: 1 }).matches({ runId, request: { ...base, deadline: 1 } }), false)
assert.deepEqual(card({}).answer({ action: 'deny' }), { cancelled: true })
assert.deepEqual(card({}).answer({ action: 'submit', value: 'hello' }), { value: 'hello' })
const fields = [{ kind: 'choice', label: 'Select', name: 'a', options: [{ label: 'A' }, { label: 'B' }] },
  { kind: 'multi', label: 'Multiple', name: 'b', options: [{ label: 'X' }, { label: 'Y' }] },
  { kind: 'range', label: 'Range', name: 'c', min: 1, max: 7, step: 2 }, { kind: 'date', label: 'Date', name: 'd' },
  { kind: 'text', label: 'Optional', name: 'e', optional: true }]
const dialog = card({ form: fields })
const submit = value => dialog.answer({ action: 'submit', value })
assert.equal(submit('other'), undefined)
assert.equal(submit('B'), 'next')
assert.equal(dialog.open().kind, 'multiselect')
for (const values of [[], ['X', 'X'], ['other']]) assert.equal(dialog.answer({ action: 'submit', values }), undefined)
assert.equal(dialog.answer({ action: 'submit', values: ['Y', 'X'] }), 'next')
for (const n of ['0', '2', '8', 'NaN']) assert.equal(submit(n), undefined)
assert.equal(submit('3'), 'next')
assert.equal(submit('2025-02-29'), undefined)
assert.equal(submit('2024-02-29'), 'next')
assert.deepEqual(JSON.parse(submit('/skip').value), { a: 'B', b: ['Y', 'X'], c: 3, d: '2024-02-29', e: null })
const optional = () => card({ form: [{ ...fields[0], optional: true }] })
const sentInChinese = optional()
const chineseSkip = sentInChinese.open().options.at(-1)
setUiLang('en-US')
assert.deepEqual(JSON.parse(sentInChinese.answer({ action: 'submit', value: chineseSkip }).value), { a: null }, '发出卡片后切换语言，跳过仍算跳过')
const english = optional().open()
assert.doesNotMatch(JSON.stringify([english, card({ purpose: 'approval' }).open(), card({ sensitive: true }).open()]), /[\u4e00-\u9fff]/, '英文界面的卡片不夹中文')
assert.deepEqual(JSON.parse(optional().answer({ action: 'submit', value: english.options.at(-1) }).value), { a: null })
setUiLang('zh-CN')

const ui = new UiRequests({ push() {}, respondToPi() { throw Error('not a pi question') } })
const broker = new ApprovalBroker({ canAsk: () => true, open() {}, close() {} })
let selected = sessionId
const agent = {
  getState: () => ({ sessionId: selected, isStreaming: false }), pendingUiRequests: () => ui.pendingUiRequests(),
  answerUiRemotely: (id, value) => ui.answerUiRemotely(id, value),
  getMessages: async () => [{ id: 'm1', role: 'user', text: 'hello', sourceCwd: 'private' }, { id: 'm2', role: 'bash', text: 'private' },
    { id: 'm3', role: 'assistant', text: 'world', thinking: 'private', toolCalls: ['private'] }]
}
const registry = { statuses: () => [{ runId, sessionId: selected }], agentOf: () => agent }
configureRemoteHost({ runners: () => registry, approvals: broker })
assert.equal(piRemoteTarget('other-session'), undefined)
const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
await once(server, 'listening')
const log = [], frames = []
const bridge = new PiRemote({ ...config, port: server.address().port }, piRemoteTarget, s => log.push(s))
const take = async test => {
  for (let i = 0; i < 150; i++) {
    const j = frames.findIndex(test)
    if (j !== -1) return frames.splice(j, 1)[0]
    await wait(20)
  }
  throw Error('Missing frame: ' + test)
}
const opened = () => take(f => f.event?.type === 'dialog_open').then(f => f.event)
const abort = new AbortController()
try {
  const connection = once(server, 'connection')
  bridge.start()
  const [socket] = await connection
  socket.on('message', data => frames.push(JSON.parse(data.toString())))
  assert.equal((await take(f => f.type === 'auth')).role, 'local')
  socket.send(JSON.stringify({ type: 'auth_result', ok: true }))
  const room = (await take(f => f.type === 'room_register')).room.id
  const send = data => socket.send(JSON.stringify({ room, ...data }))
  send({ type: 'room_registered' }); send({ type: 'dialog_gate', hasViewers: true })
  const snap = await take(f => f.type === 'snapshot')
  assert.equal(snap.messages.length, 2)
  assert.doesNotMatch(JSON.stringify(snap), /private/)
  const reply = async (dialogId, action, value) => {
    send({ type: 'dialog_answer', aid: 'a', dialogId, action, value })
    return take(f => f.type === 'dialog_answer_result')
  }
  const ask = ui.requestHostUi({ method: 'input', message: 'Choose', form: [fields[0], fields[4]], timeout: 30000, signal: abort.signal })
  const one = await opened()
  assert.equal(one.kind, 'select')
  assert.equal((await reply(one.dialogId, 'submit', 'A')).ok, true)
  const two = await opened()
  assert.notEqual(two.dialogId, one.dialogId)
  assert.equal((await reply(one.dialogId, 'submit', 'B')).ok, false)
  assert.equal((await reply(two.dialogId, 'submit', 'ok')).ok, true)
  assert.deepEqual(JSON.parse((await ask).value), { a: 'A', e: 'ok' })
  const pending = broker.ask({ kind: 'danger', title: 'private', tool: 'bash', detail: 'private', reasons: [], cwd: 'private', sessionId, runId }, abort.signal)
  const approval = await opened()
  assert.doesNotMatch(JSON.stringify(approval), /private/)
  assert.equal(approval.answerable, undefined)
  assert.equal((await reply(approval.dialogId, 'allow')).ok, false)
  assert.equal(broker.list().length, 1)
  broker.answer(broker.list()[0].id, 'deny')
  await pending
  await take(f => f.event?.type === 'dialog_close' && f.event.dialogId === approval.dialogId)
  for (const command of ['set_approval_policy', 'bash', 'shell_open', 'prompt']) {
    send({ type: 'command', command, id: 'cmd', args: { message: 'test', cid: 'a' } })
    assert.equal((await take(f => f.type === 'command_result')).ok, false)
  }
  const other = ui.requestHostUi({ method: 'input', message: 'Race', timeout: 30000, signal: abort.signal })
  const old = await opened()
  await ui.respondUi({ id: ui.pendingUiRequests()[0].id, value: 'desktop' })
  assert.equal((await reply(old.dialogId, 'submit', 'late')).ok, false)
  assert.equal((await other).value, 'desktop')
  const closed = once(socket, 'close')
  selected = 'different-session'
  await closed
  assert.doesNotMatch(log.join(' '), /private|local-test-device-only/)
  bridge.stop()
  frames.length = 0
  const prompts = []
  const promptBridge = new PiRemote({ ...config, port: server.address().port, allowPrompts: true }, () => ({
    owner: agent, busy: false, messages: async () => [], async prompt(text) { prompts.push(text); return true }
  }), () => {})
  try {
    const ready = once(server, 'connection')
    promptBridge.start()
    const [device] = await ready
    device.on('message', data => frames.push(JSON.parse(data.toString())))
    await take(f => f.type === 'auth')
    const post = data => device.send(JSON.stringify({ room, ...data }))
    post({ type: 'auth_result', ok: true })
    assert.equal((await take(f => f.type === 'room_register')).room.id, room)
    post({ type: 'room_registered' })
    post({ type: 'dialog_gate', hasViewers: true })
    const command = { type: 'command', command: 'prompt', id: 'cmd', args: { message: 'ping', cid: 'client-id' } }
    post({ ...command, room: 'other' })
    for (const [message, expected] of [['ping', true], ['ping', true], ['changed', false]]) {
      post({ ...command, args: { ...command.args, message } })
      assert.equal((await take(f => f.type === 'command_result')).ok, expected)
    }
    assert.deepEqual(prompts, ['ping'])
  } finally { promptBridge.stop() }
  console.log('Pi-Remote: session binding, dialogs, approvals, stale replies and command limits passed')
} finally {
  bridge.stop()
  abort.abort()
  server.close()
}
