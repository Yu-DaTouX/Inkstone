import fsp from 'node:fs/promises'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

const line = (text, role = 'user') => JSON.stringify({ type: 'message', timestamp: '2026-12-01T00:00:00.000Z', message: { role, content: text } })
const filler = Array.from({ length: 200 }, (_, i) => line(`填充 ${i} ${'abcdefghij'.repeat(20)}`, i % 2 ? 'assistant' : 'user')).join('\n')
const session = (marker) => `${JSON.stringify({ type: 'session', id: 'x' })}\n${line(marker)}\n${filler}\n`

function countReads() {
  const original = fsp.open
  const read = new Map()
  fsp.open = async (path, ...rest) => {
    const handle = await original(path, ...rest)
    const plain = handle.read.bind(handle)
    handle.read = async (...args) => {
      const result = await plain(...args)
      read.set(String(path), (read.get(String(path)) ?? 0) + result.bytesRead)
      return result
    }
    return handle
  }
  return { read, restore: () => { fsp.open = original } }
}

await runSuite(import.meta.url, async (ok, compile) => {
  const reads = countReads()
  // 默认导出上的替换要同步给具名导入，打包产物里的 open 才会走计数
  const { syncBuiltinESMExports } = await import('node:module')
  syncBuiltinESMExports()
  try {
    await withTestDir('yan-session-index-', async (dir) => {
      const { createSessionIndex } = await compile('src/main/session-index.ts')
      const sessionsDir = join(dir, 'sessions')
      const indexFile = join(dir, 'data', 'session-index.db')
      mkdirSync(join(sessionsDir, 'project'), { recursive: true })
      const files = Array.from({ length: 8 }, (_, i) => join(sessionsDir, i % 2 ? 'project' : '', `s${i}.jsonl`))
      files.forEach((path, i) => writeFileSync(path, session(`inkstone-hit 编号${i}`)))
      const options = { sessionsDir, indexFile }
      let index = createSessionIndex(options)
      const search = async (query, limit = 100) => {
        reads.read.clear()
        return index.search(query, limit)
      }
      const only = (result, path) => result.hits.length === 1 && result.hits[0].path === path

      const first = await search('inkstone-hit')
      ok(first.hits.length === files.length && first.total === files.length && reads.read.size === files.length, '首次建索引读全部会话')
      await search('填充')
      ok(reads.read.size === 0, '文件未变时新查询不读任何会话')
      ok((await search('INKSTONE-HIT')).hits.length === files.length, '不区分大小写')
      ok((await search('stone-h')).hits.length === files.length, '英文词中间的片段也能命中')
      ok((await search('编号3 填充 199')).hits.length === 1, '多个词分散在不同消息里，同一会话都出现才命中')

      index.close()
      index = createSessionIndex(options)
      ok((await search('inkstone-hit')).hits.length === files.length && reads.read.size === 0, '重启后沿用磁盘索引，不重读会话')

      const size = statSync(files[0]).size
      appendFileSync(files[0], `${line('追加的新内容 appended')}\n`)
      ok(only(await search('appended'), files[0]), '追加写入后按新内容命中')
      ok(reads.read.size === 1 && reads.read.get(files[0]) < size / 2, `追加只读新增部分与校验片段（${reads.read.get(files[0])} / ${size} 字节）`)
      ok((await search('编号0')).hits[0]?.matches === 1, '追加不会重复收录旧消息')

      const tail = line('半行写入 halfwritten')
      appendFileSync(files[1], tail.slice(0, 40))
      ok((await search('halfwritten')).hits.length === 0, '写到一半的末行先不收')
      appendFileSync(files[1], tail.slice(40))
      ok(only(await search('halfwritten'), files[1]), '末行写完整后收录，即使还没有换行符')
      appendFileSync(files[1], `\n${line('再下一条 following')}\n`)
      ok(only(await search('following'), files[1]) && (await search('halfwritten')).hits[0].matches === 1, '随后追加不丢也不重复')

      const before = statSync(files[2])
      const pinned = Math.floor(before.mtimeMs / 1000) - 3600
      utimesSync(files[2], pinned, pinned)
      await search('inkstone-hit')
      writeFileSync(files[2], session('inkstone-xyz 编号2'))
      utimesSync(files[2], pinned, pinned)
      ok(statSync(files[2]).size === before.size && only(await search('inkstone-xyz'), files[2]), '同大小改写并恢复 mtime 后按新内容命中')
      ok(!(await search('inkstone-hit')).hits.some((hit) => hit.path === files[2]), '改写后旧内容不再命中')

      writeFileSync(`${files[3]}.incoming`, session('inkstone-new 编号3'))
      renameSync(`${files[3]}.incoming`, files[3])
      ok(only(await search('inkstone-new'), files[3]), '同名替换后按新文件命中')
      writeFileSync(files[3], `${line('截短 truncated')}\n`)
      ok(only(await search('truncated'), files[3]) && (await search('inkstone-new')).hits.length === 0, '截短后整份重建')

      unlinkSync(files[4])
      const removed = await search('编号4')
      ok(removed.hits.length === 0 && removed.total === files.length - 1, '删掉的会话从索引移除')

      const long = join(sessionsDir, 'long.jsonl')
      writeFileSync(long, `${line('开头')}\n${line('长'.repeat(300_000))}\n${line('中段标记 middle-marker')}\n${line('长'.repeat(500_000))}\n`)
      ok(only(await search('middle-marker'), long), '超长会话的中段不再被截掉')

      const other = createSessionIndex(options)
      writeFileSync(join(sessionsDir, 'both.jsonl'), `${line('两个进程 concurrent')}\n`)
      await Promise.all([index.refresh(), other.refresh()])
      ok((await search('concurrent')).hits[0]?.matches === 1, '两个实例同时更新同一会话不会重复收录')
      other.close()

      index.close()
      writeFileSync(indexFile, 'not a database'.repeat(1000))
      index = createSessionIndex(options)
      ok(only(await search('appended'), files[0]), '索引文件损坏时自动重建')
      index.close()
      const bytes = readFileSync(indexFile)
      bytes.fill(0xff, 4096, Math.min(bytes.length, 4096 * 60))
      writeFileSync(indexFile, bytes)
      index = createSessionIndex(options)
      ok(only(await search('appended'), files[0]) && existsSync(indexFile), '索引中途损坏时自动重建')
      ok((await search('   ')).hits.length === 0, '空查询没有结果')
      index.close()
    })
  } finally {
    reads.restore()
    syncBuiltinESMExports()
  }
})
