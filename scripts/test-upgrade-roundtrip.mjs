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
  settings: 'main/settings', layout: 'main/session-layout', queue: 'main/queue-persistence',
  profiles: 'main/pi-custom/profiles', restore: 'main/restore-incomplete', memory: 'main/memory/memory-candidates',
  history: 'main/subagent-history', native: 'main/native-session-io', reader: 'main/session-reader',
  checkpoints: 'main/checkpoints', drafts: 'renderer/src/features/composer/draft-store'
}

// 连同相对依赖一起从旧提交取源码，不用新版实现去猜旧数据。每次重启用新的模块实例，避免命中写入方缓存。
async function bundle(name, revision) {
  const entries = revision ? modules : { ...modules, bindings: 'main/codex-bindings', quota: 'main/quota-resume' }
  const outfile = join(root, `${name}.mjs`)
  await bundleTest({
    stdin: { contents: Object.entries(entries).map(([id, path]) => `export * as ${id} from './src/${path}.ts'`).join('\n'), resolveDir: process.cwd() },
    outfile, logLevel: 'silent', alias: { '@shared': resolve('src/shared') },
    plugins: [{ name: 'isolated-desktop', setup(build) {
      build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'mock' }))
      build.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `export const app = { getLocale: () => 'zh-CN', getPath: () => process.env.YAN_DATA_DIR }` }))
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
const current = await bundle('current')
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
await writeFile(file, old.native.serializeSessionBranch({ sessionId: sid, cwd: root, entries }))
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

const next = await current()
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
console.log('新→旧→新：旧版读回、设置重写、账号顺序变化、手动等待恢复（不发送）')
