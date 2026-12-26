import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const source = await readFile('src/renderer/src/features/settings/general/DevicesSettings.tsx', 'utf8')
  const part = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)))
  const { simulate } = await compileInline(`
    export async function simulate() {
      const alive = { current: true }, useCallback = fn => fn, setStatus = () => {}, setBusy = () => {}
      let error = '', pollError = '', fail = false
      const setError = value => { error = value }, setPollError = value => { pollError = value }
      const window = { yan: { remote: { status: async () => { if (fail) throw new Error('poll'); return {} } } } }
      ${part('  const refresh = useCallback', '  useEffect(')}
      ${part('  const run = (action:', '  const lanAddresses =')}
      const tick = () => new Promise(resolve => setImmediate(resolve))
      run(async () => { throw new Error('revoke') })
      await tick()
      await refresh()
      const afterPoll = error
      fail = true
      await refresh()
      const both = [error, pollError]
      fail = false
      await refresh()
      run(async () => ({}))
      await tick()
      return { afterPoll, both, retried: [error, pollError] }
    }
  `)
  const result = await simulate()
  assert.equal(result.afterPoll, 'revoke')
  assert.deepEqual(result.both, ['revoke', 'poll'])
  assert.deepEqual(result.retried, ['', ''])
  ok(true, '轮询和操作错误分别清除')
})
