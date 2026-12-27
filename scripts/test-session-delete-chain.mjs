import { runSuite } from './lib/test-suite.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { tempDir, withEnv, compileInline }) => {
  const root = await tempDir('inkstone-delete-chain-')
  const sessions = join(root, 'sessions')
  await mkdir(sessions)
  await withEnv({ YAN_DATA_DIR: root, YAN_SESSIONS_DIR: sessions }, async () => {
    const { SessionChainStore, deleteSessionChain, restoreSession } = await compileInline(`
      export { SessionChainStore } from './src/main/session-chain-service'
      export { deleteSessionChain } from './src/main/session-delete'
      export { restoreSession } from './src/main/sessions'
    `, { electron: true, external: ['@modelcontextprotocol/*'] })
    const files = ['a', 'b'].map(id => join(sessions, id + '.jsonl'))
    for (const [index, path] of files.entries()) {
      await writeFile(path, JSON.stringify({ type: 'session', version: 3, id: 'fixture-' + index, cwd: root, timestamp: new Date().toISOString() }) + '\n')
    }
    const store = new SessionChainStore({ root })
    const chain = await store.link(...files, 'handoff-1')
    const result = await deleteSessionChain({ sessionChains: store, ac: () => null, runners: () => null, pushRunners() {} }, files[1])
    ok(result.ok && chain && !store.chainOf(files[0]), '删除清除链：' + result.error)
    const tokens = result.undoToken.split('|')
    assert.equal(tokens.length, 2)
    await restoreSession(tokens[0])
    ok(!store.chainOf(files[0]), '部分恢复时不能提前暴露整条链')
    await restoreSession(tokens[1])
    const fresh = new SessionChainStore({ root })
    await fresh.load()
    assert.deepEqual(fresh.chainOf(files[1]), chain, '完整撤销后持久恢复原链及交接标识')
  })
})
