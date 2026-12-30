import { runSuite } from './lib/test-suite.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { tempDir, withEnv, compileInline }) => {
  const root = await tempDir('inkstone-delete-chain-')
  const sessions = join(root, 'sessions')
  await mkdir(sessions)
  await withEnv({ YAN_DATA_DIR: root, YAN_SESSIONS_DIR: sessions }, async () => {
    const { SessionChainStore, deleteSessionChain, restoreSession, bindQuotaResumes } = await compileInline(`
      export { bindQuotaResumes } from './src/main/quota-resume-link'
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
    const waiting = new Set(['fixture-0', 'fixture-1', 'unrelated'])
    bindQuotaResumes({ cancel: id => waiting.delete(id) })
    const result = await deleteSessionChain({ sessionChains: store, ac: () => null, runners: () => null, pushRunners() {} }, files[1])
    ok(result.ok && chain && !store.chainOf(files[0]), '删除清除链：' + result.error)
    assert.deepEqual([...waiting], ['unrelated'], '删除整条链取消所有受影响会话的额度等待')
    const tokens = result.undoToken.split('|')
    assert.equal(tokens.length, 2)
    await restoreSession(tokens[0])
    ok(!store.chainOf(files[0]), '部分恢复时不能提前暴露整条链')
    await restoreSession(tokens[1])
    const fresh = new SessionChainStore({ root })
    await fresh.load()
    assert.deepEqual(fresh.chainOf(files[1]), chain, '完整撤销后持久恢复原链及交接标识')

    const forgotten = [], restored = []
    const host = {
      sessionChains: new SessionChainStore({ root }), ac: () => null, runners: () => null, pushRunners() {},
      softForgetMemories: async (ids) => { forgotten.push(...ids); return ids.map(id => 'arch-' + id) },
      restoreSoftForgottenMemories: async (ids) => { restored.push(...ids) }
    }
    await host.sessionChains.load()
    const removed = await deleteSessionChain(host, files[0], { forgetMemoryIds: ['linked'] })
    ok(removed.ok, '删除关联记忆的整条链', removed.error)
    const parts = removed.undoToken.split('|')
    await restoreSession(parts[0])
    assert.deepEqual(restored, [], '不提前恢复前一段的记忆')
    await restoreSession(parts[1])
    assert.deepEqual(host.sessionChains.chainOf(files[1]), chain)
    assert.deepEqual(restored, ['arch-linked'], '链和独占记忆一起恢复')
    forgotten.length = restored.length = 0

    const missing = await deleteSessionChain(host, join(sessions, 'missing.jsonl'), { forgetMemoryIds: ['m1'] })
    ok(!missing.ok && !forgotten.length, '会话没删成时，勾选连带忘掉的习惯保持不变')
    const single = join(sessions, 'single.jsonl')
    await writeFile(single, JSON.stringify({ type: 'session', version: 3, id: 'single', cwd: root, timestamp: new Date().toISOString() }) + '\n')
    const done = await deleteSessionChain(host, single, { forgetMemoryIds: ['m1'] })
    ok(done.ok && forgotten.join() === 'm1', '会话删成后才忘掉勾选的习惯', done.error)
    await restoreSession(done.undoToken)
    ok(restored.join() === 'arch-m1', '撤销删除时习惯一起恢复')
  })
})
