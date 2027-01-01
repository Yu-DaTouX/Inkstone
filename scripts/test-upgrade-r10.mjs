import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { load } from './lib/test-backup-versions.mjs'
import { readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const root = process.env.YAN_DATA_DIR
const old = await load('native-session-io', true)
const sessions = process.env.YAN_SESSIONS_DIR
const sessionId = 'legacy-account-session'
const original = old.serializeSessionBranch({ sessionId, cwd: root, entries: [
  { id: 'm1', type: 'model_change', parentId: null, provider: 'openai-codex', modelId: 'demo', timestamp: new Date().toISOString() }
] })
await writeFile(join(sessions, 'legacy.jsonl'), original)
const bindings = await load('codex-bindings')
const labels = ['primary@example.invalid', 'owner@example.invalid']
const owner = [...(await bindings.codexSlots(labels)).keys()][1]
await bindings.codexSlots(labels, { sessionId, provider: owner })
assert.equal(await bindings.boundCodex(sessionId), owner)
const backup = await load('data-backup')
const restore = await load('data-restore')
const piAgent = process.env.YAN_PI_DIR
const index = join(root, 'codex-bindings.json')
const data = JSON.parse(await readFile(index, 'utf8'))
const secrets = { email: labels[1], password: 'pw-synthetic', access: 'token-synthetic', refresh: 'refresh-synthetic' }
await writeFile(join(piAgent, 'auth.json'), JSON.stringify(secrets))
await writeFile(join(root, 'codex-accounts.json'), JSON.stringify(secrets))
Object.assign(data.slots[1], secrets)
await writeFile(index, JSON.stringify({ ...data, secrets }))
await writeFile(join(piAgent, 'settings.json'), '{}')
const create = options => backup.createDataBackup(process.env.YAN_DOWNLOADS_DIR, sessions, root, { piAgent, ...options })
const saved = await create()
for (const item of await readdir(saved.path, { recursive: true, withFileTypes: true })) {
  if (!item.isFile()) continue
  const content = await readFile(join(item.parentPath, item.name), 'utf8')
  for (const secret of [...labels, ...Object.values(secrets)]) assert.ok(!content.includes(secret), item.name)
}
for (const options of [{ coreOnly: true }, { skipParts: ['sessions'] }]) {
  const { manifest } = await backup.readDataBackup((await create(options)).path)
  assert.ok(!manifest.files.some(f => f.path.includes('codex-bindings')))
}
// The active store has since bound the same session to another account.
await bindings.codexSlots(labels, { sessionId, provider: data.slots[0].id })
const active = await readFile(index, 'utf8')
// apply 仅生成隔离的新目录，不切换数据根，不启动应用。
const restored = await restore.restoreDataBackup(saved.path, process.env.YAN_USER_DATA, [], { mode: 'apply' })
assert.ok((await readFile(join(restored.path, 'pi-agent', 'sessions', 'legacy.jsonl'), 'utf8')).includes(sessionId))
process.env.YAN_DATA_DIR = join(restored.path, 'yan')
assert.equal(await readFile(join(process.env.YAN_DATA_DIR, 'codex-bindings.json.initialized'), 'utf8'), '1\n')
const reopened = await load('codex-bindings')
assert.equal(await reopened.boundCodex(sessionId), owner, '恢复后的会话不能被当成从未绑定过账号')
assert.equal(await readFile(index, 'utf8'), active)
assert.equal(await reopened.existingCodexKey(owner, [labels[0]]), undefined)
const primary = [...(await reopened.codexSlots(['new-primary'])).keys()][0]
assert.match(primary, /^openai-codex-3-/)
await assert.rejects(reopened.codexSlots(['new-primary'], { sessionId, provider: primary, onlyIfUnbound: true }), /selection changed/)
assert.equal(await reopened.boundCodex(sessionId), owner)
assert.equal((await reopened.codexSlots(labels.toReversed())).get(owner), labels[1])
const restoredIndex = join(process.env.YAN_DATA_DIR, 'codex-bindings.json')
await unlink(restoredIndex)
await assert.rejects((await load('codex-bindings')).boundCodex(sessionId), /Missing/)
await writeFile(index, JSON.stringify({ ...data, sessions: { [sessionId]: 'bogus' } }))
await assert.rejects(create(), /Invalid ChatGPT/)
await unlink(index)
await assert.rejects(create(), /Missing ChatGPT/)
