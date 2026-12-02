import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import fs, { appendFile, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'

const bundle = await build({ entryPoints: ['src/main/session-entries-lite.ts'], bundle: true, write: false, platform: 'node', format: 'esm' })
const { SessionEntriesLite, liteEntryOf } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
const dir = await mkdtemp(join(tmpdir(), 'inkstone-lite-entries-'))
const originalOpen = fs.open
try {
  const file = join(dir, 'entries.jsonl')
  const row = value => JSON.stringify(value) + '\r\n'
  const chunk = 2 * 1024 * 1024
  const prefix = row({ type: 'session', id: 'fixture' })
  const wide = row({ type: 'message', id: 'image', message: { role: 'user', content: [{ type: 'image', data: 'a'.repeat(3 * chunk) }] } })
  const custom = row({ type: 'custom', customType: 'left-panel-tasks', id: 'custom', data: { todos: [{ text: '边界🙂', done: false }] } })
  const codemode = row({ type: 'custom', customType: 'codemode-store', data: { blob: 'b'.repeat(3 * chunk) }, id: 'codemode' })
  const reordered = row({ type: 'custom', id: 'state', data: { customType: 'yan-task-plan', blob: 'c'.repeat(chunk) }, customType: 'other-extension' })
  const lateRole = row({ type: 'message', id: 'late-role', message: { content: '有正文'.repeat(800), role: 'assistant' } })
  const usage = row({ type: 'usage', id: 'usage', usage: { input: 35, output: 12 }, details: 'unused'.repeat(1000) })
  const tail = row({ type: 'custom', id: 'tail', data: { todos: [{ text: '追加🙂', done: true }] }, customType: 'yan-task-plan' })
  const raw = prefix + wide + codemode + reordered + custom + '{"type":"custom",broken\r\n' + lateRole + usage
  const expected = raw.split('\n').map(liteEntryOf).filter(Boolean)
  const index = new SessionEntriesLite()
  const tailBytes = Buffer.from(tail)
  const cut = tailBytes.indexOf(Buffer.from('🙂')) + 1
  await writeFile(file, Buffer.concat([Buffer.from(raw), tailBytes.subarray(0, cut)]))
  assert.deepEqual(await index.entries(file), expected, '跨块大消息、CRLF、计划、晚出现的 role 与 usage 和单行解析一致')
  assert.deepEqual(expected.map(entry => entry.id), ['image', 'custom', 'late-role', 'usage'], '不缓存 Codemode 或其他扩展状态，保留待办条目')
  await appendFile(file, tailBytes.subarray(cut, -1))
  assert.deepEqual(await index.entries(file), expected, '尾行未结束时不提前加入索引')
  await appendFile(file, tailBytes.subarray(-1))
  let opens = 0
  fs.open = async (...args) => {
    if (args[0] === file) opens++
    return originalOpen(...args)
  }
  syncBuiltinESMExports()
  const afterAppend = [...expected, liteEntryOf(tail.trimEnd())]
  assert.deepEqual(await index.entries(file), afterAppend, '跨追加边界的 UTF-8 字符和末行读取正确')
  assert.equal(opens, 1, '有改动时同一个句柄核对头部并读取新增内容')
  ;(await index.entries(file)).pop()
  assert.deepEqual(await index.entries(file), afterAppend, '已缓存索引不受返回数组被修改影响')
  assert.equal(opens, 1, '文件版本不变时不重开文件')

  const beforeRewrite = await stat(file)
  const writer = await originalOpen(file, 'r+')
  try { await writer.write(Buffer.from('null'), 0, 4, beforeRewrite.size - tailBytes.length + tailBytes.indexOf('true')) }
  finally { await writer.close() }
  await utimes(file, beforeRewrite.atime, new Date(beforeRewrite.mtimeMs + 2000))
  assert.equal((await stat(file)).size, beforeRewrite.size)
  assert.deepEqual(await index.entries(file), [...expected, liteEntryOf(tail.trimEnd().replace('true', 'null'))], '文件头不变的等长改写也要重新索引')
  assert.equal(opens, 2)
  console.log('✓ 轻量会话索引按字节跳过普通正文，复用未变文件并识别等长改写')
} finally {
  fs.open = originalOpen
  syncBuiltinESMExports()
  await rm(dir, { recursive: true, force: true })
}
