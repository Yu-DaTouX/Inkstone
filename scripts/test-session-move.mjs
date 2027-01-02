import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { build } from 'esbuild'
import fsp, { readFile, readdir, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

export async function runSessionMoveTests(ok) {
  await build({ entryPoints: ['src/main/session-move.ts'], outfile: 'out/test/session-move.mjs', bundle: true, format: 'esm', platform: 'node', packages: 'external', logLevel: 'silent' })
  const { withSessionHeaderCwd, sessionHeaderCwd, rewriteSessionCwd } = await import(pathToFileURL('out/test/session-move.mjs').href)

  const header = { type: 'session', version: 3, id: 'abc', timestamp: '2026-10-08T00:00:00.000Z', cwd: 'C:\\old\\proj' }
  const body = [JSON.stringify(header), '{"type":"message","id":"1","message":{"role":"user","content":"你好"}}', '']
  const lf = body.join('\n')
  const crlf = body.join('\r\n')

  const moved = withSessionHeaderCwd(lf, 'D:\\new\\proj')
  ok(sessionHeaderCwd(moved) === 'D:\\new\\proj', '首行 cwd 改成新目录')
  ok(moved.slice(moved.indexOf('\n')) === lf.slice(lf.indexOf('\n')), '首行之后逐字保留')
  ok(Object.keys(JSON.parse(moved.split('\n')[0])).join(',') === Object.keys(header).join(','), '会话头字段顺序不变')
  const movedCrlf = withSessionHeaderCwd(crlf, 'D:\\new\\proj')
  ok(movedCrlf.split('\n')[0].endsWith('\r') && movedCrlf.slice(movedCrlf.indexOf('\n')) === crlf.slice(crlf.indexOf('\n')), 'CRLF 文件保持 CRLF')
  ok(sessionHeaderCwd(withSessionHeaderCwd(JSON.stringify(header), 'E:\\x')) === 'E:\\x', '只有一行的会话文件也能改')

  let threw = false
  try { withSessionHeaderCwd('{"type":"message"}\n', 'x') } catch { threw = true }
  ok(threw, '首行不是会话头就拒绝')
  threw = false
  try { withSessionHeaderCwd('not json\n', 'x') } catch { threw = true }
  ok(threw, '首行不是 JSON 就拒绝')

  await withTestDir('yan-session-move-', async (dir) => {
    const file = join(dir, 'session.jsonl')
    await writeFile(file, lf, 'utf8')
    const result = await rewriteSessionCwd(file, 'D:\\new\\proj')
    ok(result.previousCwd === 'C:\\old\\proj', '返回原来的工作目录')
    ok(sessionHeaderCwd(await readFile(file, 'utf8')) === 'D:\\new\\proj', '文件里的会话头已改写')
    ok((await readdir(dir)).length === 1, '没有留下临时文件')
    const bad = join(dir, 'bad.jsonl')
    await writeFile(bad, '{"type":"message"}\n', 'utf8')
    let failed = false
    try { await rewriteSessionCwd(bad, 'x') } catch { failed = true }
    ok(failed && (await readFile(bad, 'utf8')) === '{"type":"message"}\n' && (await readdir(dir)).length === 2, '改写失败时原文件不动、不留临时文件')

    // 改名先于内容落盘时断电，整份会话会变成 NUL：换上去之前内容必须已经刷盘
    const { open, writeFile: write, rename } = fsp
    const flushed = new Set()
    const unflushed = []
    fsp.open = async (path, ...rest) => {
      const handle = await open(path, ...rest)
      const sync = handle.sync.bind(handle)
      handle.sync = async () => { await sync(); flushed.add(String(path)) }
      return handle
    }
    fsp.writeFile = async (path, data, options) => {
      await write(path, data, options)
      if (options?.flush) flushed.add(String(path))
    }
    fsp.rename = async (from, to) => {
      if (!flushed.has(String(from))) unflushed.push(String(to))
      return rename(from, to)
    }
    syncBuiltinESMExports()
    try {
      await rewriteSessionCwd(file, 'E:\\later')
    } finally {
      Object.assign(fsp, { open, writeFile: write, rename })
      syncBuiltinESMExports()
    }
    ok(sessionHeaderCwd(await readFile(file, 'utf8')) === 'E:\\later' && unflushed.length === 0, '替换原会话前新内容已刷盘，断电不会丢掉整份会话', unflushed.join())
  })
}

await runSuite(import.meta.url, async (ok) => {
  await runSessionMoveTests(ok)
})
