import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const { splitPatch, RemoteClient } = await importTestBundle({
    stdin: {
      contents: `
        export { splitPatch } from './src/web-remote/src/api/patch'
        export { RemoteClient } from './src/web-remote/src/api/client'
      `,
      resolveDir: process.cwd(), loader: 'ts'
    },
    alias: { '@shared': './src/shared' }
  })

  const files = splitPatch([
    'diff --git a/a.sql b/a.sql', 'index 1..2 100644', '--- a/a.sql', '+++ b/a.sql', '@@ -1,2 +1,2 @@',
    ' select 1', '--- 旧注释', '+++ 新内容', '\\ No newline at end of file',
    'diff --git a/图 片.png b/图 片.png', 'Binary files a/图 片.png and b/图 片.png differ', ''
  ].join('\r\n'))
  ok(files.length === 2 && files[0].path === 'a.sql' && files[1].path === '图 片.png', '按文件拆开，路径里的空格保留')
  ok(files[0].added === 1 && files[0].removed === 1, '正文里以 -- / ++ 开头的行算改动，文件头不算')
  ok(files[0].lines.map((l) => l.kind).join() === 'ctx,del,add', '去掉文件头和「没有换行符」标记，第一段没有函数名就不留分隔行')
  ok(files[0].lines.map((l) => l.text).join('|') === 'select 1|-- 旧注释|++ 新内容', 'CRLF 补丁的行尾不带进正文')
  ok(files[1].omitted === 'binary' && files[1].lines.length === 0 && files[0].omitted === undefined, '二进制文件只标记类型，没有正文行')

  // 期望值写成「类型 行号 文字」，一眼能对上 git diff 原文
  const show = (file) => file.lines.map((l) => `${l.kind} ${l.no ?? '-'} ${l.text}`)
  const patchOf = (...body) => ['diff --git a/x.ts b/x.ts', '--- a/x.ts', '+++ b/x.ts', ...body, ''].join('\n')
  const one = (...body) => splitPatch(patchOf(...body))[0]

  const multi = one(
    '@@ -10,3 +20,4 @@ fn()', ' 甲', '-乙', '+丙', '+丁', ' 戊',
    '@@ -40,2 +51,2 @@', ' 己', '-庚', '+辛',
    '@@ -60,1 +71,1 @@ class A {', '-壬', '+癸'
  )
  assert.deepEqual(show(multi), [
    'hunk - fn()', 'ctx 20 甲', 'del 11 乙', 'add 21 丙', 'add 22 丁', 'ctx 23 戊',
    'hunk - ', 'ctx 51 己', 'del 41 庚', 'add 52 辛',
    'hunk - class A {', 'del 60 壬', 'add 71 癸'
  ])
  ok(multi.added === 4 && multi.removed === 3, '多段补丁：删除行用旧行号，其余用新行号，每段从自己的 @@ 重新起算')

  assert.deepEqual(show(one('@@ -1 +1 @@', '-旧', '+新')), ['del 1 旧', 'add 1 新'])
  assert.deepEqual(show(one('@@ -7 +9,2 @@', ' 甲', '+乙')), ['ctx 9 甲', 'add 10 乙'])
  ok(true, '@@ 省略行数时照样取到起始行号')

  assert.deepEqual(show(one('@@ -0,0 +1,2 @@', '+甲', '+乙')), ['add 1 甲', 'add 2 乙'])
  assert.deepEqual(show(one('@@ -1,2 +0,0 @@', '-甲', '-乙')), ['del 1 甲', 'del 2 乙'])
  ok(true, '新建和删除的文件从第 1 行数起')

  assert.deepEqual(show(one(
    '@@ -5,2 +5,3 @@', ' 甲', '-乙', '\\ No newline at end of file', '+乙', '+丙', '\\ No newline at end of file',
    '@@ -30,2 +31,2 @@', ' 丁', '\\ No newline at end of file', '-戊', '+己'
  )), ['ctx 5 甲', 'del 6 乙', 'add 6 乙', 'add 7 丙', 'hunk - ', 'ctx 31 丁', 'del 31 戊', 'add 32 己'])
  ok(true, '「没有换行符」标记不占行号')

  const body = ['@@ -3,3 +3,3 @@ 函数()', ' 甲', '-', '+  乙', ' ']
  assert.deepEqual(splitPatch(patchOf(...body).replaceAll('\n', '\r\n')), splitPatch(patchOf(...body)))
  assert.deepEqual(show(one(...body)), ['hunk - 函数()', 'ctx 3 甲', 'del 4 ', 'add 4   乙', 'ctx 5 '])
  ok(true, 'CRLF 与 LF 结果一致，空行也占行号，缩进保留')

  const pair = splitPatch(patchOf('@@ -8 +8 @@', '-甲', '+乙') + patchOf('@@ -2 +2 @@', '-丙', '+丁'))
  assert.deepEqual(pair.map(show), [['del 8 甲', 'add 8 乙'], ['del 2 丙', 'add 2 丁']])
  ok(pair[1].added === 1 && pair[1].removed === 1, '下一个文件重新判断首段，行号和计数不串')

  ok(splitPatch('').length === 0, '空补丁没有文件')

  // 电脑端 remoteSubagentRun 回的是 id；停止、合并、看改动都要拿它当 runId 传回去
  const client = Object.create(RemoteClient.prototype)
  client.call = async () => ({ runs: [{ id: 'sub-1', title: '审查', status: 'running' }] })
  const { runs } = await client.subagents('s-1')
  ok(runs[0].runId === 'sub-1' && runs[0].title === '审查', '子 Agent 的 id 映射成 runId')
})
