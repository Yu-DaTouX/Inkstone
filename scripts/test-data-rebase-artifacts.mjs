import { runSuite } from './lib/test-suite.mjs'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { tempDir, compileInline }) => {
  const { ArtifactStore, listArtifactLibrary, rebaseDataRoot, legacySessionKey } = await compileInline(`
    export { ArtifactStore, legacySessionKey } from './src/main/artifacts'
    export { listArtifactLibrary } from './src/main/artifact-library'
    export { rebaseDataRoot } from './src/main/data-rebase'
  `, { electron: true })
  const root = await tempDir('inkstone-rebase-artifacts-')
  const before = join(root, 'before'), after = join(root, 'after')
  const roots = base => ({ yan: join(base, 'yan'), sessions: join(base, 'pi', 'sessions'), piAgent: join(base, 'pi') })
  const old = roots(before), next = roots(after)
  const file = sessionRoot => join(sessionRoot, 'p', 'a.jsonl')
  const original = file(old.sessions), path = file(next.sessions), id = 'sess-0987-abcd'
  const store = new ArtifactStore(join(old.yan, 'artifacts'))
  const saved = await store.save({ sessionFile: original, messageId: 'm1', filename: 'before.txt', bytes: Buffer.from('fixture') })
  await mkdir(join(old.sessions, 'p'), { recursive: true })
  await writeFile(original, JSON.stringify({ type: 'session', version: 3, id, cwd: root }) + '\n')
  await rename(before, after)
  const input = { oldRoots: { sessions: [old.sessions], yan: [old.yan], piAgent: [old.piAgent] }, newRoots: next }
  await rebaseDataRoot(input)
  await rebaseDataRoot(input)
  const artifacts = join(next.yan, 'artifacts')
  const [item] = await listArtifactLibrary(artifacts, [{ id, path }])
  assert.equal(item?.sessionPath, path, '首次打开前旧产物仍属于迁移后的会话')
  assert.equal(await readFile(item.artifact.path, 'utf8'), 'fixture')
  const [entry] = await new ArtifactStore(artifacts).list(path)
  ok(entry?.artifact.id === saved.id, '首次读取会话能认领旧产物')

  // 来回搬过的会话，新旧两个目录都有产物：合到一起，一份都不能少
  const other = file(next.sessions).replace('a.jsonl', 'b.jsonl'), otherOld = file(old.sessions).replace('a.jsonl', 'b.jsonl')
  const moved = new ArtifactStore(artifacts)
  const one = await moved.save({ sessionFile: otherOld, messageId: 'm1', filename: 'old.txt', bytes: Buffer.from('old') })
  const two = await moved.save({ sessionFile: other, messageId: 'm2', filename: 'new.txt', bytes: Buffer.from('new') })
  await writeFile(other, JSON.stringify({ type: 'session', version: 3, id: 'sess-both', cwd: root }) + '\n')
  await rebaseDataRoot(input)
  await assert.rejects(readdir(join(artifacts, legacySessionKey(otherOld))), { code: 'ENOENT' })
  const both = await new ArtifactStore(artifacts).list(other)
  assert.deepEqual(both.map((item) => item.artifact.id).sort(), [one.id, two.id].sort())
  ok((await Promise.all(both.map((item) => readFile(item.artifact.path, 'utf8')))).sort().join() === 'new,old', '新旧目录都在时合并，两边内容都读得到')
})
