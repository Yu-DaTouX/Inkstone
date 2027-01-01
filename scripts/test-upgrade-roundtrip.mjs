import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bundleTest } from './lib/test-bundle.mjs'
import { reportSkip } from './lib/test-skip.mjs'

const base = 'a049e3951680ae4b7040b93d7307d987d62a67c3'
const git = { windowsHide: true, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } }
if (spawnSync('git', ['cat-file', '-e', `${base}^{commit}`], git).status !== 0) {
  reportSkip(`本地未找到 ${base}，无法运行跨版本读写测试`)
  process.exit(0)
}
const root = process.env.YAN_DATA_DIR
const agentDir = process.env.YAN_PI_DIR
const modules = {
  index: 'main/session-index', backup: 'main/data-backup', update: 'main/app-update',
  book: 'main/memory/project-memory', components: 'main/pi-custom/package-components', project: 'main/pi-custom/project-settings',
  settings: 'main/settings', layout: 'main/session-layout', queue: 'main/queue-persistence',
  profiles: 'main/pi-custom/profiles', restore: 'main/restore-incomplete', memory: 'main/memory/memory-candidates',
  history: 'main/subagent-history', native: 'main/native-session-io', reader: 'main/session-reader',
  checkpoints: 'main/checkpoints', drafts: 'renderer/src/features/composer/draft-store',
  devices: 'main/remote-devices', server: 'main/remote-server', prefs: 'shared/remote-preferences',
  web: 'web-remote/src/api/client', tunnel: 'web-remote/src/api/tunnel'
}

// 连同相对依赖一起从旧提交取源码，不用新版实现去猜旧数据。每次重启用新的模块实例，避免命中写入方缓存。
async function bundle(name, revision, entries = modules) {
  const outfile = join(root, `${name}.mjs`)
  await bundleTest({
    stdin: { contents: Object.entries(entries).map(([id, path]) => `export * as ${id} from './src/${path}.ts'`).join('\n'), resolveDir: process.cwd() },
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url)" },
    outfile, logLevel: 'silent', alias: { '@shared': resolve('src/shared') },
    plugins: [{ name: 'isolated-desktop', setup(build) {
      build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'mock' }))
      build.onResolve({ filter: /^electron-updater$/ }, () => ({ path: 'updater', namespace: 'mock' }))
      build.onResolve({ filter: /^\.\/sessions$/ }, ({ importer }) => importer.endsWith('app-update.ts') ? { path: 'sessions', namespace: 'mock' } : undefined)
      build.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({ contents: {
        electron: `export const app = { getLocale: () => 'zh-CN', getPath: () => process.env.YAN_DATA_DIR, getVersion: () => '0.0.1', isPackaged: false }
          export const BrowserWindow = { getAllWindows: () => [] }, dialog = {}, net = {}`,
        updater: `import { EventEmitter } from 'node:events'; export const autoUpdater = Object.assign(new EventEmitter(), { setFeedURL() {} })`,
        sessions: 'export const SESSIONS_DIR = process.env.YAN_SESSIONS_DIR'
      }[path] }))
      // 最近发布版索引仍依赖后来删除的模块。
      if (revision) build.onResolve({ filter: /\/time-clues$/ }, () => ({ path: resolve('src/shared/time-clues.ts') }))
      if (revision) build.onLoad({ filter: /[/\\]src[/\\].*\.ts$/ }, ({ path }) => {
        const file = relative(process.cwd(), path).replaceAll('\\', '/')
        if (!file.startsWith('src/')) return
        return { loader: 'ts', contents: execFileSync('git', ['show', `${revision}:${file}`], git) }
      })
    } }]
  })
  let instance = 0
  return () => import(`${pathToFileURL(outfile).href}?restart=${++instance}`)
}
const legacy = await bundle('legacy', base)
const current = await bundle('current', null, { ...modules, bindings: 'main/codex-bindings', quota: 'main/quota-resume' })
const old = await legacy()
const sid = 'roundtrip'
const dirs = { dataDir: root, agentDir }
const file = join(root, 'example.jsonl')
const summaries = Array.from({ length: 1900 }, (_, i) => ({ id: `s-${i}`, path: join(root, `${i}.jsonl`), cwd: root, createdAt: i + 1 }))
await old.layout.decorateSessions(summaries, [])
await old.layout.rememberSession({ sessionId: sid, sessionFile: file, cwd: root, projectId: 'owned', pinned: true, markedUnread: true })
const entries = Array.from({ length: 2500 }, (_, i) => ({
  type: 'message', id: `m${i}`, parentId: i ? `m${i - 1}` : null, timestamp: new Date().toISOString(),
  message: { role: 'user', content: `第 ${i} 条`, timestamp: Date.now() }
}))
const serialized = old.native.serializeSessionBranch({ sessionId: sid, cwd: root, entries })
await writeFile(file, serialized)
await old.settings.patchSettings({ cwd: root, lang: 'en-US', keepAwakeWhileWorking: false, quotaAutoResume: true, modelFavorites: [{ provider: 'openai-codex', id: 'demo' }] })
await old.queue.saveQueue({ sessionId: sid, steering: ['插话'], followUp: ['排队'] })
await old.queue.saveQueue({ sessionId: 'broken', steering: ['残片'], followUp: [] })
const broken = join(old.queue.QUEUE_RECOVERY_DIR, 'broken.json')
const fragment = (await readFile(broken, 'utf8')).slice(0, -7)
await writeFile(broken, fragment)
const opts = { root: join(root, 'memory'), sessions: process.env.YAN_SESSIONS_DIR, readonly: false }
const mem = new old.memory.CandidateStore(opts)
await mem.recordRun({ ran: true })
const before = await mem.status()
const saved = await old.profiles.savePiProfile({ id: 'user:one', name: '以前', appendSystem: '保留原样' }, root)
assert.ok(saved.ok)
const dir = join(root, 'history')
const run = { id: 'sub-one', status: 'done', task: '历史', startedAt: 10, parentSessionId: sid, usage: { cost: 2, totalTokens: 42 }, transcript: [{ id: 't', role: 'user', text: '原话' }] }
const history = new old.history.SubagentHistory(dir)
await history.save(run, root)
await history.hide({ ...run, id: 'sub-two' }, root)
const reg = join(root, 'registry.json')
const dest = join(root, 'restore')
await mkdir(dest)
await old.restore.registerIncompleteRestore(reg, dest)
await old.restore.writeIncompleteMarker(dest, { source: 'fixture', startedAt: new Date().toISOString() })
const project = join(root, 'workspace')
await mkdir(project)
await writeFile(join(project, 'one.txt'), 'before')
const cp = await old.checkpoints.captureCheckpoint(project, sid, 'before')
assert.ok(cp)
class Storage {
  getItem(key) { return this[key] ?? null }
  setItem(key, value) { this[key] = value }
  removeItem(key) { delete this[key] }
}
Object.defineProperty(globalThis, 'localStorage', { value: new Storage(), configurable: true })
old.drafts.saveDraft(sid, { text: '未发送' })

