import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { load } from './lib/test-backup-versions.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

const root = process.env.YAN_DATA_DIR
const old = await load('pi-custom/profiles', true)
const current = await load('pi-custom/profiles')
const opts = { dataDir: root, agentDir: process.env.YAN_PI_DIR }
const ref = join(process.env.YAN_USER_DATA, 'outside.md')
await writeFile(ref, 'synthetic project content')
const p = { id: 'user:r', name: '旧预设', appendSystem: `原有的指令 ${ref}`, defaultThinkingLevel: 'high' }
const before = { defaultThinkingLevel: 'low', untouched: true }
await writeFile(join(opts.agentDir, 'settings.json'), JSON.stringify(before))
await writeFile(join(opts.agentDir, 'APPEND_SYSTEM.md'), 'existing instructions\n')
assert.ok((await old.savePiProfile(p, root)).ok)
const applied = await current.applyPiProfile(p.id, 'global', '', opts)
assert.ok(applied.ok, applied.error)
const { createDataBackup, readDataBackup } = await load('data-backup')
const backup = await createDataBackup(process.env.YAN_DOWNLOADS_DIR, process.env.YAN_SESSIONS_DIR, root, { piAgent: opts.agentDir })
const paths = (await readDataBackup(backup.path)).manifest.files.map(x => x.path)
assert.ok(paths.includes('pi-agent/settings.json'))
const group = ['yan/agent-profiles.json', 'yan/agent-profiles-applied.json', 'pi-agent/APPEND_SYSTEM.md', 'pi-agent/settings.json']
assert.deepEqual(paths.sort(), group.sort())
const { restoreDataBackup } = await load('data-restore')
const restored = await restoreDataBackup(backup.path, process.env.YAN_USER_DATA, [], { mode: 'apply' })
const dirs = { dataDir: join(restored.path, 'yan'), agentDir: join(restored.path, 'pi-agent') }
const view = await current.listPiProfiles('', dirs)
assert.equal(view.profiles.find(item => item.id === p.id).appendSystem, p.appendSystem)
assert.equal(view.active.global.id, p.id)
assert.equal(JSON.parse(await readFile(join(dirs.agentDir, 'settings.json'))).defaultThinkingLevel, 'high')
assert.ok((await current.cancelPiProfile('global', '', dirs)).ok)
assert.equal(await readFile(join(dirs.agentDir, 'APPEND_SYSTEM.md'), 'utf8'), 'existing instructions\n')
assert.deepEqual(JSON.parse(await readFile(join(dirs.agentDir, 'settings.json'))), before)
await writeFile(join(backup.path, 'yan', 'agent-profiles-applied.json'), '{}')
await assert.rejects(restoreDataBackup(backup.path, process.env.YAN_USER_DATA), /checksum/)

// A single library edit after planning must not invalidate the backup.
const updated = await createDataBackup(process.env.YAN_DOWNLOADS_DIR, process.env.YAN_SESSIONS_DIR, root, {
  piAgent: opts.agentDir,
  onProgress(event) {
    if (event.phase === 'copy' && event.done === 0) writeFileSync(join(root, 'agent-profiles.json'), '{"profiles":[]}')
  }
})
assert.deepEqual(JSON.parse(await readFile(join(updated.path, 'yan/agent-profiles.json'))), { profiles: [] })
