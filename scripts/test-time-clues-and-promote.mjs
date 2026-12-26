import './lib/test-isolate.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `
        export * from './src/shared/time-clues'
        export { ProjectMemory } from './src/main/memory/project-memory'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  const now = new Date('2026-12-25T10:00:00+11:00').getTime()
  const messages = [
    { path: '/s/1.jsonl', role: 'user', at: now, text: '明天要发 0.20.7 版本，记得核对「倒后镜」足迹。' },
    { path: '/s/1.jsonl', role: 'assistant', at: now + 1000, text: '好的，之后要做自动化脚本也可以考虑。' },
    { path: '/s/2.jsonl', role: 'user', at: now + 2000, text: '如果之后有空可以考虑加个主题。不过下周三之前之后要修完「倒后镜」的过滤问题。' },
    { path: '/s/2.jsonl', role: 'user', at: now + 3000, text: '2026-12-25 今天先把 `ThreadLedger` 合并了。' },
    { path: '/s/3.jsonl', role: 'user', at: now + 4000, text: '跨端测试继续对齐 `ThreadLedger`。' }
  ]

  const res = m.buildSessionClues(messages, now)
  ok(res.clues.some((c) => c.date === '2026-12-25' && c.bucket === 'today'), '识别今天日期线索并归入 today 桶')
  ok(res.clues.some((c) => c.date === '2026-12-26' && c.bucket === 'this-week'), '识别相对词“明天”为 2026-12-26')
  ok(res.clues.some((c) => c.date === '2026-12-30' && c.bucket === 'next-week'), '识别“下周三”并归入 next-week 桶')

  const said = (iso, text) => m.extractTimeClues([{ path: '/s/y.jsonl', role: 'user', at: Date.parse(iso), text }], Date.parse(iso))[0]?.date
  ok(said('2026-12-26T10:00:00+11:00', '1月5日上线') === '2027-01-05', '年底说一月，算下一年')
  ok(said('2027-01-03T10:00:00+11:00', '12月28日改过一次') === '2026-12-28', '年初说十二月，算上一年')
  ok(said('2026-12-26T10:00:00+11:00', '2026年1月5日上线') === undefined, '写了年份就按写的算')

  ok(res.todos.length === 1 && res.todos[0].excerpt.includes('倒后镜'), '克制待办只采纳用户明确延后意图，过滤助手回复与“如果”假设句')

  ok(res.terms.some((t) => t.term === '倒后镜' && t.occurrences === 2 && t.sessions === 2), '识别跨会话反复出现的中文称呼候选')
  ok(res.terms.some((t) => t.term === 'ThreadLedger' && t.occurrences === 2 && t.sessions === 2), '识别跨会话反复出现的代码符号称呼候选')

  // 验证克制式记忆转正（action: 'promote'）
  const dir = mkdtempSync(join(tmpdir(), 'inkstone-promote-'))
  try {
    const pm = new m.ProjectMemory({
      root: join(dir, 'mem'),
      sessions: join(dir, 'sessions'),
      readonly: false,
      resolveProject: async () => undefined
    })
    await pm.manage({ action: 'configure', enabled: true })
    const view = await pm.manage({
      action: 'promote',
      title: '倒后镜足迹',
      text: '下周三之前之后要修完「倒后镜」的过滤问题',
      kind: 'note',
      scope: 'global',
      anchors: ['倒后镜'],
      sourceFile: join(dir, 'sessions', '2.jsonl')
    })
    ok(view.items.some((item) => item.title === '倒后镜足迹' && item.kind === 'note' && item.scope === 'global'), '用户确认后可将候选记忆正式转正入库')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
