import './lib/test-isolate.mjs'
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
  ok(files[0].lines.map((l) => l.kind).join() === 'hunk,ctx,del,add', '去掉文件头和「没有换行符」标记')
  ok(files[1].lines[0]?.text === '二进制文件', '二进制文件只说明类型')
  ok(splitPatch('').length === 0, '空补丁没有文件')

  // 电脑端 remoteSubagentRun 回的是 id；停止、合并、看改动都要拿它当 runId 传回去
  const client = Object.create(RemoteClient.prototype)
  client.call = async () => ({ runs: [{ id: 'sub-1', title: '审查', status: 'running' }] })
  const { runs } = await client.subagents('s-1')
  ok(runs[0].runId === 'sub-1' && runs[0].title === '审查', '子 Agent 的 id 映射成 runId')
})
