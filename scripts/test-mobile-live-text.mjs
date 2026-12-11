import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { bundleTest } from './lib/test-bundle.mjs'

const built = await bundleTest({
  stdin: { contents: `export * from './src/liveText'`, resolveDir: 'mobile', loader: 'ts' },
  write: false
})
const M = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`)

assert.deepEqual(M.parseLiveDelta({ id: 'a', patch: { textDelta: '你好', thinkingLive: true } }), { id: 'a', textDelta: '你好' })
assert.deepEqual(M.parseLiveDelta({ id: 'a', patch: { thinking: '' } }), { id: 'a', thinking: '' })
assert.equal(M.parseLiveDelta({ id: 'a', patch: { usage: {} } }), null)
assert.equal(M.parseLiveDelta({ patch: { textDelta: 'x' } }), null)
assert.equal(M.parseLiveDelta(null), null)

assert.deepEqual(M.parseLiveMessage({ id: 'b', role: 'assistant', text: '', images: [{ data: 'x' }] }), { id: 'b', role: 'assistant', text: '' })
assert.equal(M.parseLiveMessage({ id: 'u', role: 'user', text: 'hi' }), null)

const user = { id: 'u', role: 'user', text: '问题' }
const reply = { id: 'r', role: 'assistant', text: '一' }
const list = [user, reply]
assert.equal(M.applyLiveDeltas(list, []), list)
assert.equal(M.applyLiveDeltas(list, [{ id: 'missing', textDelta: 'x' }]), list)
const grown = M.applyLiveDeltas(list, [{ id: 'r', textDelta: '二' }, { id: 'r', textDelta: '三', thinkingDelta: '想' }])
assert.equal(grown[0], user, '没变的消息保持同一个对象')
assert.deepEqual(grown[1], { id: 'r', role: 'assistant', text: '一二三', thinking: '想' })
assert.equal(reply.text, '一', '不改原对象')
assert.equal(M.applyLiveDeltas([{ id: 'r', role: 'assistant', thinking: '很长的思考' }], [{ id: 'r', thinking: '短', thinkingDelta: '了' }])[0].thinking, '短了')

assert.deepEqual(M.appendLiveMessage(list, { id: 'r', role: 'assistant' }), list)
assert.equal(M.appendLiveMessage(list, { id: 'n', role: 'assistant' }).length, 3)

const local = [user, { id: 'r', role: 'assistant', text: '一二三四', thinking: '想好了' }]
const snapshot = [user, { id: 'r', role: 'assistant', text: '一二', thinking: '想' }]
const kept = M.keepLiveText(local, snapshot)
assert.equal(kept[1].text, '一二三四', '快照落后于增量时留本地')
assert.equal(kept[1].thinking, '想好了')
assert.equal(kept[0], user)
const final = [user, { id: 'r', role: 'assistant', text: '一二三四五', thinking: '想好了' }]
assert.equal(M.keepLiveText(local, final), final, '快照更长就以快照为准')
const rewritten = [user, { id: 'r', role: 'assistant', text: '改', thinking: '想好了' }]
assert.equal(M.keepLiveText(local, rewritten), rewritten, '不是前缀说明内容被改过，以快照为准')
assert.equal(M.keepLiveText([{ id: 'u', role: 'user', text: '问题加长' }], [user])[0], user, '只合并助手消息')
assert.equal(M.keepLiveText([], snapshot), snapshot)

console.log('test-mobile-live-text: ok')
