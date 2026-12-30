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
        export { saveQueue } from './src/main/queue-persistence'
        export { ProjectMemory } from './src/main/memory/project-memory'
        export { registerIncompleteRestore, writeIncompleteMarker } from './src/main/restore-incomplete'
      `,
      resolveDir: process.cwd()
    },
    outfile: join(root, 'stores.mjs')
  })
  const { open, writeFile } = fs
  const fail = () => { throw Object.assign(new Error('sync failed'), { code: 'EIO' }) }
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
