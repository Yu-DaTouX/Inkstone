import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const S = await compileInline(`
    export { createTools, chooseModel } from './src/main/inkstone-mcp/tools'
    export { InkstoneError } from './src/main/inkstone-mcp/connection'
  `)
  const session = { session_id: 's' }
  const useClient = (handlers, timing) => {
    const tools = S.createTools({ call: async (name, ...args) => handlers[name]?.(...args) ?? {} }, timing)
    return async (name, args = {}) => {
      const result = await tools('inkstone_' + name, { ...session, ...args }, { agent: 'fixture' })
      return JSON.parse(result.content[0].text)
    }
  }

  const receipts = new Map()
  let sends = 0
  const retry = useClient({
    'session.receipt': ({ key }) => ({ state: receipts.has(key) ? 'accepted' : 'missing' }),
    'session.send': (args, { key }) => {
      if (receipts.has(key)) {
        if (JSON.stringify(args) !== receipts.get(key)) throw new S.InkstoneError('changed', 'idempotency_key_reused')
        return { accepted: true }
      }
      sends++
      receipts.set(key, JSON.stringify(args))
      throw new S.InkstoneError('timeout', 'timed_out')
    }
  })
  const text = '任务'
  const { request_id } = await retry('send', { text })
  assert.ok(request_id)
  assert.equal((await retry('send', { text, request_id })).accepted, true)
  for (const changed of [{ text: '改' }, { delivery: 'steer' }, { session_id: 'other' }]) {
    assert.equal((await retry('send', { text, request_id, ...changed })).code, 'idempotency_key_reused')
  }
  receipts.clear()
  const expired = await retry('send', { text, request_id })
  assert.equal(sends, 1, '过期或丢失回执后不能把重试当作新消息')
  ok(expired.sent === 'unknown' && !expired.accepted, '超时重试复用原键、拒绝参数变化，回执失效时不猜测结果')
})
