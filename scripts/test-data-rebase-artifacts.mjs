import { runSuite } from './lib/test-suite.mjs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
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
  await mkdir(join(artifacts, legacySessionKey(original)))
  await mkdir(join(artifacts, legacySessionKey(path)))
  await assert.rejects(rebaseDataRoot(input), /conflict/i)
})
