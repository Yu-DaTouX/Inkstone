import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import fs, { mkdtemp, rm } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const dir = await mkdtemp(join(tmpdir(), 'yan-reader-ranges-'))
const root = join(dir, 'session.jsonl')
const originalOpen = fs.open
const image = data => ({ type: 'image', mimeType: 'image/png', data })
const text = value => ({ type: 'text', text: value })
const imageA = 'A'.repeat(300 * 1024)
const imageB = 'B'.repeat(300 * 1024)
const imageC = 'C'.repeat(300 * 1024)
const record = (id, parentId, content) => JSON.stringify({ message: { role: 'user', content }, type: 'message', id, parentId })
const collect = calls => (mime, data) => {
  assert.equal(mime, 'image/png')
  assert.equal(data.length, imageA.length)
  calls.push(data[0])
  return `file:///fixture/${data[0]}.png`
}

try {
  process.env.YAN_HISTORY_CACHE_TTL_MS = '0'
  const module = join(dir, 'reader.mjs')
  await build({ entryPoints: ['src/main/session-reader.ts'], bundle: true, platform: 'node', format: 'esm', outfile: module })
  const { readSessionMessages, clearSessionReadCache } = await import(pathToFileURL(module))
  const first = record('active1', 'compact', [text('图一🙂'), image(imageA)])
  let firstByte, afterFirst
  const fixture = await originalOpen(root, 'wx')
  try {
    await fixture.write(JSON.stringify({ type: 'session', id: 'fixture', cwd: 'C:/synthetic' }) + '\r\n')
    await fixture.write(record('root', null, [text('起点')]) + '\r\n')
    const filler = 'x'.repeat(2 * 1024 * 1024)
    let parentId = 'root'
    for (let i = 0; i < 25; i++) {
      const id = `filler${i}`
      await fixture.write(JSON.stringify({ type: 'custom', customType: 'ignored', data: filler, id, parentId, timestamp: '2026-12-03T00:00:00Z' }) + '\r\n')
      parentId = id
    }
    await fixture.write(record('inactive', parentId, [text('废'.repeat(70000)), image(imageB)]) + '\r\n')
    await fixture.write(JSON.stringify({ type: 'compaction', id: 'compact', parentId, summary: '摘要', firstKeptEntryId: 'root', timestamp: '2026-12-03T00:00:00Z' }) + '\r\n')
    const firstStart = Number((await fixture.stat()).size)
    firstByte = firstStart + Buffer.byteLength(first.slice(0, first.indexOf(imageA)))
    await fixture.write(first + '\r\n')
    afterFirst = Number((await fixture.stat()).size)
    await fixture.write(record('active2', 'active1', [text('图二🙂末行无换行'), image(imageC)]))
  } finally { await fixture.close() }

  let ranges = []
  let readBytes = 0
  let rewrite = false
  fs.open = async (...args) => {
    const handle = await originalOpen(...args)
    if (args[0] !== root || args[1] !== 'r') return handle
    const read = handle.read.bind(handle)
    handle.read = async (buffer, offset, length, position) => {
      readBytes += length
      if (length > 256 * 1024) {
        ranges.push(position)
        if (rewrite && position === afterFirst) {
          rewrite = false
          const writer = await originalOpen(root, 'r+')
          try { await writer.write(Buffer.from('D'), 0, 1, firstByte) }
          finally { await writer.close() }
        }
      }
      return read(buffer, offset, length, position)
    }
    return handle
  }
  syncBuiltinESMExports()

  const calls = []
  const result = await readSessionMessages(root, { localizeImage: collect(calls) })
  assert.equal(ranges.length, 2, '只回读选中分支的两张大图所在记录')
  assert.deepEqual(calls, ['A', 'C'], '不本地化未选中分支的图片')
  assert.equal(result.compaction?.firstPostEntryId, 'active1')
  assert.equal(result.total, 4)
  assert.equal(result.truncated, 1, '仍统计未选中分支的截断')
  assert.deepEqual(result.messages.map(m => m.text), ['起点', '图一🙂', '图二🙂末行无换行'])
  assert.deepEqual(result.messages.slice(1).map(m => m.images?.[0]?.url), ['file:///fixture/A.png', 'file:///fixture/C.png'])

  ranges = []
  const explicitCalls = []
  const explicit = await readSessionMessages(root, { localizeImage: collect(explicitCalls), leafId: 'inactive' })
  assert.equal(ranges.length, 0, '显式叶子保持原文，不使用预览优化')
  assert.deepEqual(explicitCalls, ['B'])
  assert.equal(explicit.messages[1].text.length, 70000)

  ranges = []
  rewrite = true
  const changed = await readSessionMessages(root, { localizeImage: collect([]) })
  assert.equal(rewrite, false, '回读期间确实发生等长文件改写')
  assert.equal(ranges.length, 2, '发现版本变化后走单遍路径重试')
  assert.equal(changed.messages[1].images?.[0]?.url, 'file:///fixture/D.png', '不返回改写前已投影的旧图片')
  process.env.YAN_HISTORY_CACHE_TTL_MS = '30000'
  await readSessionMessages(root, { localizeImage: collect([]) })
  readBytes = 0
  const indexed = await readSessionMessages(root, { localizeImage: collect([]), leafId: 'inactive' })
  assert.deepEqual(indexed, explicit)
  assert.ok(readBytes < 1024 * 1024, '按索引回读旧支，跳过 50 MiB 的无关记录')
  console.log('indexed bytes', readBytes)
  const active = await readSessionMessages(root, { localizeImage: collect([]), leafId: 'active2' })
  assert.equal(active.compaction.firstPostEntryId, 'active1')
  assert.equal(active.messages.at(-1).text, '图二🙂末行无换行')
  clearSessionReadCache()
  assert.deepEqual(await readSessionMessages(root, { localizeImage: collect([]), leafId: 'active2' }), active)
  await fs.appendFile(root, '\n' + record('extra', 'inactive', [text('新追加')]))
  const updated = await readSessionMessages(root, { localizeImage: collect([]), leafId: 'extra' })
  assert.equal(updated.messages.at(-1).text, '新追加')
  console.log('test-session-reader-image-ranges 通过')
} finally {
  fs.open = originalOpen
  syncBuiltinESMExports()
  await rm(dir, { recursive: true, force: true })
}
