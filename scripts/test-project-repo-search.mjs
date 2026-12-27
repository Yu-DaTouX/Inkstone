import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const source = await readFile('src/renderer/src/features/projects/AddProjectPalette.tsx', 'utf8')
  const section = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)))
  const { confirmSearch } = await compileInline(`
    export function confirmSearch(query, owner, personal, remote) {
      const view = 'github', busy = null, isOpen = true, active = 0, useMemo = f => f()
      const calls = [], runClone = request => calls.push(request.source.nameWithOwner)
      ${section('  const listed =', '  useEffect(')}
      ${section('  const confirm =', '  const onKeyDown =')}
      confirm()
      return { calls, count }
    }
  `)
  const personal = { query: 'old', owner: '', items: [{ nameWithOwner: 'a/old' }] }
  const remote = { query: 'old', items: [{ nameWithOwner: 'b/old' }] }
  assert.deepEqual(confirmSearch('new', '', personal, remote), { count: 0, calls: [] })
  assert.deepEqual(confirmSearch('old', 'b', personal, remote), { count: 0, calls: [] })
  assert.deepEqual(confirmSearch('old', '', personal, remote), { count: 2, calls: ['a/old'] })
  const current = { query: 'new', items: [{ nameWithOwner: 'b/new' }] }
  assert.deepEqual(confirmSearch('new', '', personal, current), { count: 1, calls: ['b/new'] })
  ok(true, '换词、换组织不克隆旧结果，两路异步响应独立匹配')
})
