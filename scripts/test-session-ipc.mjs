#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createTestReport } from './lib/test-report.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bundleTest } from './lib/test-bundle.mjs'
import { sessionElectronStub } from './lib/electron-test-fixtures.mjs'

const DAY = 86_400_000
const root = await mkdtemp(join(tmpdir(), 'yan-session-ipc-'))
const dataDir = join(root, 'data')
const sessionsDir = join(root, 'sessions')
const piDir = join(root, 'pi')
const keys = ['YAN_DATA_DIR', 'YAN_SESSIONS_DIR', 'YAN_PI_DIR']
const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
process.env.YAN_DATA_DIR = dataDir
process.env.YAN_SESSIONS_DIR = sessionsDir
process.env.YAN_PI_DIR = piDir
for (const dir of [dataDir, sessionsDir, piDir]) await mkdir(dir, { recursive: true })
await writeFile(join(dataDir, 'desktop.json'), JSON.stringify({ autoArchiveDays: 7, projects: [] }))

const { report, check } = createTestReport()
const old = Date.now() - 40 * DAY
async function writeSession(name, header) {
  const file = join(sessionsDir, name)
  await writeFile(file, `${JSON.stringify({ type: 'session', version: 3, ...header })}\n`)
  await utimes(file, new Date(old), new Date(old))
  return file
}

const outfile = join(root, 'session-ipc.mjs')
const entry = join(root, 'entry.ts')
const sourceOf = (relative) => fileURLToPath(new URL(relative, import.meta.url)).replace(/\\/g, '/')
await writeFile(
  entry,
  [
    `export { registerSessionIpc } from '${sourceOf('../src/main/ipc/session-ipc.ts')}'`,
    `export { shell } from 'electron'`,
    `export { AUTO_ARCHIVE_FIRST_SWEEP_MS } from '${sourceOf('../src/main/session-auto-archive.ts')}'`,
    `export { sessionActionAgent } from '${sourceOf('../src/main/ipc/session-action-target.ts')}'`,
    `export { setSessionBrowserCloser, registerSessionBrowserCleanup } from '${sourceOf('../src/main/session-browser-cleanup.ts')}'`,
    `export { configureRemoteHost, remoteSetSessionFlag, remoteSessions, remoteDeleteSession } from '${sourceOf('../src/main/remote-host.ts')}'`
  ].join('\n')
)
await bundleTest({
  entryPoints: [entry],
  outfile,
  logLevel: 'warning',
  plugins: [sessionElectronStub]
})

