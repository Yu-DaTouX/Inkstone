#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createTestReport } from './lib/test-report.mjs'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bundleTest } from './lib/test-bundle.mjs'
import { sessionElectronStub } from './lib/electron-test-fixtures.mjs'

const DAY = 86_400_000
const root = await mkdtemp(join(tmpdir(), 'yan-session-cleanup-'))
const dataDir = join(root, 'data')
const sessionsDir = join(root, 'sessions')
const piDir = join(root, 'pi')
process.env.YAN_DATA_DIR = dataDir
process.env.YAN_SESSIONS_DIR = sessionsDir
process.env.YAN_PI_DIR = piDir
for (const dir of [dataDir, sessionsDir, piDir]) await mkdir(dir, { recursive: true })
await writeFile(join(dataDir, 'desktop.json'), JSON.stringify({ projects: [] }))

const { report, check } = createTestReport()
const outfile = join(root, 'sessions.mjs')
const entry = join(root, 'entry.ts')
const sourceOf = (relative) => fileURLToPath(new URL(relative, import.meta.url)).replace(/\\/g, '/')
await writeFile(
  entry,
  `export { deleteSession, isSessionFileInSessionsDir, sessionsToDelete, restoreSession, onSessionPurged, runSessionPurgeQueue, startSessionPurgeSweep, setSessionSystemTrash } from '${sourceOf('../src/main/sessions.ts')}'`
)
await bundleTest({
  entryPoints: [entry],
  outfile,
  logLevel: 'warning',
  plugins: [sessionElectronStub]
})

const sessionSkillsDir = (id) => join(dataDir, 'capabilities', 'session-skills', id)
const sourcesDir = (id) => join(dataDir, 'sources', id)
const trashDir = join(dataDir, 'trash', 'sessions')

