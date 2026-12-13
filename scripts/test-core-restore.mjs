#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createTestReport } from './lib/test-report.mjs'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'

const { report, check } = createTestReport()
await mkdir(join(process.cwd(), '.tmp'), { recursive: true })
const work = await mkdtemp(join(process.cwd(), '.tmp', 'core-restore-'))

process.stdout.write('\n▌从更新前自动备份恢复核心文件\n')
const backup = await importTestBundle({ entryPoints: ['src/main/data-backup.ts'] })
const restore = await importTestBundle({ entryPoints: ['src/main/core-restore.ts'] })

try {
  const sessions = join(work, 'pi', 'sessions')
  const yan = join(work, 'yan')
  const piAgent = join(work, 'pi')
  const userData = join(work, 'userdata')
  const autoRoot = join(work, 'auto-backups')
  for (const dir of [sessions, yan, piAgent, userData]) await mkdir(dir, { recursive: true })
  const targets = { yan, piAgent }
  await writeFile(join(sessions, 'a.jsonl'), '{"type":"session","v":"old"}\n')
  await writeFile(join(yan, 'desktop.json'), '{"theme":"old"}')
  await writeFile(join(piAgent, 'settings.json'), '{"model":"old"}')
  const core = await backup.createUpdateAutoBackup({ userData, root: autoRoot, sessions, yan, piAgent })

  await writeFile(join(sessions, 'a.jsonl'), '{"type":"session","v":"new"}\n')
  await writeFile(join(sessions, 'b.jsonl'), '{"type":"session"}\n')
  await writeFile(join(yan, 'desktop.json'), '{"theme":"broken"}')
  await writeFile(join(piAgent, 'settings.json'), '{"model":"broken"}')
  await writeFile(join(yan, 'titles.json'), '{"new":true}')

  await check('没有待办时启动什么都不做', async () => {
    assert.equal(await restore.applyPendingCoreRestore(userData, targets, autoRoot), null)
  })

  await check('安排恢复只记待办，不改当前数据', async () => {
    const count = await restore.scheduleCoreRestore(userData, core.path, targets)
    assert.equal(count, 2)
    assert.equal(await readFile(join(yan, 'desktop.json'), 'utf8'), '{"theme":"broken"}')
    assert.equal(existsSync(join(userData, 'core-restore-pending.json')), true)
  })

  await check('取消后待办消失', async () => {
    await restore.cancelCoreRestore(userData)
    assert.equal(existsSync(join(userData, 'core-restore-pending.json')), false)
    assert.equal(await restore.applyPendingCoreRestore(userData, targets, autoRoot), null)
  })

  await check('启动时写回核心文件，会话和备份里没有的文件不动，被覆盖的文件先另存', async () => {
    await restore.scheduleCoreRestore(userData, core.path, targets)
    const result = await restore.applyPendingCoreRestore(userData, targets, autoRoot)
    assert.equal(result.restored, 2)
    assert.equal(await readFile(join(yan, 'desktop.json'), 'utf8'), '{"theme":"old"}')
    assert.equal(await readFile(join(piAgent, 'settings.json'), 'utf8'), '{"model":"old"}')
    assert.equal(await readFile(join(sessions, 'a.jsonl'), 'utf8'), '{"type":"session","v":"new"}\n', '会话不回退')
    assert.equal(existsSync(join(sessions, 'b.jsonl')), true, '新会话保留')
    assert.equal(await readFile(join(yan, 'titles.json'), 'utf8'), '{"new":true}', '备份里没有的文件不删')
    assert.ok(result.aside)
    assert.equal(await readFile(join(result.aside, 'yan', 'desktop.json'), 'utf8'), '{"theme":"broken"}')
    assert.equal(await readFile(join(result.aside, 'pi-agent', 'settings.json'), 'utf8'), '{"model":"broken"}')
    assert.equal(existsSync(join(userData, 'core-restore-pending.json')), false, '执行后待办清除')
    assert.equal((await readdir(yan)).some((name) => name.includes('.core-restore-')), false, '不留临时文件')
  })

  await check('另存目录不会被当成自动备份列出', async () => {
    const listed = await backup.listAutoBackups([autoRoot])
    assert.deepEqual(listed.map((item) => item.path), [core.path])
  })

  await check('不是核心自动备份时拒绝安排', async () => {
    await mkdir(join(work, 'manual'), { recursive: true })
    const full = await backup.createDataBackup(join(work, 'manual'), sessions, yan, { piAgent })
    await assert.rejects(() => restore.scheduleCoreRestore(userData, full.path, targets))
    assert.equal(existsSync(join(userData, 'core-restore-pending.json')), false)
  })

  await check('备份被改动时启动恢复失败、不写当前数据，且不会每次启动重试', async () => {
    await writeFile(join(yan, 'desktop.json'), '{"theme":"current"}')
    await restore.scheduleCoreRestore(userData, core.path, targets)
    await writeFile(join(core.path, 'yan', 'desktop.json'), '{"theme":"tampered"}')
    await assert.rejects(() => restore.applyPendingCoreRestore(userData, targets, autoRoot), /checksum/)
    assert.equal(await readFile(join(yan, 'desktop.json'), 'utf8'), '{"theme":"current"}')
    assert.equal(await restore.applyPendingCoreRestore(userData, targets, autoRoot), null)
  })
} finally {
  await rm(work, { recursive: true, force: true }).catch(() => undefined)
}

process.stdout.write(`\n${report.fail === 0 ? '✅' : '❌'} 核心文件恢复：${report.pass} 通过 / ${report.fail} 失败\n`)
process.exit(report.fail === 0 ? 0 : 1)