try {
  const { registerSessionIpc, shell, AUTO_ARCHIVE_FIRST_SWEEP_MS, configureRemoteHost, sessionActionAgent, remoteSetSessionFlag, remoteSessions, remoteDeleteSession, setSessionBrowserCloser, registerSessionBrowserCleanup } = await import(pathToFileURL(outfile).href)
  await writeSession('old-1.jsonl', { id: 'old-1', timestamp: new Date(old).toISOString(), cwd: 'C:/layout-cwd' })
  await Promise.all(Array.from({ length: 205 }, async (_, index) => {
    const file = await writeSession(`recent-${index}.jsonl`, { id: `recent-${index}`, timestamp: new Date().toISOString(), cwd: 'C:/layout-cwd' })
    const now = new Date()
    await utimes(file, now, now)
  }))

  const sessionChains = { load: async () => undefined, chains: () => [], chainOf: () => null, representativeOf: () => undefined, forget: async () => true, reconcileSessions: async () => false }
  const signals = []
  const host = {
    runners: () => null,
    ac: () => null,
    push: event => signals.push(event),
    pushRunners: () => undefined,
    pushRunnerSnapshot: async () => undefined,
    validateCwd: async (cwd) => ({ ok: true, cwd }),
    startAgent: async () => ({ ok: true }),
    projectIdForCwd: () => undefined,
    rememberRunnerSession: async () => undefined,
    readHistoryWithArtifacts: async () => null,
    sessionChains
  }
  configureRemoteHost({ ...host, win: () => null, remoteAccess: () => null })
  const closed = []
  const detached = []
  registerSessionBrowserCleanup(
    () => ({ closeSession(id, options) { if (options.keepExternal === true) closed.push(id) } }),
    { detach(id) { detached.push(id) } }
  )
  const handlers = new Map()
  // 首轮归档特意推迟到启动之后；这里只缩短这一个等待，归档流程照常走。
  const realSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms === AUTO_ARCHIVE_FIRST_SWEEP_MS ? 0 : ms, ...args)
  try {
    registerSessionIpc({ handle: (channel, fn) => handlers.set(channel, fn), rawHandle: (channel, fn) => handlers.set(channel, (...args) => fn({ sender: { id: 1 } }, ...args)) }, host)
  } finally { globalThis.setTimeout = realSetTimeout }

  const layoutFile = join(dataDir, 'session-layout.json')
  const readLayout = async () => {
    try {
      return JSON.parse(await readFile(layoutFile, 'utf8'))
    } catch {
      return { entries: [] }
    }
  }
  const entryOf = async (id) => (await readLayout()).entries.find((entry) => entry.sessionId === id)

  process.stdout.write('\n▌自动归档改为启动后台扫一次，读接口不再写盘\n')
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const entry = await entryOf('old-1')
    if (entry?.archivedAt && closed.includes('old-1')) break
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  await check('启动后自动归档一次', async () => {
    const entry = await entryOf('old-1')
    assert.ok(entry, '启动扫盘应写下布局条目')
    assert.ok(entry.archivedAt, '闲置 40 天、自动归档 7 天的会话应被归档')
  })
  await check('最新 205 个会话不会挡住更老的到期会话，近期会话保持未归档', async () => {
    assert.ok((await entryOf('old-1'))?.archivedAt)
    assert.equal((await entryOf('recent-0'))?.archivedAt, undefined)
  })

  await check('自动、本地和远程归档清理标签，取消归档和忙碌会话不清理', async () => {
    assert.deepEqual(closed, ['old-1'])
    const archive = handlers.get('yan:setSessionArchived')
    assert.equal((await archive('recent-1', true)).ok, true)
    assert.equal((await archive('recent-1', false)).ok, true)
    assert.equal((await remoteSetSessionFlag('recent-2', { archived: true })).ok, true)
    const runners = host.runners
    host.runners = () => ({ sessionHasPendingWork: () => true })
    try { assert.equal((await archive('recent-3', true)).ok, true) } finally { host.runners = runners }
    assert.deepEqual(closed, ['old-1', 'recent-1', 'recent-2'])
    assert.deepEqual(detached, closed)
    setSessionBrowserCloser(null)
  })

  await writeSession('old-2.jsonl', { id: 'old-2', timestamp: new Date(old).toISOString(), cwd: 'C:/layout-cwd' })
  const oldTwo = join(sessionsDir, 'old-2.jsonl')
  await utimes(oldTwo, new Date(), new Date())
  await check('yan:listSessions 不再顺带归档', async () => {
    const list = await handlers.get('yan:listSessions')()
    assert.ok(list.some((item) => item.id === 'old-2'), '新写入的旧会话应在列表里')
    assert.equal(list.find((item) => item.id === 'old-2').archivedAt, undefined, '列表里不应被标记归档')
    const entry = await entryOf('old-2')
    assert.equal(entry?.archivedAt, undefined, '读接口不应触发归档写盘')
  })

  process.stdout.write('\n▌单会话操作先用布局缓存定位，不扫全量会话\n')
  await writeSession('old-1.jsonl', { id: 'old-1', timestamp: new Date(old).toISOString(), cwd: 'C:/header-cwd' })
  await check('setSessionPinned 用布局里的会话文件与工作目录，不回退到全量扫描', async () => {
    const result = await handlers.get('yan:setSessionPinned')('old-1', true)
    assert.equal(result.ok, true, result.error)
    const entry = await entryOf('old-1')
    assert.equal(entry?.pinned, true)
    assert.equal(entry?.cwd, 'C:/layout-cwd', '布局缓存优先：不应改成会话头里的新工作目录')
  })

  await check('桌面和远程改目录后推送无正文信号，下一次读绕过旧缓存', async () => {
    const view = async () => (await remoteSessions(500)).find(row => row.id === 'recent-4')
    assert.ok(await view())
    const changed = async (work) => {
      signals.length = 0
      const result = await work()
      assert.ok(result.ok, result.error)
      assert.deepEqual(signals.filter(e => e.ch === 'sessions-changed'), [{ ch: 'sessions-changed', payload: null }])
      return result
    }
    await changed(() => handlers.get('yan:setSessionPinned')('recent-4', true))
    assert.equal((await view()).pinned, true)
    await changed(() => handlers.get('yan:setSessionArchived')('recent-4', true))
    assert.ok((await view()).archivedAt)
    await changed(() => remoteSetSessionFlag('recent-4', { archived: false }))
    assert.equal((await view()).archivedAt, undefined)
    const path = (await view()).path
    const { undoToken } = await changed(() => handlers.get('yan:deleteSession')(path))
    assert.equal(await view(), undefined)
    await changed(() => handlers.get('yan:restoreSession')(undoToken))
    assert.ok(await view())
    await changed(() => remoteDeleteSession('recent-4'))
    assert.equal(await view(), undefined)
  })

  const actions = []
  let generation = 5
  let confirm = async () => true
  const a = { getState: () => ({ sessionId: 'A' }) }
  const b = {
    workingDirectory: root,
    getState: () => ({ sessionId: 'B', sessionFile: join(root, 'B.jsonl') }),
    exportHtml: async (path) => { actions.push(['export', 'B', path]); return { ok: true, path } },
    fork: async (entryId) => { actions.push(['fork', 'B', entryId]); return { ok: true } },
    confirmNativeOperation: () => confirm()
  }
  host.ac = () => a
  host.runners = () => ({ statuses: () => [{ id: 'r2', runId: 'r2', sessionId: 'B', generation }], agentOf: (id) => id === 'r2' ? b : null })
  const expected = { runId: 'r2', sessionId: 'B', generation: 5 }
  await check('显式会话操作选 B，不使用当前宿主 A；缺少代次或身份不符时拒绝', async () => {
    assert.equal(sessionActionAgent(host, expected), b)
    assert.equal(sessionActionAgent(host, { ...expected, sessionId: 'A' }), null)
    assert.equal(sessionActionAgent(host, { ...expected, generation: 4 }), null)
    assert.equal(sessionActionAgent(host, { runId: 'r2', sessionId: 'B' }), null)
    assert.equal(sessionActionAgent(host, { ...expected, runId: 'missing' }), null)
    assert.equal(sessionActionAgent(host), a)
  })
  await check('导出和分叉 IPC 使用捕获的 B 身份与 entryId', async () => {
    assert.equal((await handlers.get('yan:exportHtml')('B.html', expected)).ok, true)
    assert.equal((await handlers.get('yan:fork')('first-duplicate-entry', expected)).ok, true)
    assert.deepEqual(actions, [['export', 'B', join(root, 'B.html')], ['fork', 'B', 'first-duplicate-entry']])
  })
  await check('陈旧运行代次不能导出或分叉，覆盖确认等待后也重新校验', async () => {
    generation = 6
    assert.equal((await handlers.get('yan:exportHtml')('B.html', expected)).ok, false)
    assert.equal((await handlers.get('yan:fork')('wrong', expected)).ok, false)
    generation = 5
    await writeFile(join(root, 'existing.html'), 'sentinel')
    confirm = async () => { generation = 6; return true }
    assert.equal((await handlers.get('yan:exportHtml')('existing.html', expected)).ok, false)
    assert.equal(actions.length, 2)
    assert.equal(await readFile(join(root, 'existing.html'), 'utf8'), 'sentinel')
  })

  // F-10: Windows 大小写不敏感同文件校验 & 仅自动打开 .html/.htm，其余在文件夹中显示
  await check('导出 HTML 按同文件规则拒绝覆盖原会话文件，且仅自动打开 .html/.htm', async () => {
    generation = 5
    confirm = async () => true
    const openedPaths = []
    const shownPaths = []
    const origOpen = shell.openPath
    const origShow = shell.showItemInFolder
    shell.openPath = async (p) => { openedPaths.push(p); return '' }
    shell.showItemInFolder = (p) => { shownPaths.push(p) }
    try {
      if (process.platform === 'win32') {
        const before = actions.length
        const sameCaseInsensitive = await handlers.get('yan:exportHtml')('b.jsonl', expected)
        assert.equal(sameCaseInsensitive.ok, false, '大小写不同但指向同一会话文件时应拒绝覆盖')
        assert.equal(actions.length, before, '拒绝覆盖原会话文件时不调用 exportHtml')
      }
      assert.equal((await handlers.get('yan:exportHtml')('report.HTM', expected)).ok, true)
      assert.equal(openedPaths.length, 1, '.htm 文件应自动打开')
      assert.equal(shownPaths.length, 0)

      assert.equal((await handlers.get('yan:exportHtml')('danger.bat', expected)).ok, true)
      assert.equal(openedPaths.length, 1, '非 .html/.htm 文件不得调用 shell.openPath')
      assert.equal(shownPaths.length, 1, '非 .html/.htm 文件应在文件夹中显示')
      assert.equal(shownPaths[0], join(root, 'danger.bat'))
    } finally {
      shell.openPath = origOpen
      shell.showItemInFolder = origShow
    }
  })

  // A2 F7: 会话链接回退匹配只精确匹配会话 id 或文件名中的 id 段，不做任意子串匹配
  await check('resolveSessionLink 回退只精确匹配会话 id 或文件名中的 id 段', async () => {
    const origChainOf = sessionChains.chainOf
    sessionChains.chainOf = (file) => (
      file && file.endsWith('old-2.jsonl')
        ? { segments: [{ sessionId: 'seg-exact-1', sessionFile: join(sessionsDir, '2026-12-31T00-00-00Z_seg-file-2.jsonl') }] }
        : null
    )
    try {
      const resolveLink = handlers.get('yan:resolveSessionLink')
      assert.equal((await resolveLink('2026')).exists, false, '年份子串不能误命中会话链')
      assert.equal((await resolveLink('jsonl')).exists, false, '扩展名子串不能误命中会话链')
      assert.equal((await resolveLink('seg-file')).exists, false, '部分 id 子串不能误命中会话链')
      const bySegId = await resolveLink('seg-exact-1')
      assert.equal(bySegId.exists, true, '精确匹配 seg.sessionId 应命中')
      assert.equal(bySegId.sessionId, 'old-2')
      const byFileId = await resolveLink('seg-file-2')
      assert.equal(byFileId.exists, true, '精确匹配文件名中的 id 段应命中')
      assert.equal(byFileId.sessionId, 'old-2')
    } finally {
      sessionChains.chainOf = origChainOf
    }
  })

  process.stdout.write('\n▌工作树：手动打开才建，会话列表带上分支\n')
  const selected = []
  const opened = []
  let worktree = { ok: true, cwd: 'C:/proj-worktrees/Inkstone-1', branch: 'Inkstone/1' }
  host.runners = () => ({ select: async (target) => { selected.push(target); return { ok: true, id: 'r9', runId: 'r9', sessionId: 'W', generation: 1 } } })
  host.openSessionWorktree = async (cwd) => { opened.push(cwd); return worktree }
  await check('不带 worktree 的新会话直接开在原目录，不建工作树', async () => {
    const res = await handlers.get('yan:newSession')({ cwd: 'C:/proj' })
    assert.equal(res.ok, true, res.error)
    assert.deepEqual(opened, [])
    assert.equal(selected.at(-1).cwd, 'C:/proj')
  })
  await check('带 worktree 的新会话先建工作树，再把会话开在工作树目录', async () => {
    const res = await handlers.get('yan:newSession')({ cwd: 'C:/proj', worktree: true })
    assert.equal(res.ok, true, res.error)
    assert.deepEqual(opened, ['C:/proj'])
    assert.equal(selected.at(-1).cwd, 'C:/proj-worktrees/Inkstone-1')
  })
  await check('建不成工作树时报出原因，不开会话', async () => {
    worktree = { ok: false, error: '这个文件夹不是 Git 仓库，开不了工作树' }
    const before = selected.length
    const res = await handlers.get('yan:newSession')({ cwd: 'C:/plain', worktree: true })
    assert.equal(res.ok, false)
    assert.match(res.error, /不是 Git 仓库/)
    assert.equal(selected.length, before)
  })
  await check('会话列表给工作树里的会话带上分支，目录写法不同也认得；没有工作树时不带', async () => {
    host.sessionWorktrees = async () => [{ cwd: 'C:\\Layout-CWD\\', branch: 'Inkstone/1' }]
    const marked = await handlers.get('yan:listSessions')()
    assert.equal(marked.find((item) => item.id === 'old-2').worktreeBranch, 'Inkstone/1')
    host.sessionWorktrees = async () => []
    const plain = await handlers.get('yan:listSessions')()
    assert.ok(plain.every((item) => item.worktreeBranch === undefined))
    host.sessionWorktrees = async () => { throw new Error('fixture') }
    const failed = await handlers.get('yan:listSessions')()
    assert.ok(failed.some((item) => item.id === 'old-2') && failed.every((item) => item.worktreeBranch === undefined), '读工作树记录失败时列表照常返回')
  })
} finally {
  for (const key of keys) {
    if (previous[key] === undefined) delete process.env[key]
    else process.env[key] = previous[key]
  }
  await rm(root, { recursive: true, force: true }).catch(() => undefined)
}

process.stdout.write(`\n${report.fail === 0 ? '✅' : '❌'} 会话读接口与自动归档：${report.pass} 通过 / ${report.fail} 失败\n`)
process.exit(report.fail === 0 ? 0 : 1)
