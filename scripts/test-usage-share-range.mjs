import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const page = await readFile('src/renderer/src/features/usage/UsagePage.tsx', 'utf8')
  const pane = page.slice(page.indexOf('        <ShareDialog'), page.indexOf('      ) : null}', page.indexOf('        <ShareDialog')))
  const { props } = await compileInline(`
    const ShareDialog = () => null, Button = ShareDialog, Notice = Button, Spinner = Button
    export function props(range, failed) {
      const shareRange = '7d', shareStats = { range, tokens: 700 }, shareFailed = failed, retryShare = () => {}
      const rangeLabelOf = key => key, name = 'test', github = null, shareModelRows = [], own = {}, money = () => '', t = key => key
      const rangeOptions = [], shareModelLabel = () => ''
      return (${pane}).props
    }
  `, { stdin: { loader: 'tsx' }, jsx: 'automatic', packages: 'external' })
  for (const failed of [false, true]) {
    const stale = props('all', failed)
    assert.equal(stale.data.rangeLabel, 'all', '不能将全部用量标成 7 天')
    ok(stale.placeholder, '范围不一致时显示加载或失败状态')
  }
  const fresh = props('7d', false)
  ok(!fresh.placeholder && fresh.data.rangeLabel === '7d', '新数据到达恢复导出')
})
