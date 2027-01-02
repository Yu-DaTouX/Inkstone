import { runSuite } from './lib/test-suite.mjs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile) => {
  const { ProjectMemory } = await compile('src/main/memory/project-memory.ts')
  const base = await mkdtemp(join(tmpdir(), 'memory-restore-'))
  const sessions = join(base, 'sessions')
  await mkdir(sessions)
  const mem = new ProjectMemory({ root: join(base, 'memory'), sessions, readonly: false, resolveProject: async () => 'A' })
  const open = async (id, content) => {
    const file = join(sessions, `${id}.jsonl`)
    const rows = [{ type: 'session', id, cwd: 'project' }, { type: 'message', id: `${id}-u1`, parentId: null, timestamp: new Date().toISOString(), message: { role: 'user', content } }]
    await writeFile(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
    return { content, ctx: await mem.begin('project', id, file, null, () => true) }
  }
  const say = ({ ctx, content }, input) => mem.use(ctx, { action: 'write', category: 'workflow', scope: 'global', text: content, quote: content, ...input }, null)

  try {
    await mem.manage({ action: 'configure', enabled: true })
    const manual = (await mem.manage({ action: 'add', text: '回答一律使用简体中文', category: 'workflow', scope: 'global' })).items[0]
    const first = await say(await open('one', '以后提交前先跑一遍相关单测'), {})
    const two = await open('two', '以后先给结论再展开细节')
    const swapped = []
    for (const item of [manual, first]) swapped.push(await say(two, { id: item.id, version: item.version, text: `改成新的说法${swapped.length}` }))
    for (const { replacedArchivedId } of swapped) await mem.manage({ action: 'restore', archivedId: replacedArchivedId })

    const view = await mem.manage()
    const restored = (id) => view.items.find((item) => item.id === id)
    ok(restored(manual.id).text === '回答一律使用简体中文' && restored(manual.id).provenance === 'manual', '恢复手动加的习惯后仍算手动加的', JSON.stringify(restored(manual.id)))
    const quotes = (await mem.manage({ action: 'inspect', id: first.id, version: restored(first.id).version })).evidenceQuotes.map((item) => item.quote)
    ok(quotes.join() === '以后提交前先跑一遍相关单测', '恢复后的原话对应恢复出来的说法', quotes.join())
    const tied = async (id) => (await mem.exclusiveItemsForSessions(new Set([id]))).map((item) => item.id)
    ok((await tied('two')).length === 0 && (await tied('one')).join() === first.id, '删除改过它的那个会话时，不会建议连带忘掉恢复出来的习惯', JSON.stringify({ two: await tied('two'), one: await tied('one') }))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
