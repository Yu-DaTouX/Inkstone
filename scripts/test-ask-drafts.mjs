import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('../src/renderer/src/features/session/ask-drafts.ts', import.meta.url))
const result = await build({ entryPoints: [source], bundle: true, write: false, platform: 'node', format: 'esm' })
const { useAskDrafts, dropAskDraft } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)

const store = () => useAskDrafts.getState()
store().saveForm('q1', { values: { bump: '次版本', platforms: ['安卓'] }, other: { platforms: 'Mac' }, plain: [] })
store().saveFeedback('a1', { open: true, text: '先备份' })
assert.deepEqual(store().forms.q1.values.platforms, ['安卓'], '表单草稿按请求 id 存下')
assert.equal(store().feedback.a1.text, '先备份', '审批理由按审批 id 存下')

dropAskDraft('q1')
assert.equal(store().forms.q1, undefined, '答完清掉表单草稿')
assert.equal(store().feedback.a1.text, '先备份', '清一张不影响别的')
dropAskDraft('a1')
assert.equal(store().feedback.a1, undefined)
let restores = 0
store().saveForm('chat', { values: {}, other: {}, plain: [], chat: { text: '草稿', restore: () => { restores++ } } })
dropAskDraft('chat')
dropAskDraft('chat')
assert.equal(restores, 1, '表单在普通页结束时只恢复一次密文页暂存的聊天草稿')
const before = store().forms
dropAskDraft('nothing')
assert.equal(store().forms, before, '没有草稿时不触发更新')

for (let i = 0; i < 60; i += 1) store().saveForm(`f${i}`, { values: {}, other: {}, plain: [] })
const ids = Object.keys(store().forms)
assert.equal(ids.length, 50, '最多留 50 张')
assert.equal(ids[0], 'f10', '丢掉最早的')
store().saveForm('f10', { values: { a: 'x' }, other: {}, plain: [] })
assert.equal(Object.keys(store().forms).at(-1), 'f10', '再存一次算最新')

console.log('问答卡与审批卡草稿：全部通过')
