import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `export { diagnoseUserBrowserConnections } from './src/main/user-browser/service'`,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  const notInstalled = m.diagnoseUserBrowserConnections([], { everConnected: false, extensionDir: '/ext' })
  ok(notInstalled.diagnosticCode === 'EXTENSION_NOT_INSTALLED' && notInstalled.diagnosticHint.includes('/ext'), '从未连过返回 EXTENSION_NOT_INSTALLED 及安装目录指引')

  const away = m.diagnoseUserBrowserConnections([], { everConnected: true, extensionDir: '/ext' })
  ok(away.diagnosticCode === 'EXTENSION_AWAY' && away.diagnosticHint.includes('关闭或休眠'), '曾经连过但当前断开返回 EXTENSION_AWAY')

  const outdated = m.diagnoseUserBrowserConnections([{ revision: 2, browser: 'chrome' }], { everConnected: true, extensionDir: '/ext', minRevision: 3 })
  ok(outdated.diagnosticCode === 'EXTENSION_OUTDATED' && outdated.diagnosticHint.includes('3+'), '扩展修订过低返回 EXTENSION_OUTDATED')

  const ready = m.diagnoseUserBrowserConnections([{ revision: 3, browser: 'chrome' }], { everConnected: true, extensionDir: '/ext', minRevision: 3 })
  ok(ready.diagnosticCode === 'READY', '满足修订要求的连接返回 READY')
})
