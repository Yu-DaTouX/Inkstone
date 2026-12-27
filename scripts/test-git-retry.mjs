import './lib/test-isolate.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  // 只执行面板的提交回调和失败通知的重试回调，不加载 diff 渲染器或 Git 桥。
  const pane = await readFile('src/renderer/src/features/changes/ChangesPane.tsx', 'utf8')
  const actions = pane.slice(pane.indexOf('  const pushNow ='), pane.indexOf('  const fetchNow ='))
  const notice = pane.slice(pane.indexOf('<GitFailureNotice'), pane.indexOf('onRefresh={refresh}', pane.indexOf('<GitFailureNotice')))
  const retry = notice.slice(notice.indexOf('onRetry={') + 'onRetry={'.length).trim().slice(0, -1)
  const { callbacks } = await compileInline(`
    import { needsDefaultBranchConfirm } from './src/renderer/src/features/changes/git-flow'
    export function callbacks({ runner, message, setMessage, setConfirm, repo, useRef }) {
      const ownerId = 'fixture', canAct = true, visible = true, scope = {kind:'working'}
      ${actions}
      return { requestCommit, commitNow, retry: ${retry} }
    }
  `)
  for (const [branch, push] of [['topic', true], ['topic', false], ['main', true]]) {
    let message = '原说明', confirm = null
    const calls = []
    const ref = { current: null }
    const runner = { failure: null, run: async input => {
      calls.push(input)
      if (calls.length === 1) { runner.failure = { input }; return { ok: false } }
      return { ok: true }
    } }
    const render = () => callbacks({ runner, message, setMessage: v => { message = v }, setConfirm: v => { confirm = v }, repo: { branch, upstream: 'fixture' }, useRef: () => ref })
    await render().commitNow(push)
    message = '修正说明'
    render().retry()
    if (branch === 'main') {
      ok(confirm === 'commit-push' && calls.length === 1, '默认分支重试需再次确认')
      await render().commitNow(true)
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls[1]?.message, '修正说明', '提交重试使用当前说明')
    assert.deepEqual(calls.map(c => c.kind), push ? ['commit', 'commit', 'push'] : ['commit', 'commit'])
    ok(message === '', '成功后清空提交说明')
  }
})
