import './lib/test-isolate.mjs'
import { mkdtemp, mkdir, writeFile, readFile, utimes, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

await runSuite(import.meta.url, async (ok, compile) => {
  const dir = await mkdtemp(join(tmpdir(), 'yan-summary-sessions-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'yan-summary-data-'))
  process.env.YAN_SESSIONS_DIR = dir
  process.env.YAN_DATA_DIR = dataDir
  const cacheFile = join(dataDir, 'session-summaries.json')
  const project = join(dir, '--C--Work--')
  await mkdir(project, { recursive: true })

  const line = (o) => JSON.stringify(o) + '\n'
  const body = (id, text) => line({ type: 'session', version: 3, id, timestamp: '2026-11-01T00:00:00.000Z', cwd: 'C:\\Work' })
    + line({ type: 'message', id: 'm1', parentId: null, timestamp: '2026-11-01T00:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text }] } })
  const a = join(project, 'a.jsonl')
  const b = join(project, 'b.jsonl')
  await writeFile(a, body('sa', 'alpha title'), 'utf8')
  await writeFile(b, body('sb', 'bravo title'), 'utf8')
  const stamp = new Date('2026-11-02T00:00:00Z')
  await utimes(a, stamp, stamp)
  await utimes(b, stamp, stamp)

  const first = await compile('src/main/sessions.ts')
  const listed = await first.listSessions(200)
  ok(listed.length === 2 && listed.some((s) => s.title === 'alpha title'), '首次读取得到两个会话')
  await sleep(2200)
  ok(existsSync(cacheFile), '摘要缓存在短暂延迟后落盘')
  const doc = JSON.parse(await readFile(cacheFile, 'utf8'))
  ok(doc.version === 1 && doc.entries.length === 2, '缓存记录两个会话', JSON.stringify(doc).slice(0, 200))

  await writeFile(a, body('sa', 'ALPHA TITLE'), 'utf8')
  await utimes(a, stamp, stamp)
  const restarted = await compile('src/main/sessions.ts')
  const again = await restarted.listSessions(200)
  ok(again.find((s) => s.id === 'sa')?.title === 'alpha title', '重启后修改时间与大小不变时直接用缓存，不读文件')

  const later = new Date('2026-11-03T00:00:00Z')
  await utimes(a, later, later)
  const changed = await restarted.listSessions(200)
  ok(changed.find((s) => s.id === 'sa')?.title === 'ALPHA TITLE', '修改时间变化后重新读取')

  await writeFile(b, body('sb', 'bravo title, now longer'), 'utf8')
  const cachedB = doc.entries.find((e) => e.path === b)
  await utimes(b, stamp, stamp)
  ok((await stat(b)).mtimeMs === cachedB.mtimeMs, '构造：修改时间与缓存一致')
  const grown = await restarted.listSessions(200)
  ok(grown.find((s) => s.id === 'sb')?.title === 'bravo title, now longer', '修改时间相同但大小变化时重新读取')

  await restarted.deleteSession(b)
  await sleep(2200)
  const afterDelete = JSON.parse(await readFile(cacheFile, 'utf8'))
  ok(afterDelete.entries.length === 1 && afterDelete.entries[0].path === a, '删除会话后缓存同步去掉该条')

  const otherLang = { ...afterDelete, lang: afterDelete.lang === 'zh' ? 'en' : 'zh', entries: afterDelete.entries.map((e) => ({ ...e, summary: { ...e.summary, title: 'stale' } })) }
  await writeFile(cacheFile, JSON.stringify(otherLang), 'utf8')
  const langSwitched = await compile('src/main/sessions.ts')
  ok((await langSwitched.listSessions(200)).find((s) => s.id === 'sa')?.title === 'ALPHA TITLE', '界面语言不同的缓存整份作废')

  await writeFile(cacheFile, '{broken', 'utf8')
  const broken = await compile('src/main/sessions.ts')
  ok((await broken.listSessions(200)).length === 1, '缓存损坏时照常读取文件')
})
