import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, _compile, { compileInline, tempDir }) => {
  const { readSessionMessages, SessionEntriesLite, liteEntryOf, clearSessionReadCache } = await compileInline(`
    export { readSessionMessages, clearSessionReadCache } from './src/main/session-reader'
    export { SessionEntriesLite, liteEntryOf } from './src/main/session-entries-lite'
  `)
  const file = join(await tempDir('inkstone-reader-lite-'), 'session.jsonl')
  const row = value => JSON.stringify(value) + '\r\n'
  const base = row({ type: 'session', version: 3, id: 'fixture' }) +
    row({ type: 'message', id: 'big', message: { role: 'user', content: 'a'.repeat(9 * 1024 * 1024) } }) +
    row({ type: 'usage', id: 'u', usage: { input: 20 } }) +
    row({ type: 'message', id: 'late', message: { content: '🙂'.repeat(900), role: 'assistant' } })
  const next = row({ type: 'custom', customType: 'yan-task-plan', data: { label: '继续🙂' } })
  const expected = raw => raw.split('\n').map(liteEntryOf).filter(Boolean)
  const open = fs.open
  let bytes = 0
  fs.open = async (...args) => {
    const handle = await open(...args)
    if (args[0] === file) {
      const read = handle.read.bind(handle)
      handle.read = async (...params) => {
        const result = await read(...params)
        bytes += result.bytesRead
        return result
      }
    }
    return handle
  }
  syncBuiltinESMExports()
  const ttl = process.env.YAN_HISTORY_CACHE_TTL_MS
  process.env.YAN_HISTORY_CACHE_TTL_MS = '30000'
  try {
    await fs.writeFile(file, base)
    assert.equal((await readSessionMessages(file)).sessionId, 'fixture')
    const index = new SessionEntriesLite()
    assert.deepEqual(await index.entries(file), expected(base))
    assert.equal(bytes, Buffer.byteLength(base), '完整正文与轻量索引共用一次顺序读取')
    await fs.appendFile(file, next)
    assert.deepEqual(await index.entries(file), expected(base + next))
    assert.ok(bytes < Buffer.byteLength(base) + 8192, '追加只复核文件头和增量')
    clearSessionReadCache()
    await readSessionMessages(file)
    const changed = base.replace('"input":20', '"input":21') + next
    await fs.writeFile(file, changed)
    assert.deepEqual(await new SessionEntriesLite().entries(file), expected(changed), '等长改写使交接失效')
    const raw = Buffer.from(base + next)
    await fs.writeFile(file, raw.subarray(0, -5))
    await readSessionMessages(file)
    const partial = new SessionEntriesLite()
    assert.deepEqual(await partial.entries(file), expected(base))
    await fs.appendFile(file, raw.subarray(-5))
    assert.deepEqual(await partial.entries(file), expected(base + next))
    const huge = row({ type: 'custom', customType: 'yan-task-plan', data: { label: 'x'.repeat(3 * 1024 * 1024) } })
    await fs.writeFile(file, huge)
    await readSessionMessages(file)
    const scanned = bytes
    assert.deepEqual(await new SessionEntriesLite().entries(file), expected(huge))
    assert.ok(bytes > scanned, '超大计划不在预读交接中保留，按需重读')
    ok(true, '版本核验与跨块、半行、后置 role 均保持一致')
  } finally {
    fs.open = open
    syncBuiltinESMExports()
    clearSessionReadCache()
    if (ttl === undefined) delete process.env.YAN_HISTORY_CACHE_TTL_MS
    else process.env.YAN_HISTORY_CACHE_TTL_MS = ttl
  }
})
