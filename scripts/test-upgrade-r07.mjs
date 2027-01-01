import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { load } from './lib/test-backup-versions.mjs'

const root = process.env.YAN_DATA_DIR
const piAgent = process.env.YAN_PI_DIR
const sessions = process.env.YAN_SESSIONS_DIR
const parent = process.env.YAN_USER_DATA
const { CandidateStore } = await load('memory/memory-candidates', true)
const store = new CandidateStore({ root: join(root, 'memory'), sessions, readonly: false })
await store.recordRun({ ran: true })
const current = await load('data-backup')
const restore = await load('data-restore')
const create = mod => mod.createDataBackup(process.env.YAN_DOWNLOADS_DIR, sessions, root, { piAgent })
const candidate = 'yan/memory/candidates.json'
const ref = '02bff8c5fd5ea6b0d57d537dcec1e62a51e3bd39'
const released = await load('data-backup', ref)
const oldRestore = await load('data-restore', ref)

// No core files: released readers require a non-empty files array.
const backup = await create(current)
const { manifest } = await current.readDataBackup(backup.path)
assert.equal(manifest.version, 3)
assert.deepEqual(manifest.files.map(f => f.path), [candidate])
await assert.doesNotReject(() => released.readDataBackup(backup.path), '最近发布版应能读回同版本备份')
const legacy = await create(await load('data-backup', true))
const oldData = await restore.restoreDataBackup(legacy.path, parent, [], { mode: 'apply' })
const contents = await readFile(join(root, 'memory/candidates.json'), 'utf8')
assert.equal(await readFile(join(oldData.path, candidate), 'utf8'), contents)

await writeFile(join(piAgent, 'settings.json'), '{"retry":{}}')
await writeFile(join(piAgent, 'APPEND_SYSTEM.md'), 'instructions')
await writeFile(join(root, 'agent-profiles.json'), '{"profiles":[]}')
await writeFile(join(root, 'agent-profiles-applied.json'), '{"version":1,"applied":{}}')
await writeFile(join(sessions, 'demo.jsonl'), '{"type":"session","id":"demo"}\n')
const slots = await load('codex-bindings')
const [provider] = (await slots.codexSlots(['demo-key'])).keys()
await slots.codexSlots(['demo-key'], { sessionId: 'demo', provider })
const mixed = await create(current)
const core = (await released.readDataBackup(mixed.path)).manifest
assert.deepEqual(core.files.map(f => f.path).sort(), ['pi-agent/settings.json', 'sessions/demo.jsonl'])
const oldCopy = await oldRestore.restoreDataBackup(mixed.path, parent, [], { mode: 'apply' })
assert.match(await readFile(join(oldCopy.path, 'pi-agent/sessions/demo.jsonl'), 'utf8'), /demo/)
assert.deepEqual(JSON.parse(await readFile(join(oldCopy.path, 'pi-agent/settings.json'))), { retry: {} })
const full = await restore.restoreDataBackup(mixed.path, parent, [], { mode: 'apply' })
assert.equal(full.files, 7)
assert.equal(await readFile(join(full.path, candidate), 'utf8'), contents)
assert.equal(JSON.parse(await readFile(join(full.path, 'yan/codex-bindings.json'))).sessions.demo, provider)
const auto = await current.createUpdateAutoBackup({ userData: parent, sessions, yan: root, piAgent })
const [listed] = await current.listAutoBackups([current.autoBackupRoot(parent)])
assert.equal(listed.files, 5)
assert.equal(listed.bytes, auto.bytes)
const coreRestore = await load('core-restore')
assert.equal(await coreRestore.scheduleCoreRestore(parent, auto.path, { yan: root, piAgent }), 5)

const main = join(mixed.path, 'manifest.json')
const side = join(mixed.path, 'manifest.extensions.json')
const initial = await readFile(side, 'utf8')
const verify = () => current.verifyDataBackup(mixed.path)
await unlink(side)
await assert.rejects(verify, /ENOENT/)
await writeFile(side, initial.replace('candidates', 'Candidates'))
await assert.rejects(verify, /checksum/)
await writeFile(side, initial)
await writeFile(main, JSON.stringify({ ...core, extensions: undefined }))
await assert.rejects(verify, /reference/)
await writeFile(main, JSON.stringify({ ...core, extensions: { ...core.extensions, path: '../manifest.json' } }))
await assert.rejects(verify, /reference/)
await writeFile(main, JSON.stringify(core))
const dir = join(mixed.path, 'yan/memory')
await rename(dir, dir + '-real')
await symlink(dir + '-real', dir, 'junction')
await assert.rejects(verify, /link/)
await unlink(dir)
await rename(dir + '-real', dir)

// Recompute the envelope to exercise entry checks, not just the manifest digest.
for (const mutate of [
  files => { files[0].path = 'yan/../auth.json' },
  files => { files[0].path = 'yan/codex-accounts.json' },
  files => { files[0] = core.files[0] },
  files => { files[0] = files[1] },
  files => { files[0].size = 16 * 1024 * 1024 + 1 },
  files => { files[0].sha256 = '0'.repeat(64) }
]) {
  const extra = JSON.parse(initial)
  mutate(extra.files)
  const raw = JSON.stringify(extra)
  const extensions = { ...core.extensions, size: Buffer.byteLength(raw), sha256: createHash('sha256').update(raw).digest('hex') }
  await writeFile(main, JSON.stringify({ ...core, extensions }))
  await writeFile(side, raw)
  await assert.rejects(verify, /Invalid backup|too large|checksum/)
}
