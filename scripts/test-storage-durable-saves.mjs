import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { importTestOutput } from './lib/test-bundle.mjs'
import { createTestReport } from './lib/test-report.mjs'

const { report, check } = createTestReport()
await withTestDir('inkstone-sync-', async root => {
  process.env.YAN_DATA_DIR = root
  process.env.YAN_PI_DIR = join(root, 'pi')
  const stores = await importTestOutput({
    stdin: {
      contents: `
        export { captureCheckpoint } from './src/main/checkpoints'
        export { createMailboxStore } from './src/main/session-mailbox-store'
        export { createSubagentNoticeStore } from './src/main/subagent-notice-store'
        export { SubagentHistory } from './src/main/subagent-history'
        export { pruneSubagentArchive } from './src/main/subagent-prune'
        export { RemoteDeviceStore } from './src/main/remote-devices'
        export { ArtifactStore } from './src/main/artifacts'
        export { saveQueue } from './src/main/queue-persistence'
        export { ProjectMemory } from './src/main/memory/project-memory'
        export { registerIncompleteRestore, writeIncompleteMarker } from './src/main/restore-incomplete'
      `,
      resolveDir: process.cwd()
    },
    outfile: join(root, 'stores.mjs')
  })
  for (const make of [stores.createMailboxStore, stores.createSubagentNoticeStore]) {
    await check(make.name + ' 重建前保留坏文件', async () => {
      for (const [i, raw] of ['\0'.repeat(32), '', '{"version":1,', '[]', '{"version":1,"state":[]}'].entries()) {
        const name = make.name + i + '.json'
        const file = join(root, name)
        await fs.writeFile(file, raw)
        const store = make(file)
        store.save(store.load())
        const copy = (await fs.readdir(root)).find(entry => entry.startsWith(name + '.corrupt-'))
        assert(copy)
        assert.equal(await fs.readFile(join(root, copy), 'utf8'), raw)
        assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).version, 1)
      }
    })
  }
  const { open, writeFile } = fs
  async function assertFlushes(save, expected) {
    let writes = 0
    let flushes = 0
    fs.open = async (...args) => {
      const handle = await open(...args)
      const write = handle.writeFile.bind(handle)
      const sync = handle.sync.bind(handle)
      handle.writeFile = (...params) => {
        writes++
        return write(...params)
      }
      handle.sync = () => {
        flushes++
        return sync()
      }
      return handle
    }
    fs.writeFile = (file, data, options) => {
      writes++
      if (options?.flush) flushes++
      return writeFile(file, data, options)
    }
    syncBuiltinESMExports()
    try {
      await save()
      assert.deepEqual({ writes, flushes }, { writes: expected, flushes: expected })
    } finally {
      Object.assign(fs, { open, writeFile })
      syncBuiltinESMExports()
    }
  }
  await check('同轮排队 20 次只写入并刷盘一次，保留末版', async () => {
    const save = (_, i) => stores.saveQueue({ sessionId: 'burst', followUp: [String(i)] })
    await assertFlushes(() => Promise.all(Array.from({ length: 20 }, save)), 1)
    const saved = JSON.parse(await fs.readFile(join(root, 'queue-recovery', 'burst.json'), 'utf8'))
    assert.deepEqual(saved.followUp, ['19'])
  })
  await check('批量清理多会话的子代理整批预写和合账各刷一次，重复清理不再写入', async () => {
    const dir = join(root, 'batch')
    const history = new stores.SubagentHistory(dir)
    const ids = ['sub-a', 'sub-b', 'sub-c']
    for (const id of ids) {
      await history.save({
        id, parentSessionId: id === 'sub-c' ? 'b' : 'a', usage: { totalTokens: 10 },
        status: 'done', task: id, startedAt: 1, transcript: []
      }, root)
    }
    const prune = async () => {
      const removed = await stores.pruneSubagentArchive(dir, { keepCount: 0, keepDays: 1, now: Date.now() + 2 * 86400000 })
      await history.forget(removed)
      return removed.sort()
    }
    await assertFlushes(async () => assert.deepEqual(await prune(), ids), 2)
    await assertFlushes(async () => assert.deepEqual(await prune(), []), 0)
    const ledger = JSON.parse(await fs.readFile(join(dir, 'cleared-usage.json'), 'utf8'))
    assert.deepEqual(Object.fromEntries(ledger.usage.map(item => [item.parentSessionId, item.tokens])), { a: 20, b: 10 })
  })

  let syncAttempts = 0
  const fail = () => { syncAttempts++; throw Object.assign(new Error('sync failed'), { code: 'EIO' }) }
  fs.open = async (...args) => {
    const handle = await open(...args)
    if (args[1] === 'wx') handle.sync = async () => fail()
    return handle
  }
  fs.writeFile = async (file, data, options) => {
    if (options?.flush) fail()
    return writeFile(file, data, options)
  }
  syncBuiltinESMExports()
  try {
    const refuses = (label, save) => check(label, () => assert.rejects(save, { code: 'EIO' }))
    await refuses('排队快照刷盘失败不可确认', () => stores.saveQueue({ sessionId: 's', steering: ['test'] }))
    const history = new stores.SubagentHistory(join(root, 'history'))
    await refuses('子代理记录刷盘失败不可确认', () => history.save({ id: 'sub-test', status: 'done', task: 'test', startedAt: 1, transcript: [] }, root))
    await check('子代理未提交状态不入缓存', () => assert.equal(history.get('sub-test'), undefined))
    const devices = new stores.RemoteDeviceStore(root)
    await refuses('远程配对刷盘失败不可确认', () => devices.pair(devices.startPairing().code, 'fixture'))
    await check('未持久化的配对不能生效', async () => assert.deepEqual(await devices.list(), []))
    const artifacts = new stores.ArtifactStore(join(root, 'artifacts'))
    const input = { sessionFile: join(root, 's.jsonl'), messageId: 'm', filename: 'test.txt', bytes: Buffer.from('data') }
    await refuses('成果文件刷盘失败不可确认', () => artifacts.save(input))
    fs.writeFile = writeFile
    syncBuiltinESMExports()
    await refuses('成果清单刷盘失败不可确认', () => artifacts.save(input))
    await check('未持久化的成果不进入清单', async () => assert.deepEqual(await artifacts.list(input.sessionFile), []))
    await check('检查点索引刷盘失败不报告保存成功', async () => {
      const project = join(root, 'project')
      await fs.mkdir(project)
      await fs.writeFile(join(project, 'a.txt'), 'first')
      const before = syncAttempts
      const saved = await stores.captureCheckpoint(project, 'session', 'test')
      assert.equal(saved, null)
      assert(syncAttempts > before)
    })
    const memory = new stores.ProjectMemory({ root: join(root, 'memory'), sessions: root, readonly: false })
    await refuses('正式记忆刷盘失败不可确认', () => memory.manage({ action: 'configure', enabled: true }))
    await refuses('候选记忆刷盘失败不可确认', () => memory.candidates.recordRun({ ran: true }))
    await refuses('未完成恢复清单刷盘失败不可确认', () => stores.registerIncompleteRestore(join(root, 'registry.json'), root))
    await refuses('恢复标记刷盘失败不可确认', () => stores.writeIncompleteMarker(root, { source: 'test', startedAt: 'start' }))
  } finally {
    Object.assign(fs, { open, writeFile })
    syncBuiltinESMExports()
  }
})
console.log(`保存刷盘：${report.pass} 通过 / ${report.fail} 失败`)
if (report.fail || !report.pass) process.exitCode = 1
