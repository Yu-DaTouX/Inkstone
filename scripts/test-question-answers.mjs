import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const source = fileURLToPath(new URL('../src/shared/question-answers.ts', import.meta.url))
const result = await build({ entryPoints: [source], bundle: true, write: false, platform: 'node', format: 'esm' })
const { initialFormValues, isMaskedField, keepTyped, stepForm, typedAnswer } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)

const fields = [
  { name: 'when', label: 'W', kind: 'choice', options: [{ label: '今天' }, { label: '下周' }] },
  { name: 'who', label: 'P', kind: 'multi', options: [{ label: '项目组' }, { label: '客户' }] },
  { name: 'count', label: 'N', kind: 'number' },
  { name: 'day', label: 'D', kind: 'date', optional: true },
  { name: 'key', label: 'K', kind: 'secret', detected: true },
  { name: 'note', label: 'T', kind: 'text', optional: true }
]
const empty = { values: initialFormValues(fields), other: {}, plain: [] }
const at = (name) => fields.findIndex((f) => f.name === name)

assert.equal(stepForm(fields, 0, empty, '').kind, 'missing', '没答不能往下走')
assert.deepEqual(stepForm(fields, 0, empty, '明天'), { kind: 'turn', page: 1, missing: [] }, '自己写的也算答案')
assert.equal(stepForm(fields, at('count'), empty, '三个').kind, 'missing', '数字题写了文字要提示，不能当没写')
assert.equal(stepForm(fields, at('day'), empty, '下周').kind, 'missing', '选填的日期写错格式也要提示')
assert.equal(stepForm(fields, at('day'), empty, '').kind, 'turn', '选填可以空着过去')
const requiredDay = [{ ...fields[at('day')], optional: false }]
assert.equal(stepForm(requiredDay, 0, empty, '2026-02-30').kind, 'missing', '必填日期不能提交不存在的日历日期')
assert.equal(stepForm(requiredDay, 0, empty, '2024-02-29').kind, 'submit', '允许真实闰日')

let state = { ...empty, ...keepTyped(fields[1], ' 财务 ', { ...empty, values: { ...empty.values, who: ['客户'] } }) }
assert.equal(typedAnswer(fields[1], state), '财务', '翻回来能取出写过的字')
state = { ...state, ...keepTyped(fields[2], '3', state) }
assert.ok(state.values.count === '3' && typedAnswer(fields[2], state) === '', '数字写进输入控件，不再留在主输入框')
state = { ...state, ...keepTyped(fields[5], '尽快', state) }
assert.equal(typedAnswer(fields[5], state), '尽快')

assert.deepEqual(stepForm(fields, 5, state, '尽快'), { kind: 'turn', page: 0, missing: ['when', 'key'] }, '最后提交时缺答案，回到缺的第一页')
for (const [name, old, invalid] of [['count', '3', '三个'], ['day', '2026-12-01', '错误日期']]) {
  const valid = { ...state, values: { ...state.values, when: '今天', key: 'fixture', [name]: old } }
  const edited = { ...valid, ...keepTyped(fields[at(name)], invalid, valid) }
  assert.deepEqual(stepForm(fields, 5, edited, '完成'), { kind: 'turn', page: at(name), missing: [name] }, '跳页后必须修正非法输入，不能静默提交旧值：' + name)
  assert.equal(typedAnswer(fields[at(name)], edited), invalid)
  assert.equal(stepForm(fields, 5, { ...edited, ...keepTyped(fields[at(name)], old, edited) }, '完成').kind, 'submit')
}
const done = stepForm(fields, 5, { ...state, values: { ...state.values, when: '今天', key: ' s3 ' } }, '改成慢慢来')
assert.deepEqual(done, { kind: 'submit', data: { when: '今天', who: ['客户', '财务'], count: 3, day: '', key: ' s3 ', note: '改成慢慢来' } }, '提交带上每一页，当前页以输入框里的字为准，密文原样')
assert.ok(isMaskedField(fields[4], []) && !isMaskedField(fields[4], ['key']) && !isMaskedField(fields[5], []), '只有密文页让出主输入框')
console.log('✓ 逐页回答：收集、暂存、跳转与密文')