const memoryText = '合成项目的变更说明使用中文'
const book = new old.book.ProjectMemory(opts)
await book.manage({ action: 'add', category: 'project', scope: 'project', projectId: 'owned', text: memoryText, pinned: true })
const src = './local-test'
const config = { packages: [src], defaultProvider: 'old-provider' }
assert.ok((await old.project.saveProjectPiSettingsRaw(project, JSON.stringify(config))).ok)
const request = { source: src, scope: 'project', cwd: project, filter: { skills: ['skills/one/SKILL.md'], extensions: [] } }
assert.ok((await old.components.savePiPackageComponents(request)).ok)
const projectSettings = old.project.projectPiSettingsPath(project)
const updateIpc = mod => {
  const handlers = new Map()
  mod.update.registerAppUpdate({ handle: (name, fn) => handlers.set(name, fn) }, () => true, assert.fail, assert.fail)
  return (action, ...args) => handlers.get('yan:update:' + action)(...args)
}
await updateIpc(old)('automatic', false)
const next = await current()
const update = updateIpc(next)
assert.equal((await update('status')).automatic, false)
await update('automatic', true)
const upgradedBook = new next.book.ProjectMemory(opts)
assert.deepEqual(await upgradedBook.existingTexts(), [memoryText])
await upgradedBook.manage({ action: 'configure', enabled: true })
const pkg = (await next.components.readPiPackageSettingsEntry(projectSettings, src)).entry
assert.deepEqual(pkg.skills, request.filter.skills)
assert.deepEqual(pkg.extensions, [])
assert.ok((await next.components.savePiPackageComponents({ ...request, filter: { skills: [], prompts: ['p.md'] } })).ok)
const readIndex = async mod => {
  const idx = mod.index.createSessionIndex({ sessionsDir: root, indexFile: join(root, 'session-index.db') })
  try {
    const result = await idx.search('2499', 10)
    assert.deepEqual(result.hits.map(hit => hit.path), [file])
  } finally { idx.close() }
}
const tag = '02bff8c5fd5ea6b0d57d537dcec1e62a51e3bd39'
const released = spawnSync('git', ['cat-file', '-e', tag + '^{commit}'], git).status === 0
  ? await bundle('release', tag, { index: 'main/session-index' }) : null
