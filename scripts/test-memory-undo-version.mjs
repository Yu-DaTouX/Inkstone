import { runSuite } from './lib/test-suite.mjs'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile) => {
  const { ProjectMemory } = await compile('src/main/memory/project-memory.ts')
  const base = await mkdtemp(join(tmpdir(), 'memory-undo-'))
  const sessions = join(base, 'sessions')
  await mkdir(sessions)
  let ahead = 0
  const mem = new ProjectMemory({ root: join(base, 'memory'), sessions, readonly: false, now: () => Date.now() + ahead, resolveProject: async () => 'A' })
  const file = join(sessions, 's.jsonl')
  const quote = '以后回答先给结论再展开细节'
  await writeFile(file, JSON.stringify({ type: 'session', id: 's', cwd: 'project' }) + '\n')
  await appendFile(file, JSON.stringify({ type: 'message', id: 'u1', parentId: null, timestamp: new Date().toISOString(), message: { role: 'user', content: quote } }) + '\n')
  const text = async (id) => (await mem.manage()).items.find((i) => i.id === id)?.text

  try {
    await mem.manage({ action: 'configure', enabled: true })
    const ctx = await mem.begin('project', 's', file, null, () => true)
    const write = (input) => mem.use(ctx, { action: 'write', category: 'workflow', scope: 'global', quote, ...input }, 'u1')

    // 「已记住」旁的撤销按会话记在界面里；分叉或续接出的会话重新显示同一行，按钮又能点
    const old = await write({ text: '和我沟通一律使用中文' })
    const changed = await write({ id: old.id, version: old.version, text: '回答先给结论再展开细节' })
    await mem.manage({ action: 'undo', id: changed.id, version: changed.version })
    ok(await text(old.id) === '和我沟通一律使用中文', '撤销替换后回到旧说法')
    const again = await mem.manage({ action: 'undo', id: changed.id, version: changed.version }).then(() => '通过', (e) => String(e))
    ok(await text(old.id) === '和我沟通一律使用中文' && /missing or changed/.test(again), '同一个撤销再点一次不会把恢复出来的旧习惯删掉', again)

    // 忘掉后恢复更早的说法，再点对话里新说法那行的撤销
    const first = await write({ text: '改动前先写清背景和影响范围' })
    const second = await write({ id: first.id, version: first.version, text: '提交说明都用一句话讲完' })
    await mem.manage({ action: 'forget', id: second.id, version: second.version })
    await mem.manage({ action: 'restore', archivedId: second.replacedArchivedId })
    ok(await text(first.id) === '改动前先写清背景和影响范围', '忘掉后可以恢复更早的说法')
    const late = await mem.manage({ action: 'undo', id: second.id, version: second.version }).then(() => '通过', (e) => String(e))
    ok(await text(first.id) === '改动前先写清背景和影响范围' && /missing or changed/.test(late), '新说法的撤销按钮删不掉用户恢复的旧说法', late)

    // 旧说法只留 30 天；过期后再点撤销，不能把现在这条也删了
    const early = await write({ text: '提交前先跑一遍同前缀的单测' })
    const later = await write({ id: early.id, version: early.version, text: '界面改动都要附上截图再交付' })
    ahead = 31 * 86_400_000
    const expired = await mem.manage({ action: 'undo', id: later.id, version: later.version }).then(() => '通过', (e) => String(e))
    ok(await text(early.id) === '界面改动都要附上截图再交付' && /expired/.test(expired), '旧说法过期后点撤销，现在这条还在', expired)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
