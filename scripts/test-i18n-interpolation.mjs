import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, compile) => {
  const { translate } = await compile('src/renderer/src/i18n/index.tsx')
  const text = 'fixture: 1 files / 1 errors'
  assert.ok(translate('en-US', 'state.log.error', { text }).includes(text), '保留原始日志')
  for (const n of [1, '1']) assert.equal(translate('en-US', 'stash.files', { n }), '1 file')
  assert.equal(translate('en-US', 'stash.files', { n: 11 }), '11 files')
  for (const lang of ['en-US', 'zh-CN']) {
    const path = '1 files/{size}/$&'
    const output = translate(lang, 'workspaceFit.oversized', { count: 1, path, size: '23 MB' })
    ok(output.includes(path) && output.includes('23 MB'), '插入的路径不被二次替换：' + lang)
  }
})
