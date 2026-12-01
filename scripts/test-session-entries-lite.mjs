import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'

const bundle = await build({ entryPoints: ['src/main/session-entries-lite.ts'], bundle: true, write: false, platform: 'node', format: 'esm' })
const { SessionEntriesLite, liteEntryOf } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
const dir = await mkdtemp(join(tmpdir(), 'inkstone-lite-entries-'))
try {
  const file = join(dir, 'entries.jsonl')
  const row = value => JSON.stringify(value) + '\r\n'
  const chunk = 2 * 1024 * 1024
  const prefix = row({ type: 'session', id: 'fixture' })
  const wide = row({ type: 'message', id: 'image', message: { role: 'user', content: [{ type: 'image', data: 'a'.repeat(3 * chunk) }] } })
  const custom = row({ type: 'custom', id: 'custom', customType: 'plan', data: { text: 'b'.repeat(chunk) + '边界🙂' } })
  const lateRole = row({ type: 'message', id: 'late-role', message: { content: '有正文'.repeat(800), role: 'assistant' } })
  const usage = row({ type: 'usage', id: 'usage', usage: { input: 35, output: 12 }, details: 'unused'.repeat(1000) })
  const tail = row({ type: 'custom', id: 'tail', data: { text: '追加🙂' } })
  const raw = prefix + wide + custom + '{"type":"custom",broken\r\n' + lateRole + usage
  const expected = raw.split('\n').map(liteEntryOf).filter(Boolean)
  const index = new SessionEntriesLite()
  const tailBytes = Buffer.from(tail)
  const cut = tailBytes.indexOf(Buffer.from('🙂')) + 1
  await writeFile(file, Buffer.concat([Buffer.from(raw), tailBytes.subarray(0, cut)]))
  assert.deepEqual(await index.entries(file), expected, '跨块大消息、CRLF、自定义数据、晚出现的 role 与 usage 和单行解析一致')
  await appendFile(file, tailBytes.subarray(cut, -1))
  assert.deepEqual(await index.entries(file), expected, '尾行未结束时不提前加入索引')
  await appendFile(file, tailBytes.subarray(-1))
  assert.deepEqual(await index.entries(file), [...expected, liteEntryOf(tail.trimEnd())], '跨追加边界的 UTF-8 字符和末行读取正确')
  console.log('✓ 轻量会话索引按字节跳过普通消息正文且保留完整元数据')
} finally {
  await rm(dir, { recursive: true, force: true })
}