async function writeSession(id, extra = {}) {
  const file = join(sessionsDir, `${id}.jsonl`)
  await writeFile(
    file,
    [
      JSON.stringify({ type: 'session', version: 3, id, timestamp: new Date().toISOString(), cwd: 'C:/proj', ...extra }),
      JSON.stringify({ type: 'message', id: 'm1', timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello' } })
    ].join('\n')
  )
  return file
}

const { deleteSession, isSessionFileInSessionsDir, sessionsToDelete, restoreSession, onSessionPurged, runSessionPurgeQueue, startSessionPurgeSweep, setSessionSystemTrash } = await import(pathToFileURL(outfile).href)

await check('退出可取消尚未运行的首次与周期清扫', async () => {
  const original = { setTimeout, setInterval, clearTimeout, clearInterval }
  const handles = []
  const cleared = []
  const set = (kind) => () => {
    const handle = { kind, unref() { return this } }
    handles.push(handle)
    return handle
  }
  try {
    Object.assign(globalThis, {
      setTimeout: set('first'), setInterval: set('periodic'),
      clearTimeout: (handle) => cleared.push(handle), clearInterval: (handle) => cleared.push(handle)
    })
    startSessionPurgeSweep()()
    assert.deepEqual(handles.map((h) => h.kind), ['first', 'periodic'])
    assert.deepEqual(cleared, handles)
  } finally {
    Object.assign(globalThis, original)
  }
})

process.stdout.write('\n▌回收站按时间清理\n')
await check('超过 7 天的回收站条目在删除时清掉，别的保留', async () => {
  await mkdir(trashDir, { recursive: true })
  const stale = join(trashDir, `${Date.now() - 8 * DAY}-abc123-0-old.jsonl`)
  await writeFile(stale, '{}\n')
  const old = new Date(Date.now() - 8 * DAY)
  await utimes(stale, old, old)
  const unknown = join(trashDir, 'legacy-without-deletion-time.jsonl')
  await writeFile(unknown, '{}\n')
  await utimes(unknown, old, old)
  const legacy = join(trashDir, `${Date.now()}-abc123-0-legacy.jsonl`)
  await writeFile(legacy, '{}\n')
  await utimes(legacy, old, old)
  const fresh = join(trashDir, 'fresh-0-0-note.txt')
  await writeFile(fresh, 'x')
  const file = await writeSession('trash-1')
  if (process.platform === 'win32') {
    await assert.rejects(deleteSession(file, file.toUpperCase()), /正在使用|in use/)
    assert.equal(existsSync(file), true, '大小写别名不得移走受保护文件')
  }
  await deleteSession(file)
  assert.equal(existsSync(stale), false, '过期条目应被删掉')
  assert.equal(existsSync(fresh), true, '未过期条目应保留')
  assert.equal(existsSync(unknown), true, '无法确认删除时间的历史条目不得清理')
  assert.equal(existsSync(legacy), true, '已有命名格式按删除时间而非 mtime 保留')
})

await check('十天旧会话删除后保留完整七天，仍可撤销', async () => {
  const originalNow = Date.now
  let now = originalNow() + 2 * DAY
  Date.now = () => now
  try {
    const file = await writeSession('old-source')
    const old = new Date(now - 10 * DAY)
    await utimes(file, old, old)
    const token = await deleteSession(file)
    now += 61 * 60_000
    await deleteSession(await writeSession('prune-hour'))
    now += 6 * DAY
    await deleteSession(await writeSession('prune-six-days'))
    await restoreSession(token)
    assert.equal(existsSync(file), true)
    const expired = await writeSession('expire-after-week')
    const expiredToken = await deleteSession(expired)
    now += 7 * DAY + 61 * 60_000
    await deleteSession(await writeSession('prune-week'))
    await assert.rejects(restoreSession(expiredToken))
  } finally {
    Date.now = originalNow
  }
})

await check('过期的历史快照一并清掉且不触发 sessionPurged，未过期的会话与快照都保留', async () => {
  const originalNow = Date.now
  const purged = []
  onSessionPurged(async (id) => {
    purged.push(id)
  })
  let now = originalNow() + 30 * DAY
  Date.now = () => now
  try {
    await mkdir(trashDir, { recursive: true })
    const staleAt = now - 8 * DAY
    const freshAt = now - DAY
    const staleSession = join(trashDir, `${staleAt}-snapold-0-stale-sess.jsonl`)
    const staleSnapshot = join(trashDir, `${staleAt}-snapold-1-stale-sess.jsonl.history.txt`)
    const freshSession = join(trashDir, `${freshAt}-snapnew-0-fresh-sess.jsonl`)
    const freshSnapshot = join(trashDir, `${freshAt}-snapnew-1-fresh-sess.jsonl.history.txt`)
    await writeFile(staleSession, `${JSON.stringify({ type: 'session', version: 3, id: 'stale-sess', cwd: 'C:/proj' })}\n`)
    await writeFile(staleSnapshot, '历史快照')
    await writeFile(freshSession, `${JSON.stringify({ type: 'session', version: 3, id: 'fresh-sess', cwd: 'C:/proj' })}\n`)
    await writeFile(freshSnapshot, '历史快照')
    now += 2 * 60 * 60_000
    await deleteSession(await writeSession('snapshot-prune-trigger'))
    assert.equal(existsSync(staleSession), false, '过期会话文件应被删')
    assert.equal(existsSync(staleSnapshot), false, '过期历史快照应被删')
    assert.equal(existsSync(freshSession), true, '未过期会话文件保留')
    assert.equal(existsSync(freshSnapshot), true, '未过期历史快照保留')
    assert.equal(purged.length, 0, '用户删除操作里不同步清理旁路数据，只入队')
    await runSessionPurgeQueue()
    assert.equal(purged.filter((id) => id === 'stale-sess').length, 1, '会话文件被清后由后台队列触发一次 sessionPurged，快照不再触发')
    await runSessionPurgeQueue()
    assert.equal(purged.filter((id) => id === 'stale-sess').length, 1, '队列处理过的条目不再重复触发')
    assert.ok(!purged.includes('fresh-sess'), '未过期会话不触发 sessionPurged')
  } finally {
    Date.now = originalNow
  }
})

process.stdout.write('\n▌删除会话同时清理来源副本与会话技能目录\n')
const parent = await writeSession('parent-1')
const child = await writeSession('child-1', { parentSession: 'parent-1' })
for (const id of ['parent-1', 'child-1']) {
  await mkdir(sessionSkillsDir(id), { recursive: true })
  await writeFile(join(sessionSkillsDir(id), 'SKILL.md'), 'x')
  await mkdir(sourcesDir(id), { recursive: true })
  await writeFile(join(sourcesDir(id), 'img-1.bin'), 'x')
}

await check('sessionsToDelete 只含被删的会话本身', async () => {
  const targets = await sessionsToDelete(parent)
  const paths = targets.map((target) => target.path)
  assert.equal(paths.length, 1, `只应含父会话：${paths.join(', ')}`)
  assert.ok(paths[0].endsWith('parent-1.jsonl'), '应为父会话')
})

await check('删除后会话文件进回收站、技能目录消失，来源副本随会话保留到真正清除，分支会话不受影响', async () => {
  const token = await deleteSession(parent)
  assert.ok(token, '应返回撤销令牌')
  assert.equal(existsSync(parent), false, '父会话文件应已移走')
  assert.equal(existsSync(child), true, '分支会话文件保留')
  assert.equal(existsSync(sessionSkillsDir('parent-1')), false, '会话技能目录应已移走')
  assert.equal(existsSync(sessionSkillsDir('child-1')), true, '分支会话技能目录保留')
  assert.equal(existsSync(sourcesDir('parent-1')), true, '来源副本在会话仍可撤销期间保留')
  assert.equal(existsSync(sourcesDir('child-1')), true, '分支会话来源副本保留')
  const trashed = await readdir(trashDir)
  assert.ok(trashed.some((name) => name.endsWith('-parent-1.jsonl')), '父会话文件应在回收站里')
  assert.ok(!trashed.some((name) => name.endsWith('-child-1.jsonl')), '分支会话文件不进回收站')
  assert.ok(trashed.some((name) => name.endsWith('-skills-parent-1')), '会话技能目录随会话进回收站')
})

await check('撤销恢复会话文件与技能目录', async () => {
  const file = await writeSession('undo-1')
  await mkdir(sessionSkillsDir('undo-1'), { recursive: true })
  await writeFile(join(sessionSkillsDir('undo-1'), 'SKILL.md'), 'x')
  const token = await deleteSession(file)
  assert.equal(existsSync(file), false, '删除后会话文件应已在回收站')
  await restoreSession(token)
  assert.equal(existsSync(file), true, '会话文件应被恢复')
  assert.equal(existsSync(join(sessionSkillsDir('undo-1'), 'SKILL.md')), true, '技能目录随会话一起恢复')
})

await check('过期条目交给系统回收站，技能目录也按删除时间清理', async () => {
  const originalNow = Date.now
  let now = originalNow() + 40 * DAY
  Date.now = () => now
  const sent = []
  setSessionSystemTrash(async (path) => { sent.push(path); await rm(path, { recursive: true, force: true }) })
  try {
    const file = await writeSession('sys-trash-1')
    await mkdir(sessionSkillsDir('sys-trash-1'), { recursive: true })
    await writeFile(join(sessionSkillsDir('sys-trash-1'), 'SKILL.md'), 'x')
    await deleteSession(file)
    now += 7 * DAY + 61 * 60_000
    await deleteSession(await writeSession('sys-trash-prune'))
    assert.ok(sent.some((p) => p.endsWith('-sys-trash-1.jsonl')), '过期会话文件交给系统回收站')
    assert.ok(sent.some((p) => p.endsWith('-skills-sys-trash-1')), '过期技能目录交给系统回收站')
    sent.length = 0
    setSessionSystemTrash(async () => { throw new Error('busy') })
    const kept = await writeSession('sys-trash-2')
    await deleteSession(kept)
    now += 7 * DAY + 61 * 60_000
    await deleteSession(await writeSession('sys-trash-prune-2'))
    assert.ok((await readdir(trashDir)).some((name) => name.endsWith('-sys-trash-2.jsonl')), '系统回收站失败时保留在应用回收站，不退回直接删除')
  } finally {
    Date.now = originalNow
    setSessionSystemTrash(null)
  }
})

process.stdout.write('\n▌只能读会话目录里的 .jsonl\n')
await check('会话目录内的文件通过路径校验', async () => {
  const file = await writeSession('peek-1')
  assert.equal(await isSessionFileInSessionsDir(file), true)
})

await check('会话目录外的文件被拒绝', async () => {
  const outside = join(piDir, 'outside.jsonl')
  await writeFile(outside, '{}\n')
  assert.equal(await isSessionFileInSessionsDir(outside), false)
})

await check('目录内的非 .jsonl 被拒绝', async () => {
  const other = join(sessionsDir, 'note.txt')
  await writeFile(other, 'x')
  assert.equal(await isSessionFileInSessionsDir(other), false)
})

await check('不存在的路径被拒绝', async () => {
  assert.equal(await isSessionFileInSessionsDir(join(sessionsDir, 'missing.jsonl')), false)
})

process.stdout.write('\n▌会话头里的 id 不安全时仍能删除\n')
await check('id 含非法字符不阻断删除', async () => {
  const file = join(sessionsDir, 'weird.jsonl')
  await writeFile(file, `${JSON.stringify({ type: 'session', version: 3, id: 'a/b', cwd: 'C:/proj' })}\n`)
  const token = await deleteSession(file)
  assert.ok(token)
  assert.equal(existsSync(file), false)
})

await check('会话目录短暂不可读时，不能把在用会话的旁路数据交给清理器', async () => {
  const id = 'still-live'
  await writeSession(id)
  const queue = join(dataDir, 'trash', 'session-purge-queue.json')
  await writeFile(queue, JSON.stringify([{ sessionId: id }]))
  const purged = []
  onSessionPurged(async (sessionId) => { purged.push(sessionId) })
  const { default: io } = await import('node:fs/promises')
  const { syncBuiltinESMExports } = await import('node:module')
  const original = io.readdir
  let injected = false
  io.readdir = async (file, ...args) => {
    if (!injected && file === sessionsDir) {
      injected = true
      throw Object.assign(new Error('synthetic EBUSY'), { code: 'EBUSY' })
    }
    return original(file, ...args)
  }
  syncBuiltinESMExports()
  try {
    await runSessionPurgeQueue().catch(() => undefined)
  } finally {
    io.readdir = original
    syncBuiltinESMExports()
  }
  assert.ok(injected)
  await runSessionPurgeQueue()
  assert.deepEqual(purged, [])
})

process.stdout.write(`\n会话删除清理：${report.pass} 通过 / ${report.fail} 失败\n`)
if (report.fail || report.pass === 0) process.exitCode = 1
