import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok) => {
  const upgrade = await readFile('scripts/probe/upgrade-read.js', 'utf8')
  const summarize = upgrade.split('\n').find(line => line.includes('summary.pi ='))
  const frames = await readFile('scripts/probe/browser-frames.js', 'utf8')
  const open = frames.split('\n').find(line => line.includes('settings?.rightPanelOpen'))
  const runner = await readFile('scripts/probe/runnerselect.js', 'utf8')
  const ready = runner.slice(runner.indexOf('    for (let i'), runner.indexOf('    localStorage'))
  const shell = await readFile('src/renderer/src/t3/shell/T3SidebarShell.tsx', 'utf8')
  let waits = 0
  await runInNewContext(`(async () => { ${ready} })()`, {
    q: selector => selector === '[data-testid="v3-sidebar"]' && shell.includes('<aside ') && shell.includes('data-testid="v3-sidebar"'),
    store: { getState: () => ({ settings: {} }) },
    sleep: () => { waits++ }
  })
  assert.equal(waits, 0, '侧栏已挂载、设置已就绪时立即开始实例选择测试')
  const outcomes = await Promise.allSettled([
    (async () => {
      for (const bundled of [true, false]) {
        const bin = bundled ? 'E:/fixture/pi-runtime/versions/1.12.0-fixture/dist/bundle/cli.js' : 'E:/external/pi-runtime/dist/bundle/cli.js'
        const summary = {}
        runInNewContext(summarize, { info: { bin, bundled }, summary })
        assert.equal(summary.pi.bundled, bundled)
      }
    })(),
    (async () => {
      const writes = []
      for (const rightPanelOpen of [false, true]) {
        const store = { getState: () => ({ settings: { rightPanelOpen }, setRightPanelOpen: async value => writes.push(value) }) }
        await runInNewContext(`(async () => { ${open} })()`, { store })
      }
      assert.deepEqual(writes, [true])
    })()
  ])
  const failures = outcomes.filter(x => x.status === 'rejected').map(x => String(x.reason))
  ok(!failures.length, '升级探针按实际来源判断；浏览器探针只在面板关闭时打开', failures.join('; '))
})