if (released) await readIndex(await released())
else reportSkip('缺少 v2026.1228.1840 对象，跳过发布版索引重建')
await readIndex(old)
await readIndex(next)
if (released) await readIndex(await released())
await readIndex(next)
assert.equal(await readFile(file, 'utf8'), serialized)
const backupOf = mod => mod.backup.createDataBackup(process.env.YAN_DOWNLOADS_DIR, opts.sessions, root, { piAgent: agentDir })
const oldBackup = await backupOf(old)
assert.equal((await next.backup.readDataBackup(oldBackup.path)).manifest.version, 3)
console.log('项目记忆、原生包筛选、更新偏好、会话索引重建和备份校验')
assert.equal((await next.restore.listIncompleteRestores(reg))[0].path, dest)
await next.restore.registerIncompleteRestore(reg, dest)
assert.equal((await next.queue.loadQueue(sid)).steering[0], '插话')
assert.equal(await next.queue.loadQueue('broken'), null)
const recovery = next.queue.QUEUE_RECOVERY_DIR
const backup = (await readdir(recovery)).find(n => n.startsWith('broken.json.corrupt-'))
assert.ok(backup)
assert.equal(await readFile(join(recovery, backup), 'utf8'), fragment)
const first = await next.settings.getSettings()
assert.equal(first.lang, 'en-US')
assert.equal(first.keepAwakeWhileWorking, false)
assert.equal(first.quotaAutoResume, true)
assert.equal(first.keepAwake, undefined)
assert.equal(first.modelFavorites[0].provider, 'openai-codex')
const list = await next.layout.decorateSessions([...summaries].reverse(), [])
assert.equal(list.length, summaries.length)
const upgraded = await next.layout.setSessionFlags({ sessionId: sid, cwd: root }, { archived: true })
assert.ok(upgraded.pinned && upgraded.markedUnread && upgraded.archivedAt)
assert.equal(upgraded.projectId, 'owned')
const messages = (await next.reader.readSessionMessages(file)).messages
assert.equal(messages.length, entries.length)
assert.equal(messages.at(-1).text, '第 2499 条')
assert.equal(next.drafts.loadDraft(sid).text, '未发送')
next.drafts.saveDraft(sid, { text: '新版草稿' })
assert.equal((await next.checkpoints.listCheckpoints(project, sid))[0].id, cp.id)
await writeFile(join(project, 'one.txt'), 'after')
const cp2 = await next.checkpoints.captureCheckpoint(project, sid, 'after')
assert.ok(cp2 && cp2.id !== cp.id)
const upgradedHistory = new next.history.SubagentHistory(dir)
await upgradedHistory.load()
assert.deepEqual(upgradedHistory.clearedUsage(), [{ parentSessionId: sid, tokens: 42, cost: 2 }])
assert.deepEqual((await upgradedHistory.full(run.id)).run.transcript, run.transcript)
await upgradedHistory.save({ ...upgradedHistory.get(run.id).run, result: '完成' }, root)
const candidates = new next.memory.CandidateStore(opts)
assert.deepEqual(await candidates.status(), before)
await candidates.recordRun({ attempted: true, skippedReason: '测试' })
assert.equal((await next.profiles.listPiProfiles('', dirs)).profiles.find(p => p.id === 'user:one').appendSystem, '保留原样')
assert.ok((await next.profiles.applyPiProfile('user:one', 'global', '', dirs)).ok)
console.log('旧→新：设置、1901 条归属、2500 条消息、草稿、队列及坏文件备份、记忆整理状态、检查点、预设、隐藏花费、恢复中断')

