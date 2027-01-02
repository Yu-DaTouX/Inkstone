import { runSuite } from './lib/test-suite.mjs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile) => {
  const { ProjectMemory } = await compile('src/main/memory/project-memory.ts')
  const { MemoryOrganizer } = await compile('src/main/memory/memory-organizer.ts')
  const base = await mkdtemp(join(tmpdir(), 'memory-results-'))
  const now = Date.parse('2026-12-20T10:00:00.000Z')
  const say = '改代码前先出方案让我确认'
  let worlds = 0

  const world = async (talk, reply) => {
    const dir = join(base, String(worlds++))
    const sessions = join(dir, 'sessions')
    await mkdir(sessions, { recursive: true })
    const utterances = []
    for (const [id, entries] of Object.entries(talk)) {
      const rows = entries.map(([entryId, at], i) => ({ type: 'message', id: entryId, parentId: entries[i - 1]?.[0] ?? null, timestamp: at, message: { role: 'user', content: say } }))
      await writeFile(join(sessions, `${id}.jsonl`), [{ type: 'session', id, cwd: 'repo' }, ...rows].map((row) => JSON.stringify(row)).join('\n') + '\n')
      utterances.push(...entries.map(([entryId, at]) => ({ path: join(sessions, `${id}.jsonl`), entryId, at: Date.parse(at), text: say })))
    }
    const memory = new ProjectMemory({ root: join(dir, 'memory'), sessions, readonly: false, now: () => now, resolveProject: async () => 'P' })
    await memory.manage({ action: 'configure', enabled: true })
    const organizer = new MemoryOrganizer({
      memory, sessionsRoot: sessions, isIdle: () => true, now: () => now,
      getSettings: async () => ({ memoryOrganizeModel: 'fixture/small' }),
      listSessions: async () => Object.keys(talk).map((id) => ({ id, path: join(sessions, `${id}.jsonl`), cwd: 'repo', projectId: 'P' })),
      recentUserMessages: async () => utterances,
      invokeModel: async () => ({ text: await reply(memory), model: 'fixture/small', durationMs: 1 })
    })
    return { memory, organize: () => organizer.run({ manual: true }) }
  }
  const answer = (cited) => JSON.stringify([{ text: '先出方案，同意后再改代码', category: 'workflow', scope: 'global', evidence: cited.map(([sessionId, entryId]) => ({ sessionId, entryId, quote: say })) }])

  try {
    // 整理要等模型一两分钟，这期间用户把上一轮的候选采纳了
    const busy = await world({ s1: [['m1', '2026-12-17T02:00:00Z']], s2: [['m2', '2026-12-18T02:00:00Z']], s3: [['m3', '2026-12-19T02:00:00Z']] }, async (memory) => {
      const [waiting] = (await memory.manage()).candidates
      if (waiting) await memory.manage({ action: 'candidate.accept', id: waiting.id })
      return answer([['s1', 'm1'], ['s2', 'm2'], ['s3', 'm3']])
    })
    await busy.organize()
    await busy.organize()
    const view = await busy.memory.manage()
    ok(view.items.length === 1 && view.candidates.length === 0, '整理途中已采纳的习惯不会又回到待确认', JSON.stringify(view.candidates.map((c) => c.text)))

    // 模型给同一会话引用了好几句，第三个会话排在第 6 条
    const wordy = await world({
      s1: [['a1', '2026-12-17T02:00:00Z'], ['a2', '2026-12-17T03:00:00Z'], ['a3', '2026-12-17T04:00:00Z']],
      s2: [['b1', '2026-12-18T02:00:00Z'], ['b2', '2026-12-18T03:00:00Z']],
      s3: [['c1', '2026-12-19T02:00:00Z']]
    }, async () => answer([['s1', 'a1'], ['s1', 'a2'], ['s1', 'a3'], ['s2', 'b1'], ['s2', 'b2'], ['s3', 'c1']]))
    const result = await wordy.organize()
    const [candidate] = (await wordy.memory.manage()).candidates
    ok(result.added === 1 && candidate?.evidence.length === 5 && candidate.sessionCount === 3, '依据超过 5 条时先保证每个会话都在，不因截断丢掉整条建议', JSON.stringify({ result, sessionCount: candidate?.sessionCount }))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
