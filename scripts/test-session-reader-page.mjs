import { runSuite } from './lib/test-suite.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { appendFile, writeFile, truncate, rename } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, compile) => {
  const { readSessionMessages, readIndexedSessionPage, clearSessionReadCache } = await compile(null, {
    stdin: { contents: "export * from './src/main/session-reader'", resolveDir: process.cwd() }
  })
  await withTestDir('yan-reader-page-', async dir => {
    const file = join(dir, 'fixture.jsonl')
    const header = { type: 'session', version: 3, id: 'page', cwd: 'C:/synthetic' }
    const row = (id, parentId, role, text) => ({ type: 'message', id, parentId,
      message: { role, content: [{ type: 'text', text }], timestamp: 1 } })
    const lines = [header]
    for (let i = 0; i < 60; i++) {
      lines.push(row('u' + i, i ? 'a' + (i - 1) : null, 'user', '中文🙂' + i))
      lines.push(row('a' + i, 'u' + i, 'assistant', '回复' + i + 'y'.repeat(i === 56 ? 75000 : 40960)))
    }
    lines.push(row('b', 'a20', 'user', 'branch'), row('c', 'b', 'assistant', 'leaf'))
    lines.push({ type: 'label', id: 'meta', parentId: 'a59', label: 'not a leaf' })
    const data = lines.map(v => JSON.stringify(v)).join('\r\n')
    await writeFile(file, data)
    assert.equal(await readIndexedSessionPage(file), null)
    const full = await readSessionMessages(file)
    const tail = await readIndexedSessionPage(file)
    assert.ok(tail.page.previous)
    assert.equal(tail.messages.at(-1).text, 'leaf')
    assert.deepEqual(tail.messages, full.messages.slice(tail.page.first))
    const old = await readSessionMessages(file, { leafId: 'a59' })
    const active = await readIndexedSessionPage(file, undefined, 'a59')
    assert.ok(active.page.previous)
    assert.equal(active.truncated, 1)
    const pieces = []
    let page = active
    while (page) {
      assert.ok(page.page.bytesRead <= 1024 * 1024)
      assert.ok(page.messages.length <= 24)
      assert.equal(page.messages[0].role, 'user')
      pieces.unshift(...page.messages)
      page = page.page.previous ? await readIndexedSessionPage(file, page.page.previous) : null
    }
    assert.equal(pieces.length, old.messages.length)
    assert.equal(old.messages[113].text.length, 75004, 'explicit leaf read still returns full text')
    const separate = join(dir, 'linear.jsonl')
    await writeFile(separate, lines.slice(0, 121).map(v => JSON.stringify(v)).join('\n'))
    assert.deepEqual(pieces, (await readSessionMessages(separate)).messages)
    ok(true, 'all pages match full projection, including ordinal IDs, CRLF, unicode, branch ancestry and truncation')
    assert.equal(await readIndexedSessionPage(file, active.page.previous, 'c'), null)
    assert.equal(await readIndexedSessionPage(file, { ...active.page.previous, before: 'bad' }), null)
    const noTail = async () => assert.equal(await readIndexedSessionPage(file), null)
    await appendFile(file, '\n' + JSON.stringify(row('new', 'c', 'user', 'later')))
    await noTail()
    await readSessionMessages(file)
    assert.equal((await readIndexedSessionPage(file)).messages.at(-1).text, 'later')
    assert.equal(await readIndexedSessionPage(file, tail.page.previous), null)
    await writeFile(separate, data.replace('leaf', 'LEAF'))
    await rename(separate, file)
    await noTail()
    await readSessionMessages(file)
    assert.equal((await readIndexedSessionPage(file)).messages.at(-1).text, 'LEAF')
    await writeFile(file, data)
    await noTail()
    await readSessionMessages(file)
    await truncate(file, 128)
    await noTail()
    ok(true, 'stale cursors, wrong branch, unknown anchor, append, replacement, same-size rewrite, truncation all fail closed')
    for (const extra of [
      { type: 'message', id: 'tool', parentId: 'c', message: { role: 'toolResult', content: 'out' } },
      { type: 'message', id: 'img', parentId: 'c', message: { role: 'user', content: [{ type: 'image', data: 'a' }] } },
      { type: 'compaction', id: 'comp', parentId: 'c', summary: 'summary' },
      row('c', 'b', 'assistant', 'duplicate'),
      row('cycle', 'cycle', 'user', 'cycle'),
      row('orphan', 'missing', 'user', 'broken'),
      row('huge', 'c', 'user', 'z'.repeat(1024 * 1024))
    ]) {
      await writeFile(file, data + '\n' + JSON.stringify(extra))
      const fallback = await readSessionMessages(file)
      assert.ok(fallback?.messages.length)
      await noTail()
    }
    clearSessionReadCache()
    await noTail()
    ok(true, 'unsafe pages use complete reader; no partial tool, image, compaction, malformed path or oversized turn')
  })
})
