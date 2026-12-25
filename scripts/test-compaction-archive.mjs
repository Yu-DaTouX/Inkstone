import './lib/test-isolate.mjs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `
        export * from './src/shared/compaction-archive'
        export * from './src/main/compaction-archive-store'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  const messages = [
    {
      id: 'm1',
      role: 'user',
      timestamp: Date.parse('2026-12-25T10:00:00Z'),
      text: '在 worktree `feat/alma-learnings` 下发布 v0.20.7，参考 https://github.com/Yu-DaTouX/Inkstone 里的 `src/main/agent.ts`。'
    },
    {
      id: 'm2',
      role: 'assistant',
      timestamp: Date.parse('2026-12-25T10:01:00Z'),
      text: '已检查提交 `2b121be64`，端口 `23001` 正常。',
      toolCalls: [
        {
          id: 'tc1',
          name: 'bash',
          args: { cmd: 'node scripts/verify-release.mjs --dir release/public' },
          output: 'FULL_UNTRUNCATED_TOOL_OUTPUT_LINE_1\nFULL_UNTRUNCATED_TOOL_OUTPUT_LINE_2'
        }
      ]
    }
  ]

  const ids = m.extractCompactionIdentifiers(messages)
  const tokens = ids.map((i) => i.token)
  ok(tokens.includes('feat/alma-learnings'), '抽取分支名标识')
  ok(tokens.includes('v0.20.7'), '抽取版本号标识')
  ok(tokens.includes('https://github.com/Yu-DaTouX/Inkstone'), '抽取 URL 标识')
  ok(tokens.includes('src/main/agent.ts'), '抽取源码路径标识')
  ok(tokens.includes('2b121be64'), '抽取 git commit hash 标识')

  const dir = mkdtempSync(join(tmpdir(), 'inkstone-compact-arc-'))
  try {
    const first = m.writeCompactionArchive('sess-42', messages, dir, new Date('2026-12-25T10:05:00Z'))
    ok(!!first && first.messageCount === 2, '成功落盘第 1 份压缩前归档')
    const raw = readFileSync(first.path, 'utf8')
    ok(raw.includes('FULL_UNTRUNCATED_TOOL_OUTPUT_LINE_2'), '归档完整保留未截断工具输出')
    ok(raw.includes('## Identifiers'), '归档包含 Identifiers 核对段落')

    const second = m.writeCompactionArchive('sess-42', messages, dir, new Date('2026-12-25T10:10:00Z'))
    const listed = m.listCompactionArchives('sess-42', dir)
    ok(listed.length === 2 && listed[0] === first.path && listed[1] === second.path, '多次压缩按序号累积保留全部历史归档路径')

    const hint = m.formatCompactionArchiveHint(listed, first.identifiers)
    ok(hint.includes(first.path) && hint.includes(second.path) && hint.includes('<identifiers>'), '提示块确定性列出全部归档路径与 <identifiers> 清单')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
