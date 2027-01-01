import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { load } from './lib/test-backup-versions.mjs'

const backup = await load('data-backup')
const restore = await load('data-restore')
const { copyFile, readdir, writeFile } = fs
const binding = 'yan/codex-bindings.json'
const library = 'yan/agent-profiles.json'
const applied = 'yan/agent-profiles-applied.json'
const append = 'pi-agent/APPEND_SYSTEM.md'
const settings = 'pi-agent/settings.json'
const profiles = [library, applied, append, settings]
const session = 'sessions/nested/old.jsonl'
const desktop = 'yan/desktop.json'
const slot = 'openai-codex-1-' + '1'.repeat(24)
const index = sessions => JSON.stringify({ slots: [{ id: slot, digest: 'a'.repeat(64) }], sessions })

// Trigger writes at exact copy boundaries, not after a machine-dependent timeout.
async function fixture(t, coreOnly = false) {
  const root = await fs.mkdtemp(join(process.env.YAN_USER_DATA, 'live-'))
  const out = join(root, 'backups')
  const sessions = join(root, 'sessions')
  const yan = join(root, 'yan')
  const piAgent = join(root, 'pi-agent')
  for (const dir of [out, join(sessions, 'nested'), yan, piAgent]) await fs.mkdir(dir, { recursive: true })
  const put = (name, value) => writeFile(join(root, name), value)
  const group = async version => {
    for (const name of profiles) await put(name, JSON.stringify({ version }))
  }
  await group(1)
  await put(desktop, '{}')
  await put(session, '{"type":"session","id":"existing"}\n')
  await put(binding, index({}))
  await put(binding + '.initialized', '1\n')
  const copies = new Map()
  const count = name => copies.get(name) ?? 0
  const hooks = {}
  const after = async name => {
    copies.set(name, count(name) + 1)
    await hooks[name]?.(count(name))
  }
  fs.copyFile = async (src, dest, mode) => {
    await copyFile(src, dest, mode)
    const name = [desktop, session, ...profiles].find(path => src === join(root, path))
    if (name) await after(name)
  }
  fs.writeFile = async (file, ...args) => {
    await writeFile(file, ...args)
    if (file.startsWith(out) && file.endsWith(join('yan', 'codex-bindings.json'))) await after(binding)
  }
  let scans = 0
  fs.readdir = async (dir, ...args) => {
    if (dir === sessions && ++scans === 2) await hooks.rescan?.()
    return readdir(dir, ...args)
  }
  syncBuiltinESMExports()
  t.after(() => {
    Object.assign(fs, { copyFile, readdir, writeFile })
    syncBuiltinESMExports()
  })
  const create = options => coreOnly
    ? backup.createUpdateAutoBackup({ userData: root, root: out, sessions, yan, piAgent }, options)
    : backup.createDataBackup(out, sessions, yan, { piAgent, ...options })
  return { create, root, out, group, put, hooks, count }
}

