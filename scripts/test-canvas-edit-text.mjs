import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, compile) => {
  const { editText, editProblemText } = await compile('src/renderer/src/features/preview/canvas-tools/edit-text.ts')
  for (const lang of ['zh-CN', 'en-US']) {
    const labels = editText(lang)
    const attribute = editProblemText(labels, 'attributes')
    assert.notEqual(attribute, editProblemText(labels, 'styles'), '属性或网址错误不能当作样式错误')
    assert.match(attribute, /属性|attribute/i)
    assert.match(labels.styleHint, /文字|text/i)
    assert.match(labels.styleHint, /属性|attribute/i)
    ok(!/只能改样式|only styles/i.test(labels.textChildren), '有子节点时不误报只能改样式')
  }
})