const restarted = await current()
assert.equal((await restarted.restore.listIncompleteRestores(reg)).length, 1)
assert.equal((await restarted.profiles.listPiProfiles('', dirs)).active.global.id, 'user:one')
assert.ok((await restarted.profiles.cancelPiProfile('global', '', dirs)).ok)
await restarted.queue.saveQueue({ sessionId: sid, steering: [], followUp: ['退回时保留'] })
const labels = ['synthetic-a', 'synthetic-b']
const provider = [...(await restarted.bindings.codexSlots(labels)).keys()][1]
await restarted.bindings.codexSlots(labels, { sessionId: sid, provider })
const badges = { [provider]: { text: '乙', color: 'blue' } }
await restarted.settings.patchSettings({ keepAwake: true, codexBadges: badges, quotaAutoResume: false })
let waitFile = ''
const ports = { save: json => { waitFile = json }, publish() {}, error: assert.fail }
const waits = new restarted.quota.QuotaResumes(ports)
waits.suspend()
waits.start('', false)
assert.ok(waits.arm({ sessionId: sid, provider, errorAt: Date.now() }, true))
waits.stop()
const back = await legacy()
assert.equal((await updateIpc(back)('status')).automatic, true)
assert.deepEqual(await new back.book.ProjectMemory(opts).existingTexts(), [memoryText])
const pkgBack = (await back.components.readPiPackageSettingsEntry(projectSettings, src)).entry
assert.deepEqual(pkgBack.skills, [])
assert.deepEqual(pkgBack.prompts, ['p.md'])
const newBackup = await backupOf(restarted)
const core = (await back.backup.readDataBackup(newBackup.path)).manifest.files
assert.ok(core.some(f => f.path === 'yan/desktop.json'))
assert.ok(!core.some(f => f.path === 'yan/memory/candidates.json'))
assert.ok((await restarted.backup.readDataBackup(newBackup.path)).manifest.files.some(f => f.path === 'yan/memory/candidates.json'))
assert.equal((await back.restore.listIncompleteRestores(reg)).length, 1)
assert.equal((await back.queue.loadQueue(sid)).followUp[0], '退回时保留')
assert.equal((await back.layout.getSessionLayout()).entries.find(e => e.sessionId === sid).archivedAt, upgraded.archivedAt)
assert.equal(back.drafts.loadDraft(sid).text, '新版草稿')
assert.equal((await back.checkpoints.listCheckpoints(project, sid)).length, 2)
const backHistory = new back.history.SubagentHistory(dir)
await backHistory.load()
assert.equal(backHistory.list().length, 1)
assert.equal((await backHistory.full(run.id)).run.result, '完成')
assert.deepEqual((await backHistory.full(run.id)).run.transcript, run.transcript)
assert.equal((await new back.memory.CandidateStore(opts).status()).lastSkippedReason, '测试')
assert.equal((await back.profiles.listPiProfiles(root)).profiles.at(-1).id, 'user:one')
await back.settings.patchSettings({ lang: 'zh-CN' })
const again = await current()
const settings = await again.settings.getSettings()
assert.equal(settings.lang, 'zh-CN')
assert.equal(settings.keepAwake, true)
assert.deepEqual(settings.codexBadges, badges)
assert.equal(await again.bindings.boundCodex(sid), provider)
assert.equal(await again.bindings.existingCodexKey(provider, labels.toReversed()), labels[1])
const resumed = new again.quota.QuotaResumes(ports)
resumed.suspend()
resumed.start(waitFile, false)
assert.equal(resumed.snapshot().length, 1)
assert.deepEqual(resumed.view(sid), waits.view(sid))
resumed.stop()

