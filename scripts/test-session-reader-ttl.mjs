import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { mock } from 'node:test'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

process.env.YAN_HISTORY_CACHE_TTL_MS = '0'
const dir = await mkdtemp(join(tmpdir(), 'yan-reader-ttl-'))
const moduleFile = join(dir, 'reader.mjs')
const line = (x) => JSON.stringify(x) + '\n'
const head = (id) => line({ type: 'session', version: 3, id, cwd: 'C:/synthetic' })
const msg = (text) => line({ type: 'message', id: 'a', message: { role: 'user', content: [{ type: 'text', text }] } })
try {
  await build({
    stdin: {
      contents: "export { readSessionMessages, clearSessionReadCache } from './src/main/session-reader'",
      resolveDir: process.cwd(),
      sourcefile: 'reader-ttl.ts',
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: moduleFile
  })
  const { readSessionMessages, clearSessionReadCache } = await import(pathToFileURL(moduleFile).href)
  const file = join(dir, 'session.jsonl')
  const before = head('same1') + msg('AAAA')
  const after = head('same2') + msg('BBBB')
  assert.equal(Buffer.byteLength(before), Buffer.byteLength(after), 'fixture keeps the byte length')
  await writeFile(file, before)
  assert.equal((await readSessionMessages(file)).sessionId, 'same1')
  const info = await stat(file)
  await writeFile(file, after)
  await utimes(file, info.atime, info.mtime)
  assert.equal((await readSessionMessages(file)).sessionId, 'same2', 'TTL expiry rereads a same-size rewrite with restored mtime')
  process.env.YAN_HISTORY_CACHE_TTL_MS = '100'
  mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  try {
    const first = await readSessionMessages(file)
    assert.ok(first)
    mock.timers.tick(60)
    assert.equal(await readSessionMessages(file), first, 'TTL 内复用快照')
    mock.timers.tick(40)
    mock.timers.setTime(60)
    const second = await readSessionMessages(file)
    assert.ok(second)
    assert.notEqual(second, first, '没有后续读取时，定时器也会主动移除旧快照')
    mock.timers.tick(10)
    clearSessionReadCache()
    const third = await readSessionMessages(file)
    mock.timers.tick(90)
    assert.equal(await readSessionMessages(file), third, '清理时取消旧定时器，不误删同版本的新快照')
  } finally {
    clearSessionReadCache()
    mock.timers.reset()
  }
  console.log('session-reader-ttl: 主动过期、热命中与提前清理均通过')
} finally {
  await rm(dir, { recursive: true, force: true })
}
