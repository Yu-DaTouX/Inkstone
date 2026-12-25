import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('../src/renderer/src/features/session/late-question.ts', import.meta.url))
const result = await build({ entryPoints: [source], bundle: true, write: false, platform: 'node', format: 'esm' })
const { lateQuestionOf, useLateQuestions, lateAnswerText } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)

const ask = (over = {}) => ({ id: 'q1', method: 'select', title: '用哪种方案？', options: ['A', 'B'], ...over })

assert.deepEqual(lateQuestionOf(ask(), 's1', 1).options, ['A', 'B'], '选择题保留选项')
assert.equal(lateQuestionOf(ask({ purpose: 'approval' }), 's1'), null, '审批超时不留补答卡')
assert.equal(lateQuestionOf(ask({ sensitive: true }), 's1'), null, '密文提问不留补答卡')
assert.equal(lateQuestionOf(ask({ nativeConfirmation: 'inline' }), 's1'), null, 'pi 内部确认不留补答卡')
assert.equal(lateQuestionOf(ask({ method: 'notify' }), 's1'), null, '通知不留补答卡')
assert.equal(lateQuestionOf(ask({ title: '', message: '' }), 's1'), null, '没有题目不留补答卡')
assert.equal(lateQuestionOf(ask({ method: 'confirm', options: undefined }), 's1').confirm, true, '确认题由卡片补是 / 否')
assert.equal(lateQuestionOf(ask({ method: 'input', options: undefined }), 's1').freeform, true, '填空题点「回答」放进输入框')
assert.equal(lateQuestionOf(ask({ form: [{ name: 'a', label: 'A', kind: 'text' }] }), 's1').freeform, true, '表单题改成自己写')
assert.deepEqual(lateQuestionOf(ask({ method: 'input', options: undefined, form: [{ name: 'answer', label: 'Q', kind: 'choice', options: [{ label: '甲', preview: 'x' }, { label: '乙' }] }] }), 's1').options, ['甲', '乙'], '只有一项单选的表单仍能点选项补答')
assert.equal(lateQuestionOf(ask({ title: undefined, message: '  多行\n说明  ' }), 's1').title, '多行 说明', '没有标题用说明，压成一行')

const store = useLateQuestions.getState()
store.note(ask({ id: 'a' }), 's1')
store.note(ask({ id: 'b' }), 's1')
store.note(ask({ id: 'c' }), 's2')
store.note(ask({ id: 'd' }), null)
assert.deepEqual(useLateQuestions.getState().items.map((item) => item.id), ['b', 'c'], '每个会话只留最近一张，没有会话不记')
useLateQuestions.getState().drop('b')
assert.deepEqual(useLateQuestions.getState().items.map((item) => item.id), ['c'])

assert.equal(lateAnswerText('zh-CN', '用哪种方案？', 'A'), '补答「用哪种方案？」：A')
assert.equal(lateAnswerText('en-US', 'Which plan?', 'A'), 'Late answer to "Which plan?": A')
assert.ok(lateAnswerText('zh-CN', 'x'.repeat(80), 'A').includes('…'), '长题目截断')

console.log('提问超时补答卡：全部通过')