// 只替换传输，保留两版 Web 的请求序列化、桌面的版本门禁、路由、配对及回执存储。
const paired = new old.devices.RemoteDeviceStore(root)
const pair = await paired.pair(paired.startPairing().code, 'synthetic phone')
assert.ok(pair.ok)
const connection = { deviceId: pair.device.id, token: pair.token, relay: { hostKey: 'synthetic-host', clientKey: 'synthetic-client' } }
const intent = { key: 'roundtrip-message-001', at: Date.now(), sessionId: sid, text: '待确认' }
const web = new old.web.RemoteClient(connection)
web.outbox.put(intent)
web.reading.saveDraft(sid, '网页旧草稿')
const upgradedWeb = new next.web.RemoteClient(connection)
assert.deepEqual(upgradedWeb.outbox.latest(sid), intent)
const restoredDraft = upgradedWeb.savedDraft(sid)
assert.equal(restoredDraft?.text ?? restoredDraft, '网页旧草稿')
upgradedWeb.reading.saveDraft(sid, '网页新草稿')
assert.equal(new back.web.RemoteClient(connection).savedDraft(sid), '网页新草稿')
let sends = 0
async function cross(desktop, client, modernHost) {
  const devices = new desktop.devices.RemoteDeviceStore(root)
  assert.equal((await devices.authenticate(pair.token)).id, pair.device.id)
  const flags = []
  const server = new desktop.server.RemoteServer({
    host: '127.0.0.1', port: 0, devices,
    handlers: {
      history: async (id, limit, before, sequence, liveOnly, planOnly) => ({
        ok: true, data: { messages: planOnly ? [] : [{ id: 'msg', role: 'user', text: id }], limit, extra: 11 }
      }),
      command: async cmd => { assert.equal(cmd.action, 'send'); sends++; return { ok: true, data: { accepted: true } } },
      sessionFlags: async (id, value) => { flags.push(value); return { ok: true, data: {} } }
    }
  })
  const { port } = await server.start()
  const url = 'http://127.0.0.1:' + port
  const post = (action, body, version = '3', key) => fetch(url + '/remote/v1/call/' + action, {
    method: 'POST', body: JSON.stringify(body), headers: {
      'content-type': 'application/json', authorization: 'Bearer ' + pair.token,
      ...(version ? { 'x-yan-remote-version': version } : {}), ...(key ? { 'idempotency-key': key } : {})
    }
  })
  try {
    client.tunnel.RelayTunnel.for = () => ({
      async request(method, path, init) {
        assert.ok(path.startsWith('/remote/v1/'))
        const res = await fetch(url + path, { method, headers: init.headers, body: init.body })
        return { status: res.status, text: await res.text() }
      }
    })
    const c = new client.web.RemoteClient(connection)
    assert.equal((await c.info()).apiVersion, 3)
    assert.equal((await c.history(sid)).messages[0].text, sid)
    await c.setSessionFlags(sid, { pinned: true })
    assert.deepEqual(flags, [{ pinned: true }])
    for (const v of ['', '2', '4']) assert.equal((await post('info', {}, v)).status, 426)
    assert.equal((await post('session.history', {})).status, 400)
    assert.equal((await post('session.unavailable', {})).status, 404)
    // Android Client.kt 的旧 history 和新增 plan 请求；不运行设备或连接中继。
    const page = await (await post('session.history', { sessionId: sid, future: true })).json()
    assert.equal(page.data.limit, 200)
    const plan = await (await post('session.history', { sessionId: sid, limit: 1, planOnly: true })).json()
    assert.equal(plan.data.limit, 1)
    assert.equal(plan.data.messages.length, modernHost ? 0 : 1)
    assert.equal((await post('session.flags', { sessionId: sid, cancelQuotaResume: 42 })).status, modernHost ? 200 : 400)
    assert.equal(flags.length, modernHost ? 2 : 1)
    const prefs = desktop.prefs.projectPreferences({})
    assert.equal(Object.hasOwn(prefs, 'keepAwake'), modernHost)
    assert.equal(desktop.prefs.isPreferenceChange({ key: 'keepAwake', value: true, expected: false }), modernHost)
    const sent = await post('session.send', { sessionId: sid, text: intent.text }, '3', intent.key)
    assert.equal(sent.status, 200)
    if (modernHost) {
      assert.deepEqual(c.outbox.latest(sid), intent)
      assert.equal(await c.recoverSend(sid), undefined)
      assert.equal(c.outbox.latest(sid), undefined)
    } else assert.equal(await c.confirmSend(intent), 'accepted')
    assert.equal(await devices.receipts.lookup(pair.device.id, intent.key), 'accepted')
    assert.equal(sends, 1)
    console.log(modernHost ? '新桌面 × 旧 Web + Android 请求替身' : '旧桌面 × 新 Web + Android 请求替身', 'v3，回执跨版本去重')
  } finally {
    await server.stop()
  }
}
await cross(next, old, true)
await cross(back, again, false)
console.log('新→旧→新：旧版读回、设置重写、账号顺序变化、手动等待恢复（不发送）')
