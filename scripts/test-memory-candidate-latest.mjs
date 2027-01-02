import { runSuite } from './lib/test-suite.mjs'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile) => {
  const { ProjectMemory } = await compile('src/main/memory/project-memory.ts')
  const base = await mkdtemp(join(tmpdir(), 'memory-latest-'))
  const sessions = join(base, 'sessions')
  await mkdir(sessions)
  const mem = new ProjectMemory({ root: join(base, 'memory'), sessions, readonly: false, resolveProject: async () => 'A' })
  const file = join(sessions, 's.jsonl')
  const said = ['以后提交代码前要先跑一遍完整单测', '改主意了，以后提交代码前不要先跑一遍完整单测']

  try {
    await writeFile(file, JSON.stringify({ type: 'session', id: 's', cwd: 'project' }) + '\n')
    await mem.manage({ action: 'configure', enabled: true })
    const replies = []
    for (const [i, content] of said.entries()) {
      await appendFile(file, JSON.stringify({ type: 'message', id: `u${i}`, parentId: i ? `u${i - 1}` : null, timestamp: new Date().toISOString(), message: { role: 'user', content } }) + '\n')
      const ctx = { ...(await mem.begin('project', 's', file, null, () => true)), tainted: true }
      replies.push(await mem.use(ctx, { action: 'write', category: 'workflow', scope: 'global', text: content.replace('改主意了，', ''), quote: content }, `u${i}`))
    }
    const { candidates } = await mem.manage()
    ok(candidates.length === 1 && candidates[0].text === replies[1].text, '对话里显示已放入待确认的新说法，就是待确认列表里的内容', JSON.stringify(candidates.map((c) => c.text)))
    const { items } = await mem.manage({ action: 'candidate.accept', id: candidates[0].id })
    ok(items.length === 1 && items[0].text.includes('不要先跑'), '采纳后生效的是最后一次说法', JSON.stringify(items.map((i) => i.text)))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
