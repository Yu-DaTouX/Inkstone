import { runSuite } from './lib/test-suite.mjs'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile) => {
  const { ProjectMemory } = await compile('src/main/memory/project-memory.ts')
  const base = await mkdtemp(join(tmpdir(), 'memory-candidate-'))
  const sessions = join(base, 'sessions')
  await mkdir(sessions)
  const mem = new ProjectMemory({ root: join(base, 'memory'), sessions, readonly: false, resolveProject: async (cwd) => cwd })
  const quote = '这个项目以后提交前先跑一遍完整单测'

  try {
    await mem.manage({ action: 'configure', enabled: true })
    const open = async (id, cwd, tainted = true) => {
      const file = join(sessions, `${id}.jsonl`)
      await writeFile(file, JSON.stringify({ type: 'session', id, cwd }) + '\n')
      await appendFile(file, JSON.stringify({ type: 'message', id: `${id}-u1`, parentId: null, timestamp: new Date().toISOString(), message: { role: 'user', content: quote } }) + '\n')
      return { ...(await mem.begin(cwd, id, file, null, () => true)), tainted }
    }
    const say = async (ctx, input) => mem.use(ctx, { action: 'write', category: 'project', quote, ...input }, null).catch((error) => ({ error: String(error) }))
    const rule = '提交前先跑一遍完整单测'

    // 两个项目各说了一遍同样的约定，本轮都读过网页，所以都进待确认
    const a = await say(await open('a1', 'A'), { text: rule })
    const b = await say(await open('b1', 'B'), { text: rule })
    for (const id of new Set([a.candidateId, b.candidateId])) await mem.manage({ action: 'candidate.accept', id })
    const resident = async (id, cwd) => (await open(id, cwd, false)).profile.includes(rule)
    ok(await resident('a2', 'A') && await resident('b2', 'B'), '两个项目各自的同一条约定采纳后都生效', JSON.stringify({ a, b }))

    // 另一个项目已经记住同样的约定时，本项目的仍能进待确认
    const c = await say(await open('c1', 'C'), { text: rule })
    ok(c.queued === true, '别的项目记过同样的约定，不算本项目已经记住', JSON.stringify(c))

    const again = await say(await open('c2', 'C'), { text: `${rule}。` })
    ok(again.candidateId === c.candidateId, '同一项目里重复说的仍合并成一条', JSON.stringify(again))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
