import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, compile) => {
  const { sanitizeWorkFolderName: clean } = await compile('src/main/work-folder.ts')
  for (const name of ['aux', 'con.txt', 'NUL.a.b', 'PrN .zip', 'com1.log', 'LPT²', 'com¹.dev', 'lpt³.test']) {
    assert.equal(clean(name), '', name)
  }
  for (const name of ['console.txt', 'com10', '.config', 'repo.com1', 'auxiliary']) assert.equal(clean(name), name)
  ok(clean(' project... ') === 'project', '保留既有合法名称清理行为')
})
