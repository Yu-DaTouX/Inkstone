import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { build } from 'esbuild'
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function runSessionArchiveTests(ok) {
  await build({ entryPoints: ['src/shared/session-archive.ts'], outfile: 'out/test/session-archive.mjs', bundle: true, format: 'esm', platform: 'neutral', logLevel: 'silent' })
  const { selectAutoArchive, normalizeAutoArchiveDays, effectiveAutoArchiveDays } = await import(pathToFileURL('out/test/session-archive.mjs').href)
  const DAY = 86_400_000
  const now = 100 * DAY
  const mk = (id, ageDays, extra = {}) => ({ id, path: `C:/s/${id}.jsonl`, updatedAt: now - ageDays * DAY, ...extra })

  ok(normalizeAutoArchiveDays(7) === 7 && normalizeAutoArchiveDays(7.9) === 7, '天数：小数向下取整')
  ok(normalizeAutoArchiveDays(0) === 0 && normalizeAutoArchiveDays(-3) === 0 && normalizeAutoArchiveDays('7') === 0 && normalizeAutoArchiveDays(NaN) === 0, '天数：0、负数、非数字都当「从不」')
  ok(normalizeAutoArchiveDays(9999) === 365, '天数：封顶 365')
  ok(effectiveAutoArchiveDays({}) === 7 && effectiveAutoArchiveDays(null) === 7 && effectiveAutoArchiveDays({ autoArchiveDays: 0 }) === 0 && effectiveAutoArchiveDays({ autoArchiveDays: 14 }) === 14, '自动归档：没设置时默认 7 天，用户选「从不」仍是 0')

  const items = [mk('old', 10), mk('fresh', 1), mk('edge', 7), mk('pinned', 30, { pinned: true }), mk('done', 30, { archivedAt: 5 }), mk('busy', 30), mk('active', 30, { lastActivityAt: now - DAY })]
  const pick = (days, busy = []) => selectAutoArchive(items, { days, now, busyFiles: busy }).sort().join()
  ok(pick(0) === '', '关闭时什么都不选')
  ok(pick(7, ['C:/s/busy.jsonl']) === 'old', '7 天：只选闲置超过 7 天、没置顶、没归档、没运行实例的；正好 7 天不算')
  ok(pick(7) === 'busy,old', '没有运行实例时 busy 也在候选里')
  ok(pick(7, ['c:\\s\\BUSY.jsonl']) === 'old', '运行实例的路径按归一化比较（盘符与斜杠大小写不影响）')
  ok(pick(7, [undefined]) === 'busy,old', '运行实例没有会话文件时不报错')
  ok(pick(60) === '', '60 天：都不够久')
  ok(selectAutoArchive(items, { days: 7, now, busyFiles: [] }).includes('active') === false, '最近有活动（lastActivityAt）的不选，哪怕 updatedAt 很旧')

  await withTestDir('yan-auto-archive-sweep-', async (sweepDir) => {
    await build({ entryPoints: ['src/main/session-auto-archive.ts'], outfile: join(sweepDir, 'sweep.mjs'), bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' })
    const { runAutoArchiveSweep, AUTO_ARCHIVE_SWEEP_INTERVAL_MS } = await import(pathToFileURL(join(sweepDir, 'sweep.mjs')).href)
    const archived = []
    const archive = async (ids) => {
      archived.push(ids)
    }
    const run = (extra) => runAutoArchiveSweep({ sessions: items, days: 7, busyFiles: [], archive, now, ...extra })

    ok(AUTO_ARCHIVE_SWEEP_INTERVAL_MS === 6 * 60 * 60 * 1000, '自动归档每 6 小时一次')
    ok((await runAutoArchiveSweep({ sessions: items, days: 0, busyFiles: [], archive, now })).join() === '' && archived.length === 0, '关闭自动归档时不写盘')
    ok((await run({ busyFiles: ['C:/s/busy.jsonl'] })).join() === 'old', '只归档闲置够久且没有运行实例的会话')
    ok(archived.length === 1 && archived[0].join() === 'old', '归档结果通过回调落盘一次')
    archived.length = 0
    ok((await run({ archive: async () => { throw new Error('disk full') } })).length === 0, '归档失败只放弃，不把错误抛给调用方')
  })

  await withTestDir('yan-auto-archive-snooze-', async (root) => {
    const sessions = join(root, 'sessions'), file = join(sessions, '--p--', 'later.jsonl'), id = 'session-later'
    await mkdir(dirname(file), { recursive: true })
    const last = Date.now() - 6 * DAY
    await writeFile(file, [{ type: 'session', id, cwd: root, timestamp: new Date(last).toISOString() },
      { type: 'message', id: 'm1', parentId: null, timestamp: new Date(last).toISOString(), message: { role: 'user', content: '周一再看' } }].map((line) => JSON.stringify(line)).join('\n') + '\n')
    const saved = { YAN_SESSIONS_DIR: process.env.YAN_SESSIONS_DIR, YAN_DATA_DIR: process.env.YAN_DATA_DIR }
    Object.assign(process.env, { YAN_SESSIONS_DIR: sessions, YAN_DATA_DIR: join(root, 'yan') })
    try {
      await build({
        stdin: { contents: `
          export { listSessionArchiveCandidates } from './src/main/sessions'
          export { archiveSessionsBatch, isSessionArchived, setSessionFlags } from './src/main/session-layout'
          export { runAutoArchiveSweep } from './src/main/session-auto-archive'`, resolveDir: process.cwd() },
        outfile: join(root, 'snooze.mjs'), bundle: true, format: 'esm', platform: 'node', logLevel: 'silent'
      })
      const M = await import(pathToFileURL(join(root, 'snooze.mjs')).href)
      const sweep = async (at) => M.runAutoArchiveSweep({ sessions: await M.listSessionArchiveCandidates([]), days: 7, busyFiles: [], archive: M.archiveSessionsBatch, now: at })
      const wake = Date.now() + 3 * DAY
      await M.setSessionFlags({ sessionId: id, sessionFile: file, cwd: root }, { snoozedUntil: wake })
      await sweep(Date.now() + 2 * DAY)
      ok(!await M.isSessionArchived(id), '设了「稍后」的会话在醒来前不会被自动归档')
      await sweep(wake + DAY)
      ok(!await M.isSessionArchived(id), '刚醒来的会话要露面，不会马上被自动归档')
      await sweep(wake + 8 * DAY)
      ok(await M.isSessionArchived(id), '醒来后仍闲置满天数才自动归档')
    } finally {
      for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value
    }
  })

  await build({ entryPoints: ['src/shared/session-compress.ts'], outfile: 'out/test/session-compress.mjs', bundle: true, format: 'esm', platform: 'neutral', logLevel: 'silent' })
  const { selectCompressible, COMPRESS_MIN_BYTES } = await import(pathToFileURL('out/test/session-compress.mjs').href)
  const big = COMPRESS_MIN_BYTES * 4
  const cand = (name, ageDays, extra = {}) => ({ path: `C:/s/${name}.jsonl`, eligible: true, size: big, mtimeMs: now - ageDays * DAY, ...extra })
  const pool = [cand('idle', 10), cand('fresh', 2), cand('edge', 7), cand('live', 10, { eligible: false }), cand('tiny', 30, { size: 1000 }), cand('busy', 30), cand('opened', 30, { lastOpenedAt: now - DAY }), cand('same', 30), cand('grown', 30)]
  const done = new Map([['c:/s/same.jsonl', { size: big, mtimeMs: now - 30 * DAY }], ['c:/s/grown.jsonl', { size: big - 5, mtimeMs: now - 30 * DAY }]])
  const chosen = (busy = [], d = new Map()) => selectCompressible(pool, { now, busyFiles: busy, done: d }).map((p) => p.slice(5, -6)).sort().join()
  ok(chosen() === 'busy,grown,idle,same', '压缩：只选已归档、闲置满 7 天、够大的会话；正好 7 天、最近打开过、未归档、过小的不选')
  ok(chosen(['c:\\s\\BUSY.jsonl']) === 'grown,idle,same', '压缩：运行中的实例占用的文件不选（路径归一化比较）')
  ok(chosen([], done) === 'busy,grown,idle', '压缩：已压缩且大小与修改时间没变的跳过，之后被写过的重新进入候选')

  await withTestDir('yan-compress-sweep-', async (root) => {
    const yan = join(root, 'yan')
    const subs = join(yan, 'subagents')
    const old = new Date(Date.now() - 10 * DAY)
    const write = async (path, bytes, when = old) => {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, 'x'.repeat(bytes))
      await utimes(path, when, when)
      return path
    }
    const session = (id) => join(subs, 'sessions', id, 'run_1.jsonl')
    const idle = await write(session('sub-idle'), big)
    const record = await write(join(subs, 'sub-idle.json'), big)
    await write(session('sub-fresh'), big, new Date())
    await write(session('sub-tiny'), 1000)
    await write(session('sub-busy'), big)
    await write(join(subs, 'sub-busy.json'), big)
    await write(join(subs, 'sub-idle.patch'), big)
    await write(join(subs, 'notes.json'), big)
    await write(join(subs, 'sub-idle-outputs', 'big.json'), big)
    const stateFile = join(yan, 'session-compress.json')
    await writeFile(stateFile, JSON.stringify({ gone: { path: join(root, 'gone.jsonl'), size: 10, mtimeMs: 1, disk: 5 } }))

    const outfile = join(root, 'compress.mjs')
    await build({ entryPoints: ['src/main/session-compress.ts'], outfile, bundle: true, format: 'esm', platform: 'node', external: ['electron'], logLevel: 'silent', banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } })
    const saved = { data: process.env.YAN_DATA_DIR, sessions: process.env.YAN_SESSIONS_DIR }
    process.env.YAN_DATA_DIR = yan
    process.env.YAN_SESSIONS_DIR = join(root, 'sessions')
    try {
      const { compressArchivedSessions } = await import(pathToFileURL(outfile).href)
      const calls = []
      const compressor = { compress: async (paths) => { calls.push(...paths); return new Map(paths.map((path) => [path, 100])) } }
      const sweep = (busy = []) => compressArchivedSessions({ busyFiles: () => [], busySubagents: () => new Set(busy), compressor })
      const first = await sweep(['sub-busy'])
      ok(calls.sort().join() === [idle, record].sort().join(), '子代理：只压闲置够久、够大、没在运行的会话与记录；补丁、产物和无关 json 不碰')
      ok(first.files === 2 && first.savedBytes === 2 * (big - 100), '子代理：节省量计入同一份统计')
      ok(!('gone' in JSON.parse(await readFile(stateFile, 'utf8'))), '文件已删除的压缩记录会清掉')
      calls.length = 0
      await sweep()
      ok(calls.length === 2 && calls.every((path) => path.includes('sub-busy')), '子代理：结束占用后补压，压过的不重复压')
      const same = [...calls]
      calls.length = 0
      await writeFile(idle, 'y'.repeat(big + 1))
      await utimes(idle, old, old)
      await sweep()
      ok(same.length === 2 && calls.join() === idle, '子代理：续跑写入后重新进入候选')
    } finally {
      for (const [key, value] of [['YAN_DATA_DIR', saved.data], ['YAN_SESSIONS_DIR', saved.sessions]]) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let failed = 0
  await runSessionArchiveTests((cond, msg) => { if (!cond) { failed++; console.error('FAIL', msg) } else console.log('ok  ', msg) })
  process.exit(failed ? 1 : 0)
}