for (const coreOnly of [false, true]) {
  const label = coreOnly ? 'auto' : 'full'
  for (const name of [settings, library, binding]) {
    test(`${label}: change ${name} while copying ordinary files`, async t => {
      const f = await fixture(t, coreOnly)
      f.hooks[coreOnly ? desktop : session] = async () => {
        if (name !== binding) return f.put(name, '{"version":2}')
        await f.put('sessions/new.jsonl', '{"type":"session","id":"new"}\n')
        await f.put(binding, index({ existing: slot, new: slot }))
      }
      const saved = await f.create()
      for (const path of profiles) assert.deepEqual(await fs.readFile(join(saved.path, path)), await fs.readFile(join(f.root, path)))
      assert.equal(f.count(session), coreOnly ? 0 : 1)
      assert.equal(f.count(desktop), 1)
      if (coreOnly) assert.equal(f.count(binding), 0)
      else if (name === binding) {
        const restored = await restore.restoreDataBackup(saved.path, f.root, [], { mode: 'apply' })
        assert.deepEqual(JSON.parse(await fs.readFile(join(restored.path, binding))).sessions, { existing: slot })
        await assert.rejects(fs.stat(join(restored.path, 'pi-agent/sessions/new.jsonl')), /ENOENT/)
        assert.ok(saved.changed.some(item => item.path === 'sessions/new.jsonl' && item.kind === 'added'))
      }
    })
  }
  test(`${label}: retry the entire profile group without recopying stable files`, async t => {
    const f = await fixture(t, coreOnly)
    f.hooks[applied] = n => n === 1 && f.group(2)
    const saved = await f.create()
    for (const name of profiles) assert.deepEqual(JSON.parse(await fs.readFile(join(saved.path, name))), { version: 2 })
    assert.equal(f.count(library), 2)
    assert.equal(f.count(session), coreOnly ? 0 : 1)
    assert.equal(f.count(desktop), 1)
    assert.equal(f.count(binding), coreOnly ? 0 : 1)
  })
  test(`${label}: persistent writes fail cleanly`, async t => {
    const f = await fixture(t, coreOnly)
    f.hooks[settings] = n => f.put(settings, JSON.stringify({ version: n + 1 }))
    await assert.rejects(f.create(), /Metadata changed during backup/)
    assert.ok(f.count(settings) > 1 && f.count(settings) <= 3)
    assert.equal(f.count(desktop), 1)
    assert.deepEqual(await readdir(f.out), [])
  })
  test(`${label}: failure of the optional rescan is not fatal`, async t => {
    const f = await fixture(t, coreOnly)
    f.hooks.rescan = () => { throw new Error('synthetic rescan failure') }
    assert.equal((await f.create()).changed, undefined)
  })
}

test('full: a removed group member leaves no stale copy on retry', async t => {
  const f = await fixture(t)
  f.hooks[settings] = n => n === 1 && fs.unlink(join(f.root, append))
  const saved = await f.create()
  await assert.rejects(fs.stat(join(saved.path, append)), /ENOENT/)
  assert.equal(f.count(library), 2)
  assert.equal(f.count(session), 1)
})

test('full: an unreadable session header cannot discard its binding', async t => {
  const f = await fixture(t)
  await f.put(session, 'damaged\n')
  await f.put(binding, index({ existing: slot }))
  const saved = await f.create()
  assert.equal(JSON.parse(await fs.readFile(join(saved.path, binding))).sessions.existing, slot)
})

test('full: cancellation during the optional rescan still stops the backup', async t => {
  const f = await fixture(t)
  const controller = new AbortController()
  f.hooks.rescan = () => controller.abort()
  await assert.rejects(f.create({ signal: controller.signal }), { name: 'BackupAbortedError' })
  assert.deepEqual(await readdir(f.out), [])
})

test('full: first binding created mid-backup and updated during projection', async t => {
  const f = await fixture(t)
  await fs.unlink(join(f.root, binding))
  await fs.unlink(join(f.root, binding + '.initialized'))
  f.hooks[session] = () => f.put(binding, index({}))
  f.hooks[binding] = n => n === 1 && f.put(binding, index({ existing: slot }))
  const saved = await f.create()
  assert.equal(JSON.parse(await fs.readFile(join(saved.path, binding))).sessions.existing, slot)
  assert.equal(f.count(binding), 2)
  assert.equal(f.count(session), 1)
  assert.equal(f.count(library), 1)
})

test('full: missing bindings cannot be hidden by a rescan failure', async t => {
  const f = await fixture(t)
  f.hooks[session] = () => fs.unlink(join(f.root, binding))
  f.hooks.rescan = () => { throw new Error('synthetic rescan failure') }
  await assert.rejects(f.create(), /Missing ChatGPT/)
  assert.deepEqual(await readdir(f.out), [])
})

test('full: persistent binding changes fail cleanly', async t => {
  const f = await fixture(t)
  f.hooks[binding] = n => f.put(binding, index({ ['s' + n]: slot }))
  await assert.rejects(f.create(), /Metadata changed during backup/)
  assert.equal(f.count(binding), 3)
  assert.equal(f.count(session), 1)
  assert.deepEqual(await readdir(f.out), [])
})
